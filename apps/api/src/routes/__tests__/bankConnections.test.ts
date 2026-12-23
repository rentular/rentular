/**
 * Phase 09 Plan 03 Task 3 — Hono router integration tests for bankConnections.
 *
 * Covers three critical paths:
 *
 *   BANK-ROUTES: GET /institutions returns 503 when Ponto is not configured.
 *   BANK-ROUTES: POST / inserts a pending bank_connections row and returns
 *                a Ponto authorization URL.
 *   BANK-OAUTH:  GET /callback with a tampered state JWT redirects to the
 *                dashboard with ?error=expired_state (T-09-03-01 mitigation).
 *
 * Mocking strategy mirrors apps/api/src/routes/__tests__/settings.test.ts —
 * vi.mock'd boundaries for @rentular/db, bullmq, encryption, pontoConnect,
 * bankConnectionSync. The auth middleware is bypassed by injecting userId
 * onto the Hono context before each test via a wrapper app.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";

// --- DB / drizzle mocks --------------------------------------------------

const insertCalls: Array<{ table: unknown; row: Record<string, unknown> }> = [];
const updateCalls: Array<{
  table: unknown;
  payload: Record<string, unknown>;
  where: unknown;
}> = [];

// Rows the fake select hands back, keyed by the mock table marker. The fake
// evaluates the eq()/and() predicates it is given, so an owner-scoped WHERE
// really filters: a caller asking for someone else's row gets nothing, the
// same way MySQL would answer.
const selectRowsByTable: Record<string, Record<string, unknown>[]> = {};

vi.mock("@rentular/db", () => {
  // Column values are the camelCase row keys so the predicate filter below can
  // read row[col] straight off a fixture row.
  const bankConnections = {
    id: "id",
    ownerId: "ownerId",
    status: "status",
    provider: "provider",
    institutionId: "institutionId",
    createdAt: "createdAt",
    __table: "bank_connections",
  };

  const users = {
    id: "id",
    landlordType: "landlordType",
    locale: "locale",
    __table: "users",
  };
  const bankStatements = {
    id: "id",
    connectionId: "connectionId",
    matchStatus: "matchStatus",
    bookingDate: "bookingDate",
    __table: "bank_statements",
  };

  type Cond = { op?: string; col?: string; val?: unknown; conds?: unknown[] };
  function matches(row: Record<string, unknown>, cond: unknown): boolean {
    const c = cond as Cond | null;
    if (!c || typeof c !== "object") return true;
    if (c.op === "and") return (c.conds ?? []).every((x) => matches(row, x));
    if (c.op === "eq") return row[c.col as string] === c.val;
    return true;
  }

  const fakeDb = {
    insert: (table: unknown) => ({
      values: async (row: Record<string, unknown>) => {
        insertCalls.push({ table, row });
        return [{ insertId: 1 }];
      },
    }),
    select: () => ({
      from: (table: { __table?: string }) => {
        const rowsFor = (cond: unknown) => async () =>
          (selectRowsByTable[table?.__table ?? ""] ?? []).filter((r) =>
            matches(r, cond),
          );
        const build = (cond: unknown) => ({
          orderBy: () => ({ limit: rowsFor(cond) }),
          limit: rowsFor(cond),
        });
        return {
          where: (cond: unknown) => build(cond),
          leftJoin: () => ({ where: (cond: unknown) => build(cond) }),
        };
      },
    }),
    update: (table: unknown) => ({
      set: (payload: Record<string, unknown>) => ({
        where: async (cond: unknown) => {
          updateCalls.push({ table, payload, where: cond });
          return [{ affectedRows: 1 }];
        },
      }),
    }),
  };

  return {
    bankConnections,
    users,
    bankStatements,
    getDb: vi.fn(() => fakeDb),
  };
});

vi.mock("drizzle-orm", () => ({
  eq: (col: unknown, val: unknown) => ({ op: "eq", col, val }),
  and: (...conds: unknown[]) => ({ op: "and", conds }),
  ne: (col: unknown, val: unknown) => ({ op: "ne", col, val }),
  desc: (col: unknown) => ({ op: "desc", col }),
  inArray: (col: unknown, vals: unknown) => ({ op: "inArray", col, vals }),
}));

// --- bullmq / queue boundary (Worker module triggers a connection attempt
//     if not mocked; mirror settings.test.ts pattern) -----------------------

vi.mock("bullmq", () => {
  class MockQueue {
    add = vi.fn().mockResolvedValue({ id: "j" });
    constructor() {}
  }
  class MockWorker {
    on = vi.fn();
    constructor(..._args: unknown[]) {}
  }
  return { Queue: MockQueue, Worker: MockWorker };
});

// --- Encryption / Ponto / Sync boundaries -------------------------------

vi.mock("../../lib/encryption", () => ({
  encrypt: vi.fn((plain: string) => ({
    encrypted: `ENC-${plain}`,
    iv: "IV",
    tag: "TAG",
  })),
  decrypt: vi.fn((enc: string) => enc.replace(/^ENC-/, "")),
}));

const isPontoConfiguredMock = vi.fn();
const listFinancialInstitutionsMock = vi.fn();
const createPontoAuthorizationUrlMock = vi.fn();
const exchangeAuthorizationCodeMock = vi.fn();
const listAccountsMock = vi.fn();
const revokeAccessMock = vi.fn();
const getRedirectUriMock = vi.fn();
const getFinancialInstitutionMock = vi.fn();

vi.mock("../../lib/pontoConnect", () => ({
  isPontoConfigured: () => isPontoConfiguredMock(),
  listFinancialInstitutions: (...a: unknown[]) =>
    listFinancialInstitutionsMock(...a),
  createPontoAuthorizationUrl: (...a: unknown[]) =>
    createPontoAuthorizationUrlMock(...a),
  exchangeAuthorizationCode: (...a: unknown[]) =>
    exchangeAuthorizationCodeMock(...a),
  listAccounts: (...a: unknown[]) => listAccountsMock(...a),
  revokeAccess: (...a: unknown[]) => revokeAccessMock(...a),
  getRedirectUri: (...a: unknown[]) => getRedirectUriMock(...a),
  getFinancialInstitution: (...a: unknown[]) => getFinancialInstitutionMock(...a),
}));

// --- Billing boundaries (Phase 12 Plan 08) -------------------------------

const isBillingEnabledMock = vi.fn();
const getBillingStateMock = vi.fn();

vi.mock("../../lib/billing", () => ({
  isBillingEnabled: () => isBillingEnabledMock(),
  getBillingState: (...a: unknown[]) => getBillingStateMock(...a),
}));

const createCheckoutSessionMock = vi.fn();
const syncBankTrackingQuantityMock = vi.fn();

vi.mock("../../lib/billingStripe", () => ({
  createCheckoutSession: (...a: unknown[]) => createCheckoutSessionMock(...a),
  syncBankTrackingQuantity: (...a: unknown[]) =>
    syncBankTrackingQuantityMock(...a),
}));

/** A BillingState with the fields these routes read, overridable per test. */
function billingState(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    exempt: false,
    plan: "free",
    status: null,
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    onbeperktItemId: null,
    bankTrackingItemId: null,
    bankTrackingQuantity: 0,
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    hasLiveSubscription: false,
    ...overrides,
  };
}

