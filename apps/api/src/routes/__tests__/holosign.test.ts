/**
 * The Holosign connection routes: read, connect, disconnect, paste, webhook URL.
 *
 * The credential store is the real one over an in-memory database fake, and
 * encryption is the real `lib/encryption.ts`, so the rows these routes read
 * carry genuine ciphertext and "no key leaves the API" is a claim about a real
 * serialised body rather than about a hand-written stub. Only the connect
 * service is faked, because it is the part that would call the provider.
 *
 * The poll worker is never imported here: importing it would construct a BullMQ
 * Queue and Worker and need a Redis. Its schedule is asserted by reading its
 * source, the way the DDL tests read SQL.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Hono } from "hono";
import { readdirSync, readFileSync } from "fs";
import { join } from "path";
import { fileURLToPath } from "url";

vi.mock("drizzle-orm", () => ({
  eq: (col: string, value: unknown) => ({ kind: "eq", col, value }),
  inArray: (col: string, values: unknown[]) => ({ kind: "inArray", col, values }),
  desc: (col: string) => ({ kind: "desc", col }),
}));

vi.mock("@rentular/db", () => {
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
  const users = { __store: "users", id: "id", email: "email" };

  type Row = Record<string, unknown>;
  type Cond = { kind: string; col: string; value?: unknown; values?: unknown[] };

  const storeOf = (t: { __store: string }): Row[] => {
    if (t.__store === "connections") return connectionRows;
    if (t.__store === "requests") return requestRows;
    return userRows;
  };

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
    users,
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

const startConnect = vi.fn();
const pasteKey = vi.fn();
vi.mock("../../services/holosignConnect", () => ({
  startConnect: (...args: unknown[]) => startConnect(...args),
  pasteKey: (...args: unknown[]) => pasteKey(...args),
}));

process.env.AUTH_SECRET = "test-secret-for-holosign-routes";

const { encrypt } = await import("../../lib/encryption");
const { holosignRouter } = await import("../holosign");

const OWNER = "owner-1";
const ACCOUNT_EMAIL = "account@example.com";
const PLAINTEXT_KEY = "hsk_live_STOREDSECRET";
const keyColumns = encrypt(PLAINTEXT_KEY);
const webhookColumns = encrypt("whsec_STOREDSECRET");

let connectionRows: Array<Record<string, unknown>> = [];
let requestRows: Array<Record<string, unknown>> = [];
let userRows: Array<Record<string, unknown>> = [];

function makeApp(userId: string | null = OWNER) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("userId" as never, userId as never);
    await next();
  });
  app.route("/holosign", holosignRouter);
  return app;
}

function seedConnection(over: Record<string, unknown> = {}): Record<string, unknown> {
  const row = {
    id: `conn-${connectionRows.length + 1}`,
    ownerId: OWNER,
    email: "connected@example.com",
    status: "active",
    source: "account_request",
    accountRequestId: null,
    apiKeyEncrypted: keyColumns.encrypted,
    apiKeyIv: keyColumns.iv,
    apiKeyAuthTag: keyColumns.tag,
    webhookToken: "tokentokentoken",
    webhookSecretEncrypted: null,
    webhookSecretIv: null,
    webhookSecretAuthTag: null,
    connectedAt: new Date("2026-12-20T09:00:00Z"),
    lastError: null,
    updatedAt: new Date("2026-12-20T09:00:00Z"),
    ...over,
  };
  connectionRows.push(row);
  return row;
}

const STATUS_FIELDS = [
  "askAgainFrom",
  "connectedAt",
  "declinedAt",
  "email",
  "expiresAt",
  "lockedUntil",
  "requestId",
  "state",
];

let logSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  connectionRows = [];
  requestRows = [];
  userRows = [{ id: OWNER, email: ACCOUNT_EMAIL }];
  startConnect.mockReset();
  pasteKey.mockReset();
  process.env.API_URL = "https://api.rentular.com";
  logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  logSpy.mockRestore();
  errorSpy.mockRestore();
});

describe("every route needs a session", () => {
  it.each([
    ["GET", "/holosign/connection"],
    ["POST", "/holosign/connect"],
    ["POST", "/holosign/disconnect"],
    ["POST", "/holosign/paste-key"],
    ["GET", "/holosign/webhook-endpoint"],
  ])("%s %s is 401 without a user id", async (method, path) => {
    const res = await makeApp(null).request(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: method === "POST" ? JSON.stringify({}) : undefined,
    });
    expect(res.status).toBe(401);
  });
});

describe("GET /connection", () => {
  it("returns the eight field projection and nothing of the stored key", async () => {
    seedConnection();

    const res = await makeApp().request("/holosign/connection");
    expect(res.status).toBe(200);
    const text = await res.text();

    expect(text).not.toContain("hsk_live_");
    expect(text).not.toContain("apiKey");
    expect(text).not.toContain("Encrypted");
    expect(text).not.toContain("Iv");
    expect(text).not.toContain("AuthTag");
    expect(text).not.toContain(keyColumns.encrypted);

    const body = JSON.parse(text);
    expect(Object.keys(body.data).sort()).toEqual(STATUS_FIELDS);
    expect(body.data.state).toBe("connected");
  });

  it("reads the session user's own connection only", async () => {
    seedConnection({ ownerId: "owner-2", email: "other@example.com" });

    const res = await makeApp().request("/holosign/connection");
    const body = await res.json();
    expect(body.data).toMatchObject({ state: "not_connected", email: null });
  });
});

describe("POST /connect", () => {
  it("rejects an address that is not an address with a 400", async () => {
    const res = await makeApp().request("/holosign/connect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "not-an-address" }),
    });

    expect(res.status).toBe(400);
    expect(startConnect).not.toHaveBeenCalled();
  });

  it.each(["ASK_AGAIN_TOMORROW", "EMAIL_LOCKED"])("answers 409 carrying %s", async (code) => {
    startConnect.mockResolvedValue({ ok: false, code });

    const res = await makeApp().request("/holosign/connect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe(code);
  });

  it("answers 503 carrying FORBIDDEN, which is Rentular's own account and not the landlord's", async () => {
    startConnect.mockResolvedValue({ ok: false, code: "FORBIDDEN" });

    const res = await makeApp().request("/holosign/connect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("FORBIDDEN");
  });

  it("returns the freshly read status on success and asks at the session user's account email", async () => {
    startConnect.mockImplementation(async () => {
      requestRows.push({
        id: "req-1",
        ownerId: OWNER,
        providerRequestId: "prov-1",
        email: ACCOUNT_EMAIL,
        status: "pending",
        keyCollected: false,
        expiresAt: new Date("2027-01-02T12:00:00Z"),
        declinedAt: null,
        lockedUntil: null,
        lastAskedOn: "2026-12-26",
        lastPolledAt: null,
        lastError: null,
        createdAt: new Date("2026-12-26T12:00:00Z"),
        updatedAt: new Date("2026-12-26T12:00:00Z"),
      });
      return { ok: true, status: { state: "stale" } };
    });

    const res = await makeApp().request("/holosign/connect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    // The route re-reads the projection rather than echoing the service's copy.
    expect(body.data).toMatchObject({ state: "pending", email: ACCOUNT_EMAIL });
    expect(Object.keys(body.data).sort()).toEqual(STATUS_FIELDS);
    expect(startConnect.mock.calls[0][0]).toMatchObject({
      ownerId: OWNER,
      accountEmail: ACCOUNT_EMAIL,
    });
  });

  it("ignores an owner id sent by the client", async () => {
    startConnect.mockResolvedValue({ ok: true, status: { state: "pending" } });

    await makeApp().request("/holosign/connect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ownerId: "owner-2", requestId: "req-9", email: "new@example.com" }),
    });

    expect(startConnect.mock.calls[0][0]).toMatchObject({
      ownerId: OWNER,
      requestedEmail: "new@example.com",
    });
    expect(JSON.stringify(startConnect.mock.calls[0][0])).not.toContain("owner-2");
  });
});

describe("POST /disconnect", () => {
  it("revokes the session user's own connection and answers not_connected", async () => {
    const mine = seedConnection();
    const theirs = seedConnection({ id: "conn-2", ownerId: "owner-2" });

    const res = await makeApp().request("/holosign/disconnect", { method: "POST" });

    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ state: "not_connected" });
    expect(mine.status).toBe("revoked");
    expect(mine.apiKeyEncrypted).toBeNull();
    expect(theirs.status).toBe("active");
    expect(theirs.apiKeyEncrypted).toBe(keyColumns.encrypted);
  });
});

describe("POST /paste-key", () => {
  it.each([
    ["a key with the wrong prefix", { apiKey: "sk_live_SOMETHING" }],
    ["a key with whitespace in it", { apiKey: "hsk_live_ABC DEF" }],
    ["a key over three hundred characters", { apiKey: `hsk_live_${"x".repeat(300)}` }],
    ["no key at all", {}],
  ])("rejects %s with a 400 before the service is reached", async (_name, payload) => {
    const res = await makeApp().request("/holosign/paste-key", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    expect(res.status).toBe(400);
    expect(pasteKey).not.toHaveBeenCalled();
  });

  it("answers 400 carrying BAD_KEY when the provider refused it", async () => {
    pasteKey.mockResolvedValue({ ok: false, code: "BAD_KEY" });

    const res = await makeApp().request("/holosign/paste-key", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apiKey: "hsk_live_WRONGKEY" }),
    });

    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("BAD_KEY");
  });

  it("answers with the status and no part of the pasted key", async () => {
    pasteKey.mockImplementation(async () => {
      seedConnection({ email: ACCOUNT_EMAIL, source: "pasted" });
      return { ok: true, status: { state: "stale" } };
    });

    const res = await makeApp().request("/holosign/paste-key", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apiKey: PLAINTEXT_KEY, webhookSecret: "whsec_PASTED" }),
    });

    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("hsk_live_");
    expect(text).not.toContain("STOREDSECRET");
    expect(text).not.toContain("whsec_");
    expect(JSON.parse(text).data).toMatchObject({ state: "connected" });
    expect(pasteKey.mock.calls[0][0]).toMatchObject({
      ownerId: OWNER,
      accountEmail: ACCOUNT_EMAIL,
      apiKey: PLAINTEXT_KEY,
      webhookSecret: "whsec_PASTED",
    });
  });
});

describe("GET /webhook-endpoint", () => {
  it("returns the session user's own receiver url, unconfigured until a secret is stored", async () => {
    seedConnection();

    const res = await makeApp().request("/holosign/webhook-endpoint");
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({
      url: "https://api.rentular.com/api/v1/webhooks/holosign/tokentokentoken",
      configured: false,
    });
  });

  it("is configured once a signing secret is stored", async () => {
    seedConnection({
      webhookSecretEncrypted: webhookColumns.encrypted,
      webhookSecretIv: webhookColumns.iv,
      webhookSecretAuthTag: webhookColumns.tag,
    });

    const res = await makeApp().request("/holosign/webhook-endpoint");
    expect((await res.json()).data).toMatchObject({ configured: true });
  });

  it("is null when there is no connection", async () => {
    const res = await makeApp().request("/holosign/webhook-endpoint");
    expect(res.status).toBe(200);
    expect((await res.json()).data).toBeNull();
  });
});

describe("the poll worker's schedule", () => {
  // The module is located on disk and read as text, never imported: importing
  // it would construct a BullMQ Queue and a Worker.
  const jobsDir = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..", "jobs");
  const fileName = readdirSync(jobsDir).find((f) => /^holosignConnectPoll[A-Za-z]*\.ts$/.test(f));

  it("exists as its own module", () => {
    expect(fileName).toBeTruthy();
  });

  it("registers a minute-level repeatable in the schedule timezone", () => {
    const source = readFileSync(join(jobsDir, fileName as string), "utf8");
    expect(source).toContain('pattern: "* * * * *"');
    expect(source).toContain("tz");
    expect(source).toContain("getScheduleTimezone()");
    expect(source).toContain("removeRepeatableByKey");
    expect(source).toContain("setupHolosignConnectPollSchedule");
  });

  it("puts nothing key shaped in the job payload", () => {
    const source = readFileSync(join(jobsDir, fileName as string), "utf8");
    expect(source).not.toMatch(/apiKey|api_key|hsk_live_/);
  });
});

describe("the router takes no identifier from the client", () => {
  it("never reads an owner, request or connection id off a request", () => {
    const routerFile = join(
      fileURLToPath(new URL(".", import.meta.url)),
      "..",
      "holosign.ts",
    );
    const source = readFileSync(routerFile, "utf8");
    expect(source).not.toMatch(/req\.param\(/);
    expect(source).not.toMatch(/req\.query\(/);
    expect(source).not.toMatch(/callback/);
    // Every handler derives the landlord from the session and nothing else.
    expect(source).toContain("getRequiredUserId");
  });
});
