/**
 * Tests for POST /webhooks/holosign/:hookToken.
 *
 * The endpoint is public: it sits outside session auth and outside CSRF, and
 * the only thing that makes a delivery trustworthy is the signature over the
 * raw body. So what is pinned here is the order of the handler as much as its
 * answers:
 *
 * 1. The raw text is read before anything parses it, and the signature is
 *    checked over exactly that string. A body with odd key order and odd
 *    whitespace still verifies, which a re-serialised body never would.
 * 2. A forged, a stale or an altered delivery changes nothing, answers 400 and
 *    leaves one `rejected` row carrying a hash of the body, never the body.
 * 3. An unknown token answers 404 and writes nothing at all, so an
 *    unauthenticated scan cannot fill the table.
 * 4. A verified envelope is recorded before it is acted on, and the unique
 *    namespaced event id turns a redelivery into one acknowledged no-op.
 * 5. The event is only a trigger. The handler re-reads the document from the
 *    provider through reconcileDocument and never writes a status from the
 *    payload, and the owner comes from the token's own connection.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import { createHash, createHmac } from "node:crypto";

const SECRET = "whsec_holosign_test_secret";
const OTHER_SECRET = "whsec_someone_elses_secret";
const TOKEN = "a".repeat(64);
const UNKNOWN_TOKEN = "b".repeat(64);
const NO_SECRET_TOKEN = "c".repeat(64);
const OWNER = "owner-A";

const h = vi.hoisted(() => ({
  inserted: [] as Record<string, unknown>[],
  updated: [] as Record<string, unknown>[],
  seen: [] as string[],
  loadWebhookVerifier: vi.fn(),
  loadDocumentByProviderId: vi.fn(),
  reconcileDocument: vi.fn(),
  /** How many rows existed when reconcileDocument was called. */
  insertedWhenReconciled: [] as number[],
}));

vi.mock("@rentular/db", () => {
  const makeInsert = () => {
    const b: Record<string, unknown> = {};
    let row: Record<string, unknown> = {};
    b.values = (v: Record<string, unknown>) => {
      row = v;
      return b;
    };
    b.then = (resolve: (v: unknown) => unknown, reject?: (r: unknown) => unknown) => {
      const eventId = String(row.eventId ?? "");
      if (h.seen.includes(eventId)) {
        const err = Object.assign(new Error("Duplicate entry for key 'event_id'"), {
          code: "ER_DUP_ENTRY",
          errno: 1062,
          sqlState: "23000",
        });
        return Promise.reject(err).then(resolve, reject);
      }
      h.seen.push(eventId);
      h.inserted.push(row);
      return Promise.resolve([]).then(resolve, reject);
    };
    return b;
  };

  const makeUpdate = () => {
    const b: Record<string, unknown> = {};
    b.set = (v: Record<string, unknown>) => {
      h.updated.push(v);
      return b;
    };
    b.where = () => b;
    b.then = (resolve: (v: unknown) => unknown, reject?: (r: unknown) => unknown) =>
      Promise.resolve([]).then(resolve, reject);
    return b;
  };

  return {
    getDb: vi.fn(() => ({ insert: () => makeInsert(), update: () => makeUpdate() })),
    webhookEvents: { id: "id", eventId: "event_id", __table: "webhook_events" },
  };
});

vi.mock("drizzle-orm", () => ({
  eq: vi.fn((...args: unknown[]) => ({ op: "eq", args })),
}));

vi.mock("../../lib/holosignConnections", () => ({
  loadWebhookVerifier: h.loadWebhookVerifier,
}));

vi.mock("../../lib/leaseDocuments", () => ({
  loadDocumentByProviderId: h.loadDocumentByProviderId,
}));

vi.mock("../../services/holosignReconcile", () => ({
  reconcileDocument: h.reconcileDocument,
}));

import { holosignWebhookRouter, verifyHolosignSignature } from "../holosignWebhook";

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

