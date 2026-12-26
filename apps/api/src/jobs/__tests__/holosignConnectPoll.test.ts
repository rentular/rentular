/**
 * The Holosign account-request connect flow: start, poll, advance, collect, paste.
 *
 * Tested against `services/holosignConnect.ts` and not against the worker
 * module in `src/jobs/`, because importing that module constructs a BullMQ
 * Queue and Worker and would need a Redis to do it.
 *
 * The database is an in-memory fake that honours the WHERE clause and really
 * mutates its rows, so a row written by one call is read back by the next one,
 * and a fresh module instance over the same rows is a restart. Encryption is
 * the real `lib/encryption.ts`, so a stored key is real ciphertext and the
 * "no key in any log line" assertions are not vacuous.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("drizzle-orm", () => ({
  eq: (col: string, value: unknown) => ({ kind: "eq", col, value }),
  inArray: (col: string, values: unknown[]) => ({ kind: "inArray", col, values }),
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
    providerRequestId: "providerRequestId",
    status: "status",
    lastAskedOn: "lastAskedOn",
    createdAt: "createdAt",
  };

  type Row = Record<string, unknown>;
  type Cond = { kind: string; col: string; value?: unknown; values?: unknown[] };

  const storeOf = (t: { __store: string }): Row[] =>
    t.__store === "connections" ? connectionRows : requestRows;

  const matches = (row: Row, cond: Cond | undefined): boolean => {
    if (!cond) return true;
    if (cond.kind === "eq") return row[cond.col] === cond.value;
    if (cond.kind === "inArray") return (cond.values || []).includes(row[cond.col]);
    return true;
  };

  const sortKey = (value: unknown): number =>
    value instanceof Date ? value.getTime() : Number(value ?? 0);

  return {
    holosignConnections,
    holosignAccountRequests,
    getDb: () => ({
      select: () => ({
        from: (t: { __store: string }) => {
          let rows = (): Row[] => storeOf(t);
          const chain = {
            where: (cond: Cond) => {
              const previous = rows;
              rows = () => previous().filter((r) => matches(r, cond));
              return chain;
            },
            orderBy: (spec: Cond) => {
              const previous = rows;
              rows = () =>
                [...previous()].sort((a, b) =>
                  spec.kind === "desc"
                    ? sortKey(b[spec.col]) - sortKey(a[spec.col])
                    : sortKey(a[spec.col]) - sortKey(b[spec.col]),
                );
              return chain;
            },
            limit: async (n: number) => rows().slice(0, n),
          };
          return chain;
        },
      }),
      update: (t: { __store: string }) => ({
        set: (values: Row) => ({
          where: async (cond: Cond) => {
            for (const row of storeOf(t)) {
              if (matches(row, cond)) Object.assign(row, values);
            }
          },
        }),
      }),
      insert: (t: { __store: string }) => ({
        values: async (values: Row) => {
          storeOf(t).push({ ...values });
        },
      }),
    }),
  };
});

import { HolosignApiError, type HolosignAccountRequest, type HolosignClient } from "../../lib/holosign";
import { getConnectionStatus } from "../../lib/holosignConnections";

// A deterministic secret for the real encryption module, the shape
// lib/__tests__/encryption.test.ts uses.
process.env.AUTH_SECRET = "test-secret-for-holosign-connect";

let connectionRows: Array<Record<string, unknown>> = [];
let requestRows: Array<Record<string, unknown>> = [];

const OWNER = "owner-1";
const ACCOUNT_EMAIL = "account@example.com";
const COLLECTED_KEY = "hsk_live_COLLECTEDSECRET";
const NOW = new Date("2026-12-26T12:00:00Z");
/** Brussels is UTC+1 in December, so 12:00Z is the 26th locally too. */
const TODAY = "2026-12-26";

