/**
 * Phase 11.1 Plan 13 - merging the duplicate rows the old lease-scoped
 * /collect endpoint left behind (PAY-04, D-30).
 *
 * The old endpoint took a lease id rather than a payment row, so it could not
 * find the pending expected row and inserted a second one carrying the
 * GoCardless id and no notes. The month-level dedupe then sees that row and
 * the rent generator's reset never removes it, so the month's real rent row
 * stays pending forever while the webhook settles the stray.
 *
 * What is pinned here, in order of how much damage the absence would do:
 * a default run issues zero writes; an unknown argument reads nothing at all;
 * the merge happens inside one transaction in an order that never leaves a
 * child row pointing at a deleted payment; the surviving row is only written
 * while it is still pending, and a lost race rolls the pair back with the
 * collect row still present; and anything the script cannot read with
 * confidence (two candidates either way, a shared GoCardless id, a surviving
 * row that is not pending) is reported for a human instead of guessed.
 *
 * Fixture ids are invented. Plan 01's production checks came back unknown, so
 * the collect-side statuses are covered one by one rather than assumed.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

type WriteKind =
  | "update"
  | "delete"
  | "insert"
  | "BEGIN"
  | "COMMIT"
  | "ROLLBACK";

interface WriteCall {
  kind: WriteKind;
  table: string;
  set?: Record<string, unknown> | null;
  where?: unknown;
}

/** Every write the script attempted, in the order it attempted them. */
const writes: WriteCall[] = [];
let selectCount = 0;
/** Read results, oldest first: the settable queue of apiTokens.test.ts. */
let resultQueue: unknown[][] = [];
/** Lets a test make one update report zero affected rows. */
let affectedFor: ((call: WriteCall) => number) | null = null;

function nextRead(): unknown[] {
  return resultQueue.length ? (resultQueue.shift() as unknown[]) : [];
}

function tableOf(t: unknown): string {
  return (t as { _table?: string } | null)?._table ?? "unknown";
}

