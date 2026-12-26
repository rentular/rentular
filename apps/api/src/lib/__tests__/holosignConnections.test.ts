/**
 * The per-landlord Holosign credential store.
 *
 * Encryption is the real `lib/encryption.ts` here, not a stub, because two of
 * the claims under test are about the stored bytes themselves: that what lands
 * in the three key columns is base64 that differs from the plaintext, and that
 * no status object ever carries either the plaintext key or any of the six
 * stored column values. A fake `encrypt` returning `ENC(...)` would make both
 * assertions vacuous.
 *
 * The database is a small in-memory fake that honours the WHERE clause, so a
 * lookup by webhook token is genuinely a lookup by webhook token and not just
 * "the first row in the store".
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("drizzle-orm", () => ({
  eq: (col: string, value: unknown) => ({ kind: "eq", col, value }),
  desc: (col: string) => ({ kind: "desc", col }),
}));

vi.mock("@rentular/db", () => {
  // The fake column values are the row property names, so the fake WHERE can
  // filter on them directly.
  const holosignConnections = {
    __store: "connections",
    id: "id",
    ownerId: "ownerId",
    webhookToken: "webhookToken",
  };
  const holosignAccountRequests = {
    __store: "requests",
    id: "id",
    ownerId: "ownerId",
    createdAt: "createdAt",
  };

  const storeOf = (t: { __store: string }): Array<Record<string, unknown>> =>
    t.__store === "connections" ? connectionRows : requestRows;

  return {
    holosignConnections,
    holosignAccountRequests,
    getDb: () => ({
      select: () => ({
        from: (t: { __store: string }) => {
          let rows = (): Array<Record<string, unknown>> => storeOf(t);
          const chain = {
            where: (cond: { col: string; value: unknown }) => {
              const previous = rows;
              rows = () => previous().filter((r) => r[cond.col] === cond.value);
              return chain;
            },
            orderBy: () => chain,
            limit: async (n: number) => rows().slice(0, n),
          };
          return chain;
        },
      }),
      update: (t: { __store: string }) => ({
        set: (values: Record<string, unknown>) => ({
          where: async (cond: unknown) => {
            writes.push({ op: "update", store: t.__store, values, where: cond });
          },
        }),
      }),
      insert: (t: { __store: string }) => ({
        values: async (values: Record<string, unknown>) => {
          writes.push({ op: "insert", store: t.__store, values, where: null });
        },
      }),
    }),
  };
});

import { encrypt } from "../encryption";
import { HolosignApiError, type HolosignClient } from "../holosign";
import {
  toConnectionStatus,
  getConnectionStatus,
  loadActiveCredentials,
  loadConnection,
  loadLatestRequest,
  saveConnection,
  markReconnectRequired,
  disconnectConnection,
  recordConnectionError,
  reconnectEmail,
  saveWebhookSecret,
  loadWebhookVerifier,
  webhookEndpointFor,
  withLandlordClient,
  type HolosignConnectionRow,
  type HolosignRequestRow,
} from "../holosignConnections";

interface Write {
  op: "insert" | "update";
  store: string;
  values: Record<string, unknown>;
  where: unknown;
}

let connectionRows: Array<Record<string, unknown>> = [];
let requestRows: Array<Record<string, unknown>> = [];
const writes: Write[] = [];

// A deterministic secret, the same shape lib/__tests__/encryption.test.ts uses.
// Set in the module body rather than in beforeAll, because the row fixtures
// below are real ciphertext and are built while this module evaluates.
process.env.AUTH_SECRET = "test-secret-for-holosign-connections";

const PLAINTEXT_KEY = "hsk_live_SECRET";
const PLAINTEXT_WEBHOOK_SECRET = "whsec_SECRET";
const keyColumns = encrypt(PLAINTEXT_KEY);
const webhookColumns = encrypt(PLAINTEXT_WEBHOOK_SECRET);

beforeEach(() => {
  connectionRows = [];
  requestRows = [];
  writes.length = 0;
});

function conn(over: Partial<HolosignConnectionRow> = {}): HolosignConnectionRow {
  return {
    id: "conn-1",
    ownerId: "landlord-a",
    email: "stored@example.com",
    status: "active",
    source: "account_request",
    accountRequestId: "req-1",
    apiKeyEncrypted: keyColumns.encrypted,
    apiKeyIv: keyColumns.iv,
    apiKeyAuthTag: keyColumns.tag,
    webhookToken: "a".repeat(64),
    webhookSecretEncrypted: webhookColumns.encrypted,
    webhookSecretIv: webhookColumns.iv,
    webhookSecretAuthTag: webhookColumns.tag,
    connectedAt: new Date("2026-12-01T10:00:00Z"),
    lastError: null,
    updatedAt: new Date("2026-12-01T10:00:00Z"),
    ...over,
  };
}

function request(over: Partial<HolosignRequestRow> = {}): HolosignRequestRow {
  return {
    id: "req-1",
    ownerId: "landlord-a",
    providerRequestId: "prov-1",
    email: "asked@example.com",
    status: "pending",
    keyCollected: false,
    expiresAt: new Date("2026-12-20T10:00:00Z"),
    declinedAt: null,
    lockedUntil: null,
    lastAskedOn: "2026-12-13",
    lastPolledAt: null,
    lastError: null,
    createdAt: new Date("2026-12-13T10:00:00Z"),
    updatedAt: new Date("2026-12-13T10:00:00Z"),
    ...over,
  };
}

const wipedKey = {
  apiKeyEncrypted: null,
  apiKeyIv: null,
  apiKeyAuthTag: null,
} satisfies Partial<HolosignConnectionRow>;

/** One row pair per reachable state, so a claim can be asserted across all of them. */
const scenarios: Array<{ state: string; conn: HolosignConnectionRow | null; request: HolosignRequestRow | null }> = [
  { state: "not_connected", conn: null, request: null },
  { state: "connected", conn: conn(), request: request({ status: "collected", keyCollected: true }) },
  { state: "pending", conn: null, request: request({ status: "pending" }) },
  { state: "approved", conn: null, request: request({ status: "approved" }) },
  {
    state: "declined",
    conn: null,
    request: request({
      status: "declined",
      declinedAt: new Date("2026-12-14T09:00:00Z"),
      lockedUntil: new Date("2027-01-13T09:00:00Z"),
    }),
  },
  { state: "expired", conn: null, request: request({ status: "expired" }) },
  { state: "reconnect_required", conn: conn({ status: "reconnect_required" }), request: null },
];