function seedRequest(over: Record<string, unknown> = {}): Record<string, unknown> {
  const n = requestRows.length + 1;
  const row = {
    id: `req-${n}`,
    ownerId: OWNER,
    providerRequestId: `prov-${n}`,
    email: "landlord@example.com",
    status: "pending",
    keyCollected: false,
    expiresAt: null,
    declinedAt: null,
    lockedUntil: null,
    lastAskedOn: null,
    lastPolledAt: null,
    lastError: null,
    createdAt: new Date(NOW.getTime() - 60_000 * n),
    updatedAt: new Date(NOW.getTime() - 60_000 * n),
    ...over,
  };
  requestRows.push(row);
  return row;
}

function seedConnection(over: Record<string, unknown> = {}): Record<string, unknown> {
  const row = {
    id: "conn-1",
    ownerId: OWNER,
    email: "connected@example.com",
    status: "active",
    source: "account_request",
    accountRequestId: null,
    apiKeyEncrypted: null,
    apiKeyIv: null,
    apiKeyAuthTag: null,
    webhookToken: "token-1",
    webhookSecretEncrypted: null,
    webhookSecretIv: null,
    webhookSecretAuthTag: null,
    connectedAt: new Date(NOW.getTime() - 86_400_000),
    lastError: null,
    updatedAt: new Date(NOW.getTime() - 86_400_000),
    ...over,
  };
  connectionRows.push(row);
  return row;
}

function providerRequest(over: Partial<HolosignAccountRequest> = {}): HolosignAccountRequest {
  return {
    id: "prov-new",
    email: "landlord@example.com",
    status: "pending",
    expires_at: "2027-01-02T12:00:00.000Z",
    key_collected: false,
    ...over,
  };
}

interface FakeClient {
  createAccountRequest: ReturnType<typeof vi.fn>;
  getAccountRequest: ReturnType<typeof vi.fn>;
  collectAccountRequestKey: ReturnType<typeof vi.fn>;
  verifyKey: ReturnType<typeof vi.fn>;
}

function fakeClient(over: Partial<Record<keyof FakeClient, unknown>> = {}): FakeClient {
  return {
    createAccountRequest: vi.fn(async () => providerRequest()),
    getAccountRequest: vi.fn(async () => providerRequest()),
    collectAccountRequestKey: vi.fn(async () => ({ apiKey: COLLECTED_KEY })),
    verifyKey: vi.fn(async () => undefined),
    ...over,
  } as FakeClient;
}

function depsWith(client: FakeClient, keyClient?: FakeClient) {
  return {
    makePlatformClient: () => client as unknown as HolosignClient,
    makeKeyClient: () => (keyClient ?? client) as unknown as HolosignClient,
    now: () => NOW,
  };
}

let logSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;

/** Everything that reached the console in this test, as one string. */
function loggedText(): string {
  const calls = [...logSpy.mock.calls, ...errorSpy.mock.calls] as unknown[][];
  return calls.map((args) => args.map((a) => String(a)).join(" ")).join("\n");
}

beforeEach(() => {
  connectionRows = [];
  requestRows = [];
  process.env.HOLOSIGN_PLATFORM_API_KEY = "hsk_live_PLATFORMSECRET";
  process.env.WEB_URL = "https://app.rentular.com";
  delete process.env.HOLOSIGN_PLATFORM_NAME;
  logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  logSpy.mockRestore();
  errorSpy.mockRestore();
});

const {
  startConnect,
  pollOpenRequests,
  advanceRequest,
  collectKey,
  pasteKey,
  DECLINE_LOCK_DAYS,
  POLL_MIN_INTERVAL_MS,
  PLATFORM_DAILY_REQUEST_SOFT_CAP,
  OWNER_DISTINCT_EMAILS_PER_30_DAYS,
} = await import("../../services/holosignConnect");