/**
 * A Drizzle-shaped chain. Without a call it is a read and resolves from the
 * queue; with one it is a write, records set/where, and resolves the
 * [ResultSetHeader] shape mysql2 returns so affectedRows can be read.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function chainable(call?: WriteCall): any {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const target: any = function () {};
  const settle = (): Promise<unknown> =>
    call
      ? Promise.resolve([{ affectedRows: affectedFor ? affectedFor(call) : 1 }])
      : Promise.resolve(nextRead());

  return new Proxy(target, {
    get(_t, prop: string) {
      if (prop === "then" || prop === "catch" || prop === "finally") {
        const r = settle();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return (r as any)[prop].bind(r);
      }
      if (prop === "set") {
        return (v: Record<string, unknown>) => {
          if (call) call.set = v;
          return chainable(call);
        };
      }
      if (prop === "where") {
        return (c: unknown) => {
          if (call) call.where = c;
          return chainable(call);
        };
      }
      return () => chainable(call);
    },
  });
}

function recorder(): {
  update: (t: unknown) => unknown;
  delete: (t: unknown) => unknown;
  insert: (t: unknown) => unknown;
} {
  const push = (kind: WriteKind, t: unknown): unknown => {
    const call: WriteCall = { kind, table: tableOf(t), set: null, where: null };
    writes.push(call);
    return chainable(call);
  };
  return {
    update: (t: unknown) => push("update", t),
    delete: (t: unknown) => push("delete", t),
    insert: (t: unknown) => push("insert", t),
  };
}

const fakeTx = recorder();

const fakeDb = {
  select: () => {
    selectCount++;
    return chainable();
  },
  ...recorder(),
  transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
    writes.push({ kind: "BEGIN", table: "-" });
    try {
      const out = await fn(fakeTx);
      writes.push({ kind: "COMMIT", table: "-" });
      return out;
    } catch (err) {
      writes.push({ kind: "ROLLBACK", table: "-" });
      throw err;
    }
  },
};

vi.mock("@rentular/db", () => ({
  getDb: vi.fn(() => fakeDb),
  payments: {
    _table: "payments",
    id: "payments.id",
    leaseId: "payments.lease_id",
    status: "payments.status",
    amount: "payments.amount",
    dueDate: "payments.due_date",
    paidDate: "payments.paid_date",
    notes: "payments.notes",
    method: "payments.method",
    gocardlessPaymentId: "payments.gocardless_payment_id",
    updatedAt: "payments.updated_at",
  },
  paymentReminders: {
    _table: "payment_reminders",
    id: "payment_reminders.id",
    paymentId: "payment_reminders.payment_id",
  },
  paymentAllocations: {
    _table: "payment_allocations",
    id: "payment_allocations.id",
    paymentId: "payment_allocations.payment_id",
  },
  bankStatements: {
    _table: "bank_statements",
    id: "bank_statements.id",
    matchedPaymentId: "bank_statements.matched_payment_id",
  },
}));

vi.mock("drizzle-orm", () => ({
  eq: (col: unknown, val: unknown) => ({ op: "eq", col, val }),
  and: (...conds: unknown[]) => ({ op: "and", conds }),
  inArray: (col: unknown, val: unknown) => ({ op: "inArray", col, val }),
  isNotNull: (col: unknown) => ({ op: "isNotNull", col }),
  isNull: (col: unknown) => ({ op: "isNull", col }),
}));

import {
  planMerge,
  run,
  main,
  type CandidateRow,
} from "../mergeCollectDuplicates";

const RENT_NOTE = "auto-generated expected payment";
const WEBHOOK_NOTE = "Auto-created from webhook - amount unknown, needs review";
const DEPOSIT_NOTE = "auto-generated deposit";

/** A row the old /collect endpoint inserted: GoCardless id, no notes. */
function collect(over: Partial<CandidateRow> = {}): CandidateRow {
  return {
    id: "c-1",
    leaseId: "lease-1",
    status: "processing",
    amount: "850.00",
    dueDate: "2026-12-02",
    notes: null,
    method: "gocardless",
    gocardlessPaymentId: "gc-1",
    paidDate: null,
    ...over,
  };
}

/** The real rent row the generator made for that month. */
function expected(over: Partial<CandidateRow> = {}): CandidateRow {
  return {
    id: "e-1",
    leaseId: "lease-1",
    status: "pending",
    amount: "850.00",
    dueDate: "2026-12-05",
    notes: RENT_NOTE,
    method: "gocardless",
    gocardlessPaymentId: null,
    paidDate: null,
    ...over,
  };
}

let logged: string[] = [];
const log = (line: string): void => {
  logged.push(line);
};

beforeEach(() => {
  writes.length = 0;
  selectCount = 0;
  resultQueue = [];
  affectedFor = null;
  logged = [];
});

function writeKinds(): WriteKind[] {
  return writes.map((w) => w.kind);
}

