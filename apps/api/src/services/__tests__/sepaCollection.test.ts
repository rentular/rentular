/**
 * Tests for the one code path that submits a SEPA debit.
 *
 * WHY THIS HARNESS. The mocked db below resolves every awaited chain from a
 * settable `resultQueue`, copied from apps/api/src/lib/__tests__/apiTokens.test.ts
 * lines 29 to 50. The other mocked-db harness in this repo
 * (apps/api/src/routes/__tests__/settings.test.ts) resolves every update to `[]`,
 * so `affectedRows` reads as `undefined` there and an assertion like "the second
 * caller loses the claim" would pass without testing anything. A money-safety
 * test that cannot fail is worse than no test, so the claim is driven through a
 * queue that can return `[{ affectedRows: 0 }]` on demand.
 *
 * Every db call is recorded with its `.set()` and `.where()` arguments, so a test
 * can assert what the UPDATE actually contained rather than only what it returned.
 * No test here reaches a database or GoCardless.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// drizzle-orm condition builders, recorded as plain objects so a WHERE can be
// walked and asserted on.
// ---------------------------------------------------------------------------

const eqMock = vi.fn((col: unknown, val: unknown) => ({ op: "eq", col, val }));
const andMock = vi.fn((...conds: unknown[]) => ({ op: "and", conds: conds.filter((c) => c !== undefined) }));
const inArrayMock = vi.fn((col: unknown, values: unknown) => ({ op: "inArray", col, values }));
const isNullMock = vi.fn((col: unknown) => ({ op: "isNull", col }));
const sqlMock = vi.fn((..._args: unknown[]) => ({ op: "sql" }));

vi.mock("drizzle-orm", () => ({
  eq: (col: unknown, val: unknown) => eqMock(col, val),
  and: (...conds: unknown[]) => andMock(...conds),
  or: (...conds: unknown[]) => ({ op: "or", conds }),
  inArray: (col: unknown, values: unknown) => inArrayMock(col, values),
  isNull: (col: unknown) => isNullMock(col),
  lte: (col: unknown, val: unknown) => ({ op: "lte", col, val }),
  gte: (col: unknown, val: unknown) => ({ op: "gte", col, val }),
  desc: (col: unknown) => ({ op: "desc", col }),
  sql: (...args: unknown[]) => sqlMock(...args),
}));

// ---------------------------------------------------------------------------
// The mocked database.
// ---------------------------------------------------------------------------

type DbCall = {
  kind: "select" | "update" | "insert" | "delete" | "transaction";
  table?: unknown;
  set?: Record<string, unknown>;
  where?: unknown;
};

let calls: DbCall[] = [];
/**
 * One entry per awaited database chain, in order. An array is the rows (or
 * the mysql2 header, for an update), an Error makes that chain reject.
 */
let resultQueue: Array<unknown[] | Error> = [];
const inserted: Array<Record<string, unknown>> = [];

function settle(): Promise<unknown[]> {
  const next = resultQueue.length ? resultQueue.shift() : [];
  if (next instanceof Error) return Promise.reject(next);
  return Promise.resolve((next ?? []) as unknown[]);
}

function chainable(ctx: DbCall): any {
  const target: any = function () {};
  return new Proxy(target, {
    get(_t, prop: string) {
      if (prop === "then") {
        const r = settle();
        return r.then.bind(r);
      }
      if (prop === "catch" || prop === "finally") {
        const r = settle();
        return (r as any)[prop].bind(r);
      }
      if (prop === "set") {
        return (v: Record<string, unknown>) => {
          ctx.set = v;
          return chainable(ctx);
        };
      }
      if (prop === "where") {
        return (w: unknown) => {
          ctx.where = w;
          return chainable(ctx);
        };
      }
      if (prop === "from") {
        return (t: unknown) => {
          ctx.table = t;
          return chainable(ctx);
        };
      }
      if (prop === "values") {
        return (v: Record<string, unknown>) => {
          inserted.push(v);
          return chainable(ctx);
        };
      }
      return () => chainable(ctx);
    },
  });
}

function record(kind: DbCall["kind"], table?: unknown): any {
  const ctx: DbCall = { kind, table };
  calls.push(ctx);
  return chainable(ctx);
}

const fakeDb: any = {
  select: (_cols?: unknown) => record("select"),
  insert: (t: unknown) => record("insert", t),
  update: (t: unknown) => record("update", t),
  delete: (t: unknown) => record("delete", t),
  transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
    calls.push({ kind: "transaction" });
    return fn(fakeDb);
  },
};

vi.mock("@rentular/db", () => {
  const payments = {
    id: "id",
    leaseId: "lease_id",
    status: "status",
    amount: "amount",
    dueDate: "due_date",
    paidDate: "paid_date",
    method: "method",
    gocardlessPaymentId: "gocardless_payment_id",
    isIgnored: "is_ignored",
    sepaAutoRetriedAt: "sepa_auto_retried_at",
    sepaAttempt: "sepa_attempt",
    notes: "notes",
    updatedAt: "updated_at",
    __table: "payments",
  };
  const leases = { id: "id", propertyId: "property_id", __table: "leases" };
  return { payments, leases, getDb: vi.fn(() => fakeDb) };
});

// ---------------------------------------------------------------------------
// GoCardless, stubbed. The four error classifiers stay real: they are the
// thing collectPaymentRow's branching depends on, so mocking them would test
// the mock.
// ---------------------------------------------------------------------------

const createPaymentMock = vi.fn();
const retryPaymentMock = vi.fn();
const getMandateMock = vi.fn();

vi.mock("../../lib/gocardless", async () => {
  const actual = await vi.importActual<typeof import("../../lib/gocardless")>("../../lib/gocardless");
  return {
    ...actual,
    createPayment: (...a: unknown[]) => createPaymentMock(...a),
    retryPayment: (...a: unknown[]) => retryPaymentMock(...a),
    getMandate: (...a: unknown[]) => getMandateMock(...a),
  };
});

