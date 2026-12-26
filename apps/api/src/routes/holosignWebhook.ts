/**
 * The Holosign webhook receiver, and nothing else.
 *
 * A public endpoint, outside session auth and outside CSRF, so the signature
 * is the only thing that makes a delivery trustworthy. The order of the
 * handler is the security property, and it is not an accident:
 *
 * 1. `c.req.text()` first, before anything parses. The HMAC covers those exact
 *    bytes, and re-serialised JSON never matches, because key order and
 *    whitespace do not round-trip. Do not move or wrap that read, and do not
 *    put a JSON body parser in front of it.
 * 2. The token names a connection, and that connection's own stored secret is
 *    what verifies the delivery. One landlord's delivery therefore cannot be
 *    replayed at another landlord's endpoint. An unknown token answers 404 and
 *    writes nothing, so a scan of the path space cannot fill the table.
 * 3. Only then is the body parsed, and then recorded, and only then acted on.
 * 4. Nothing is believed from the payload. A verified event makes the handler
 *    re-read the document from the provider through `reconcileDocument`, so
 *    even a validly signed forgery cannot write a status the provider does not
 *    report.
 * 5. A rejected delivery is recorded with a hash of the body and its length,
 *    never the body itself, never the header and never the secret.
 *
 * Holosign has no way to provision a webhook URL or a signing secret for a
 * landlord who connected the ordinary way, so most connections have no secret
 * and their deliveries are refused here. The reconciler
 * (`services/holosignReconcile.ts`) is what carries the outcome for them, and
 * is mandatory for everyone regardless: this receiver is the fast path, never
 * the only one.
 */

import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getDb, webhookEvents } from "@rentular/db";
import { loadWebhookVerifier } from "../lib/holosignConnections";
import { loadDocumentByProviderId } from "../lib/leaseDocuments";
import { reconcileDocument } from "../services/holosignReconcile";

export const holosignWebhookRouter = new Hono();

/**
 * How far out of step a signed timestamp may be. The provider signs `t` as
 * part of the payload, so a captured delivery cannot be replayed indefinitely.
 */
export const HOLOSIGN_WEBHOOK_TOLERANCE_SECONDS = 300;

/** 256 KB. The fat envelope is a few hundred bytes; this is pure headroom. */
export const HOLOSIGN_WEBHOOK_MAX_BYTES = 262_144;

/** The five events the provider sends. Anything else is stored and skipped. */
const HANDLED_EVENTS = ["sent", "viewed", "signed", "completed", "voided"];

/** An event id longer than this is not an event id. */
const MAX_EVENT_ID_LENGTH = 200;

/** Only the message. See lib/holosign.ts for why an error is never logged whole. */
const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Mirrors isDuplicateKeyError in services/gocardlessWebhook.ts (not imported
 * across modules for six lines). mysql2 surfaces ER_DUP_ENTRY both as `.code`
 * and in the message; accept either.
 */
function isDuplicateKeyError(err: unknown): boolean {
  if (!err) return false;
  const e = err as { code?: string; errno?: number; message?: string };
  if (e.code === "ER_DUP_ENTRY" || e.code === "ER_DUP_KEY" || e.errno === 1062) return true;
  return typeof e.message === "string" && e.message.includes("Duplicate entry");
}

export type SignatureCheck = { ok: true } | { ok: false; reason: string };

/** The `t=<unix>,v1=<hex>` pair, or null when the header is not that shape. */
function parseSignatureHeader(header: string): { t: string; v1: string } | null {
  let t: string | null = null;
  let v1: string | null = null;
  for (const part of header.split(",")) {
    const at = part.indexOf("=");
    if (at < 0) continue;
    const key = part.slice(0, at).trim();
    const value = part.slice(at + 1).trim();
    if (key === "t") t = value;
    if (key === "v1") v1 = value;
  }
  if (!t || !v1) return null;
  return { t, v1 };
}

/**
 * Whether this delivery was signed with this connection's secret, over exactly
 * these bytes, recently.
 *
 * The HMAC is over `"<t>.<rawBody>"`, which is the provider's own documented
 * construction, and the comparison is constant time on two buffers of equal
 * length. The lengths are checked first, because `timingSafeEqual` throws on a
 * mismatch rather than returning false, and a throw in a verifier is one
 * refactor away from a verifier that is skipped.
 */
export function verifyHolosignSignature(
  rawBody: string,
  header: string | undefined | null,
  secret: string,
  nowSeconds: number,
): SignatureCheck {
  if (!header || header.trim() === "") return { ok: false, reason: "missing_header" };

  const parsed = parseSignatureHeader(header);
  if (!parsed) return { ok: false, reason: "malformed_header" };

  const signedAt = Number(parsed.t);
  if (!/^\d+$/.test(parsed.t) || !Number.isFinite(signedAt)) {
    return { ok: false, reason: "bad_timestamp" };
  }

  const expected = Buffer.from(
    createHmac("sha256", secret).update(`${parsed.t}.${rawBody}`).digest("hex"),
    "utf8",
  );
  const presented = Buffer.from(parsed.v1, "utf8");
  if (presented.length !== expected.length) {
    return { ok: false, reason: "bad_signature_length" };
  }
  if (!timingSafeEqual(presented, expected)) {
    return { ok: false, reason: "bad_signature" };
  }

  // The window is checked after the signature, so an attacker learns nothing
  // about our clock from a body they cannot sign.
  if (signedAt < nowSeconds - HOLOSIGN_WEBHOOK_TOLERANCE_SECONDS) {
    return { ok: false, reason: "stale" };
  }
  if (signedAt > nowSeconds + HOLOSIGN_WEBHOOK_TOLERANCE_SECONDS) {
    return { ok: false, reason: "future" };
  }

  return { ok: true };
}