describe("planMerge", () => {
  it("pairs one collect row with the one expected row of its lease month", () => {
    const plan = planMerge([collect(), expected()]);

    expect(plan.merges).toEqual([
      {
        collectId: "c-1",
        expectedId: "e-1",
        amountDiffers: false,
        collectStatus: "processing",
      },
    ]);
    expect(plan.ambiguous).toEqual([]);
    expect(plan.orphans).toEqual([]);
    expect(plan.sharedGcIds).toEqual([]);
  });

  it("pairs on the calendar month, not the day, and orphans a collect row from another month", () => {
    const sameMonth = planMerge([
      collect({ dueDate: "2026-12-02" }),
      expected({ dueDate: "2026-12-05" }),
    ]);
    expect(sameMonth.merges).toHaveLength(1);

    const otherMonth = planMerge([
      collect({ dueDate: "2026-11-30" }),
      expected({ dueDate: "2026-12-05" }),
    ]);
    expect(otherMonth.merges).toEqual([]);
    expect(otherMonth.orphans).toEqual(["c-1"]);
  });

  it("refuses a month that holds two expected rows", () => {
    const plan = planMerge([
      collect(),
      expected({ id: "e-1" }),
      expected({ id: "e-2", dueDate: "2026-12-20" }),
    ]);

    expect(plan.merges).toEqual([]);
    expect(plan.ambiguous).toEqual([
      {
        collectId: "c-1",
        reason: "more than one expected row in this lease month",
      },
    ]);
  });

  it("refuses both collect rows when two of them share one expected row", () => {
    const plan = planMerge([
      collect({ id: "c-1", gocardlessPaymentId: "gc-1" }),
      collect({ id: "c-2", gocardlessPaymentId: "gc-2" }),
      expected(),
    ]);

    expect(plan.merges).toEqual([]);
    expect(plan.ambiguous.map((a) => a.collectId).sort()).toEqual([
      "c-1",
      "c-2",
    ]);
    for (const a of plan.ambiguous) {
      expect(a.reason).toBe("more than one collect row for this expected row");
    }
  });

  it("never treats a webhook review row or a deposit row as either side", () => {
    const plan = planMerge([
      collect({ id: "w-1", notes: WEBHOOK_NOTE, gocardlessPaymentId: "gc-w" }),
      expected({ id: "d-1", notes: DEPOSIT_NOTE, gocardlessPaymentId: null }),
    ]);

    expect(plan.merges).toEqual([]);
    expect(plan.orphans).toEqual([]);
    expect(plan.ambiguous).toEqual([]);

    // Neither can stand in as the surviving row for a real collect row.
    const withCollect = planMerge([
      collect(),
      expected({ id: "w-1", notes: WEBHOOK_NOTE, gocardlessPaymentId: "gc-w" }),
      expected({ id: "d-1", notes: DEPOSIT_NOTE, gocardlessPaymentId: null }),
    ]);
    expect(withCollect.merges).toEqual([]);
    expect(withCollect.orphans).toEqual(["c-1"]);
  });

  it("flags a pair whose amounts differ by a cent and leaves an equal pair unflagged", () => {
    const differs = planMerge([
      collect({ amount: "850.01" }),
      expected({ amount: "850.00" }),
    ]);
    expect(differs.merges[0].amountDiffers).toBe(true);

    const same = planMerge([
      collect({ amount: "850.00" }),
      expected({ amount: "850.0" }),
    ]);
    expect(same.merges[0].amountDiffers).toBe(false);
  });

  it("merges a collect row in any status and records which one", () => {
    const statuses = ["processing", "paid", "failed", "cancelled"] as const;
    const rows: CandidateRow[] = [];
    statuses.forEach((status, i) => {
      rows.push(
        collect({
          id: `c-${i}`,
          leaseId: `lease-${i}`,
          status,
          gocardlessPaymentId: `gc-${i}`,
        }),
      );
      rows.push(expected({ id: `e-${i}`, leaseId: `lease-${i}` }));
    });

    const plan = planMerge(rows);

    expect(plan.merges).toHaveLength(4);
    expect(plan.merges.map((m) => m.collectStatus)).toEqual([...statuses]);
  });

  it("reports two rows sharing one GoCardless id and touches neither", () => {
    const plan = planMerge([
      collect({ id: "c-1", leaseId: "lease-1", gocardlessPaymentId: "gc-x" }),
      expected({ id: "e-1", leaseId: "lease-1" }),
      collect({ id: "c-2", leaseId: "lease-2", gocardlessPaymentId: "gc-x" }),
      expected({ id: "e-2", leaseId: "lease-2" }),
    ]);

    expect(plan.sharedGcIds).toEqual(["gc-x"]);
    expect(plan.merges).toEqual([]);
    expect(plan.orphans).toEqual([]);
  });

  it("refuses a pair whose surviving row is no longer pending", () => {
    const plan = planMerge([collect(), expected({ status: "paid" })]);

    expect(plan.merges).toEqual([]);
    expect(plan.ambiguous).toEqual([
      { collectId: "c-1", reason: "expected row is not pending (status paid)" },
    ]);
  });

  it("refuses a pair whose surviving row already carries a GoCardless id", () => {
    const plan = planMerge([
      collect(),
      expected({ gocardlessPaymentId: "gc-2" }),
    ]);

    expect(plan.merges).toEqual([]);
    expect(plan.ambiguous).toEqual([
      {
        collectId: "c-1",
        reason: "expected row already carries a GoCardless payment id",
      },
    ]);
  });

  it("ignores a repeated row: the two reads overlap by design", () => {
    const c = collect();
    const e = expected();

    const plan = planMerge([c, e, c, e]);

    expect(plan.merges).toHaveLength(1);
  });
});

