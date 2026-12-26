/**
 * Storage of a landlord's own Holosign connection.
 *
 * The API key is encrypted at rest with lib/encryption.ts, read back only to
 * build a Holosign client, and never logged or returned by the API: callers get
 * a HolosignConnectionStatus. The webhook signing secret is stored the same way
 * and read back only to verify a delivery. Those are the only two places in this
 * module that undo the encryption, which is what SIG-14 asks for.
 *
 * The visible state of a connection is derived, not stored: it comes from the
 * connection row and the landlord's latest account request together, so every
 * state survives a restart, a reload and a second device (SIG-16).
 */

import { randomUUID, randomBytes } from "crypto";
import { desc, eq } from "drizzle-orm";
import { getDb, holosignConnections, holosignAccountRequests } from "@rentular/db";
import { encrypt, decrypt } from "./encryption";
import { HolosignClient, safeErrorMessage } from "./holosign";
import { isReconnectError } from "./holosignErrors";
import { toUtcIso, ymdInZone } from "./timezone";

export type HolosignConnectionRow = typeof holosignConnections.$inferSelect;
export type HolosignRequestRow = typeof holosignAccountRequests.$inferSelect;

export type HolosignConnectionState =
  | "not_connected"
  | "pending"
  | "approved"
  | "connected"
  | "declined"
  | "expired"
  | "reconnect_required";

export interface HolosignConnectionStatus {
  state: HolosignConnectionState;
  email: string | null;
  /** Rentular's own request row id, never the provider's request id. */
  requestId: string | null;
  connectedAt: string | null;
  /** The approval deadline. Non-null in `pending` only, see below. */
  expiresAt: string | null;
  declinedAt: string | null;
  lockedUntil: string | null;
  /**
   * The calendar day (YYYY-MM-DD) from which the landlord may ask again, which
   * is the day after the last ask. A day and not an instant, because the
   * provider's cap is counted in calendar days.
   */
  askAgainFrom: string | null;
}

/**
 * The calendar day after `ymd`.
 *
 * String arithmetic over a day, done in UTC on purpose: `last_asked_on` is
 * already a calendar day in the schedule timezone, so adding 24 hours to a local
 * midnight would land on the same day again across a DST change.
 */
function nextCalendarDay(ymd: string | null): string | null {
  if (!ymd) return null;
  const at = new Date(`${ymd}T00:00:00Z`);
  if (Number.isNaN(at.getTime())) return null;
  return ymdInZone(new Date(at.getTime() + 86_400_000), "UTC");
}

/** True when all three key columns are present, so a key can be read back. */
function hasStoredKey(row: HolosignConnectionRow): boolean {
  return !!(row.apiKeyEncrypted && row.apiKeyIv && row.apiKeyAuthTag);
}

/** True when all three webhook columns are present. */
function hasStoredWebhookSecret(row: HolosignConnectionRow): boolean {
  return !!(row.webhookSecretEncrypted && row.webhookSecretIv && row.webhookSecretAuthTag);
}

/**
 * Only these fields of a connection row ever leave the API.
 *
 * Both the stored key and the stored webhook material are read here only as
 * booleans, inside `hasStoredKey`. Every branch enumerates all eight fields
 * rather than spreading a base object, so a field added to the interface cannot
 * be forgotten in one branch and silently inherit another branch's value.
 *
 * The order of the branches is the precedence rule:
 *
 *   1. a working connection wins, whatever requests exist behind it
 *   2. an open request (pending or approved) wins over a dead connection, so a
 *      reconnect in flight is what the landlord sees
 *   3. a dead connection reads as reconnect_required, which is a different
 *      recovery from never having connected
 *   4. a settled request (declined, expired) explains why there is no connection
 *   5. anything else is not_connected
 *
 * `expiresAt` is exposed in `pending` only. The column carries the approval
 * deadline while the request is pending and the key collection deadline once it
 * is approved; the second one is Rentular's race to lose, not the landlord's,
 * and rendering it would tell them to hurry over something they cannot affect.
 */