describe("startConnect: which address is asked", () => {
  it("asks the account email when nothing is on file and stores a pending row asked today", async () => {
    const client = fakeClient();
    const result = await startConnect(
      { ownerId: OWNER, accountEmail: ACCOUNT_EMAIL },
      depsWith(client),
    );

    expect(result).toEqual({ ok: true, status: expect.objectContaining({ state: "pending" }) });
    expect(client.createAccountRequest).toHaveBeenCalledTimes(1);
    expect(client.createAccountRequest.mock.calls[0][0]).toMatchObject({
      name: "Rentular",
      email: ACCOUNT_EMAIL,
    });
    expect(requestRows).toHaveLength(1);
    expect(requestRows[0]).toMatchObject({
      ownerId: OWNER,
      providerRequestId: "prov-new",
      status: "pending",
      lastAskedOn: TODAY,
      keyCollected: false,
    });
    expect(await getConnectionStatus(OWNER)).toMatchObject({ state: "pending" });
  });

  it("asks the account email again after an expired request", async () => {
    seedRequest({ status: "expired", email: ACCOUNT_EMAIL, lastAskedOn: "2026-12-01" });
    const client = fakeClient();

    const result = await startConnect(
      { ownerId: OWNER, accountEmail: ACCOUNT_EMAIL },
      depsWith(client),
    );

    expect(result).toMatchObject({ ok: true });
    expect(client.createAccountRequest.mock.calls[0][0]).toMatchObject({ email: ACCOUNT_EMAIL });
    expect(requestRows).toHaveLength(2);
  });

  it("asks the address on the connection row in reconnect_required, not the account email", async () => {
    seedConnection({ status: "reconnect_required", email: "stored@example.com" });
    const client = fakeClient({
      createAccountRequest: vi.fn(async () => providerRequest({ email: "stored@example.com" })),
    });

    await startConnect({ ownerId: OWNER, accountEmail: ACCOUNT_EMAIL }, depsWith(client));

    expect(client.createAccountRequest.mock.calls[0][0]).toMatchObject({
      email: "stored@example.com",
    });
  });

  it("sends return_url only when WEB_URL is an https url", async () => {
    const client = fakeClient();
    await startConnect({ ownerId: OWNER, accountEmail: ACCOUNT_EMAIL }, depsWith(client));
    expect(client.createAccountRequest.mock.calls[0][0]).toMatchObject({
      returnUrl: "https://app.rentular.com/settings?tab=signing",
    });

    requestRows = [];
    process.env.WEB_URL = "http://localhost:3000";
    const plain = fakeClient();
    await startConnect({ ownerId: OWNER, accountEmail: ACCOUNT_EMAIL }, depsWith(plain));
    expect(plain.createAccountRequest.mock.calls[0][0].returnUrl).toBeUndefined();
  });
});