function macFor(payload: string, t: number, secret = SECRET): string {
  return createHmac("sha256", secret).update(`${t}.${payload}`).digest("hex");
}

function sign(payload: string, opts: { secret?: string; t?: number } = {}): string {
  const t = opts.t ?? nowSeconds();
  return `t=${t},v1=${macFor(payload, t, opts.secret ?? SECRET)}`;
}

function envelope(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "evt_9b1c3f2a",
    type: "completed",
    created: nowSeconds(),
    data: {
      document_id: "prov-1",
      document_name: "Huurovereenkomst",
      status: "completed",
    },
    ...over,
  };
}

function buildApp(): Hono {
  const app = new Hono();
  app.route("/webhooks/holosign", holosignWebhookRouter);
  return app;
}

async function deliver(
  opts: {
    payload?: string;
    body?: Record<string, unknown>;
    header?: string | null;
    token?: string;
  } = {},
) {
  const payload = opts.payload ?? JSON.stringify(opts.body ?? envelope());
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const header = opts.header === undefined ? sign(payload) : opts.header;
  if (header !== null) headers["Holosign-Signature"] = header;

  return buildApp().request(`/webhooks/holosign/${opts.token ?? TOKEN}`, {
    method: "POST",
    headers,
    body: payload,
  });
}

const rejected = (): Record<string, unknown>[] =>
  h.inserted.filter((row) => row.status === "rejected");