export function toConnectionStatus(
  conn: HolosignConnectionRow | null,
  request: HolosignRequestRow | null,
): HolosignConnectionStatus {
  if (!conn && !request) {
    return {
      state: "not_connected",
      email: null,
      requestId: null,
      connectedAt: null,
      expiresAt: null,
      declinedAt: null,
      lockedUntil: null,
      askAgainFrom: null,
    };
  }

  if (conn && conn.status === "active" && hasStoredKey(conn)) {
    return {
      state: "connected",
      email: conn.email,
      requestId: null,
      connectedAt: toUtcIso(conn.connectedAt),
      expiresAt: null,
      declinedAt: null,
      lockedUntil: null,
      askAgainFrom: null,
    };
  }

  if (request && request.status === "pending") {
    return {
      state: "pending",
      email: request.email,
      requestId: request.id,
      connectedAt: null,
      expiresAt: toUtcIso(request.expiresAt),
      declinedAt: null,
      lockedUntil: null,
      askAgainFrom: nextCalendarDay(request.lastAskedOn),
    };
  }

  if (request && request.status === "approved") {
    return {
      state: "approved",
      email: request.email,
      requestId: request.id,
      connectedAt: null,
      expiresAt: null,
      declinedAt: null,
      lockedUntil: null,
      askAgainFrom: null,
    };
  }

  if (conn && conn.status === "reconnect_required") {
    return {
      state: "reconnect_required",
      email: conn.email,
      requestId: null,
      connectedAt: toUtcIso(conn.connectedAt),
      expiresAt: null,
      declinedAt: null,
      lockedUntil: null,
      askAgainFrom: null,
    };
  }

  if (request && request.status === "declined") {
    return {
      state: "declined",
      email: request.email,
      requestId: request.id,
      connectedAt: null,
      expiresAt: null,
      declinedAt: toUtcIso(request.declinedAt),
      lockedUntil: toUtcIso(request.lockedUntil),
      askAgainFrom: null,
    };
  }

  if (request && request.status === "expired") {
    return {
      state: "expired",
      email: request.email,
      requestId: request.id,
      connectedAt: null,
      expiresAt: null,
      declinedAt: null,
      lockedUntil: null,
      askAgainFrom: null,
    };
  }

  // A failed request, a revoked connection, or an active row whose key columns
  // were wiped. There is nothing on file the landlord can act on, so this reads
  // the same as never having connected and the address is not carried over.
  return {
    state: "not_connected",
    email: null,
    requestId: null,
    connectedAt: null,
    expiresAt: null,
    declinedAt: null,
    lockedUntil: null,
    askAgainFrom: null,
  };
}

export async function loadConnection(ownerId: string): Promise<HolosignConnectionRow | null> {
  const rows = await getDb()
    .select()
    .from(holosignConnections)
    .where(eq(holosignConnections.ownerId, ownerId))
    .limit(1);
  return rows[0] ?? null;
}

/** The landlord's most recent account request, whatever became of it. */
export async function loadLatestRequest(ownerId: string): Promise<HolosignRequestRow | null> {
  const rows = await getDb()
    .select()
    .from(holosignAccountRequests)
    .where(eq(holosignAccountRequests.ownerId, ownerId))
    .orderBy(desc(holosignAccountRequests.createdAt))
    .limit(1);
  return rows[0] ?? null;
}

export async function getConnectionStatus(ownerId: string): Promise<HolosignConnectionStatus> {
  const [conn, request] = await Promise.all([loadConnection(ownerId), loadLatestRequest(ownerId)]);
  return toConnectionStatus(conn, request);
}

export interface HolosignCredentials {
  apiKey: string;
}

/**
 * The key of an active connection, or null when there is nothing usable.
 *
 * Two separate guards, because a row can be `active` with its key columns
 * wiped: the status first, then all three columns. The parameter is an owner id
 * and never a document or lease id, so one landlord's key cannot be selected by
 * naming another landlord's document.
 */
