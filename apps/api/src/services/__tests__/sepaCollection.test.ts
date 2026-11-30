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
let resultQueue: unknown[][] = [];
let rejectQueue: Array<unknown | null> = [];
const inserted: Array<Record<string, unknown>> = [];

function nextResult(): unknown[] {
  return resultQueue.length ? (resultQueue.shift() as unknown[]) : [];
}

/** A queued rejection for the next awaited chain, or null for none. */
function nextRejection(): unknown | null {
  return rejectQueue.length ? (rejectQueue.shift() ?? null) : null;
}

function settle(): Promise<unknown[]> {
  const err = nextRejection();
  if (err) return Promise.reject(err);
  return Promise.resolve(nextResult());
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

// Non-literal specifier so `tsc --noEmit` stays green before the module
// exists; the same device as apiTokens.test.ts. Replaced by a static import
// once the implementation lands, so type drift in the signatures is caught.
const sepaCollectionSpec: string = "../sepaCollection";
async function load(): Promise<any> {
  return import(sepaCollectionSpec);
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
  rejectQueue = [];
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