// OAuth state JWT helper — the third test stubs verifyOAuthState to throw.
const signOAuthStateMock = vi.fn();
const verifyOAuthStateMock = vi.fn();

vi.mock("../../lib/bankOAuthState", () => ({
  signOAuthState: (...a: unknown[]) => signOAuthStateMock(...a),
  verifyOAuthState: (...a: unknown[]) => verifyOAuthStateMock(...a),
}));

vi.mock("../../services/bankConnectionSync", () => ({
  syncBankConnection: vi.fn(async () => ({
    fetched: 0,
    matched: 0,
    mismatched: 0,
    unmatched: 0,
    skippedDuplicates: 0,
  })),
}));

// --- Test harness --------------------------------------------------------

async function buildApp(userId: string | null) {
  const { bankConnectionsRouter } = await import("../bankConnections");
  const app = new Hono();
  // Inject userId before routing — matches the production authMiddleware
  // semantics. When userId is null, getRequiredUserId throws inside the
  // handler producing a 500 (acceptable — the real protectedPrefixes
  // wrapper would short-circuit with 401 before reaching the handler).
  app.use("*", async (c, next) => {
    if (userId) c.set("userId", userId);
    await next();
  });
  app.route("/bank-connections", bankConnectionsRouter);
  return app;
}

beforeEach(() => {
  vi.resetModules();
  insertCalls.length = 0;
  updateCalls.length = 0;
  for (const key of Object.keys(selectRowsByTable)) delete selectRowsByTable[key];
  getFinancialInstitutionMock.mockReset();
  getFinancialInstitutionMock.mockResolvedValue({ name: "MyTestBank" });
  isBillingEnabledMock.mockReset();
  getBillingStateMock.mockReset();
  createCheckoutSessionMock.mockReset();
  syncBankTrackingQuantityMock.mockReset();
  syncBankTrackingQuantityMock.mockResolvedValue(undefined);
  // Default: billing off, which is the self-hosted shape every pre-Phase-12
  // test in this file assumes.
  isBillingEnabledMock.mockReturnValue(false);
  getBillingStateMock.mockResolvedValue(billingState());
  isPontoConfiguredMock.mockReset();
  listFinancialInstitutionsMock.mockReset();
  createPontoAuthorizationUrlMock.mockReset();
  exchangeAuthorizationCodeMock.mockReset();
  listAccountsMock.mockReset();
  revokeAccessMock.mockReset();
  getRedirectUriMock.mockReset();
  signOAuthStateMock.mockReset();
  verifyOAuthStateMock.mockReset();

  // Default: not configured (tests opt-in for "configured")
  isPontoConfiguredMock.mockReturnValue(false);

  // WEB_URL used by the callback redirects
  process.env.WEB_URL = "http://localhost:3000";
});