// A static specifier, so `tsc --noEmit` checks every call below against the
// real signatures. vi.resetModules() in beforeEach means each `load()` gets a
// fresh module instance, which keeps the env-var reads honest.
async function load(): Promise<typeof import("../sepaCollection")> {
  return import("../sepaCollection");
}

// ---------------------------------------------------------------------------
// WHERE-clause helpers.
// ---------------------------------------------------------------------------

type Leaf = { op: string; col?: unknown; val?: unknown; values?: unknown };

/** Flatten a (possibly nested) and() into its leaf conditions. */
function leaves(cond: unknown): Leaf[] {
  const out: Leaf[] = [];
  const walk = (c: unknown): void => {
    if (!c || typeof c !== "object") return;
    const node = c as Leaf & { conds?: unknown[] };
    if (node.op === "and" && Array.isArray(node.conds)) {
      node.conds.forEach(walk);
      return;
    }
    out.push(node);
  };
  walk(cond);
  return out;
}

function hasEq(cond: unknown, col: string, val: unknown): boolean {
  return leaves(cond).some((l) => l.op === "eq" && l.col === col && l.val === val);
}

function hasEqOn(cond: unknown, col: string): boolean {
  return leaves(cond).some((l) => l.op === "eq" && l.col === col);
}

function hasIsNull(cond: unknown, col: string): boolean {
  return leaves(cond).some((l) => l.op === "isNull" && l.col === col);
}

function hasInArray(cond: unknown, col: string, values: unknown[]): boolean {
  return leaves(cond).some(
    (l) =>
      l.op === "inArray" &&
      l.col === col &&
      JSON.stringify(l.values) === JSON.stringify(values),
  );
}

const updates = (): DbCall[] => calls.filter((c) => c.kind === "update");

beforeEach(() => {
  vi.resetModules();
  eqMock.mockClear();
  andMock.mockClear();
  inArrayMock.mockClear();
  isNullMock.mockClear();
  sqlMock.mockClear();
  createPaymentMock.mockReset();
  retryPaymentMock.mockReset();
  getMandateMock.mockReset();
  calls = [];
  resultQueue = [];
  inserted.length = 0;
  delete process.env.SEPA_AUTO_COLLECT;
});

// ===========================================================================
// buildIdempotencyKey
// ===========================================================================

describe("buildIdempotencyKey", () => {
  const ID = "3f2c8a14-9b7d-4e21-8f05-6c1a2d3e4f50"; // 36 chars

  it("is 'rentular-pay-<id>-<cents>-<attempt>'", async () => {
    const { buildIdempotencyKey } = await load();
    expect(buildIdempotencyKey(ID, "1045.00", 0)).toBe(`rentular-pay-${ID}-104500-0`);
  });

  it("returns the identical string for the identical inputs", async () => {
    const { buildIdempotencyKey } = await load();
    expect(buildIdempotencyKey(ID, "1045.00", 0)).toBe(buildIdempotencyKey(ID, "1045.00", 0));
  });

  it("treats the number 1045 and the string '1045.00' as the same amount", async () => {
    const { buildIdempotencyKey } = await load();
    expect(buildIdempotencyKey(ID, 1045, 0)).toBe(buildIdempotencyKey(ID, "1045.00", 0));
  });

  it("gives a different key for a different amount", async () => {
    const { buildIdempotencyKey } = await load();
    expect(buildIdempotencyKey(ID, 1090, 0)).not.toBe(buildIdempotencyKey(ID, 1045, 0));
  });

  it("gives a different key for a different attempt", async () => {
    const { buildIdempotencyKey } = await load();
    expect(buildIdempotencyKey(ID, 1045, 1)).not.toBe(buildIdempotencyKey(ID, 1045, 0));
    expect(buildIdempotencyKey(ID, 1045, 1).endsWith("-1")).toBe(true);
  });

  it("stays inside GoCardless's 128-character limit at the extremes", async () => {
    const { buildIdempotencyKey } = await load();
    expect(buildIdempotencyKey(ID, 99999999.99, 9999).length).toBeLessThanOrEqual(128);
  });

  it("refuses an amount that is not a finite number instead of inventing a key", async () => {
    const { buildIdempotencyKey } = await load();
    expect(() => buildIdempotencyKey(ID, "not-a-number", 0)).toThrow();
  });
});

// ===========================================================================
// clampChargeDate
// ===========================================================================

describe("clampChargeDate", () => {
  it("passes the due date through when it is already on or after the next possible date", async () => {
    const { clampChargeDate } = await load();
    expect(clampChargeDate("2026-12-05", "2026-12-02")).toBe("2026-12-05");
    expect(clampChargeDate("2026-12-05", "2026-12-05")).toBe("2026-12-05");
  });

  it("clamps up to the next possible charge date, never down", async () => {
    const { clampChargeDate } = await load();
    expect(clampChargeDate("2026-12-05", "2026-12-09")).toBe("2026-12-09");
  });

  it("returns undefined for every unusable next-possible value, so the caller omits charge_date", async () => {
    const { clampChargeDate } = await load();
    for (const bad of [undefined, null, "", "soon", 20261209, "2026-13-40", "2026-02-30", {}, []]) {
      expect(clampChargeDate("2026-12-05", bad)).toBeUndefined();
    }
  });

  it("falls back to the next possible date when the due date itself is unusable", async () => {
    const { clampChargeDate } = await load();
    expect(clampChargeDate("not-a-date", "2026-12-09")).toBe("2026-12-09");
    expect(clampChargeDate("not-a-date", "nonsense")).toBeUndefined();
  });
});

// ===========================================================================
// mandateUsability
// ===========================================================================