describe("startConnect: the thirty day decline lock", () => {
  it("refuses the locked address with EMAIL_LOCKED and makes no provider call", async () => {
    seedRequest({
      status: "declined",
      email: "declined@example.com",
      declinedAt: new Date(NOW.getTime() - 86_400_000),
      lockedUntil: new Date(NOW.getTime() + 86_400_000),
    });
    const client = fakeClient();

    const result = await startConnect(
      { ownerId: OWNER, accountEmail: ACCOUNT_EMAIL, requestedEmail: "declined@example.com" },
      depsWith(client),
    );

    expect(result).toEqual({ ok: false, code: "EMAIL_LOCKED" });
    expect(client.createAccountRequest).not.toHaveBeenCalled();
  });

  it("compares the locked address case-insensitively and trimmed", async () => {
    seedRequest({
      status: "declined",
      email: "declined@example.com",
      declinedAt: new Date(NOW.getTime() - 86_400_000),
      lockedUntil: new Date(NOW.getTime() + 86_400_000),
    });
    const client = fakeClient();

    const result = await startConnect(
      { ownerId: OWNER, accountEmail: ACCOUNT_EMAIL, requestedEmail: "  Declined@Example.COM  " },
      depsWith(client),
    );

    expect(result).toEqual({ ok: false, code: "EMAIL_LOCKED" });
    expect(client.createAccountRequest).not.toHaveBeenCalled();
  });

  it("refuses a declined state with no address to switch to", async () => {
    seedRequest({
      status: "declined",
      email: ACCOUNT_EMAIL,
      declinedAt: new Date(NOW.getTime() - 86_400_000),
      lockedUntil: new Date(NOW.getTime() + 86_400_000),
    });
    const client = fakeClient();

    const result = await startConnect(
      { ownerId: OWNER, accountEmail: ACCOUNT_EMAIL },
      depsWith(client),
    );

    expect(result).toEqual({ ok: false, code: "EMAIL_LOCKED" });
    expect(client.createAccountRequest).not.toHaveBeenCalled();
  });

  it("refuses a reconnect at a stored address that is inside its own decline lock", async () => {
    // The landlord's panel still reads reconnect_required here, which is the
    // precedence the projection has had since plan 06. The lock is enforced on
    // the address rather than on the state, so the reconnect is refused with
    // the reason rather than quietly costing a provider call that would come
    // back as the same declined request.
    seedConnection({ status: "reconnect_required", email: "stored@example.com" });
    seedRequest({
      status: "declined",
      email: "stored@example.com",
      declinedAt: new Date(NOW.getTime() - 86_400_000),
      lockedUntil: new Date(NOW.getTime() + 29 * 86_400_000),
    });
    const client = fakeClient();

    const result = await startConnect(
      { ownerId: OWNER, accountEmail: ACCOUNT_EMAIL },
      depsWith(client),
    );

    expect(result).toEqual({ ok: false, code: "EMAIL_LOCKED" });
    expect(client.createAccountRequest).not.toHaveBeenCalled();
    expect(await getConnectionStatus(OWNER)).toMatchObject({ state: "reconnect_required" });
  });

  it("asks a different address after a decline", async () => {
    seedRequest({
      status: "declined",
      email: "declined@example.com",
      declinedAt: new Date(NOW.getTime() - 86_400_000),
      lockedUntil: new Date(NOW.getTime() + 86_400_000),
    });
    const client = fakeClient({
      createAccountRequest: vi.fn(async () => providerRequest({ email: "other@example.com" })),
    });

    const result = await startConnect(
      { ownerId: OWNER, accountEmail: ACCOUNT_EMAIL, requestedEmail: "other@example.com" },
      depsWith(client),
    );

    expect(result).toMatchObject({ ok: true });
    expect(client.createAccountRequest.mock.calls[0][0]).toMatchObject({
      email: "other@example.com",
    });
  });

  it("asks a once-locked address again once the lock has run out", async () => {
    seedRequest({
      status: "declined",
      email: "declined@example.com",
      declinedAt: new Date(NOW.getTime() - 40 * 86_400_000),
      lockedUntil: new Date(NOW.getTime() - 10 * 86_400_000),
    });
    const client = fakeClient({
      createAccountRequest: vi.fn(async () => providerRequest({ email: "declined@example.com" })),
    });

    const result = await startConnect(
      { ownerId: OWNER, accountEmail: ACCOUNT_EMAIL, requestedEmail: "declined@example.com" },
      depsWith(client),
    );

    expect(result).toMatchObject({ ok: true });
    expect(client.createAccountRequest).toHaveBeenCalledTimes(1);
  });

  it("stores declinedAt and the thirty day lock when the POST answers declined", async () => {
    const client = fakeClient({
      createAccountRequest: vi.fn(async () => providerRequest({ status: "declined" })),
    });

    await startConnect({ ownerId: OWNER, accountEmail: ACCOUNT_EMAIL }, depsWith(client));

    expect(DECLINE_LOCK_DAYS).toBe(30);
    expect(requestRows[0]).toMatchObject({ status: "declined" });
    expect((requestRows[0].declinedAt as Date).getTime()).toBe(NOW.getTime());
    expect((requestRows[0].lockedUntil as Date).getTime()).toBe(
      NOW.getTime() + DECLINE_LOCK_DAYS * 86_400_000,
    );
  });
});