describe("Phase 09-03 / bankConnections router", () => {
  it("BANK-ROUTES: GET /institutions returns 503 when Ponto not configured", async () => {
    isPontoConfiguredMock.mockReturnValue(false);
    const app = await buildApp("owner-test");
    const res = await app.request("/bank-connections/institutions?country=BE");
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("Bank data provider not configured");
  });

  it("BANK-ROUTES: POST / inserts a pending connection and returns consentLink", async () => {
    isPontoConfiguredMock.mockReturnValue(true);
    signOAuthStateMock.mockResolvedValue("signed-state-token");
    createPontoAuthorizationUrlMock.mockReturnValue(
      "https://authorization.myponto.com/oauth2/authorize?client_id=x&state=signed-state-token",
    );

    const app = await buildApp("owner-test");
    const res = await app.request("/bank-connections", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ institutionId: "fixture-belfius" }),
    });

    expect(res.status).toBe(201);
    const body = (await res.json()) as { data: { id: string; consentLink: string } };
    expect(body.data.consentLink.startsWith("https://authorization.myponto.com")).toBe(
      true,
    );

    expect(insertCalls).toHaveLength(1);
    const row = insertCalls[0]!.row;
    expect(row.ownerId).toBe("owner-test");
    expect(row.institutionId).toBe("fixture-belfius");
    expect(row.status).toBe("pending");
    expect(row.provider).toBe("ponto");
  });

  it("BANK-OAUTH: GET /callback with tampered state redirects to ?error=expired_state", async () => {
    verifyOAuthStateMock.mockRejectedValue(new Error("Bad signature"));

    const app = await buildApp(null);
    const res = await app.request(
      "/bank-connections/callback?code=test-code&state=BAD-STATE",
      { redirect: "manual" },
    );

    // Hono's c.redirect returns a 302 with Location header
    expect([302, 301]).toContain(res.status);
    const location = res.headers.get("Location") || "";
    expect(location).toContain("error=expired_state");
    // verifyOAuthState was called once with the tampered token
    expect(verifyOAuthStateMock).toHaveBeenCalledWith("BAD-STATE");
  });
});

// ===========================================================================
// Phase 12 Plan 08: bank tracking billing on the connection lifecycle
// ===========================================================================