describe("toConnectionStatus", () => {
  it("is not_connected with every other field null when nothing is on file", () => {
    expect(toConnectionStatus(null, null)).toEqual({
      state: "not_connected",
      email: null,
      requestId: null,
      connectedAt: null,
      expiresAt: null,
      declinedAt: null,
      lockedUntil: null,
      askAgainFrom: null,
    });
  });

  it("is connected for an active connection with all three key columns present", () => {
    const status = toConnectionStatus(conn(), null);
    expect(status.state).toBe("connected");
    expect(status.email).toBe("stored@example.com");
    expect(status.connectedAt).toBe("2026-12-01T10:00:00.000Z");
  });

  it("is not_connected for an active row whose key was wiped", () => {
    expect(toConnectionStatus(conn({ ...wipedKey }), null).state).toBe("not_connected");
  });

  it("is reconnect_required for a reconnect_required connection with no open request", () => {
    const status = toConnectionStatus(conn({ status: "reconnect_required" }), null);
    expect(status.state).toBe("reconnect_required");
    expect(status.email).toBe("stored@example.com");
  });

  it("is pending when a reconnect_required connection has a newer pending request", () => {
    const status = toConnectionStatus(conn({ status: "reconnect_required" }), request({ status: "pending" }));
    expect(status.state).toBe("pending");
  });

  it("is approved when a reconnect_required connection has a newer approved request", () => {
    const status = toConnectionStatus(conn({ status: "reconnect_required" }), request({ status: "approved" }));
    expect(status.state).toBe("approved");
  });

  it("is declined with declinedAt and lockedUntil when the latest request was declined", () => {
    const status = toConnectionStatus(
      null,
      request({
        status: "declined",
        declinedAt: new Date("2026-12-14T09:00:00Z"),
        lockedUntil: new Date("2027-01-13T09:00:00Z"),
      }),
    );
    expect(status.state).toBe("declined");
    expect(status.declinedAt).toBe("2026-12-14T09:00:00.000Z");
    expect(status.lockedUntil).toBe("2027-01-13T09:00:00.000Z");
  });

  it("is expired when the latest request expired", () => {
    expect(toConnectionStatus(null, request({ status: "expired" })).state).toBe("expired");
  });

  it("is not_connected when the latest request failed", () => {
    expect(toConnectionStatus(null, request({ status: "failed" })).state).toBe("not_connected");
  });

  it("exposes expiresAt in pending and in no other state", () => {
    for (const s of scenarios) {
      const status = toConnectionStatus(s.conn, s.request);
      expect(status.state).toBe(s.state);
      if (s.state === "pending") {
        expect(status.expiresAt).toBe("2026-12-20T10:00:00.000Z");
      } else {
        expect(status.expiresAt).toBeNull();
      }
    }
  });

  it("sets askAgainFrom in pending to the calendar day after lastAskedOn", () => {
    expect(toConnectionStatus(null, request({ lastAskedOn: "2026-12-13" })).askAgainFrom).toBe("2026-12-14");
    // Across a month end, and across a day the schedule timezone shifts on.
    expect(toConnectionStatus(null, request({ lastAskedOn: "2026-12-31" })).askAgainFrom).toBe("2027-01-01");
    expect(toConnectionStatus(null, request({ lastAskedOn: "2027-03-28" })).askAgainFrom).toBe("2027-03-29");
    expect(toConnectionStatus(null, request({ lastAskedOn: null })).askAgainFrom).toBeNull();
  });

  it("never serialises the key or any encrypted column value, in any state", () => {
    const forbidden = [
      PLAINTEXT_KEY,
      keyColumns.encrypted,
      keyColumns.iv,
      keyColumns.tag,
      webhookColumns.encrypted,
      webhookColumns.iv,
      webhookColumns.tag,
    ];
    for (const s of scenarios) {
      // Every scenario gets the real connection row, so the secret is always
      // available to leak from, whatever state the pair projects to.
      const json = JSON.stringify(toConnectionStatus(s.conn ?? conn({ status: "revoked" }), s.request));
      for (const needle of forbidden) {
        expect(json).not.toContain(needle);
      }
    }
  });
});