describe("run, dry run", () => {
  /** Two leases, each with one stray collect row and its real rent row. */
  const twoPairs = (): void => {
    resultQueue = [
      [
        collect({ id: "c-1", leaseId: "lease-1", gocardlessPaymentId: "gc-1" }),
        collect({ id: "c-2", leaseId: "lease-2", gocardlessPaymentId: "gc-2" }),
      ],
      [
        expected({ id: "e-1", leaseId: "lease-1" }),
        expected({ id: "e-2", leaseId: "lease-2" }),
      ],
    ];
  };

  it("writes nothing and says so on its first line", async () => {
    twoPairs();

    const plan = await run({ apply: false, log });

    expect(writes).toHaveLength(0);
    expect(logged[0]).toBe("DRY RUN: nothing will be written");
    expect(plan.merges).toHaveLength(2);
  });

  it("names both sides of every pair it would merge", async () => {
    twoPairs();

    await run({ apply: false, log });

    expect(logged).toContain("would merge c-1 into e-1 (status processing)");
    expect(logged).toContain("would merge c-2 into e-2 (status processing)");
    expect(logged[logged.length - 1]).toBe(
      "2 to merge, 0 ambiguous, 0 orphan collect rows, 0 shared GoCardless ids",
    );
  });

  it("marks a pair whose amounts differ and says what applying would do", async () => {
    resultQueue = [
      [collect({ amount: "900.00" })],
      [expected({ amount: "850.00" })],
    ];

    await run({ apply: false, log });

    expect(logged).toContain(
      "would merge c-1 into e-1 (status processing) AMOUNT DIFFERS: check this pair",
    );
    expect(logged.some((l) => l.startsWith("note: AMOUNT DIFFERS"))).toBe(true);
  });

  it("reads nothing twice and reports zero when no row carries a GoCardless id", async () => {
    resultQueue = [[]];

    const plan = await run({ apply: false, log });

    expect(selectCount).toBe(1);
    expect(plan.merges).toEqual([]);
    expect(logged[logged.length - 1]).toBe(
      "0 to merge, 0 ambiguous, 0 orphan collect rows, 0 shared GoCardless ids",
    );
  });

  it("prints no GoCardless payment id, amount or note in any line", async () => {
    resultQueue = [
      [collect({ amount: "900.00", gocardlessPaymentId: "gc-secret" })],
      [expected({ amount: "850.00" })],
    ];

    await run({ apply: false, log });

    for (const line of logged) {
      expect(line).not.toContain("gc-secret");
      expect(line).not.toContain("900.00");
      expect(line).not.toContain("850.00");
      expect(line).not.toContain(RENT_NOTE);
    }
  });
});