describe("Phase 12-08 / bank tracking billing gate", () => {
  function pontoReady() {
    isPontoConfiguredMock.mockReturnValue(true);
    signOAuthStateMock.mockResolvedValue("signed-state-token");
    createPontoAuthorizationUrlMock.mockReturnValue(
      "https://authorization.myponto.com/oauth2/authorize?state=signed-state-token",
    );
  }

  async function postConnect(userId: string) {
    const app = await buildApp(userId);
    return app.request("/bank-connections", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ institutionId: "fixture-belfius" }),
    });
  }

  it("BILL-06: billing off leaves POST / exactly as it was", async () => {
    pontoReady();
    isBillingEnabledMock.mockReturnValue(false);

    const res = await postConnect("owner-test");

    expect(res.status).toBe(201);
    expect(insertCalls).toHaveLength(1);
    expect(getBillingStateMock).not.toHaveBeenCalled();
    expect(createCheckoutSessionMock).not.toHaveBeenCalled();
  });

  it("BILL-06: an exempt landlord connects without a checkout", async () => {
    pontoReady();
    isBillingEnabledMock.mockReturnValue(true);
    getBillingStateMock.mockResolvedValue(billingState({ exempt: true }));

    const res = await postConnect("owner-test");

    expect(res.status).toBe(201);
    expect(insertCalls).toHaveLength(1);
    expect(createCheckoutSessionMock).not.toHaveBeenCalled();
  });

  it("BILL-04: no live subscription returns 402 BANK_TRACKING_CHECKOUT and inserts nothing", async () => {
    pontoReady();
    isBillingEnabledMock.mockReturnValue(true);
    getBillingStateMock.mockResolvedValue(billingState({ hasLiveSubscription: false }));
    createCheckoutSessionMock.mockResolvedValue({
      url: "https://checkout.stripe.com/c/pay/cs_test_123",
    });

    const res = await postConnect("owner-test");

    expect(res.status).toBe(402);
    const body = (await res.json()) as { error: string; code: string; url: string };
    expect(body.code).toBe("BANK_TRACKING_CHECKOUT");
    expect(body.url).toBe("https://checkout.stripe.com/c/pay/cs_test_123");
    // The paywall runs before any write: no pending row, no consent started.
    expect(insertCalls).toHaveLength(0);
    expect(signOAuthStateMock).not.toHaveBeenCalled();
    expect(createCheckoutSessionMock).toHaveBeenCalledTimes(1);
    expect(createCheckoutSessionMock).toHaveBeenCalledWith(
      "owner-test",
      "bank_tracking",
      "en",
    );
  });

  it("BILL-04: the checkout is opened in the landlord's own language", async () => {
    pontoReady();
    isBillingEnabledMock.mockReturnValue(true);
    getBillingStateMock.mockResolvedValue(billingState());
    createCheckoutSessionMock.mockResolvedValue({ url: "https://checkout.stripe.com/x" });
    selectRowsByTable["users"] = [
      { id: "owner-test", landlordType: "individual", locale: "nl" },
    ];

    const res = await postConnect("owner-test");

    expect(res.status).toBe(402);
    expect(createCheckoutSessionMock).toHaveBeenCalledWith(
      "owner-test",
      "bank_tracking",
      "nl",
    );
  });

  it("BILL-04: a live subscription connects normally", async () => {
    pontoReady();
    isBillingEnabledMock.mockReturnValue(true);
    getBillingStateMock.mockResolvedValue(
      billingState({ hasLiveSubscription: true, status: "active" }),
    );

    const res = await postConnect("owner-test");

    expect(res.status).toBe(201);
    expect(insertCalls).toHaveLength(1);
    expect(insertCalls[0]!.row.ownerId).toBe("owner-test");
    expect(createCheckoutSessionMock).not.toHaveBeenCalled();
  });

  it("T-12-29: a failing checkout returns 502 and still starts no free monitoring", async () => {
    pontoReady();
    isBillingEnabledMock.mockReturnValue(true);
    getBillingStateMock.mockResolvedValue(billingState());
    createCheckoutSessionMock.mockRejectedValue(new Error("Stripe is down"));

    const res = await postConnect("owner-test");

    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("Billing provider error");
    expect(insertCalls).toHaveLength(0);
  });

  it("T-12-29: the billing state is read for the caller, not for a path id", async () => {
    pontoReady();
    isBillingEnabledMock.mockReturnValue(true);
    getBillingStateMock.mockResolvedValue(
      billingState({ hasLiveSubscription: true, status: "active" }),
    );

    await postConnect("manager-x");

    expect(getBillingStateMock).toHaveBeenCalledWith("manager-x");
  });
});