describe("loadConnection and loadLatestRequest", () => {
  it("read only the rows of the owner asked for", async () => {
    connectionRows = [conn({ id: "conn-b", ownerId: "landlord-b" }), conn()];
    requestRows = [request({ id: "req-b", ownerId: "landlord-b" }), request()];
    expect((await loadConnection("landlord-a"))?.id).toBe("conn-1");
    expect((await loadLatestRequest("landlord-a"))?.id).toBe("req-1");
    expect(await loadConnection("landlord-c")).toBeNull();
    expect(await loadLatestRequest("landlord-c")).toBeNull();
  });

  it("projects the owner's rows through getConnectionStatus", async () => {
    connectionRows = [conn()];
    expect((await getConnectionStatus("landlord-a")).state).toBe("connected");
    expect((await getConnectionStatus("landlord-b")).state).toBe("not_connected");
  });
});

describe("loadActiveCredentials", () => {
  it("decrypts the key of an active connection", async () => {
    connectionRows = [conn()];
    expect(await loadActiveCredentials("landlord-a")).toEqual({ apiKey: PLAINTEXT_KEY });
  });

  it("returns null when the connection is not active", async () => {
    connectionRows = [conn({ status: "reconnect_required" })];
    expect(await loadActiveCredentials("landlord-a")).toBeNull();
  });

  it("returns null for an active row with a wiped key", async () => {
    connectionRows = [conn({ ...wipedKey })];
    expect(await loadActiveCredentials("landlord-a")).toBeNull();
  });

  it("returns null for an owner with no row at all", async () => {
    expect(await loadActiveCredentials("landlord-z")).toBeNull();
  });
});