beforeEach(() => {
  h.inserted = [];
  h.updated = [];
  h.seen = [];
  h.insertedWhenReconciled = [];
  h.loadWebhookVerifier.mockReset();
  h.loadDocumentByProviderId.mockReset();
  h.reconcileDocument.mockReset();
  h.loadWebhookVerifier.mockImplementation(async (token: string) => {
    if (token === TOKEN) return { ownerId: OWNER, secret: SECRET };
    if (token === NO_SECRET_TOKEN) return { ownerId: "owner-B", secret: null };
    return null;
  });
  h.loadDocumentByProviderId.mockResolvedValue({
    id: "doc-1",
    leaseId: "lease-1",
    ownerId: OWNER,
    status: "sent",
    providerDocumentId: "prov-1",
  });
  h.reconcileDocument.mockImplementation(async () => {
    h.insertedWhenReconciled.push(h.inserted.length);
    return { ok: true, row: { id: "doc-1" } };
  });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("verifyHolosignSignature", () => {
  const body = '{"id":"evt_1","type":"completed"}';

  it("accepts a header signed with this connection's secret over this body", () => {
    const t = nowSeconds();
    const result = verifyHolosignSignature(body, `t=${t},v1=${macFor(body, t)}`, SECRET, t);
    expect(result.ok).toBe(true);
  });

  it("names a missing header", () => {
    expect(verifyHolosignSignature(body, undefined, SECRET, nowSeconds())).toEqual({
      ok: false,
      reason: "missing_header",
    });
  });

  it.each([
    ["no t", (t: number) => `v1=${macFor(body, t)}`],
    ["no v1", () => `t=${nowSeconds()}`],
    ["neither", () => "something=else"],
  ])("names a header with %s", (_label, build) => {
    const t = nowSeconds();
    const result = verifyHolosignSignature(body, build(t), SECRET, t);
    expect(result).toEqual({ ok: false, reason: "malformed_header" });
  });

  it("names a non-numeric timestamp", () => {
    const t = nowSeconds();
    const result = verifyHolosignSignature(body, `t=yesterday,v1=${macFor(body, t)}`, SECRET, t);
    expect(result).toEqual({ ok: false, reason: "bad_timestamp" });
  });

  it("names a signature of the wrong length, without throwing", () => {
    const t = nowSeconds();
    const result = verifyHolosignSignature(body, `t=${t},v1=abcdef`, SECRET, t);
    expect(result).toEqual({ ok: false, reason: "bad_signature_length" });
  });

  it("names a signature made with another secret", () => {
    const t = nowSeconds();
    const header = `t=${t},v1=${macFor(body, t, OTHER_SECRET)}`;
    expect(verifyHolosignSignature(body, header, SECRET, t)).toEqual({
      ok: false,
      reason: "bad_signature",
    });
  });

  it("names a body changed by one byte after signing", () => {
    const t = nowSeconds();
    const header = `t=${t},v1=${macFor(body, t)}`;
    const tampered = body.replace("completed", "completeD");
    expect(verifyHolosignSignature(tampered, header, SECRET, t)).toEqual({
      ok: false,
      reason: "bad_signature",
    });
  });

  it("names a timestamp outside the replay window, in either direction", () => {
    const t = nowSeconds();
    const stale = t - 301;
    const ahead = t + 301;
    expect(
      verifyHolosignSignature(body, `t=${stale},v1=${macFor(body, stale)}`, SECRET, t),
    ).toEqual({ ok: false, reason: "stale" });
    expect(
      verifyHolosignSignature(body, `t=${ahead},v1=${macFor(body, ahead)}`, SECRET, t),
    ).toEqual({ ok: false, reason: "future" });
  });

  it("accepts a timestamp at the edge of the window", () => {
    const t = nowSeconds();
    const edge = t - 300;
    expect(verifyHolosignSignature(body, `t=${edge},v1=${macFor(body, edge)}`, SECRET, t).ok).toBe(
      true,
    );
  });
});

describe("the receiver", () => {
  it("answers 404 for an unknown token and writes nothing", async () => {
    const res = await deliver({ token: UNKNOWN_TOKEN });
    expect(res.status).toBe(404);
    expect(h.inserted).toHaveLength(0);
    expect(h.reconcileDocument).not.toHaveBeenCalled();
  });

  it("refuses a connection with no stored secret and records why", async () => {
    const res = await deliver({ token: NO_SECRET_TOKEN });
    expect(res.status).toBe(400);
    expect(rejected()).toHaveLength(1);
    expect((rejected()[0].payload as { reason: string }).reason).toBe("no_secret");
    expect(h.reconcileDocument).not.toHaveBeenCalled();
  });

  it("refuses an unverifiable delivery and records a hash of it, never the body", async () => {
    const payload = JSON.stringify(envelope());
    const res = await deliver({ payload, header: sign(payload, { secret: OTHER_SECRET }) });

    expect(res.status).toBe(400);
    expect(h.reconcileDocument).not.toHaveBeenCalled();
    expect(h.inserted).toHaveLength(1);

    const row = h.inserted[0];
    expect(row.status).toBe("rejected");
    expect(row.resourceType).toBe("holosign");
    expect(row.action).toBe("rejected");
    expect(String(row.eventId).startsWith("holosign:rejected:")).toBe(true);

    const recorded = row.payload as Record<string, unknown>;
    expect(Object.keys(recorded).sort()).toEqual(["bodyBytes", "bodySha256", "reason"]);
    expect(recorded.reason).toBe("bad_signature");
    expect(recorded.bodySha256).toBe(createHash("sha256").update(payload).digest("hex"));
    expect(recorded.bodyBytes).toBe(Buffer.byteLength(payload));
    expect(JSON.stringify(recorded)).not.toContain("evt_9b1c3f2a");
  });

  it("refuses a stale delivery", async () => {
    const payload = JSON.stringify(envelope());
    const res = await deliver({ payload, header: sign(payload, { t: nowSeconds() - 600 }) });
    expect(res.status).toBe(400);
    expect((rejected()[0].payload as { reason: string }).reason).toBe("stale");
  });

  it("verifies over the exact bytes received, odd key order and whitespace and all", async () => {
    const payload =
      '{\n  "type"  :  "completed" ,\n   "data" : { "document_id" : "prov-1" } ,\n "created": 1,\n "id":"evt_odd"\n}';
    const res = await deliver({ payload });

    expect(res.status).toBe(200);
    expect(h.inserted[0].eventId).toBe("holosign:evt_odd");
    expect(h.reconcileDocument).toHaveBeenCalledTimes(1);
  });

  it("records a verified envelope before it acts on it", async () => {
    const res = await deliver();

    expect(res.status).toBe(200);
    const row = h.inserted[0];
    expect(row.eventId).toBe("holosign:evt_9b1c3f2a");
    expect(row.resourceType).toBe("holosign");
    expect(row.action).toBe("completed");
    expect(row.resourceId).toBe("prov-1");
    expect(row.status).toBe("processing");
    // The row existed by the time the document was re-read.
    expect(h.insertedWhenReconciled).toEqual([1]);
  });

  it("acknowledges a redelivery once and processes it once", async () => {
    const payload = JSON.stringify(envelope());
    const header = sign(payload);

    const first = await deliver({ payload, header });
    const second = await deliver({ payload, header });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ received: true, duplicate: true });
    expect(h.reconcileDocument).toHaveBeenCalledTimes(1);
    expect(h.inserted).toHaveLength(1);
  });

  it.each(["completed", "signed", "sent", "viewed", "voided"] as const)(
    "re-reads the document for a verified %s event",
    async (type) => {
      const res = await deliver({ body: envelope({ type, id: `evt_${type}` }) });

      expect(res.status).toBe(200);
      expect(h.reconcileDocument).toHaveBeenCalledTimes(1);
      expect(h.updated.some((set) => set.status === "processed")).toBe(true);
    },
  );

  it("skips an event for a document this owner does not have", async () => {
    h.loadDocumentByProviderId.mockResolvedValue(null);

    const res = await deliver();

    expect(res.status).toBe(200);
    expect(h.reconcileDocument).not.toHaveBeenCalled();
    expect(h.updated.some((set) => set.status === "skipped")).toBe(true);
  });

  it("marks a failure and still acknowledges, so the daily retry queue is not involved", async () => {
    h.reconcileDocument.mockRejectedValue(new Error("provider unreachable"));

    const res = await deliver();

    expect(res.status).toBe(200);
    expect(h.updated.some((set) => set.status === "failed")).toBe(true);
  });

  it("looks the document up under the token's own owner, never the payload's", async () => {
    await deliver({ body: envelope({ data: { document_id: "prov-belonging-to-B" } }) });

    expect(h.loadDocumentByProviderId).toHaveBeenCalledWith(OWNER, "prov-belonging-to-B");
  });

  it("refuses a body over the size limit", async () => {
    const payload = JSON.stringify({ ...envelope(), filler: "x".repeat(300_000) });
    const res = await deliver({ payload });
    expect(res.status).toBe(413);
    expect(h.inserted).toHaveLength(0);
  });

  it.each([
    ["not JSON at all", "this is not json"],
    ["no id", JSON.stringify({ type: "completed", data: { document_id: "prov-1" } })],
    ["a non-string id", JSON.stringify({ id: 7, type: "completed", data: {} })],
    [
      "an absurdly long id",
      JSON.stringify({ id: "e".repeat(201), type: "completed", data: {} }),
    ],
  ])("records a verified body with %s as malformed", async (_label, payload) => {
    const res = await deliver({ payload });

    expect(res.status).toBe(400);
    expect(rejected()).toHaveLength(1);
    expect((rejected()[0].payload as { reason: string }).reason).toBe("malformed");
    expect(h.reconcileDocument).not.toHaveBeenCalled();
  });

  it("never logs the body, the header or the secret", async () => {
    const payload = JSON.stringify(envelope());
    await deliver({ payload, header: sign(payload, { secret: OTHER_SECRET }) });
    await deliver({ payload });

    const lines = [
      ...(console.log as unknown as { mock: { calls: unknown[][] } }).mock.calls,
      ...(console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls,
    ].map((args) => args.map(String).join(" "));

    for (const line of lines) {
      expect(line).not.toContain(SECRET);
      expect(line).not.toContain(OTHER_SECRET);
      expect(line).not.toContain("document_name");
      expect(line).not.toContain("v1=");
    }
  });
});