describe("Phase 12-08 / bank tracking quantity sync", () => {
  const pendingRow = {
    id: "conn-1",
    ownerId: "owner-test",
    status: "pending",
    provider: "ponto",
    institutionId: "fixture-belfius",
    createdAt: new Date("2026-12-01T00:00:00Z"),
  };

  function callbackReady() {
    exchangeAuthorizationCodeMock.mockResolvedValue({
      accessToken: "at",
      refreshToken: "rt",
    });
    listAccountsMock.mockResolvedValue([
      {
        id: "acct-1",
        iban: "BE68539007547034",
        authorizationExpirationExpectedAt: "2027-06-01T00:00:00Z",
      },
    ]);
  }

  async function runCallback() {
    const app = await buildApp(null);
    return app.request(
      "/bank-connections/callback?code=test-code&state=GOOD-STATE",
      { redirect: "manual" },
    );
  }

  it("D-08: a new connection resyncs the quantity for the verified owner", async () => {
    verifyOAuthStateMock.mockResolvedValue({
      ownerId: "owner-test",
      institutionId: "fixture-belfius",
      model: "ppm",
    });
    callbackReady();
    selectRowsByTable["bank_connections"] = [pendingRow];

    const res = await runCallback();

    expect([301, 302]).toContain(res.status);
    expect(res.headers.get("Location") || "").toContain("connected=1");
    expect(syncBankTrackingQuantityMock).toHaveBeenCalledTimes(1);
    expect(syncBankTrackingQuantityMock).toHaveBeenCalledWith("owner-test");
    // The sync happens after the row is active, so the count it reads is current.
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0]!.payload.status).toBe("active");
  });

  it("D-08: a renewal resyncs the quantity for the verified owner", async () => {
    verifyOAuthStateMock.mockResolvedValue({
      ownerId: "owner-test",
      connectionId: "conn-1",
      institutionId: "fixture-belfius",
      model: "ppm",
    });
    callbackReady();

    const res = await runCallback();

    expect([301, 302]).toContain(res.status);
    expect(res.headers.get("Location") || "").toContain("connected=1");
    expect(syncBankTrackingQuantityMock).toHaveBeenCalledTimes(1);
    expect(syncBankTrackingQuantityMock).toHaveBeenCalledWith("owner-test");
  });

  it("T-12-31: a failing sync never breaks the callback", async () => {
    verifyOAuthStateMock.mockResolvedValue({
      ownerId: "owner-test",
      institutionId: "fixture-belfius",
      model: "ppm",
    });
    callbackReady();
    selectRowsByTable["bank_connections"] = [pendingRow];
    syncBankTrackingQuantityMock.mockRejectedValue(new Error("Stripe is down"));

    const res = await runCallback();

    expect([301, 302]).toContain(res.status);
    expect(res.headers.get("Location") || "").toContain("connected=1");
  });

  const activeRow = {
    id: "conn-1",
    ownerId: "owner-test",
    status: "active",
    provider: "ponto",
    institutionId: "fixture-belfius",
    pontoModel: "ppm",
    encryptedAccessToken: null,
    tokenIv: null,
    tokenAuthTag: null,
    providerMetadata: null,
    createdAt: new Date("2026-12-01T00:00:00Z"),
  };

  async function runDelete(userId: string) {
    const app = await buildApp(userId);
    return app.request("/bank-connections/conn-1", { method: "DELETE" });
  }

  it("D-08: disconnecting resyncs the quantity for the owner", async () => {
    selectRowsByTable["bank_connections"] = [activeRow];

    const res = await runDelete("owner-test");

    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { status: string } };
    expect(body.data.status).toBe("revoked");
    expect(syncBankTrackingQuantityMock).toHaveBeenCalledTimes(1);
    expect(syncBankTrackingQuantityMock).toHaveBeenCalledWith("owner-test");
    expect(updateCalls[0]!.payload.status).toBe("revoked");
  });

  it("T-12-31: a failing sync never traps the landlord in a disconnect", async () => {
    selectRowsByTable["bank_connections"] = [activeRow];
    syncBankTrackingQuantityMock.mockRejectedValue(new Error("Stripe is down"));

    const res = await runDelete("owner-test");

    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { status: string } };
    expect(body.data.status).toBe("revoked");
    // The row is already revoked whatever Stripe answered; the daily reconcile
    // is what converges the quantity.
    expect(updateCalls[0]!.payload.status).toBe("revoked");
  });

  it("T-12-32: a property manager cannot disconnect or rebill the owner's connection", async () => {
    selectRowsByTable["bank_connections"] = [activeRow];

    const res = await runDelete("manager-x");

    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("Connection not found");
    // Nothing was written and no quantity was pushed for either party.
    expect(updateCalls).toHaveLength(0);
    expect(syncBankTrackingQuantityMock).not.toHaveBeenCalled();
  });

  it("T-12-32: a property manager cannot read the owner's connection", async () => {
    selectRowsByTable["bank_connections"] = [activeRow];
    const app = await buildApp("manager-x");

    const res = await app.request("/bank-connections/conn-1");

    expect(res.status).toBe(404);
    expect(syncBankTrackingQuantityMock).not.toHaveBeenCalled();
  });
});