describe("startConnect: one ask a day, and the caps", () => {
  it("returns ASK_AGAIN_TOMORROW for an open request already asked today", async () => {
    seedRequest({ status: "pending", email: ACCOUNT_EMAIL, lastAskedOn: TODAY });
    const client = fakeClient();

    const result = await startConnect(
      { ownerId: OWNER, accountEmail: ACCOUNT_EMAIL },
      depsWith(client),
    );

    expect(result).toEqual({ ok: false, code: "ASK_AGAIN_TOMORROW" });
    expect(client.createAccountRequest).not.toHaveBeenCalled();
  });

  it("asks again on a later calendar day and updates lastAskedOn", async () => {
    const row = seedRequest({
      status: "pending",
      email: ACCOUNT_EMAIL,
      providerRequestId: "prov-open",
      lastAskedOn: "2026-12-25",
    });
    const client = fakeClient({
      createAccountRequest: vi.fn(async () =>
        providerRequest({ id: "prov-open", email: ACCOUNT_EMAIL }),
      ),
    });

    const result = await startConnect(
      { ownerId: OWNER, accountEmail: ACCOUNT_EMAIL },
      depsWith(client),
    );

    expect(result).toMatchObject({ ok: true });
    expect(client.createAccountRequest).toHaveBeenCalledTimes(1);
    // The provider returns the same open request, so this is the same row.
    expect(requestRows).toHaveLength(1);
    expect(row.lastAskedOn).toBe(TODAY);
  });

  it("refuses a fourth distinct address for one owner inside thirty days", async () => {
    expect(OWNER_DISTINCT_EMAILS_PER_30_DAYS).toBe(3);
    seedRequest({ status: "expired", email: "one@example.com", lastAskedOn: "2026-12-10" });
    seedRequest({ status: "expired", email: "two@example.com", lastAskedOn: "2026-12-11" });
    seedRequest({ status: "expired", email: "three@example.com", lastAskedOn: "2026-12-12" });
    const client = fakeClient();

    const result = await startConnect(
      { ownerId: OWNER, accountEmail: ACCOUNT_EMAIL, requestedEmail: "four@example.com" },
      depsWith(client),
    );

    expect(result).toEqual({ ok: false, code: "ASK_AGAIN_TOMORROW" });
    expect(client.createAccountRequest).not.toHaveBeenCalled();
  });

  it("still asks a fourth address when one of the three is older than thirty days", async () => {
    seedRequest({
      status: "expired",
      email: "one@example.com",
      createdAt: new Date(NOW.getTime() - 40 * 86_400_000),
    });
    seedRequest({ status: "expired", email: "two@example.com" });
    seedRequest({ status: "expired", email: "three@example.com" });
    const client = fakeClient({
      createAccountRequest: vi.fn(async () => providerRequest({ email: "four@example.com" })),
    });

    const result = await startConnect(
      { ownerId: OWNER, accountEmail: ACCOUNT_EMAIL, requestedEmail: "four@example.com" },
      depsWith(client),
    );

    expect(result).toMatchObject({ ok: true });
  });

  it("refuses the request past the platform soft cap for the day", async () => {
    expect(PLATFORM_DAILY_REQUEST_SOFT_CAP).toBe(90);
    for (let i = 0; i < PLATFORM_DAILY_REQUEST_SOFT_CAP; i += 1) {
      seedRequest({
        ownerId: `other-${i}`,
        email: `other-${i}@example.com`,
        status: "pending",
        lastAskedOn: TODAY,
      });
    }
    const client = fakeClient();

    const result = await startConnect(
      { ownerId: OWNER, accountEmail: ACCOUNT_EMAIL },
      depsWith(client),
    );

    expect(result).toEqual({ ok: false, code: "ASK_AGAIN_TOMORROW" });
    expect(client.createAccountRequest).not.toHaveBeenCalled();
  });
});

describe("startConnect: the platform key", () => {
  it("returns FORBIDDEN with no key in the log when the platform key is not set", async () => {
    delete process.env.HOLOSIGN_PLATFORM_API_KEY;

    const result = await startConnect({ ownerId: OWNER, accountEmail: ACCOUNT_EMAIL });

    expect(result).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(requestRows).toHaveLength(0);
    expect(loggedText()).toContain("[Holosign]");
    expect(loggedText()).not.toContain("hsk_live_");
  });

  it.each([401, 403])("returns FORBIDDEN on a %i from the provider", async (status) => {
    const client = fakeClient({
      createAccountRequest: vi.fn(async () => {
        throw new HolosignApiError(status, status === 401 ? "UNAUTHORIZED" : "FORBIDDEN");
      }),
    });

    const result = await startConnect(
      { ownerId: OWNER, accountEmail: ACCOUNT_EMAIL },
      depsWith(client),
    );

    expect(result).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(requestRows).toHaveLength(0);
    expect(loggedText()).not.toContain("hsk_live_");
  });
});