export async function loadActiveCredentials(ownerId: string): Promise<HolosignCredentials | null> {
  const row = await loadConnection(ownerId);
  if (!row || row.status !== "active") return null;
  if (!row.apiKeyEncrypted || !row.apiKeyIv || !row.apiKeyAuthTag) return null;
  return { apiKey: decrypt(row.apiKeyEncrypted, row.apiKeyIv, row.apiKeyAuthTag) };
}

/**
 * The per-landlord path segment of the webhook receiver URL.
 *
 * An identifier for the URL and nothing else: it is not an idempotency key and
 * carries no claim of authenticity. A delivery is trusted on its signature, not
 * on having arrived at the right path. What the token buys is that one
 * landlord's deliveries cannot be replayed at another landlord's endpoint.
 */
function newWebhookToken(): string {
  return randomBytes(32).toString("hex");
}

/**
 * Store the landlord's connection after a key was collected or pasted.
 *
 * One row per owner, so an existing row is updated rather than replaced. The
 * webhook token is deliberately not in the update values: the receiver URL has
 * already been handed to Holosign and reissuing it would silently orphan it.
 */
export async function saveConnection(p: {
  ownerId: string;
  email: string;
  apiKey: string;
  source: "account_request" | "pasted";
  accountRequestId: string | null;
}): Promise<void> {
  const enc = encrypt(p.apiKey);
  const db = getDb();
  const existing = await loadConnection(p.ownerId);
  const now = new Date();
  const values = {
    email: p.email,
    status: "active" as const,
    source: p.source,
    accountRequestId: p.accountRequestId,
    apiKeyEncrypted: enc.encrypted,
    apiKeyIv: enc.iv,
    apiKeyAuthTag: enc.tag,
    connectedAt: now,
    lastError: null,
    updatedAt: now,
  };
  if (existing) {
    await db.update(holosignConnections).set(values).where(eq(holosignConnections.id, existing.id));
  } else {
    await db.insert(holosignConnections).values({
      id: randomUUID(),
      ownerId: p.ownerId,
      webhookToken: newWebhookToken(),
      ...values,
    });
  }
  console.log(`[Holosign] Owner ${p.ownerId} connected, state active, source ${p.source}`);
}

/**
 * The key no longer works and the landlord has to connect again.
 *
 * The row stays, with its address, because the reconnect has to be asked at the
 * address the connection was made with and nowhere else. The stored key is left
 * where it is: `loadActiveCredentials` refuses a row that is not `active`, so a
 * dead key cannot be handed to a client whatever its columns still hold.
 */
export async function markReconnectRequired(ownerId: string, reason: string): Promise<void> {
  await getDb()
    .update(holosignConnections)
    .set({
      status: "reconnect_required",
      lastError: reason.slice(0, 1000),
      updatedAt: new Date(),
    })
    .where(eq(holosignConnections.ownerId, ownerId));
  console.log(`[Holosign] Owner ${ownerId} now in state reconnect_required`);
}

/**
 * The landlord disconnected. Everything Rentular holds for them is deleted.
 *
 * Holosign has no revoke endpoint, so deleting what is stored here is the only
 * control Rentular has over a key it collected. The row itself stays, revoked,
 * so a late webhook for this landlord is still recognised and then ignored.
 */
export async function disconnectConnection(ownerId: string): Promise<void> {
  await getDb()
    .update(holosignConnections)
    .set({
      status: "revoked",
      apiKeyEncrypted: null,
      apiKeyIv: null,
      apiKeyAuthTag: null,
      webhookSecretEncrypted: null,
      webhookSecretIv: null,
      webhookSecretAuthTag: null,
      lastError: null,
      updatedAt: new Date(),
    })
    .where(eq(holosignConnections.ownerId, ownerId));
  console.log(`[Holosign] Owner ${ownerId} disconnected, state revoked, stored credentials deleted`);
}

export async function recordConnectionError(ownerId: string, message: string): Promise<void> {
  await getDb()
    .update(holosignConnections)
    .set({ lastError: message.slice(0, 1000), updatedAt: new Date() })
    .where(eq(holosignConnections.ownerId, ownerId));
}