/**
 * Record a delivery that did not pass the gate.
 *
 * The body is reduced to its digest and its length: enough to recognise a
 * repeat or match a provider's own record, nothing an attacker could get back
 * out of our table. These rows are pruned by the existing weekly webhook
 * cleanup.
 */
async function recordRejected(rawBody: string, reason: string): Promise<void> {
  try {
    await getDb()
      .insert(webhookEvents)
      .values({
        id: randomUUID(),
        eventId: `holosign:rejected:${randomUUID()}`,
        resourceType: "holosign",
        action: "rejected",
        resourceId: null,
        payload: {
          reason,
          bodySha256: createHash("sha256").update(rawBody).digest("hex"),
          bodyBytes: Buffer.byteLength(rawBody),
        },
        status: "rejected",
        receivedAt: new Date(),
      });
  } catch (err) {
    console.error(`[Holosign] a rejected webhook delivery could not be recorded: ${message(err)}`);
  }
}

holosignWebhookRouter.post(
  "/:hookToken",
  bodyLimit({
    maxSize: HOLOSIGN_WEBHOOK_MAX_BYTES,
    onError: (c) => c.json({ error: "Payload too large" }, 413),
  }),
  async (c) => {
    // Raw bytes, before any parse. The signature is computed over exactly this.
    const rawBody = await c.req.text();

    const verifier = await loadWebhookVerifier(c.req.param("hookToken"));
    if (!verifier) {
      // No record on purpose: an unauthenticated scan must not fill the table.
      return c.json({ error: "Not found" }, 404);
    }
    if (!verifier.secret) {
      await recordRejected(rawBody, "no_secret");
      console.log("[Holosign] a webhook arrived for a connection with no stored secret");
      return c.json({ error: "Webhook verification is not configured" }, 400);
    }

    const check = verifyHolosignSignature(
      rawBody,
      c.req.header("holosign-signature"),
      verifier.secret,
      Math.floor(Date.now() / 1000),
    );
    if (!check.ok) {
      await recordRejected(rawBody, check.reason);
      console.log(`[Holosign] a webhook delivery was rejected: ${check.reason}`);
      return c.json({ error: "Invalid signature" }, 400);
    }

    const envelope = readEnvelope(rawBody);
    if (!envelope) {
      await recordRejected(rawBody, "malformed");
      console.log("[Holosign] a verified webhook delivery was malformed");
      return c.json({ error: "Malformed payload" }, 400);
    }

    const namespacedId = `holosign:${envelope.id}`;
    const rowId = randomUUID();

    // Record first: the unique event_id is what makes a redelivery a no-op,
    // and inserting before processing leaves no window for a concurrent retry.
    try {
      await getDb()
        .insert(webhookEvents)
        .values({
          id: rowId,
          eventId: namespacedId,
          resourceType: "holosign",
          action: envelope.type,
          resourceId: envelope.documentId,
          payload: envelope.raw,
          status: "processing",
          receivedAt: new Date(),
        });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        console.log(`[Holosign] webhook ${namespacedId} (${envelope.type}) already seen; acknowledged`);
        return c.json({ received: true, duplicate: true });
      }
      console.error(`[Holosign] webhook ${namespacedId} could not be recorded: ${message(err)}`);
      return c.json({ error: "Webhook storage failed" }, 500);
    }

    /** Marking the row must never be what breaks the handler. */
    const mark = async (set: Record<string, unknown>): Promise<void> => {
      try {
        await getDb().update(webhookEvents).set(set).where(eq(webhookEvents.id, rowId));
      } catch (err) {
        console.error(`[Holosign] webhook ${namespacedId} status update failed: ${message(err)}`);
      }
    };

    if (!HANDLED_EVENTS.includes(envelope.type) || !envelope.documentId) {
      await mark({ status: "skipped", processedAt: new Date() });
      console.log(`[Holosign] webhook ${namespacedId} carries no document to re-read; skipped`);
      return c.json({ received: true });
    }

    // The owner comes from the token's own connection, never from the payload,
    // so a delivery for one landlord cannot act on another's document.
    const row = await loadDocumentByProviderId(verifier.ownerId, envelope.documentId);
    if (!row) {
      await mark({ status: "skipped", processedAt: new Date() });
      console.log(`[Holosign] webhook ${namespacedId} names a document this owner does not have; skipped`);
      return c.json({ received: true });
    }

    try {
      await reconcileDocument(row);
      await mark({ status: "processed", processedAt: new Date() });
      console.log(`[Holosign] webhook ${namespacedId} (${envelope.type}) applied to document ${row.id}`);
    } catch (err) {
      // Acknowledged all the same. The provider drains its retry queue once a
      // day in this deployment, so the reconciler is the faster recovery.
      await mark({ status: "failed", errorMessage: message(err) });
      console.error(`[Holosign] webhook ${namespacedId} (${envelope.type}) failed: ${message(err)}`);
    }

    return c.json({ received: true });
  },
);

/** The envelope, as far as this handler trusts it: an id and a type. */
interface WebhookEnvelope {
  id: string;
  type: string;
  documentId: string | null;
  raw: Record<string, unknown>;
}

function readEnvelope(rawBody: string): WebhookEnvelope | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;

  const bag = parsed as Record<string, unknown>;
  if (typeof bag.id !== "string" || bag.id === "" || bag.id.length > MAX_EVENT_ID_LENGTH) {
    return null;
  }
  const type = typeof bag.type === "string" ? bag.type : "";
  const data = bag.data && typeof bag.data === "object" ? (bag.data as Record<string, unknown>) : {};
  const documentId = typeof data.document_id === "string" ? data.document_id : null;

  return { id: bag.id, type, documentId, raw: bag };
}