describe("advanceRequest: the row follows the provider's own fields", () => {
  it("updates expiresAt and lastPolledAt only while pending", async () => {
    const row = seedRequest({ status: "pending", lastAskedOn: TODAY });
    const client = fakeClient();

    await advanceRequest(
      row as never,
      providerRequest({ id: row.providerRequestId as string, expires_at: "2027-01-05T00:00:00.000Z" }),
      depsWith(client),
    );

    expect(row.status).toBe("pending");
    expect(row.keyCollected).toBe(false);
    expect(row.lastAskedOn).toBe(TODAY);
    expect((row.expiresAt as Date).toISOString()).toBe("2027-01-05T00:00:00.000Z");
    expect((row.lastPolledAt as Date).getTime()).toBe(NOW.getTime());
    expect(client.collectAccountRequestKey).not.toHaveBeenCalled();
  });

  it("collects the key on approved with key_collected false", async () => {
    const row = seedRequest({ status: "pending", email: "landlord@example.com" });
    const client = fakeClient();

    await advanceRequest(
      row as never,
      providerRequest({
        id: row.providerRequestId as string,
        status: "approved",
        key_collected: false,
      }),
      depsWith(client),
    );

    expect(client.collectAccountRequestKey).toHaveBeenCalledWith(row.providerRequestId);
    expect(row.status).toBe("collected");
    expect(row.keyCollected).toBe(true);
    expect(await getConnectionStatus(OWNER)).toMatchObject({ state: "connected" });
  });

  it("fails a row the provider says was collected while we hold no key", async () => {
    const row = seedRequest({ status: "approved", keyCollected: false });
    const client = fakeClient();

    await advanceRequest(
      row as never,
      providerRequest({
        id: row.providerRequestId as string,
        status: "approved",
        key_collected: true,
      }),
      depsWith(client),
    );

    expect(row.status).toBe("failed");
    expect(client.collectAccountRequestKey).not.toHaveBeenCalled();
    expect(await getConnectionStatus(OWNER)).toMatchObject({ state: "not_connected" });
  });

  it("declines with declinedAt and the thirty day lock", async () => {
    const row = seedRequest({ status: "pending" });

    await advanceRequest(
      row as never,
      providerRequest({ id: row.providerRequestId as string, status: "declined" }),
      depsWith(fakeClient()),
    );

    expect(row.status).toBe("declined");
    expect((row.declinedAt as Date).getTime()).toBe(NOW.getTime());
    expect((row.lockedUntil as Date).getTime()).toBe(
      NOW.getTime() + DECLINE_LOCK_DAYS * 86_400_000,
    );
  });

  it("expires", async () => {
    const row = seedRequest({ status: "pending" });

    await advanceRequest(
      row as never,
      providerRequest({ id: row.providerRequestId as string, status: "expired" }),
      depsWith(fakeClient()),
    );

    expect(row.status).toBe("expired");
  });
});