describe("mandateUsability", () => {
  it("accepts the three statuses GoCardless creates payments on", async () => {
    const { mandateUsability } = await load();
    for (const s of ["active", "submitted", "pending_submission"]) {
      expect(mandateUsability(s)).toBe("usable");
    }
  });

  it("calls a terminal mandate dead", async () => {
    const { mandateUsability } = await load();
    for (const s of ["cancelled", "failed", "expired", "consumed", "blocked", "suspended_by_payer"]) {
      expect(mandateUsability(s)).toBe("dead");
    }
  });

  it("calls a mandate awaiting the payer not_ready", async () => {
    const { mandateUsability } = await load();
    expect(mandateUsability("pending_customer_approval")).toBe("not_ready");
  });

  it("calls anything it does not recognise unknown, which never debits", async () => {
    const { mandateUsability } = await load();
    for (const s of [undefined, null, "", "something_new", 42, {}]) {
      expect(mandateUsability(s)).toBe("unknown");
    }
  });
});

// ===========================================================================
// claimPayment: the compare-and-set claim
// ===========================================================================

describe("claimPayment", () => {
  it("resolves true when the database says one row changed", async () => {
    const { claimPayment } = await load();
    resultQueue = [[{ affectedRows: 1 }]];
    expect(await claimPayment(fakeDb, "pay-1", ["pending"], "1045.00")).toBe(true);
  });

  it("resolves false when the database says no row changed", async () => {
    const { claimPayment } = await load();
    resultQueue = [[{ affectedRows: 0 }]];
    expect(await claimPayment(fakeDb, "pay-1", ["pending"], "1045.00")).toBe(false);
  });

  it("resolves false when affectedRows cannot be read at all", async () => {
    const { claimPayment } = await load();
    // An unreadable driver result must never read as a successful claim: that
    // is the claimUndo fallback this function deliberately does not have.
    resultQueue = [[]];
    expect(await claimPayment(fakeDb, "pay-1", ["pending"], "1045.00")).toBe(false);
    resultQueue = [[{}]];
    expect(await claimPayment(fakeDb, "pay-1", ["pending"], "1045.00")).toBe(false);
    resultQueue = [[{ affectedRows: undefined }]];
    expect(await claimPayment(fakeDb, "pay-1", ["pending"], "1045.00")).toBe(false);
  });

  it("lets exactly one of two callers win", async () => {
    const { claimPayment } = await load();
    resultQueue = [[{ affectedRows: 1 }], [{ affectedRows: 0 }]];
    const first = await claimPayment(fakeDb, "pay-1", ["pending"], "1045.00");
    const second = await claimPayment(fakeDb, "pay-1", ["pending"], "1045.00");
    expect([first, second]).toEqual([true, false]);
  });

  it("issues one UPDATE whose WHERE is the status check itself", async () => {
    const { claimPayment } = await load();
    resultQueue = [[{ affectedRows: 1 }]];
    await claimPayment(fakeDb, "pay-1", ["pending", "failed"], "1045.00");

    expect(updates()).toHaveLength(1);
    expect(calls.filter((c) => c.kind === "select")).toHaveLength(0);

    const claim = updates()[0];
    expect(claim.set?.status).toBe("processing");
    expect(hasEq(claim.where, "id", "pay-1")).toBe(true);
    expect(hasInArray(claim.where, "status", ["pending", "failed"])).toBe(true);
    expect(hasEq(claim.where, "is_ignored", false)).toBe(true);
  });

  it("binds the claim to the amount it is about to submit", async () => {
    const { claimPayment } = await load();
    resultQueue = [[{ affectedRows: 1 }]];
    await claimPayment(fakeDb, "pay-1", ["pending"], "1045.00");
    expect(hasEq(updates()[0].where, "amount", "1045.00")).toBe(true);
  });

  it("writes the amount condition in the two-decimal form the column stores, for a number too", async () => {
    const { claimPayment } = await load();
    resultQueue = [[{ affectedRows: 1 }]];
    await claimPayment(fakeDb, "pay-1", ["pending"], 1045);
    expect(hasEq(updates()[0].where, "amount", "1045.00")).toBe(true);
  });

  it("omits the amount condition when the caller passes null", async () => {
    const { claimPayment } = await load();
    resultQueue = [[{ affectedRows: 1 }]];
    await claimPayment(fakeDb, "pay-1", ["failed"], null);
    expect(hasEqOn(updates()[0].where, "amount")).toBe(false);
  });

  it("loses the claim when the row's amount was changed between the read and the claim", async () => {
    const { claimPayment } = await load();
    // The indexation raise rewrote payments.amount, so the conditional UPDATE
    // matches nothing and the old amount is never submitted.
    resultQueue = [[{ affectedRows: 0 }]];
    expect(await claimPayment(fakeDb, "pay-1", ["pending"], "1045.00")).toBe(false);
  });

  it("stamps the automatic-retry marker in the same UPDATE and requires it to be unset", async () => {
    const { claimPayment } = await load();
    resultQueue = [[{ affectedRows: 1 }]];
    await claimPayment(fakeDb, "pay-1", ["failed"], null, { stampAutoRetry: true });
    const claim = updates()[0];
    expect(claim.set?.sepaAutoRetriedAt).toBeInstanceOf(Date);
    expect(hasIsNull(claim.where, "sepa_auto_retried_at")).toBe(true);
  });

  it("does not stamp or require the marker on an ordinary claim", async () => {
    const { claimPayment } = await load();
    resultQueue = [[{ affectedRows: 1 }]];
    await claimPayment(fakeDb, "pay-1", ["pending"], "1045.00");
    expect(updates()[0].set?.sepaAutoRetriedAt).toBeUndefined();
    expect(hasIsNull(updates()[0].where, "sepa_auto_retried_at")).toBe(false);
  });
});

// ===========================================================================
// isSepaAutoCollectEnabled
// ===========================================================================

describe("isSepaAutoCollectEnabled", () => {
  it("is off unless the env var says otherwise", async () => {
    const { isSepaAutoCollectEnabled } = await load();
    for (const v of [undefined, "", "0", "false", "no", "off", "maybe"]) {
      if (v === undefined) delete process.env.SEPA_AUTO_COLLECT;
      else process.env.SEPA_AUTO_COLLECT = v;
      expect(isSepaAutoCollectEnabled()).toBe(false);
    }
  });

  it("is on for the three affirmative spellings, case-insensitively", async () => {
    const { isSepaAutoCollectEnabled } = await load();
    for (const v of ["1", "true", "TRUE", "True", "yes", "YES"]) {
      process.env.SEPA_AUTO_COLLECT = v;
      expect(isSepaAutoCollectEnabled()).toBe(true);
    }
  });
});