describe("saveConnection", () => {
  const input = {
    ownerId: "landlord-a",
    email: "stored@example.com",
    apiKey: PLAINTEXT_KEY,
    source: "account_request" as const,
    accountRequestId: "req-1",
  };

  it("stores three base64 columns that differ from the plaintext", async () => {
    await saveConnection(input);
    expect(writes).toHaveLength(1);
    const v = writes[0].values;
    for (const column of ["apiKeyEncrypted", "apiKeyIv", "apiKeyAuthTag"]) {
      const stored = v[column];
      expect(typeof stored).toBe("string");
      expect(stored as string).not.toBe("");
      expect(stored as string).not.toContain(PLAINTEXT_KEY);
      expect(stored as string).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
    }
    expect(v.status).toBe("active");
    expect(v.lastError).toBeNull();
  });

  it("generates a 64 hex character webhook token on the first insert", async () => {
    await saveConnection(input);
    expect(writes[0].op).toBe("insert");
    expect(writes[0].values.webhookToken).toMatch(/^[0-9a-f]{64}$/);
  });

  it("keeps the existing webhook token when the owner already has a row", async () => {
    connectionRows = [conn({ status: "revoked", ...wipedKey })];
    await saveConnection(input);
    expect(writes).toHaveLength(1);
    expect(writes[0].op).toBe("update");
    expect(writes[0].values).not.toHaveProperty("webhookToken");
    expect(writes[0].values.status).toBe("active");
  });
});

describe("disconnectConnection", () => {
  it("nulls the key columns and the webhook columns and revokes the row", async () => {
    connectionRows = [conn()];
    await disconnectConnection("landlord-a");
    expect(writes).toHaveLength(1);
    expect(writes[0].values).toMatchObject({
      status: "revoked",
      apiKeyEncrypted: null,
      apiKeyIv: null,
      apiKeyAuthTag: null,
      webhookSecretEncrypted: null,
      webhookSecretIv: null,
      webhookSecretAuthTag: null,
    });
  });
});

describe("markReconnectRequired", () => {
  it("sets the status and keeps the row and its email", async () => {
    connectionRows = [conn()];
    await markReconnectRequired("landlord-a", "Holosign 401 UNAUTHORIZED");
    expect(writes).toHaveLength(1);
    expect(writes[0].op).toBe("update");
    expect(writes[0].values.status).toBe("reconnect_required");
    expect(writes[0].values).not.toHaveProperty("email");
    expect(connectionRows).toHaveLength(1);
  });
});

describe("recordConnectionError", () => {
  it("truncates the message to 1000 characters", async () => {
    await recordConnectionError("landlord-a", "x".repeat(2000));
    expect((writes[0].values.lastError as string).length).toBe(1000);
  });
});

describe("reconnectEmail", () => {
  it("returns the stored connection email even when it differs from the account email", async () => {
    connectionRows = [conn({ email: "signing@example.com" })];
    expect(await reconnectEmail("landlord-a", "account@example.com")).toBe("signing@example.com");
  });

  it("falls back to the account email when there is no row", async () => {
    expect(await reconnectEmail("landlord-a", "account@example.com")).toBe("account@example.com");
  });
});

describe("the webhook endpoint", () => {
  it("stores the verification material encrypted", async () => {
    connectionRows = [conn()];
    await saveWebhookSecret("landlord-a", "whsec_NEW");
    const v = writes[0].values;
    expect(v.webhookSecretEncrypted as string).not.toContain("whsec_NEW");
    expect(v.webhookSecretIv as string).not.toBe("");
    expect(v.webhookSecretAuthTag as string).not.toBe("");
  });

  it("returns null for an unknown webhook token", async () => {
    connectionRows = [conn()];
    expect(await loadWebhookVerifier("b".repeat(64))).toBeNull();
  });

  it("returns a null secret for a known token with nothing stored", async () => {
    connectionRows = [
      conn({ webhookSecretEncrypted: null, webhookSecretIv: null, webhookSecretAuthTag: null }),
    ];
    expect(await loadWebhookVerifier("a".repeat(64))).toEqual({ ownerId: "landlord-a", secret: null });
  });

  it("decrypts the stored secret for a known token", async () => {
    connectionRows = [conn()];
    expect(await loadWebhookVerifier("a".repeat(64))).toEqual({
      ownerId: "landlord-a",
      secret: PLAINTEXT_WEBHOOK_SECRET,
    });
  });

  it("reports the token and whether verification material is configured", async () => {
    connectionRows = [conn()];
    expect(await webhookEndpointFor("landlord-a")).toEqual({ token: "a".repeat(64), configured: true });
    connectionRows = [conn({ webhookSecretEncrypted: null })];
    expect(await webhookEndpointFor("landlord-a")).toEqual({ token: "a".repeat(64), configured: false });
    expect(await webhookEndpointFor("landlord-z")).toBeNull();
  });
});

