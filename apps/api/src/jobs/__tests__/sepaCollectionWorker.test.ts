/**
 * Plan 16 Task 2: the daily SEPA collection job.
 *
 * This job debits real bank accounts without a human in the loop, so the three
 * things pinned hardest here are the ones that cost money when wrong:
 *
 *   1. With SEPA_AUTO_COLLECT unset nothing new is debited. Not "fewer rows",
 *      none: the collect and retry passes are not even queried.
 *   2. The recovery pass resubmits only within SEPA_RESUME_MAX_AGE_DAYS and
 *      treats a not_claimed answer as a row that moved on, never as an error
 *      to retry.
 *   3. A failed debit whose mandate is gone is reported, with the flag on and
 *      with the flag off, because plan 20 only reminds what this pass will not
 *      retry.
 *
 * sepaCollection is loaded with importOriginal and only its two side-effecting
 * functions are replaced, so isSepaAutoCollectEnabled, willAutoRetryFailedDebit,
 * maxCollectAgeDays and the two day constants are the REAL ones. Narrowing one
 * of them without plan 20 would show up here.
 *
 * Expected RED until sepaCollectionWorker.ts exists.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { CollectOutcome, RetryOutcome } from "../../services/sepaCollection";

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

type CollectInput = {
  paymentId: string;
  leaseId: string;
  ownerId: string;
  mandateId: string;
  amount: string | number;
  dueDate: string;
  from: "pending" | "failed" | "resume";
};
type RetryInput = {
  paymentId: string;
  ownerId: string;
  gocardlessPaymentId: string;
  automatic: boolean;
};
type NoticeInput = {
  paymentId: string;
  leaseId: string;
  propertyId: string;
  ownerId: string;
  amount: string | number;
  dueDate: string;
  reason: string;
};

type Row = {
  id: string;
  leaseId: string;
  status: string;
  amount: string;
  dueDate: string;
  notes: string | null;
  isIgnored: boolean;
  method: string;
  gocardlessPaymentId: string | null;
  sepaAutoRetriedAt: Date | null;
  landlordMandateNotifiedAt: Date | null;
  updatedAt: Date;
};

type Lease = {
  id: string;
  propertyId: string;
  status: string;
  paymentMethod: string;
  gocardlessMandateId: string | null;
  sepaLeadDays: number;
};

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockAdd = vi.fn(async (_name: string, _data: unknown, _opts: unknown) => ({ id: "job-1" }));
const mockGetRepeatableJobs = vi.fn(async () => [] as Array<{ key: string }>);
const mockRemoveRepeatableByKey = vi.fn(async (_key: string) => true);

vi.mock("bullmq", () => {
  class MockQueue {
    add = mockAdd;
    getRepeatableJobs = mockGetRepeatableJobs;
    removeRepeatableByKey = mockRemoveRepeatableByKey;
  }
  class MockWorker {
    on = vi.fn();
  }
  return { Queue: MockQueue, Worker: MockWorker };
});

const collectPaymentRow = vi.fn(
  async (_db: unknown, _input: CollectInput): Promise<CollectOutcome> => ({
    kind: "submitted",
    gocardlessPaymentId: "PM123",
    chargeDate: null,
  }),
);
const retryFailedDebit = vi.fn(
  async (_db: unknown, _input: RetryInput): Promise<RetryOutcome> => ({ kind: "retried" }),
);

// Nothing in this file may reach GoCardless. sepaCollection's own calls are
// never made (the two functions above are replaced), so stubs are enough and
// they keep the real provider module out of the graph entirely.
vi.mock("../../lib/gocardless", () => ({
  conflictingResourceId: vi.fn(() => null),
  createPayment: vi.fn(),
  getMandate: vi.fn(),
  isDefiniteFailure: vi.fn(() => false),
  isRetryFailed: vi.fn(() => false),
  retryPayment: vi.fn(),
}));

vi.mock("../../services/sepaCollection", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../services/sepaCollection")>();
  // Only the two functions that talk to GoCardless are replaced. Every rule
  // this worker shares with plan 12 and plan 20 stays the real one.
  return { ...actual, collectPaymentRow, retryFailedDebit };
});

const sendMandateNotice = vi.fn(
  async (_db: unknown, _input: NoticeInput, _opts?: { guard?: string }) => true,
);
vi.mock("../../services/sepaMandateNotice", () => ({ sendMandateNotice }));

const ownerOfProperty = vi.fn(async (_propertyId: string): Promise<string | null> => "owner-1");
vi.mock("../../lib/gocardlessConnections", () => ({ ownerOfProperty }));

// One select per pass, consumed in the order the passes run. An UPDATE would
// also land here, which is why updateCount is asserted to stay at zero: this
// worker writes no payment state of its own.
let selectQueue: unknown[][] = [];
let selectCount = 0;
let updateCount = 0;

function chain(kind: "select" | "update"): any {
  const target: any = function () {};
  return new Proxy(target, {
    get(_t, prop: string) {
      if (prop === "then") {
        if (kind === "select") selectCount++;
        const r = Promise.resolve(selectQueue.length ? (selectQueue.shift() as unknown[]) : []);
        return r.then.bind(r);
      }
      if (prop === "catch" || prop === "finally") {
        const r = Promise.resolve([]);
        return (r as any)[prop].bind(r);
      }
      return () => chain(kind);
    },
  });
}

const fakeDb = {
  select: () => chain("select"),
  update: () => {
    updateCount++;
    return chain("update");
  },
};

vi.mock("@rentular/db", () => {
  /** Column stubs: the name is all the query builder needs here. */
  const table = (...names: string[]) =>
    Object.fromEntries(names.map((n) => [n, n])) as Record<string, string>;
  return {
    getDb: () => fakeDb,
    payments: table(
      "id",
      "leaseId",
      "status",
      "amount",
      "dueDate",
      "notes",
      "isIgnored",
      "method",
      "gocardlessPaymentId",
      "sepaAutoRetriedAt",
      "landlordMandateNotifiedAt",
      "sepaAttempt",
      "updatedAt",
    ),
    leases: table(
      "id",
      "propertyId",
      "ownerId",
      "status",
      "paymentMethod",
      "gocardlessMandateId",
      "sepaLeadDays",
    ),
    paymentAllocations: table("id", "paymentId", "amount"),
    indexationRecords: table("id", "leaseId"),
    rentDeductions: table("id", "leaseId"),
    rentFreePeriods: table("id", "leaseId"),
  };
});