// ===========================================================================
// maxCollectAgeDays and willAutoRetryFailedDebit
// ===========================================================================

describe("maxCollectAgeDays", () => {
  it("allows a remainder row to be collected far longer than a rent row", async () => {
    const { maxCollectAgeDays } = await load();
    const { REMAINDER_NOTE } = await import("../expectedPayments");
    expect(maxCollectAgeDays(`${REMAINDER_NOTE} for 2026-05`)).toBe(200);
    expect(maxCollectAgeDays("auto-generated expected payment")).toBe(60);
    expect(maxCollectAgeDays(null)).toBe(60);
    expect(maxCollectAgeDays(undefined)).toBe(60);
  });
});

describe("willAutoRetryFailedDebit", () => {
  const TODAY = "2026-11-30";
  const row = {
    status: "failed",
    gocardlessPaymentId: "PM123",
    sepaAutoRetriedAt: null as Date | null,
    isIgnored: false,
    amount: "1045.00",
    dueDate: "2026-11-20", // 10 days ago
    notes: "auto-generated expected payment",
  };
  const lease = {
    status: "active",
    paymentMethod: "gocardless",
    gocardlessMandateId: "MD123",
  };
  const ctx = { today: TODAY, enabled: true };

  it("is true for a failed debit the daily job will still pick up", async () => {
    const { willAutoRetryFailedDebit } = await load();
    expect(willAutoRetryFailedDebit(row, lease, ctx)).toBe(true);
  });

  it("is false for each single thing that takes the row out of the job's reach", async () => {
    const { willAutoRetryFailedDebit } = await load();
    expect(willAutoRetryFailedDebit(row, lease, { ...ctx, enabled: false })).toBe(false);
    expect(willAutoRetryFailedDebit(row, { ...lease, gocardlessMandateId: null }, ctx)).toBe(false);
    expect(willAutoRetryFailedDebit(row, { ...lease, paymentMethod: "bank_transfer" }, ctx)).toBe(false);
    expect(willAutoRetryFailedDebit(row, { ...lease, status: "terminated" }, ctx)).toBe(false);
    expect(willAutoRetryFailedDebit({ ...row, sepaAutoRetriedAt: new Date() }, lease, ctx)).toBe(false);
    expect(willAutoRetryFailedDebit({ ...row, gocardlessPaymentId: null }, lease, ctx)).toBe(false);
    expect(willAutoRetryFailedDebit({ ...row, isIgnored: true }, lease, ctx)).toBe(false);
    expect(willAutoRetryFailedDebit({ ...row, amount: "0.00" }, lease, ctx)).toBe(false);
    expect(willAutoRetryFailedDebit({ ...row, dueDate: "2026-09-29" }, lease, ctx)).toBe(false); // 62 days
    expect(willAutoRetryFailedDebit({ ...row, status: "pending" }, lease, ctx)).toBe(false);
    expect(willAutoRetryFailedDebit({ ...row, status: "processing" }, lease, ctx)).toBe(false);
  });

  it("follows the remainder row's longer window", async () => {
    const { willAutoRetryFailedDebit } = await load();
    const { REMAINDER_NOTE } = await import("../expectedPayments");
    const remainder = { ...row, notes: REMAINDER_NOTE };
    expect(willAutoRetryFailedDebit({ ...remainder, dueDate: "2026-09-01" }, lease, ctx)).toBe(true); // 90 days
    expect(willAutoRetryFailedDebit({ ...remainder, dueDate: "2026-05-13" }, lease, ctx)).toBe(false); // 201 days
  });
});

// ===========================================================================
// The state machine entry this file relies on
// ===========================================================================

describe("paymentStateMachine: processing -> pending", () => {
  it("allows a debit cancelled at GoCardless to go back to pending", async () => {
    const { canTransition } = await import("../paymentStateMachine");
    expect(canTransition("processing", "pending")).toBe(true);
  });

  it("keeps every transition that was already valid", async () => {
    const { canTransition } = await import("../paymentStateMachine");
    const before: Array<[string, string]> = [
      ["pending", "processing"],
      ["pending", "paid"],
      ["pending", "cancelled"],
      ["pending", "failed"],
      ["processing", "paid"],
      ["processing", "failed"],
      ["processing", "cancelled"],
      ["paid", "refunded"],
      ["paid", "failed"],
      ["failed", "processing"],
      ["failed", "cancelled"],
      ["cancelled", "paid"],
    ];
    for (const [from, to] of before) {
      expect(canTransition(from as any, to as any)).toBe(true);
    }
    // And nothing new opened up beyond the one entry.
    expect(canTransition("refunded", "paid")).toBe(false);
    expect(canTransition("paid", "pending")).toBe(false);
    expect(canTransition("cancelled", "pending")).toBe(false);
  });
});

// ===========================================================================
// collectPaymentRow, retryFailedDebit, previewCharge
//
// GoCardless is stubbed; the error classifiers are real. The fixtures below
// are shaped the way the installed gocardless-nodejs 4.8.2 shapes its errors
// (status on response.statusCode, GoCardless reasons in `errors`), so the
// branching is decided by the same code that will decide it in production.
// ===========================================================================

const PAY = "pay-77";
const LEASE = "lease-9";
const OWNER = "owner-1";
const MANDATE = "MD123";
const AMOUNT = "1045.00";
const DUE = "2026-12-05";

const input = (over: Record<string, unknown> = {}) => ({
  paymentId: PAY,
  leaseId: LEASE,
  ownerId: OWNER,
  mandateId: MANDATE,
  amount: AMOUNT,
  dueDate: DUE,
  from: "pending" as const,
  ...over,
});

/** The row the pre-create read returns. */
const claimedRow = (over: Record<string, unknown> = {}) => ({
  status: "processing",
  gocardlessPaymentId: null,
  amount: AMOUNT,
  sepaAttempt: 0,
  ...over,
});