/**
 * Where a reconnect request has to be addressed.
 *
 * The address on the connection row, not the landlord's account email. Holosign
 * ties an account to the address it was approved at, and a landlord who
 * connected with a different address would otherwise get the reconnect request
 * where they never look. The account email is the fallback for a landlord who
 * has no row yet.
 */
export async function reconnectEmail(ownerId: string, accountEmail: string): Promise<string> {
  const row = await loadConnection(ownerId);
  return row ? row.email : accountEmail;
}

export async function saveWebhookSecret(ownerId: string, secret: string): Promise<void> {
  const enc = encrypt(secret);
  await getDb()
    .update(holosignConnections)
    .set({
      webhookSecretEncrypted: enc.encrypted,
      webhookSecretIv: enc.iv,
      webhookSecretAuthTag: enc.tag,
      updatedAt: new Date(),
    })
    .where(eq(holosignConnections.ownerId, ownerId));
  console.log(`[Holosign] Owner ${ownerId} webhook verification material stored`);
}

/**
 * The owner and the verification material behind one webhook token.
 *
 * The only place the stored webhook material is read back. A known token with
 * nothing stored answers with a null secret rather than null, so the receiver
 * can tell "no such endpoint" from "this endpoint is not configured yet" and
 * refuse the delivery either way.
 */
export async function loadWebhookVerifier(
  webhookToken: string,
): Promise<{ ownerId: string; secret: string | null } | null> {
  const rows = await getDb()
    .select()
    .from(holosignConnections)
    .where(eq(holosignConnections.webhookToken, webhookToken))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  if (!row.webhookSecretEncrypted || !row.webhookSecretIv || !row.webhookSecretAuthTag) {
    return { ownerId: row.ownerId, secret: null };
  }
  return {
    ownerId: row.ownerId,
    secret: decrypt(row.webhookSecretEncrypted, row.webhookSecretIv, row.webhookSecretAuthTag),
  };
}

/** The landlord's receiver path segment, and whether it can verify yet. */
export async function webhookEndpointFor(
  ownerId: string,
): Promise<{ token: string; configured: boolean } | null> {
  const row = await loadConnection(ownerId);
  if (!row) return null;
  return { token: row.webhookToken, configured: hasStoredWebhookSecret(row) };
}

export type LandlordClientResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: "NOT_CONNECTED" | "RECONNECT_REQUIRED" };

/**
 * The only way the rest of the code may call Holosign on a landlord's key.
 *
 * Going through one function is how SIG-15 holds everywhere at once: every
 * caller gets the dead-key handling for free and none of them has to remember
 * what a 401 means. A 401 is never a send failure, so it is caught here, flips
 * the connection to reconnect_required and comes back as a code rather than an
 * exception. Everything else is rethrown untouched and leaves the row alone.
 *
 * This 401 is the only thing in non-test code that calls
 * `markReconnectRequired`. Nothing compares keys, checks a key's age or probes
 * the account on a timer, which is what keeps a landlord regenerating their own
 * key at Holosign from being read as a dead connection: the provider documents
 * that a key collected through an account request is a separate platform key
 * that their own regeneration leaves alone, and reacting only to a 401 is
 * correct whether or not that holds.
 *
 * The credential loader takes an owner id and never a document id, so one
 * landlord's key cannot be selected by naming another landlord's document.
 */
export async function withLandlordClient<T>(
  ownerId: string,
  fn: (client: HolosignClient) => Promise<T>,
  deps: { makeClient?: (apiKey: string) => HolosignClient } = {},
): Promise<LandlordClientResult<T>> {
  const credentials = await loadActiveCredentials(ownerId);
  if (!credentials) return { ok: false, code: "NOT_CONNECTED" };

  const makeClient = deps.makeClient ?? ((apiKey: string) => new HolosignClient(apiKey));
  const client = makeClient(credentials.apiKey);

  try {
    return { ok: true, value: await fn(client) };
  } catch (err) {
    if (!isReconnectError(err)) throw err;
    await markReconnectRequired(ownerId, safeErrorMessage(err));
    return { ok: false, code: "RECONNECT_REQUIRED" };
  }
}