describe("collectKey: the key is stored by the function that received it", () => {
  it("takes the fresh request as a parameter and makes no read of its own", async () => {
    const row = seedRequest({ status: "approved" });
    const client = fakeClient();

    await collectKey(
      row as never,
      providerRequest({
        id: row.providerRequestId as string,
        status: "approved",
        email: "approved@example.com",
      }),
      depsWith(client),
    );

    expect(client.getAccountRequest).not.toHaveBeenCalled();
  });

  it("stores the key under the request's own address and returns nothing", async () => {
    const row = seedRequest({ status: "approved", email: "row@example.com" });
    const client = fakeClient();

    const returned = await collectKey(
      row as never,
      providerRequest({
        id: row.providerRequestId as string,
        status: "approved",
        email: "approved@example.com",
      }),
      depsWith(client),
    );

    expect(returned).toBeUndefined();
    expect(connectionRows).toHaveLength(1);
    expect(connectionRows[0]).toMatchObject({
      ownerId: OWNER,
      email: "approved@example.com",
      source: "account_request",
      status: "active",
      accountRequestId: row.id,
    });
    // Real ciphertext, so the plaintext is genuinely absent.
    expect(connectionRows[0].apiKeyEncrypted).not.toContain(COLLECTED_KEY);
    expect(JSON.stringify(connectionRows[0])).not.toContain(COLLECTED_KEY);
    expect(loggedText()).not.toContain(COLLECTED_KEY);
    expect(row.status).toBe("collected");
    expect(row.keyCollected).toBe(true);
  });

  it("changes nothing on a 409, whichever of the four causes it was", async () => {
    // The provider answers one INVALID_STATE for four different causes and does
    // not say which. Four runs, four identical row states.
    const causes = ["not approved", "already collected", "deadline passed", "dead connection"];
    const states: Array<Record<string, unknown>> = [];

    for (const _cause of causes) {
      connectionRows = [];
      requestRows = [];
      const row = seedRequest({ status: "approved", keyCollected: false });
      const client = fakeClient({
        collectAccountRequestKey: vi.fn(async () => {
          throw new HolosignApiError(409, "INVALID_STATE");
        }),
      });

      await collectKey(
        row as never,
        providerRequest({ id: row.providerRequestId as string, status: "approved" }),
        depsWith(client),
      );

      states.push({
        status: row.status,
        keyCollected: row.keyCollected,
        connections: connectionRows.length,
      });
    }

    expect(states).toEqual([
      { status: "approved", keyCollected: false, connections: 0 },
      { status: "approved", keyCollected: false, connections: 0 },
      { status: "approved", keyCollected: false, connections: 0 },
      { status: "approved", keyCollected: false, connections: 0 },
    ]);
  });

  it("takes the next state from the following read, not from the 409", async () => {
    // Same 409 on each run; the row ends somewhere different each time because
    // the next GET said something different.
    const outcomes: Array<[HolosignAccountRequest["status"], boolean, string]> = [
      ["approved", true, "failed"],
      ["declined", false, "declined"],
      ["expired", false, "expired"],
    ];

    for (const [freshStatus, keyCollectedFlag, expected] of outcomes) {
      connectionRows = [];
      requestRows = [];
      const row = seedRequest({ status: "approved", keyCollected: false });
      const client = fakeClient({
        collectAccountRequestKey: vi.fn(async () => {
          throw new HolosignApiError(409, "INVALID_STATE");
        }),
      });
      const deps = depsWith(client);

      await collectKey(
        row as never,
        providerRequest({ id: row.providerRequestId as string, status: "approved" }),
        deps,
      );
      await advanceRequest(
        row as never,
        providerRequest({
          id: row.providerRequestId as string,
          status: freshStatus,
          key_collected: keyCollectedFlag,
        }),
        deps,
      );

      expect(row.status).toBe(expected);
    }
  });
});