const activeMandate = (over: Record<string, unknown> = {}) => ({
  id: MANDATE,
  status: "active",
  next_possible_charge_date: "2026-12-02",
  ...over,
});

const gcPayment = (over: Record<string, unknown> = {}) => ({
  paymentId: "PM555",
  status: "pending_submission",
  chargeDate: DUE,
  ...over,
});

// --- error fixtures --------------------------------------------------------

/** 422 validation_failed: GoCardless refused and created nothing. */
function definiteFailure(): Error {
  return Object.assign(new Error("Validation failed"), {
    response: { statusCode: 422 },
    errorType: "validation_failed",
    errors: [{ reason: "validation_failed", message: "Amount is too small" }],
  });
}

/** A client-side timeout: the classic double-debit case, never definite. */
function timeoutError(): Error {
  return Object.assign(new Error("Timeout awaiting 'request' for 10000ms"), {
    code: "ETIMEDOUT",
  });
}

function serverError(): Error {
  return Object.assign(new Error("Internal server error"), {
    response: { statusCode: 500 },
    errorType: "gocardless",
    errors: [{ reason: "internal_error" }],
  });
}

/** A 409 whose conflicting id the SDK could not read. */
function unreadableConflict(): Error {
  return Object.assign(new Error("Malformed JSON received from GoCardless API"), {
    response: { statusCode: 409 },
  });
}

function conflictWithId(id: string): Error {
  return Object.assign(
    new Error("A resource has already been created with this idempotency key"),
    {
      response: { statusCode: 409 },
      errorType: "idempotent_creation_conflict",
      conflictingResourceId: id,
      errors: [{ reason: "idempotent_creation_conflict", links: { conflicting_resource_id: id } }],
    },
  );
}

function retryFailedError(): Error {
  return Object.assign(new Error("Retry failed"), {
    response: { statusCode: 422 },
    errorType: "invalid_state",
    errors: [{ reason: "retry_failed", message: "Payment is not failed" }],
  });
}

function duplicateKeyError(): Error {
  return Object.assign(
    new Error("Duplicate entry 'PM555' for key 'payments_gc_payment_id_uniq'"),
    { code: "ER_DUP_ENTRY" },
  );
}

const reviewRow = (over: Record<string, unknown> = {}) => ({
  id: "rev-1",
  leaseId: LEASE,
  amount: "0.00",
  notes: "Auto-created from webhook - amount unknown, needs review",
  status: "processing",
  paidDate: null,
  ...over,
});