/** The five document calls a 401 can come back from. */
const DOCUMENT_CALLS = [
  "createDocument",
  "sendDocument",
  "getDocument",
  "voidDocument",
  "downloadDocument",
] as const;

/** A client that answers every document call with `outcome`. */
function fakeClient(outcome: () => Promise<unknown>): HolosignClient {
  const stub: Record<string, () => Promise<unknown>> = {};
  for (const call of DOCUMENT_CALLS) stub[call] = outcome;
  return stub as unknown as HolosignClient;
}

const reconnectWrites = () =>
  writes.filter((w) => w.values.status === "reconnect_required");

describe("withLandlordClient", () => {
  it("does not invoke the callback when there are no active credentials", async () => {
    const fn = vi.fn();
    const result = await withLandlordClient("landlord-a", fn);
    expect(result).toEqual({ ok: false, code: "NOT_CONNECTED" });
    expect(fn).not.toHaveBeenCalled();
    expect(writes).toHaveLength(0);
  });

  it("flips the connection once on a 401 and reports RECONNECT_REQUIRED", async () => {
    connectionRows = [conn()];
    const result = await withLandlordClient(
      "landlord-a",
      async (client) => client.getDocument("doc-1"),
      { makeClient: () => fakeClient(() => Promise.reject(new HolosignApiError(401, "UNAUTHORIZED"))) },
    );
    expect(result).toEqual({ ok: false, code: "RECONNECT_REQUIRED" });
    expect(reconnectWrites()).toHaveLength(1);
  });

  it.each(DOCUMENT_CALLS)("treats a 401 from %s identically", async (call) => {
    connectionRows = [conn()];
    const result = await withLandlordClient(
      "landlord-a",
      async (client) => (client as unknown as Record<string, () => Promise<unknown>>)[call](),
      { makeClient: () => fakeClient(() => Promise.reject(new HolosignApiError(401, "UNAUTHORIZED"))) },
    );
    expect(result).toEqual({ ok: false, code: "RECONNECT_REQUIRED" });
    expect(reconnectWrites()).toHaveLength(1);
  });

  it.each([402, 409, 429, 500])("rethrows a %i unchanged and leaves the row alone", async (status) => {
    connectionRows = [conn()];
    const thrown = new HolosignApiError(status, "QUOTA_EXCEEDED");
    await expect(
      withLandlordClient("landlord-a", async (client) => client.getDocument("doc-1"), {
        makeClient: () => fakeClient(() => Promise.reject(thrown)),
      }),
    ).rejects.toBe(thrown);
    expect(writes).toHaveLength(0);
  });

  it("returns the callback's value and writes nothing on success", async () => {
    connectionRows = [conn()];
    const result = await withLandlordClient(
      "landlord-a",
      async () => ({ id: "doc-1" }),
      { makeClient: () => fakeClient(() => Promise.resolve(null)) },
    );
    expect(result).toEqual({ ok: true, value: { id: "doc-1" } });
    expect(writes).toHaveLength(0);
  });

  it("builds the client with the decrypted key of the owner id it was given", async () => {
    const otherKey = encrypt("hsk_live_OTHER");
    connectionRows = [
      conn(),
      conn({
        id: "conn-b",
        ownerId: "landlord-b",
        apiKeyEncrypted: otherKey.encrypted,
        apiKeyIv: otherKey.iv,
        apiKeyAuthTag: otherKey.tag,
      }),
    ];
    const keys: string[] = [];
    const makeClient = (apiKey: string) => {
      keys.push(apiKey);
      return fakeClient(() => Promise.resolve(null));
    };
    await withLandlordClient("landlord-a", async () => null, { makeClient });
    await withLandlordClient("landlord-b", async () => null, { makeClient });
    expect(keys).toEqual([PLAINTEXT_KEY, "hsk_live_OTHER"]);
  });

  it("takes an owner id and a callback, and no document or lease id", () => {
    // Arity, not a type assertion: a document id parameter would be the way one
    // landlord's key gets selected by naming another landlord's document.
    expect(withLandlordClient.length).toBe(2);
  });
});