describe("run, apply", () => {
  const onePair = (over: Partial<CandidateRow> = {}): void => {
    resultQueue = [[collect(over)], [expected()]];
  };

  it("re-points the children, clears the collect row, writes the survivor, then deletes, all in one transaction", async () => {
    onePair();

    await run({ apply: true, log });

    expect(writeKinds()).toEqual([
      "BEGIN",
      "update",
      "update",
      "update",
      "update",
      "update",
      "delete",
      "COMMIT",
    ]);
    expect(writes.map((w) => w.table)).toEqual([
      "-",
      "payment_allocations",
      "payment_reminders",
      "bank_statements",
      "payments",
      "payments",
      "payments",
      "-",
    ]);
    expect(logged[0]).toBe("APPLY: changes will be written");
    expect(logged).toContain("merged c-1 into e-1 (status processing)");
  });

  it("moves all three child references onto the surviving row", async () => {
    onePair();

    await run({ apply: true, log });

    expect(writes[1].set).toEqual({ paymentId: "e-1" });
    expect(writes[2].set).toEqual({ paymentId: "e-1" });
    expect(writes[3].set).toEqual({ matchedPaymentId: "e-1" });
    for (const call of writes.slice(1, 4)) {
      expect(JSON.stringify(call.where)).toContain("c-1");
    }
  });

  it("clears the GoCardless id from the collect row before writing it onto the survivor", async () => {
    onePair({ status: "paid", paidDate: "2026-12-04" });

    await run({ apply: true, log });

    expect(writes[4].table).toBe("payments");
    expect(writes[4].set).toEqual({ gocardlessPaymentId: null });

    expect(writes[5].set).toMatchObject({
      gocardlessPaymentId: "gc-1",
      status: "paid",
      paidDate: "2026-12-04",
    });
    expect(writes[5].set?.updatedAt).toBeInstanceOf(Date);
  });

  it("guards the survivor's update on it still being pending", async () => {
    onePair();

    await run({ apply: true, log });

    const where = JSON.stringify(writes[5].where);
    expect(where).toContain("payments.status");
    expect(where).toContain("pending");
    expect(where).toContain("e-1");
  });

  it("leaves the survivor's amount alone when the amounts agree", async () => {
    onePair();

    await run({ apply: true, log });

    expect(writes[5].set).not.toHaveProperty("amount");
  });

  it("takes the collect row's amount when they differ, because that is what the bank debited", async () => {
    resultQueue = [
      [collect({ amount: "900.00" })],
      [expected({ amount: "850.00" })],
    ];

    await run({ apply: true, log });

    expect(writes[5].set).toMatchObject({ amount: "900.00" });
    expect(logged).toContain(
      "merged c-1 into e-1 (status processing) AMOUNT DIFFERS: check this pair",
    );
  });

  it("rolls the pair back and keeps the collect row when the survivor is no longer pending", async () => {
    onePair();
    // The survivor's guarded update is the only one that reports nothing.
    affectedFor = (call) =>
      call.kind === "update" &&
      call.table === "payments" &&
      call.set !== null &&
      "status" in (call.set as Record<string, unknown>)
        ? 0
        : 1;

    const plan = await run({ apply: true, log });

    expect(writeKinds()).not.toContain("delete");
    expect(writeKinds()[writeKinds().length - 1]).toBe("ROLLBACK");
    expect(plan.failed).toEqual([
      { collectId: "c-1", reason: "expected row is not pending" },
    ]);
    expect(logged).toContain("skipped c-1: expected row is not pending");
  });

  it("carries on with the next pair after one fails", async () => {
    resultQueue = [
      [
        collect({ id: "c-1", leaseId: "lease-1", gocardlessPaymentId: "gc-1" }),
        collect({ id: "c-2", leaseId: "lease-2", gocardlessPaymentId: "gc-2" }),
      ],
      [
        expected({ id: "e-1", leaseId: "lease-1" }),
        expected({ id: "e-2", leaseId: "lease-2" }),
      ],
    ];
    let guarded = 0;
    affectedFor = (call) => {
      const isGuarded =
        call.kind === "update" &&
        call.table === "payments" &&
        call.set !== null &&
        "status" in (call.set as Record<string, unknown>);
      if (!isGuarded) return 1;
      guarded++;
      return guarded === 1 ? 0 : 1;
    };

    const plan = await run({ apply: true, log });

    expect(plan.failed.map((f) => f.collectId)).toEqual(["c-1"]);
    expect(writes.filter((w) => w.kind === "delete")).toHaveLength(1);
    expect(logged).toContain("merged c-2 into e-2 (status processing)");
  });

  it("writes nothing for an ambiguous, orphan or shared row", async () => {
    resultQueue = [
      [
        collect({
          id: "c-amb",
          leaseId: "lease-1",
          gocardlessPaymentId: "gc-1",
        }),
        collect({
          id: "c-orph",
          leaseId: "lease-2",
          gocardlessPaymentId: "gc-2",
        }),
        collect({
          id: "c-sh-1",
          leaseId: "lease-3",
          gocardlessPaymentId: "gc-x",
        }),
        collect({
          id: "c-sh-2",
          leaseId: "lease-4",
          gocardlessPaymentId: "gc-x",
        }),
      ],
      [
        expected({ id: "e-a", leaseId: "lease-1" }),
        expected({ id: "e-b", leaseId: "lease-1", dueDate: "2026-12-20" }),
        expected({ id: "e-3", leaseId: "lease-3" }),
        expected({ id: "e-4", leaseId: "lease-4" }),
      ],
    ];

    const plan = await run({ apply: true, log });

    expect(writes).toHaveLength(0);
    expect(plan.ambiguous).toHaveLength(1);
    expect(plan.orphans).toEqual(["c-orph"]);
    expect(plan.sharedGcIds).toEqual(["gc-x"]);
    expect(plan.merges).toEqual([]);
    expect(logged[logged.length - 1]).toBe(
      "0 to merge, 1 ambiguous, 1 orphan collect rows, 1 shared GoCardless ids",
    );
    // The shared pair's own id never reaches the terminal, only its rows.
    expect(logged.some((l) => l.includes("c-sh-1, c-sh-2"))).toBe(true);
    for (const line of logged) expect(line).not.toContain("gc-x");
  });

  it("finds nothing to do on a second run over merged data", async () => {
    // What one merged pair looks like afterwards: the collect row is gone and
    // the survivor carries the GoCardless id and the collect row's status.
    const merged = expected({
      status: "processing",
      gocardlessPaymentId: "gc-1",
    });
    resultQueue = [[merged], [merged]];

    const plan = await run({ apply: true, log });

    expect(plan.merges).toEqual([]);
    expect(plan.ambiguous).toEqual([]);
    expect(plan.orphans).toEqual([]);
    expect(plan.sharedGcIds).toEqual([]);
    expect(writes).toHaveLength(0);
    expect(logged[logged.length - 1]).toBe(
      "0 to merge, 0 ambiguous, 0 orphan collect rows, 0 shared GoCardless ids",
    );
  });
});