describe("collectPaymentRow", () => {
  it("claims, submits once with the deterministic key, and stamps the id", async () => {
    const { collectPaymentRow, buildIdempotencyKey } = await load();
    getMandateMock.mockResolvedValue(activeMandate());
    createPaymentMock.mockResolvedValue(gcPayment());
    resultQueue = [[{ affectedRows: 1 }], [claimedRow()], [{ affectedRows: 1 }]];

    const out = await collectPaymentRow(fakeDb, input());

    expect(out).toEqual({ kind: "submitted", gocardlessPaymentId: "PM555", chargeDate: DUE });
    expect(createPaymentMock).toHaveBeenCalledTimes(1);
    const [scope, params] = createPaymentMock.mock.calls[0] as [any, any];
    expect(scope).toEqual({ ownerId: OWNER });
    expect(params.mandateId).toBe(MANDATE);
    expect(params.amount).toBe(1045);
    expect(typeof params.amount).toBe("number");
    expect(params.chargeDate).toBe(DUE);
    expect(params.metadata).toEqual({ lease_id: LEASE, payment_id: PAY });
    expect(params.idempotencyKey).toBe(buildIdempotencyKey(PAY, AMOUNT, 0));

    // The id is written to the claimed row, not inserted as a new row.
    const attach = updates()[1];
    expect(attach.set?.gocardlessPaymentId).toBe("PM555");
    expect(hasEq(attach.where, "id", PAY)).toBe(true);
    expect(inserted).toHaveLength(0);
  });

  it("claims the same amount it then submits and keys on", async () => {
    const { collectPaymentRow, buildIdempotencyKey } = await load();
    getMandateMock.mockResolvedValue(activeMandate());
    createPaymentMock.mockResolvedValue(gcPayment());
    resultQueue = [[{ affectedRows: 1 }], [claimedRow()], [{ affectedRows: 1 }]];

    await collectPaymentRow(fakeDb, input());

    expect(hasEq(updates()[0].where, "amount", AMOUNT)).toBe(true);
    const params = createPaymentMock.mock.calls[0][1] as any;
    expect(params.amount).toBe(1045);
    expect(params.idempotencyKey).toBe(buildIdempotencyKey(PAY, AMOUNT, 0));
  });

  it("writes nothing and never calls GoCardless for a dead mandate", async () => {
    const { collectPaymentRow } = await load();
    getMandateMock.mockResolvedValue(activeMandate({ status: "cancelled" }));

    const out = await collectPaymentRow(fakeDb, input());

    expect(out).toEqual({
      kind: "mandate_unusable",
      usability: "dead",
      mandateStatus: "cancelled",
    });
    expect(updates()).toHaveLength(0);
    expect(calls).toHaveLength(0);
    expect(createPaymentMock).not.toHaveBeenCalled();
  });

  it("writes nothing when the mandate cannot be looked up", async () => {
    const { collectPaymentRow } = await load();
    getMandateMock.mockRejectedValue(timeoutError());

    const out = await collectPaymentRow(fakeDb, input());

    expect(out).toEqual({ kind: "mandate_lookup_failed" });
    expect(calls).toHaveLength(0);
    expect(createPaymentMock).not.toHaveBeenCalled();
  });

  it("does not submit when another caller won the claim", async () => {
    const { collectPaymentRow } = await load();
    getMandateMock.mockResolvedValue(activeMandate());
    resultQueue = [[{ affectedRows: 0 }]];

    const out = await collectPaymentRow(fakeDb, input());

    expect(out).toEqual({ kind: "not_claimed" });
    expect(createPaymentMock).not.toHaveBeenCalled();
    expect(updates()).toHaveLength(1);
  });

  it("attaches the existing payment when a 409 conflict reaches it", async () => {
    const { collectPaymentRow } = await load();
    getMandateMock.mockResolvedValue(activeMandate());
    createPaymentMock.mockRejectedValue(conflictWithId("PM999"));
    resultQueue = [[{ affectedRows: 1 }], [claimedRow()], [{ affectedRows: 1 }]];

    const out = await collectPaymentRow(fakeDb, input());

    expect(out).toEqual({ kind: "attached", gocardlessPaymentId: "PM999" });
    expect(createPaymentMock).toHaveBeenCalledTimes(1);
    // The row keeps the claim and gains the id; it is not released.
    const attach = updates()[1];
    expect(attach.set?.gocardlessPaymentId).toBe("PM999");
    expect(attach.set?.status).toBeUndefined();
  });

  it("gives the row back only when GoCardless positively refused", async () => {
    const { collectPaymentRow } = await load();
    getMandateMock.mockResolvedValue(activeMandate());
    createPaymentMock.mockRejectedValue(definiteFailure());
    resultQueue = [[{ affectedRows: 1 }], [claimedRow()], [{ affectedRows: 1 }]];

    const out = await collectPaymentRow(fakeDb, input());

    expect(out.kind).toBe("rejected");
    expect((out as { kind: "rejected"; message: string }).message).toContain("Validation failed");
    const release = updates()[1];
    expect(release.set?.status).toBe("pending");
    expect(hasEq(release.where, "id", PAY)).toBe(true);
    expect(hasEq(release.where, "status", "processing")).toBe(true);
    expect(hasIsNull(release.where, "gocardless_payment_id")).toBe(true);
  });

  it("releases a claimed failed row back to failed, not to pending", async () => {
    const { collectPaymentRow } = await load();
    getMandateMock.mockResolvedValue(activeMandate());
    createPaymentMock.mockRejectedValue(definiteFailure());
    resultQueue = [[{ affectedRows: 1 }], [claimedRow()], [{ affectedRows: 1 }]];

    await collectPaymentRow(fakeDb, input({ from: "failed" }));

    expect(updates()[1].set?.status).toBe("failed");
  });

  it("issues no release UPDATE for an uncertain outcome", async () => {
    const { collectPaymentRow } = await load();
    for (const err of [timeoutError(), serverError(), unreadableConflict()]) {
      calls = [];
      createPaymentMock.mockReset();
      getMandateMock.mockResolvedValue(activeMandate());
      createPaymentMock.mockRejectedValue(err);
      resultQueue = [[{ affectedRows: 1 }], [claimedRow()]];

      const out = await collectPaymentRow(fakeDb, input());

      expect(out).toEqual({ kind: "uncertain" });
      // Only the claim. The row stays processing, and the next run resubmits
      // with the same key, which cannot double charge.
      expect(updates()).toHaveLength(1);
    }
  });

  it("sends the mandate's later charge date, and none at all when it is unreadable", async () => {
    const { collectPaymentRow } = await load();

    getMandateMock.mockResolvedValue(activeMandate({ next_possible_charge_date: "2026-12-09" }));
    createPaymentMock.mockResolvedValue(gcPayment({ chargeDate: "2026-12-09" }));
    resultQueue = [[{ affectedRows: 1 }], [claimedRow()], [{ affectedRows: 1 }]];
    await collectPaymentRow(fakeDb, input());
    expect((createPaymentMock.mock.calls[0][1] as any).chargeDate).toBe("2026-12-09");

    createPaymentMock.mockReset();
    getMandateMock.mockResolvedValue(activeMandate({ next_possible_charge_date: undefined }));
    createPaymentMock.mockResolvedValue(gcPayment());
    resultQueue = [[{ affectedRows: 1 }], [claimedRow()], [{ affectedRows: 1 }]];
    await collectPaymentRow(fakeDb, input());
    expect((createPaymentMock.mock.calls[0][1] as any).chargeDate).toBeUndefined();
  });

  it("keys on the row's attempt counter, and keeps that key across a resume on a new mandate", async () => {
    const { collectPaymentRow, buildIdempotencyKey } = await load();

    getMandateMock.mockResolvedValue(activeMandate());
    createPaymentMock.mockResolvedValue(gcPayment());
    resultQueue = [[{ affectedRows: 1 }], [claimedRow({ sepaAttempt: 1 })], [{ affectedRows: 1 }]];
    await collectPaymentRow(fakeDb, input());
    const first = (createPaymentMock.mock.calls[0][1] as any).idempotencyKey as string;
    expect(first).toBe(buildIdempotencyKey(PAY, AMOUNT, 1));
    expect(first.endsWith("-1")).toBe(true);

    createPaymentMock.mockReset();
    createPaymentMock.mockResolvedValue(gcPayment());
    getMandateMock.mockResolvedValue(activeMandate({ id: "MD-OTHER" }));
    resultQueue = [[claimedRow({ sepaAttempt: 1 })], [{ affectedRows: 1 }]];
    await collectPaymentRow(fakeDb, input({ from: "resume", mandateId: "MD-OTHER" }));
    expect((createPaymentMock.mock.calls[0][1] as any).idempotencyKey).toBe(first);
  });

  it("takes no claim on a resume and reads the row as its last step before submitting", async () => {
    const { collectPaymentRow } = await load();
    getMandateMock.mockResolvedValue(activeMandate());
    let callsAtSubmit: DbCall[] = [];
    createPaymentMock.mockImplementation(async () => {
      callsAtSubmit = [...calls];
      return gcPayment();
    });
    resultQueue = [[claimedRow()], [{ affectedRows: 1 }]];

    const out = await collectPaymentRow(fakeDb, input({ from: "resume" }));

    expect(out.kind).toBe("submitted");
    expect(callsAtSubmit.filter((c) => c.kind === "update")).toHaveLength(0);
    expect(callsAtSubmit).toHaveLength(1);
    expect(callsAtSubmit[callsAtSubmit.length - 1].kind).toBe("select");
  });

  it("reads the row again before a resume and abandons it if anything moved", async () => {
    const { collectPaymentRow } = await load();
    const moved = [
      claimedRow({ status: "cancelled" }),
      claimedRow({ status: "pending" }),
      claimedRow({ gocardlessPaymentId: "PM001" }),
      claimedRow({ amount: "1090.00" }),
    ];
    for (const row of moved) {
      calls = [];
      createPaymentMock.mockReset();
      getMandateMock.mockResolvedValue(activeMandate());
      resultQueue = [[row]];

      const out = await collectPaymentRow(fakeDb, input({ from: "resume" }));

      expect(out).toEqual({ kind: "not_claimed" });
      expect(createPaymentMock).not.toHaveBeenCalled();
      expect(updates()).toHaveLength(0);
    }
  });

  it("abandons a resume whose row has vanished rather than guessing its attempt counter", async () => {
    const { collectPaymentRow } = await load();
    getMandateMock.mockResolvedValue(activeMandate());
    resultQueue = [[]];

    const out = await collectPaymentRow(fakeDb, input({ from: "resume" }));

    expect(out).toEqual({ kind: "uncertain" });
    expect(createPaymentMock).not.toHaveBeenCalled();
  });

  it("refuses to submit a claimed row that already carries a GoCardless id on its first attempt", async () => {
    const { collectPaymentRow } = await load();
    getMandateMock.mockResolvedValue(activeMandate());
    resultQueue = [
      [{ affectedRows: 1 }],
      [claimedRow({ gocardlessPaymentId: "PM001", sepaAttempt: 0 })],
    ];

    const out = await collectPaymentRow(fakeDb, input());

    expect(out).toEqual({ kind: "uncertain" });
    expect(createPaymentMock).not.toHaveBeenCalled();
  });

  it("refuses an amount that is not a positive number before touching anything", async () => {
    const { collectPaymentRow } = await load();
    getMandateMock.mockResolvedValue(activeMandate());

    for (const amount of ["0.00", "-5.00", "abc"]) {
      const out = await collectPaymentRow(fakeDb, input({ amount }));
      expect(out.kind).toBe("rejected");
    }
    expect(calls).toHaveLength(0);
    expect(createPaymentMock).not.toHaveBeenCalled();
  });

  it("merges a webhook review row that is holding the id, inside one transaction", async () => {
    const { collectPaymentRow } = await load();
    getMandateMock.mockResolvedValue(activeMandate());
    createPaymentMock.mockResolvedValue(gcPayment());
    resultQueue = [
      [{ affectedRows: 1 }], // claim
      [claimedRow()], // pre-create read
      duplicateKeyError(), // attach hits the unique index
      [reviewRow()], // the row holding the id
      [], // delete the review row
      [{ affectedRows: 1 }], // write the id onto the claimed row
    ];

    const out = await collectPaymentRow(fakeDb, input());

    expect(out).toEqual({ kind: "submitted", gocardlessPaymentId: "PM555", chargeDate: DUE });
    expect(calls.filter((c) => c.kind === "transaction")).toHaveLength(1);
    expect(calls.filter((c) => c.kind === "delete")).toHaveLength(1);
    expect(updates()[updates().length - 1].set?.gocardlessPaymentId).toBe("PM555");
  });

  it("carries over a terminal status the webhook already recorded on the review row", async () => {
    const { collectPaymentRow } = await load();
    getMandateMock.mockResolvedValue(activeMandate());
    createPaymentMock.mockResolvedValue(gcPayment());
    resultQueue = [
      [{ affectedRows: 1 }],
      [claimedRow()],
      duplicateKeyError(),
      [reviewRow({ status: "paid", paidDate: "2026-12-06" })],
      [],
      [{ affectedRows: 1 }],
    ];

    await collectPaymentRow(fakeDb, input());

    const final = updates()[updates().length - 1];
    expect(final.set?.status).toBe("paid");
    expect(final.set?.paidDate).toBe("2026-12-06");
  });

  it("deletes nothing when something other than a review row holds the id", async () => {
    const { collectPaymentRow } = await load();
    const errors: unknown[][] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => {
      errors.push(a);
    });
    try {
      getMandateMock.mockResolvedValue(activeMandate());
      createPaymentMock.mockResolvedValue(gcPayment());
      resultQueue = [
        [{ affectedRows: 1 }],
        [claimedRow()],
        duplicateKeyError(),
        [
          reviewRow({
            id: "pay-other",
            amount: "1045.00",
            notes: "auto-generated expected payment",
          }),
        ],
      ];

      const out = await collectPaymentRow(fakeDb, input());

      expect(out).toEqual({ kind: "uncertain" });
      expect(calls.filter((c) => c.kind === "delete")).toHaveLength(0);
      expect(calls.filter((c) => c.kind === "transaction")).toHaveLength(0);
      expect(errors).toHaveLength(1);
      const line = JSON.stringify(errors[0]);
      expect(line).toContain(PAY);
      expect(line).toContain("pay-other");
      expect(line).toContain("PM555");
    } finally {
      spy.mockRestore();
    }
  });

  it("reports uncertain rather than throwing when a conflicting id cannot be stored", async () => {
    const { collectPaymentRow } = await load();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      getMandateMock.mockResolvedValue(activeMandate());
      // The conflict branch has no enclosing try, so a throw out of the attach
      // here would escape the function and abandon the rest of a batch of rows
      // after a debit has already been taken.
      createPaymentMock.mockRejectedValue(conflictWithId("PM999"));
      resultQueue = [
        [{ affectedRows: 1 }],
        [claimedRow()],
        new Error("ECONNRESET"), // the attach UPDATE, not a duplicate key
      ];

      const out = await collectPaymentRow(fakeDb, input());

      expect(out).toEqual({ kind: "uncertain" });
    } finally {
      spy.mockRestore();
    }
  });

  it("reports uncertain when the holder of a duplicated id cannot be read", async () => {
    const { collectPaymentRow } = await load();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      getMandateMock.mockResolvedValue(activeMandate());
      createPaymentMock.mockRejectedValue(conflictWithId("PM999"));
      resultQueue = [
        [{ affectedRows: 1 }],
        [claimedRow()],
        duplicateKeyError(),
        new Error("ECONNRESET"), // the holder lookup
      ];

      const out = await collectPaymentRow(fakeDb, input());

      expect(out).toEqual({ kind: "uncertain" });
      expect(calls.filter((c) => c.kind === "delete")).toHaveLength(0);
    } finally {
      spy.mockRestore();
    }
  });

  it("logs no error object and no mandate record", async () => {
    const { collectPaymentRow } = await load();
    const lines: unknown[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => lines.push(...a));
    const err = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => lines.push(...a));
    try {
      getMandateMock.mockResolvedValue(activeMandate());
      createPaymentMock.mockRejectedValue(definiteFailure());
      resultQueue = [[{ affectedRows: 1 }], [claimedRow()], [{ affectedRows: 1 }]];
      await collectPaymentRow(fakeDb, input());

      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) {
        expect(["string", "number"]).toContain(typeof line);
        expect(String(line)).not.toContain("next_possible_charge_date");
      }
    } finally {
      log.mockRestore();
      err.mockRestore();
    }
  });
});