describe("pollOpenRequests", () => {
  it("reads only the open rows", async () => {
    const pending = seedRequest({ status: "pending", providerRequestId: "p-open" });
    const approved = seedRequest({ status: "approved", providerRequestId: "p-approved" });
    seedRequest({ status: "declined", providerRequestId: "p-declined" });
    seedRequest({ status: "expired", providerRequestId: "p-expired" });
    seedRequest({ status: "collected", providerRequestId: "p-collected" });
    seedRequest({ status: "failed", providerRequestId: "p-failed" });
    const client = fakeClient({
      getAccountRequest: vi.fn(async (id: string) => providerRequest({ id })),
    });

    await pollOpenRequests(depsWith(client));

    const asked = client.getAccountRequest.mock.calls.map((c) => c[0]).sort();
    expect(asked).toEqual([pending.providerRequestId, approved.providerRequestId].sort());
  });

  it("skips a row polled less than the minimum interval ago", async () => {
    expect(POLL_MIN_INTERVAL_MS).toBe(55_000);
    seedRequest({
      status: "pending",
      providerRequestId: "p-fresh",
      lastPolledAt: new Date(NOW.getTime() - 10_000),
    });
    seedRequest({
      status: "pending",
      providerRequestId: "p-stale",
      lastPolledAt: new Date(NOW.getTime() - POLL_MIN_INTERVAL_MS - 1),
    });
    const client = fakeClient({
      getAccountRequest: vi.fn(async (id: string) => providerRequest({ id })),
    });

    const summary = await pollOpenRequests(depsWith(client));

    expect(client.getAccountRequest.mock.calls.map((c) => c[0])).toEqual(["p-stale"]);
    expect(summary).toMatchObject({ polled: 1, skipped: 1 });
  });

  it.each([401, 403])("stops the run on a %i on the platform key", async (status) => {
    seedRequest({ status: "pending", providerRequestId: "p-1" });
    seedRequest({ status: "pending", providerRequestId: "p-2" });
    const client = fakeClient({
      getAccountRequest: vi.fn(async () => {
        throw new HolosignApiError(status, "FORBIDDEN");
      }),
    });

    const summary = await pollOpenRequests(depsWith(client));

    expect(client.getAccountRequest).toHaveBeenCalledTimes(1);
    expect(summary).toMatchObject({ stopped: true });
    expect(loggedText()).not.toContain("hsk_live_");
  });

  it("does nothing when the platform key is not set", async () => {
    delete process.env.HOLOSIGN_PLATFORM_API_KEY;
    seedRequest({ status: "pending", providerRequestId: "p-1" });

    const summary = await pollOpenRequests({ now: () => NOW });

    expect(summary).toMatchObject({ polled: 0, stopped: true });
  });

  it("keeps polling a pending row across a restart and still reads pending", async () => {
    seedRequest({
      status: "pending",
      providerRequestId: "p-durable",
      lastAskedOn: TODAY,
      lastPolledAt: new Date(NOW.getTime() - 10 * 60_000),
    });

    vi.resetModules();
    const restarted = await import("../../services/holosignConnect");
    const client = fakeClient({
      getAccountRequest: vi.fn(async (id: string) => providerRequest({ id })),
    });

    await restarted.pollOpenRequests(depsWith(client));

    expect(client.getAccountRequest.mock.calls.map((c) => c[0])).toEqual(["p-durable"]);
    expect(await getConnectionStatus(OWNER)).toMatchObject({ state: "pending" });
  });
});

describe("pasteKey: the hidden way in", () => {
  it("stores nothing when the key does not work", async () => {
    const client = fakeClient({
      verifyKey: vi.fn(async () => {
        throw new HolosignApiError(401, "UNAUTHORIZED");
      }),
    });

    const result = await pasteKey(
      { ownerId: OWNER, accountEmail: ACCOUNT_EMAIL, apiKey: "hsk_live_WRONG" },
      depsWith(fakeClient(), client),
    );

    expect(result).toEqual({ ok: false, code: "BAD_KEY" });
    expect(connectionRows).toHaveLength(0);
  });

  it("stores a working key under the account email with the webhook secret", async () => {
    const client = fakeClient();

    const result = await pasteKey(
      {
        ownerId: OWNER,
        accountEmail: ACCOUNT_EMAIL,
        apiKey: "hsk_live_PASTEDSECRET",
        webhookSecret: "whsec_PASTEDSECRET",
      },
      depsWith(fakeClient(), client),
    );

    expect(client.verifyKey).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ ok: true, status: { state: "connected" } });
    expect(connectionRows[0]).toMatchObject({
      ownerId: OWNER,
      email: ACCOUNT_EMAIL,
      source: "pasted",
      status: "active",
    });
    expect(connectionRows[0].webhookSecretEncrypted).toBeTruthy();
    const serialised = JSON.stringify(connectionRows[0]);
    expect(serialised).not.toContain("hsk_live_PASTEDSECRET");
    expect(serialised).not.toContain("whsec_PASTEDSECRET");
    expect(loggedText()).not.toContain("hsk_live_PASTEDSECRET");
    expect(loggedText()).not.toContain("whsec_PASTEDSECRET");
  });
});