describe("main", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      logged.push(args.map((a) => String(a)).join(" "));
    });
  });

  it("reads nothing and exits 2 on an argument that is not --apply", async () => {
    for (const argv of [["--dry-run"], ["--force"], ["--apply", "--force"]]) {
      writes.length = 0;
      selectCount = 0;

      const code = await main(argv);

      expect(code).toBe(2);
      expect(selectCount).toBe(0);
      expect(writes).toHaveLength(0);
    }
    expect(logged.some((l) => l.startsWith("Usage:"))).toBe(true);
  });

  it("treats no argument as a dry run", async () => {
    resultQueue = [[collect()], [expected()]];

    const code = await main([]);

    expect(code).toBe(0);
    expect(logged[0]).toBe("DRY RUN: nothing will be written");
    expect(writes).toHaveLength(0);
  });

  it("writes only when given --apply", async () => {
    resultQueue = [[collect()], [expected()]];

    const code = await main(["--apply"]);

    expect(code).toBe(0);
    expect(logged[0]).toBe("APPLY: changes will be written");
    expect(writes.filter((w) => w.kind === "delete")).toHaveLength(1);
  });

  it("exits 1 when a pair was rolled back", async () => {
    resultQueue = [[collect()], [expected()]];
    affectedFor = (call) =>
      call.kind === "update" &&
      call.table === "payments" &&
      call.set !== null &&
      "status" in (call.set as Record<string, unknown>)
        ? 0
        : 1;

    const code = await main(["--apply"]);

    expect(code).toBe(1);
  });
});