describe("retryFailedDebit", () => {
  const retryInput = (over: Record<string, unknown> = {}) => ({
    paymentId: PAY,
    ownerId: OWNER,
    gocardlessPaymentId: "PM555",
    automatic: true,
    ...over,
  });

  it("claims the failed row, stamps the automatic marker and retries once", async () => {
    const { retryFailedDebit } = await load();
    retryPaymentMock.mockResolvedValue({ id: "PM555" });
    resultQueue = [[{ affectedRows: 1 }]];

    const out = await retryFailedDebit(fakeDb, retryInput());

    expect(out).toEqual({ kind: "retried" });
    expect(retryPaymentMock).toHaveBeenCalledTimes(1);
    expect(retryPaymentMock).toHaveBeenCalledWith({ ownerId: OWNER }, "PM555");
    const claim = updates()[0];
    expect(claim.set?.sepaAutoRetriedAt).toBeInstanceOf(Date);
    expect(hasInArray(claim.where, "status", ["failed"])).toBe(true);
    expect(hasIsNull(claim.where, "sepa_auto_retried_at")).toBe(true);
  });

  it("does not stamp the automatic marker for a manual retry", async () => {
    const { retryFailedDebit } = await load();
    retryPaymentMock.mockResolvedValue({ id: "PM555" });
    resultQueue = [[{ affectedRows: 1 }]];

    await retryFailedDebit(fakeDb, retryInput({ automatic: false }));

    expect(updates()[0].set?.sepaAutoRetriedAt).toBeUndefined();
    expect(hasIsNull(updates()[0].where, "sepa_auto_retried_at")).toBe(false);
  });

  it("never calls GoCardless when the claim is lost", async () => {
    const { retryFailedDebit } = await load();
    resultQueue = [[{ affectedRows: 0 }]];

    const out = await retryFailedDebit(fakeDb, retryInput());

    expect(out).toEqual({ kind: "not_claimed" });
    expect(retryPaymentMock).not.toHaveBeenCalled();
  });

  it("gives the row back to failed when GoCardless says it cannot be retried, keeping the stamp", async () => {
    const { retryFailedDebit } = await load();
    retryPaymentMock.mockRejectedValue(retryFailedError());
    resultQueue = [[{ affectedRows: 1 }], [{ affectedRows: 1 }]];

    const out = await retryFailedDebit(fakeDb, retryInput());

    expect(out).toEqual({ kind: "not_retryable" });
    const release = updates()[1];
    expect(release.set?.status).toBe("failed");
    expect(release.set?.sepaAutoRetriedAt).toBeUndefined();
    expect(hasEq(release.where, "status", "processing")).toBe(true);
  });

  it("gives the row back for any other positive refusal", async () => {
    const { retryFailedDebit } = await load();
    retryPaymentMock.mockRejectedValue(definiteFailure());
    resultQueue = [[{ affectedRows: 1 }], [{ affectedRows: 1 }]];

    const out = await retryFailedDebit(fakeDb, retryInput());

    expect(out.kind).toBe("rejected");
    expect(updates()[1].set?.status).toBe("failed");
  });

  it("leaves the row processing when the retry's outcome is unknown", async () => {
    const { retryFailedDebit } = await load();
    retryPaymentMock.mockRejectedValue(timeoutError());
    resultQueue = [[{ affectedRows: 1 }]];

    const out = await retryFailedDebit(fakeDb, retryInput());

    expect(out).toEqual({ kind: "uncertain" });
    expect(updates()).toHaveLength(1);
  });
});

describe("previewCharge", () => {
  it("reports the usability and the clamped date without writing anything", async () => {
    const { previewCharge } = await load();
    getMandateMock.mockResolvedValue(activeMandate({ next_possible_charge_date: "2026-12-09" }));

    const out = await previewCharge({ ownerId: OWNER, mandateId: MANDATE, dueDate: DUE });

    expect(out).toEqual({ usability: "usable", chargeDate: "2026-12-09" });
    expect(calls).toHaveLength(0);
  });

  it("reports a null charge date when the field would be omitted", async () => {
    const { previewCharge } = await load();
    getMandateMock.mockResolvedValue(activeMandate({ next_possible_charge_date: null }));

    const out = await previewCharge({ ownerId: OWNER, mandateId: MANDATE, dueDate: DUE });

    expect(out).toEqual({ usability: "usable", chargeDate: null });
  });

  it("reports unknown when the mandate cannot be read", async () => {
    const { previewCharge } = await load();
    getMandateMock.mockRejectedValue(timeoutError());

    const out = await previewCharge({ ownerId: OWNER, mandateId: MANDATE, dueDate: DUE });

    expect(out).toEqual({ usability: "unknown", chargeDate: null });
  });
});