// A literal dynamic import, not a static one: the module under test reads the
// mocked modules above, whose factories close over the harness consts in this
// file, so it must load after them. The literal specifier still gives tsc the
// real signatures of all three exports.
const { runSepaCollection, isCollectCandidate, setupSepaCollectionSchedule } = await import(
  "../sepaCollectionWorker"
);
const { SEPA_AUTO_RETRY_DELAY_DAYS, SEPA_RESUME_MAX_AGE_DAYS } = await import(
  "../../services/sepaCollection"
);
const { REMAINDER_NOTE, DEPOSIT_NOTE } = await import("../../services/expectedPayments");

const db = fakeDb as unknown as Parameters<typeof runSepaCollection>[0];

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const TODAY = "2026-11-30";
const NOW = new Date("2026-11-30T07:00:00Z");

/** A date `days` after TODAY (negative for the past), as YYYY-MM-DD. */
function shift(days: number): string {
  const t =
    Date.UTC(Number(TODAY.slice(0, 4)), Number(TODAY.slice(5, 7)) - 1, Number(TODAY.slice(8, 10))) +
    days * 86_400_000;
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

const hoursAgo = (n: number) => new Date(NOW.getTime() - n * 3_600_000);
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

function payment(over: Partial<Row> = {}): Row {
  return {
    id: "pay-1",
    leaseId: "lease-1",
    status: "pending",
    amount: "1045.00",
    dueDate: shift(3),
    notes: "auto-generated expected payment",
    isIgnored: false,
    method: "gocardless",
    gocardlessPaymentId: null,
    sepaAutoRetriedAt: null,
    landlordMandateNotifiedAt: null,
    updatedAt: hoursAgo(2),
    ...over,
  };
}

function lease(over: Partial<Lease> = {}): Lease {
  return {
    id: "lease-1",
    propertyId: "prop-1",
    status: "active",
    paymentMethod: "gocardless",
    gocardlessMandateId: "MD0001",
    sepaLeadDays: 5,
    ...over,
  };
}

const joined = (p: Row, l: Lease) => ({ payments: p, leases: l });

/**
 * The per-pass select results. Pass A and Pass D always run; B and C only run
 * with the flag on, so an off-run consumes two selects and an on-run four.
 */
function passes(opts: {
  a?: unknown[];
  b?: unknown[];
  c?: unknown[];
  d?: unknown[];
  enabled: boolean;
}) {
  selectQueue = opts.enabled
    ? [opts.a ?? [], opts.b ?? [], opts.c ?? [], opts.d ?? []]
    : [opts.a ?? [], opts.d ?? []];
}

const noticeCalls = (reason: string) =>
  sendMandateNotice.mock.calls.filter((c) => c[1]?.reason === reason);

const collectCalls = (from: string) =>
  collectPaymentRow.mock.calls.filter((c) => c[1]?.from === from);

beforeEach(() => {
  selectQueue = [];
  selectCount = 0;
  updateCount = 0;
  delete process.env.SEPA_AUTO_COLLECT;
  collectPaymentRow.mockClear();
  collectPaymentRow.mockImplementation(async () => ({
    kind: "submitted",
    gocardlessPaymentId: "PM123",
    chargeDate: null,
  }));
  retryFailedDebit.mockClear();
  retryFailedDebit.mockImplementation(async () => ({ kind: "retried" }));
  sendMandateNotice.mockClear();
  sendMandateNotice.mockImplementation(async () => true);
  ownerOfProperty.mockClear();
  ownerOfProperty.mockImplementation(async () => "owner-1");
  mockAdd.mockClear();
  mockGetRepeatableJobs.mockClear();
  mockGetRepeatableJobs.mockImplementation(async () => []);
  mockRemoveRepeatableByKey.mockClear();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  delete process.env.SEPA_AUTO_COLLECT;
});

// ---------------------------------------------------------------------------
// isCollectCandidate: the same rule as the SQL, applied again in code
// ---------------------------------------------------------------------------

describe("isCollectCandidate", () => {
  it("accepts a pending auto-generated rent row inside its lease's lead window", () => {
    expect(isCollectCandidate(payment(), lease(), TODAY)).toBe(true);
  });

  for (const status of ["processing", "failed", "paid", "cancelled"]) {
    it(`refuses status ${status}`, () => {
      expect(isCollectCandidate(payment({ status }), lease(), TODAY)).toBe(false);
    });
  }

  it("refuses an ignored row", () => {
    expect(isCollectCandidate(payment({ isIgnored: true }), lease(), TODAY)).toBe(false);
  });

  it("refuses a deposit row", () => {
    expect(isCollectCandidate(payment({ notes: DEPOSIT_NOTE }), lease(), TODAY)).toBe(false);
  });

  it("refuses a zero amount, which is what a webhook review row carries", () => {
    expect(isCollectCandidate(payment({ amount: "0.00" }), lease(), TODAY)).toBe(false);
  });

  it("refuses a lease that is not collected by GoCardless", () => {
    expect(isCollectCandidate(payment(), lease({ paymentMethod: "bank_transfer" }), TODAY)).toBe(
      false,
    );
  });

  it("refuses a lease that is not active", () => {
    expect(isCollectCandidate(payment(), lease({ status: "terminated" }), TODAY)).toBe(false);
  });

  it("applies the lead window of that lease and no other", () => {
    const dueIn6 = payment({ dueDate: shift(6) });
    expect(isCollectCandidate(dueIn6, lease({ sepaLeadDays: 5 }), TODAY)).toBe(false);
    expect(isCollectCandidate(dueIn6, lease({ sepaLeadDays: 7 }), TODAY)).toBe(true);
  });

  it("collects on the due date itself when the lease has no lead days", () => {
    expect(isCollectCandidate(payment({ dueDate: TODAY }), lease({ sepaLeadDays: 0 }), TODAY)).toBe(
      true,
    );
    expect(
      isCollectCandidate(payment({ dueDate: shift(1) }), lease({ sepaLeadDays: 0 }), TODAY),
    ).toBe(false);
  });

  it("refuses an ordinary row due more than 60 days ago", () => {
    expect(isCollectCandidate(payment({ dueDate: shift(-61) }), lease(), TODAY)).toBe(false);
    expect(isCollectCandidate(payment({ dueDate: shift(-59) }), lease(), TODAY)).toBe(true);
  });

  it("allows a remainder row back to 200 days, because arrears are dated to their own month", () => {
    expect(
      isCollectCandidate(payment({ dueDate: shift(-90), notes: REMAINDER_NOTE }), lease(), TODAY),
    ).toBe(true);
    expect(
      isCollectCandidate(payment({ dueDate: shift(-201), notes: REMAINDER_NOTE }), lease(), TODAY),
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The flag
// ---------------------------------------------------------------------------

describe("SEPA_AUTO_COLLECT is the switch, and unset means off", () => {
  it("debits nothing and notifies nobody when it is unset", async () => {
    passes({ a: [], d: [], enabled: false });
    const counts = await runSepaCollection(db, TODAY, NOW);

    expect(collectCalls("pending")).toHaveLength(0);
    expect(collectPaymentRow).not.toHaveBeenCalled();
    expect(retryFailedDebit).not.toHaveBeenCalled();
    expect(sendMandateNotice).not.toHaveBeenCalled();
    expect(counts).toMatchObject({ submitted: 0, retried: 0, notices: 0 });
  });

  it("does not even query the collect and retry passes when it is unset", async () => {
    passes({ a: [], d: [], enabled: false });
    await runSepaCollection(db, TODAY, NOW);
    // Recovery and the mandate notice only: two selects, not four.
    expect(selectCount).toBe(2);
  });

  it("queries all four passes when it is on", async () => {
    process.env.SEPA_AUTO_COLLECT = "true";
    passes({ enabled: true });
    await runSepaCollection(db, TODAY, NOW);
    expect(selectCount).toBe(4);
  });

  for (const value of ["false", "0", "no", "off", "", "nope", "TRUE_ISH"]) {
    it(`treats ${JSON.stringify(value)} as off`, async () => {
      process.env.SEPA_AUTO_COLLECT = value;
      passes({ a: [], d: [], enabled: false });
      await runSepaCollection(db, TODAY, NOW);
      expect(collectPaymentRow).not.toHaveBeenCalled();
      expect(retryFailedDebit).not.toHaveBeenCalled();
      expect(selectCount).toBe(2);
    });
  }

  for (const value of ["true", "1", "yes", "YES", " True "]) {
    it(`treats ${JSON.stringify(value)} as on`, async () => {
      process.env.SEPA_AUTO_COLLECT = value;
      passes({ b: [joined(payment(), lease())], enabled: true });
      await runSepaCollection(db, TODAY, NOW);
      expect(collectCalls("pending")).toHaveLength(1);
    });
  }
});

// ---------------------------------------------------------------------------
// Pass A: recovery
// ---------------------------------------------------------------------------

describe("Pass A: a processing row that never got a GoCardless id", () => {
  const stuck = (over: Partial<Row> = {}) =>
    payment({ status: "processing", gocardlessPaymentId: null, updatedAt: hoursAgo(2), ...over });

  it("resubmits it under its original key, and does so with the flag off", async () => {
    passes({ a: [joined(stuck(), lease())], enabled: false });
    const counts = await runSepaCollection(db, TODAY, NOW);

    expect(collectPaymentRow).toHaveBeenCalledTimes(1);
    expect(collectPaymentRow.mock.calls[0]![1]).toMatchObject({
      paymentId: "pay-1",
      leaseId: "lease-1",
      ownerId: "owner-1",
      mandateId: "MD0001",
      amount: "1045.00",
      from: "resume",
    });
    expect(counts.resumed).toBe(1);
    expect(sendMandateNotice).not.toHaveBeenCalled();
  });

  it("leaves a submit that is still in flight alone", async () => {
    // Younger than the recovery delay: the first submit may still be running.
    passes({ a: [joined(stuck({ updatedAt: new Date(NOW.getTime() - 60_000) }), lease())], enabled: false });
    await runSepaCollection(db, TODAY, NOW);
    expect(collectPaymentRow).not.toHaveBeenCalled();
    expect(sendMandateNotice).not.toHaveBeenCalled();
  });

  it("counts a not_claimed resume as skipped, sends no notice, and carries on", async () => {
    collectPaymentRow.mockImplementation(async (_db, input) =>
      input.paymentId === "pay-1"
        ? { kind: "not_claimed" }
        : { kind: "submitted", gocardlessPaymentId: "PM2", chargeDate: null },
    );
    passes({
      a: [joined(stuck(), lease()), joined(stuck({ id: "pay-2" }), lease())],
      enabled: false,
    });

    const counts = await runSepaCollection(db, TODAY, NOW);

    expect(counts.skipped).toBe(1);
    expect(counts.errors).toBe(0);
    expect(counts.resumed).toBe(1);
    expect(sendMandateNotice).not.toHaveBeenCalled();
    expect(collectPaymentRow).toHaveBeenCalledTimes(2);
  });

  it("stops resubmitting past the idempotency key's guaranteed life and reports it instead", async () => {
    passes({ a: [joined(stuck({ updatedAt: daysAgo(26) }), lease())], enabled: false });
    const counts = await runSepaCollection(db, TODAY, NOW);

    expect(collectPaymentRow).not.toHaveBeenCalled();
    expect(sendMandateNotice).toHaveBeenCalledTimes(1);
    expect(sendMandateNotice.mock.calls[0]![1]).toMatchObject({
      paymentId: "pay-1",
      reason: "unconfirmed",
    });
    expect(sendMandateNotice.mock.calls[0]![2]).toEqual({ guard: "since_last_change" });
    expect(counts.notices).toBe(1);
    // Loud on every run until a human resolves it, not only the first time.
    expect(console.error).toHaveBeenCalled();
  });

  it("still resubmits a row one day inside the window", async () => {
    passes({
      a: [joined(stuck({ updatedAt: daysAgo(SEPA_RESUME_MAX_AGE_DAYS - 1) }), lease())],
      enabled: false,
    });
    await runSepaCollection(db, TODAY, NOW);
    expect(collectCalls("resume")).toHaveLength(1);
    expect(sendMandateNotice).not.toHaveBeenCalled();
  });

  it("reports instead of resubmitting when the lease has lost its mandate", async () => {
    passes({ a: [joined(stuck(), lease({ gocardlessMandateId: null }))], enabled: false });
    const counts = await runSepaCollection(db, TODAY, NOW);

    expect(collectPaymentRow).not.toHaveBeenCalled();
    expect(noticeCalls("unconfirmed")).toHaveLength(1);
    expect(counts.notices).toBe(1);
  });

  it("never writes a payment status itself", async () => {
    passes({ a: [joined(stuck({ updatedAt: daysAgo(26) }), lease())], enabled: false });
    await runSepaCollection(db, TODAY, NOW);
    // The collection service and the webhook own payment state. This worker
    // issues no UPDATE of its own, on any pass.
    expect(updateCount).toBe(0);
  });

  it("keeps going when one row's resume throws", async () => {
    collectPaymentRow.mockImplementation(async (_db, input) => {
      if (input.paymentId === "pay-1") throw new Error("GoCardless timeout");
      return { kind: "submitted", gocardlessPaymentId: "PM2", chargeDate: null };
    });
    passes({
      a: [joined(stuck(), lease()), joined(stuck({ id: "pay-2" }), lease())],
      enabled: false,
    });

    const counts = await runSepaCollection(db, TODAY, NOW);

    expect(counts.errors).toBe(1);
    expect(counts.resumed).toBe(1);
    expect(collectPaymentRow).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------
// Pass B: collect
// ---------------------------------------------------------------------------

describe("Pass B: collecting pending rent", () => {
  beforeEach(() => {
    process.env.SEPA_AUTO_COLLECT = "true";
  });

  it("submits a candidate exactly once, from pending", async () => {
    passes({ b: [joined(payment(), lease())], enabled: true });
    const counts = await runSepaCollection(db, TODAY, NOW);

    expect(collectPaymentRow).toHaveBeenCalledTimes(1);
    expect(collectPaymentRow.mock.calls[0]![1]).toMatchObject({
      paymentId: "pay-1",
      leaseId: "lease-1",
      ownerId: "owner-1",
      mandateId: "MD0001",
      amount: "1045.00",
      dueDate: shift(3),
      from: "pending",
    });
    expect(counts.submitted).toBe(1);
  });

  it("re-checks the candidate rule in code and skips a row the SQL should not have returned", async () => {
    passes({ b: [joined(payment({ status: "paid" }), lease())], enabled: true });
    const counts = await runSepaCollection(db, TODAY, NOW);

    expect(collectPaymentRow).not.toHaveBeenCalled();
    expect(counts.skipped).toBe(1);
  });

  it("notifies instead of debiting when the lease has no mandate", async () => {
    passes({ b: [joined(payment(), lease({ gocardlessMandateId: null }))], enabled: true });
    const counts = await runSepaCollection(db, TODAY, NOW);

    expect(collectPaymentRow).not.toHaveBeenCalled();
    expect(noticeCalls("missing")).toHaveLength(1);
    expect(counts.notices).toBe(1);
  });

  it("does not repeat the missing-mandate notice for a row already stamped", async () => {
    passes({
      b: [
        joined(
          payment({ landlordMandateNotifiedAt: daysAgo(1) }),
          lease({ gocardlessMandateId: null }),
        ),
      ],
      enabled: true,
    });
    await runSepaCollection(db, TODAY, NOW);
    expect(sendMandateNotice).not.toHaveBeenCalled();
  });

  it("notifies when the mandate is dead", async () => {
    collectPaymentRow.mockImplementation(async () => ({
      kind: "mandate_unusable",
      usability: "dead",
      mandateStatus: "cancelled",
    }));
    passes({ b: [joined(payment(), lease())], enabled: true });
    const counts = await runSepaCollection(db, TODAY, NOW);

    expect(noticeCalls("dead")).toHaveLength(1);
    expect(counts.notices).toBe(1);
    expect(counts.submitted).toBe(0);
  });

  for (const usability of ["not_ready", "unknown"] as const) {
    it(`says nothing when the mandate is ${usability}, because it may yet work`, async () => {
      collectPaymentRow.mockImplementation(async () => ({
        kind: "mandate_unusable",
        usability,
        mandateStatus: usability,
      }));
      passes({ b: [joined(payment(), lease())], enabled: true });
      await runSepaCollection(db, TODAY, NOW);
      expect(sendMandateNotice).not.toHaveBeenCalled();
    });
  }

  it("counts an uncertain outcome without notifying or retrying it", async () => {
    collectPaymentRow.mockImplementation(async () => ({ kind: "uncertain" }));
    passes({ b: [joined(payment(), lease())], enabled: true });
    const counts = await runSepaCollection(db, TODAY, NOW);

    expect(counts.submitted).toBe(0);
    expect(sendMandateNotice).not.toHaveBeenCalled();
    expect(collectPaymentRow).toHaveBeenCalledTimes(1);
  });

  it("keeps going when one row's collect throws", async () => {
    collectPaymentRow.mockImplementation(async (_db, input) => {
      if (input.paymentId === "pay-1") throw new Error("boom");
      return { kind: "submitted", gocardlessPaymentId: "PM2", chargeDate: null };
    });
    passes({
      b: [joined(payment(), lease()), joined(payment({ id: "pay-2" }), lease())],
      enabled: true,
    });

    const counts = await runSepaCollection(db, TODAY, NOW);

    expect(counts.errors).toBe(1);
    expect(counts.submitted).toBe(1);
    expect(collectPaymentRow).toHaveBeenCalledTimes(2);
  });

  it("does not debit when the property's owner cannot be resolved", async () => {
    ownerOfProperty.mockImplementation(async () => null);
    passes({ b: [joined(payment(), lease())], enabled: true });
    const counts = await runSepaCollection(db, TODAY, NOW);

    expect(collectPaymentRow).not.toHaveBeenCalled();
    expect(counts.errors).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Pass C: the one automatic retry
// ---------------------------------------------------------------------------

describe("Pass C: retrying a failed debit once", () => {
  const failed = (over: Partial<Row> = {}) =>
    payment({
      status: "failed",
      gocardlessPaymentId: "PM-failed",
      dueDate: shift(-10),
      updatedAt: daysAgo(5),
      ...over,
    });

  beforeEach(() => {
    process.env.SEPA_AUTO_COLLECT = "true";
  });

  it("retries a row that is old enough, once, marked automatic", async () => {
    passes({ c: [joined(failed(), lease())], enabled: true });
    const counts = await runSepaCollection(db, TODAY, NOW);

    expect(retryFailedDebit).toHaveBeenCalledTimes(1);
    expect(retryFailedDebit.mock.calls[0]![1]).toMatchObject({
      paymentId: "pay-1",
      ownerId: "owner-1",
      gocardlessPaymentId: "PM-failed",
      automatic: true,
    });
    expect(counts.retried).toBe(1);
  });

  it("waits the full delay", async () => {
    expect(SEPA_AUTO_RETRY_DELAY_DAYS).toBe(4);
    passes({ c: [joined(failed({ updatedAt: daysAgo(2) }), lease())], enabled: true });
    await runSepaCollection(db, TODAY, NOW);
    expect(retryFailedDebit).not.toHaveBeenCalled();
  });

  it("never retries a row that already used its automatic retry", async () => {
    passes({ c: [joined(failed({ sepaAutoRetriedAt: daysAgo(9) }), lease())], enabled: true });
    await runSepaCollection(db, TODAY, NOW);
    expect(retryFailedDebit).not.toHaveBeenCalled();
  });

  it("never retries a zero-amount row", async () => {
    passes({ c: [joined(failed({ amount: "0.00" }), lease())], enabled: true });
    await runSepaCollection(db, TODAY, NOW);
    expect(retryFailedDebit).not.toHaveBeenCalled();
  });

  it("never retries a row without a GoCardless payment to retry", async () => {
    passes({ c: [joined(failed({ gocardlessPaymentId: null }), lease())], enabled: true });
    await runSepaCollection(db, TODAY, NOW);
    expect(retryFailedDebit).not.toHaveBeenCalled();
  });

  it("picks exactly what willAutoRetryFailedDebit picks", async () => {
    // The shared boundary with plan 20: plan 20 reminds every failed row for
    // which that predicate is false. A row it refuses must not be retried here.
    passes({
      c: [
        joined(failed({ isIgnored: true }), lease()),
        joined(failed({ dueDate: shift(-61) }), lease()),
        joined(failed({ status: "pending" }), lease()),
        joined(failed(), lease({ status: "terminated" })),
        joined(failed(), lease({ paymentMethod: "bank_transfer" })),
        joined(failed(), lease({ gocardlessMandateId: null })),
      ],
      enabled: true,
    });
    await runSepaCollection(db, TODAY, NOW);
    expect(retryFailedDebit).not.toHaveBeenCalled();
  });

  it("keeps going when one retry throws", async () => {
    retryFailedDebit.mockImplementation(async (_db, input) => {
      if (input.paymentId === "pay-1") throw new Error("boom");
      return { kind: "retried" };
    });
    passes({
      c: [joined(failed(), lease()), joined(failed({ id: "pay-2" }), lease())],
      enabled: true,
    });

    const counts = await runSepaCollection(db, TODAY, NOW);

    expect(counts.errors).toBe(1);
    expect(counts.retried).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Pass D: a failed debit with nothing left to debit on
// ---------------------------------------------------------------------------

describe("Pass D: a failed debit on a lease whose mandate is gone", () => {
  const orphan = (over: Partial<Row> = {}) =>
    payment({
      status: "failed",
      gocardlessPaymentId: "PM-failed",
      dueDate: shift(-8),
      updatedAt: daysAgo(8),
      ...over,
    });

  it("tells the landlord, with the flag off", async () => {
    passes({ d: [joined(orphan(), lease({ gocardlessMandateId: null }))], enabled: false });
    const counts = await runSepaCollection(db, TODAY, NOW);

    expect(noticeCalls("missing")).toHaveLength(1);
    expect(sendMandateNotice.mock.calls[0]![2]).toEqual({ guard: "since_last_change" });
    expect(retryFailedDebit).not.toHaveBeenCalled();
    expect(counts.notices).toBe(1);
  });

  it("tells the landlord, with the flag on", async () => {
    process.env.SEPA_AUTO_COLLECT = "true";
    passes({ d: [joined(orphan(), lease({ gocardlessMandateId: null }))], enabled: true });
    const counts = await runSepaCollection(db, TODAY, NOW);

    expect(noticeCalls("missing")).toHaveLength(1);
    expect(counts.notices).toBe(1);
    expect(retryFailedDebit).not.toHaveBeenCalled();
  });

  it("leaves a row too old to collect alone", async () => {
    passes({
      d: [joined(orphan({ dueDate: shift(-61) }), lease({ gocardlessMandateId: null }))],
      enabled: false,
    });
    await runSepaCollection(db, TODAY, NOW);
    expect(sendMandateNotice).not.toHaveBeenCalled();
  });

  it("keeps going when one notice throws", async () => {
    sendMandateNotice.mockImplementation(async (_db, input) => {
      if (input.paymentId === "pay-1") throw new Error("db down");
      return true;
    });
    passes({
      d: [
        joined(orphan(), lease({ gocardlessMandateId: null })),
        joined(orphan({ id: "pay-2" }), lease({ gocardlessMandateId: null })),
      ],
      enabled: false,
    });

    const counts = await runSepaCollection(db, TODAY, NOW);

    expect(counts.errors).toBe(1);
    expect(counts.notices).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Scheduling
// ---------------------------------------------------------------------------

describe("setupSepaCollectionSchedule", () => {
  it("replaces existing repeatables and schedules 07:00 in the scheduling timezone", async () => {
    mockGetRepeatableJobs.mockImplementation(async () => [{ key: "old-key" }]);

    await setupSepaCollectionSchedule();

    expect(mockRemoveRepeatableByKey).toHaveBeenCalledWith("old-key");
    expect(mockAdd).toHaveBeenCalledTimes(1);
    const opts = mockAdd.mock.calls[0]![2] as { repeat: { pattern: string; tz: string } };
    expect(opts.repeat.pattern).toBe("0 7 * * *");
    expect(opts.repeat.tz).toBe("Europe/Brussels");
  });
});
