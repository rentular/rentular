import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  decideRemainderRows,
  REMAINDER_LOOKBACK_MONTHS,
  sweepMonths,
  sweepRemainderRows,
  unbilledArrearsMonths,
  type OpenMonthRow,
} from "../remainderRows";
import { monthSettlement, rowIdsForMonth, type IndexRecord, type PaidRowLike } from "../monthReceived";
import { pickPaymentForTransfer } from "../paymentPicker";
import { REMAINDER_NOTE, isRemainderNote } from "../expectedPayments";

// ---------------------------------------------------------------------------
// Database harness for sweepRemainderRows.
//
// Selects are routed by the table they read and, for payment rows, by the
// lease id in their condition, so two leases can be fed at once and a test can
// show that the sweep carries on past a lease it skipped. The result of each
// update is queued per test: a harness whose updates always resolve to [] could
// not express the row-was-claimed case.
// ---------------------------------------------------------------------------

type AnyRow = Record<string, unknown>;

const db: {
  leases: AnyRow[];
  paymentsByLease: Record<string, AnyRow[]>;
  allocations: AnyRow[];
  records: AnyRow[];
  deductions: AnyRow[];
  updateResults: unknown[][];
  updates: Array<{ set: AnyRow; where: unknown }>;
  inserts: Array<{ values: AnyRow }>;
} = {
  leases: [],
  paymentsByLease: {},
  allocations: [],
  records: [],
  deductions: [],
  updateResults: [],
  updates: [],
  inserts: [],
};

function resetDbHarness(): void {
  db.leases = [];
  db.paymentsByLease = {};
  db.allocations = [];
  db.records = [];
  db.deductions = [];
  db.updateResults = [];
  db.updates = [];
  db.inserts = [];
}

/** The value bound to `col` in a mocked eq/and condition tree, if any. */
function condValue(where: unknown, col: string): string | undefined {
  if (!where || typeof where !== "object") return undefined;
  const w = where as AnyRow;
  if (w.op === "eq" && w.col === col) return String(w.val);
  if (w.op === "and" && Array.isArray(w.conds)) {
    for (const c of w.conds) {
      const v = condValue(c, col);
      if (v !== undefined) return v;
    }
  }
  return undefined;
}

function routeSelect(table: string, where: unknown): unknown[] {
  if (table === "leases") return db.leases;
  if (table === "payments") {
    const leaseId = condValue(where, "payments.leaseId");
    return leaseId ? (db.paymentsByLease[leaseId] ?? []) : [];
  }
  if (table === "payment_allocations") return db.allocations;
  if (table === "indexation_records") return db.records;
  if (table === "rent_deductions") return db.deductions;
  return [];
}

function selectBuilder(): AnyRow {
  let table = "";
  let where: unknown = undefined;
  const result = () => routeSelect(table, where);
  const node: AnyRow = {
    from: (t: AnyRow) => {
      table = String(t.__table);
      return node;
    },
    where: (w: unknown) => {
      where = w;
      return node;
    },
    orderBy: () => node,
    limit: () => node,
    then: (onOk: (v: unknown[]) => unknown, onErr?: (e: unknown) => unknown) =>
      Promise.resolve(result()).then(onOk, onErr),
    catch: (f: (e: unknown) => unknown) => Promise.resolve(result()).catch(f),
  };
  return node;
}

const fakeDbImpl = {
  select: () => selectBuilder(),
  insert: () => ({
    values: async (v: AnyRow) => {
      db.inserts.push({ values: v });
      return [] as unknown[];
    },
  }),
  update: () => ({
    set: (s: AnyRow) => ({
      where: async (w: unknown) => {
        db.updates.push({ set: s, where: w });
        return db.updateResults.length > 0
          ? db.updateResults.shift()!
          : [{ affectedRows: 1 }];
      },
    }),
  }),
};

const fakeDb = fakeDbImpl as unknown as Parameters<typeof sweepRemainderRows>[0];

vi.mock("@rentular/db", () => {
  const table = (name: string, cols: string[]): AnyRow =>
    Object.fromEntries([...cols.map((c) => [c, `${name}.${c}`]), ["__table", name]]);
  return {
    getDb: vi.fn(() => fakeDbImpl),
    payments: table("payments", [
      "id",
      "leaseId",
      "status",
      "amount",
      "dueDate",
      "paidDate",
      "notes",
      "isIgnored",
      "method",
      "rentAmount",
      "chargesAmount",
      "updatedAt",
    ]),
    leases: table("leases", [
      "id",
      "status",
      "monthlyRent",
      "monthlyCharges",
      "paymentDay",
      "paymentMethod",
      "startDate",
      "endDate",
    ]),
    paymentAllocations: table("payment_allocations", ["leaseId", "periodMonth", "amount"]),
    indexationRecords: table("indexation_records", [
      "leaseId",
      "effectiveDate",
      "previousRent",
      "newRent",
      "status",
    ]),
    rentDeductions: table("rent_deductions", [
      "id",
      "leaseId",
      "type",
      "amount",
      "startDate",
      "endDate",
      "reason",
    ]),
    rentFreePeriods: table("rent_free_periods", ["id", "leaseId", "startDate", "endDate"]),
  };
});

vi.mock("drizzle-orm", () => ({
  eq: (col: unknown, val: unknown) => ({ op: "eq", col, val }),
  and: (...conds: unknown[]) => ({ op: "and", conds }),
  gte: (col: unknown, val: unknown) => ({ op: "gte", col, val }),
  like: (col: unknown, val: unknown) => ({ op: "like", col, val }),
  inArray: (col: unknown, val: unknown) => ({ op: "inArray", col, val }),
}));

const wilgenRecords: IndexRecord[] = [{ effectiveDate: "2026-11-01", previousRent: 900, newRent: 925 }];
const tervRecords: IndexRecord[] = [{ effectiveDate: "2026-11-01", previousRent: 780, newRent: 810 }];

type Row = PaidRowLike & { id: string };

function openRowsOf(rows: Row[], month: string): OpenMonthRow[] {
  return rows
    .filter(
      (r) =>
        (r.status === "pending" || r.status === "processing") &&
        !r.isIgnored &&
        String(r.dueDate).slice(0, 7) === month,
    )
    .map((r) => ({ id: r.id, status: r.status, amount: r.amount, notes: r.notes ?? null }));
}

function wilgen(rows: Row[]) {
  return monthSettlement({
    rows,
    allocationSum: 0,
    records: wilgenRecords,
    monthlyRent: 925,
    monthlyCharges: 0,
    deductions: [],
    month: "2026-11",
    paymentDay: 4,
  });
}

// Prod: paid 900 (the rent from before the indexation) for November 2026.
const wilgenPaid: Row = {
  id: "27ccf731-f0a3-4635-a7cf-2cb2edca1c7e",
  status: "paid",
  amount: "900.00",
  dueDate: "2026-11-04",
  paidDate: "2026-11-02",
  notes: "auto-generated expected payment",
};

describe("decideRemainderRows", () => {
  it("Wilgenstraat 65 b102: adds one pending remainder of 25", () => {
    const rows = [wilgenPaid];
    const actions = decideRemainderRows({ settlement: wilgen(rows), openRows: openRowsOf(rows, "2026-11") });
    expect(actions).toEqual([{ kind: "insert", amount: 25 }]);
  });

  it("is idempotent: an existing remainder of the right amount is left alone", () => {
    const rows: Row[] = [
      wilgenPaid,
      { id: "rem", status: "pending", amount: "25.00", dueDate: "2026-11-04", paidDate: null, notes: REMAINDER_NOTE },
    ];
    const s = wilgen(rows);
    // A pending remainder is not money received: the shortfall stays 25.
    expect(s).toMatchObject({ received: 900, shortfall: 25 });
    expect(decideRemainderRows({ settlement: s, openRows: openRowsOf(rows, "2026-11") })).toEqual([]);
  });

  it("updates the remainder when another partial payment arrives", () => {
    const rows: Row[] = [
      wilgenPaid,
      { id: "p2", status: "paid", amount: "10.00", dueDate: "2026-11-04", paidDate: "2026-11-06", notes: null },
      { id: "rem", status: "pending", amount: "25.00", dueDate: "2026-11-04", paidDate: null, notes: REMAINDER_NOTE },
    ];
    expect(decideRemainderRows({ settlement: wilgen(rows), openRows: openRowsOf(rows, "2026-11") })).toEqual([
      { kind: "update", id: "rem", amount: 15 },
    ]);
  });

  it("settles the month when the tenant pays exactly the remainder", () => {
    const pending: Row = {
      id: "rem",
      status: "pending",
      amount: "25.00",
      dueDate: "2026-11-04",
      paidDate: null,
      notes: REMAINDER_NOTE,
    };
    // The bank matcher picks the remainder for a transfer of exactly 25.
    const picked = pickPaymentForTransfer([{ id: pending.id, amount: pending.amount, dueDate: pending.dueDate, notes: pending.notes ?? null }], 25);
    expect(picked?.id).toBe("rem");
    const rows: Row[] = [wilgenPaid, { ...pending, status: "paid", paidDate: "2026-11-10" }];
    const s = wilgen(rows);
    expect(s.settled).toBe(true);
    expect(decideRemainderRows({ settlement: s, openRows: openRowsOf(rows, "2026-11") })).toEqual([]);
  });

  it("cancels a remainder that is stale because the month got settled otherwise", () => {
    const rows: Row[] = [
      wilgenPaid,
      { id: "p2", status: "paid", amount: "25.00", dueDate: "2026-11-04", paidDate: "2026-11-08", notes: null },
      { id: "rem", status: "pending", amount: "25.00", dueDate: "2026-11-04", paidDate: null, notes: REMAINDER_NOTE },
    ];
    expect(decideRemainderRows({ settlement: wilgen(rows), openRows: openRowsOf(rows, "2026-11") })).toEqual([
      { kind: "cancel", id: "rem" },
    ]);
  });

  it("Lindestraat 97: the pending 810 row already carries the reminders, no remainder", () => {
    const rows: Row[] = [
      { id: "nov", status: "pending", amount: "810.00", dueDate: "2026-11-02", paidDate: null, notes: "auto-generated expected payment" },
      { id: "bank", status: "paid", amount: "740.00", dueDate: "2026-10-29", paidDate: "2026-10-29", notes: null },
    ];
    const s = monthSettlement({
      rows,
      allocationSum: 0,
      records: tervRecords,
      monthlyRent: 810,
      monthlyCharges: 0,
      deductions: [],
      month: "2026-11",
      paymentDay: 2,
    });
    expect(s).toMatchObject({ received: 740, shortfall: 70 });
    expect(decideRemainderRows({ settlement: s, openRows: openRowsOf(rows, "2026-11") })).toEqual([]);
  });

  it("does nothing for a month with nothing received", () => {
    expect(
      decideRemainderRows({ settlement: { settled: false, received: 0, shortfall: 925 }, openRows: [] }),
    ).toEqual([]);
  });

  it("cancels a second remainder row", () => {
    const openRows: OpenMonthRow[] = [
      { id: "a", status: "pending", amount: "25.00", notes: REMAINDER_NOTE },
      { id: "b", status: "pending", amount: "25.00", notes: REMAINDER_NOTE },
    ];
    expect(
      decideRemainderRows({ settlement: { settled: false, received: 900, shortfall: 25 }, openRows }),
    ).toEqual([{ kind: "cancel", id: "b" }]);
  });
});

describe("sweepMonths", () => {
  const lease = { startDate: "2025-01-01", endDate: null, paymentDay: 4 };

  it("includes the current month once its due date has passed", () => {
    const months = sweepMonths(lease, "2026-11-05");
    expect(months[0]).toBe("2026-11");
    expect(months).toHaveLength(7);
    expect(months[6]).toBe("2026-05");
  });

  it("leaves the current month out on its due day", () => {
    expect(sweepMonths(lease, "2026-11-04")[0]).toBe("2026-10");
  });

  it("skips months before the lease starts", () => {
    expect(sweepMonths({ ...lease, startDate: "2026-09-01" }, "2026-11-05")).toEqual([
      "2026-11",
      "2026-10",
      "2026-09",
    ]);
  });

  it("skips months after a sane end date", () => {
    expect(sweepMonths({ ...lease, endDate: "2026-10-31" }, "2026-11-05")[0]).toBe("2026-10");
  });
});

describe("remainder rows and reminder history", () => {
  it("shares the reminder history of the month's paid row", () => {
    const rows: Row[] = [
      wilgenPaid,
      { id: "rem", status: "pending", amount: "25.00", dueDate: "2026-11-04", paidDate: null, notes: REMAINDER_NOTE },
      { id: "oct", status: "paid", amount: "900.00", dueDate: "2026-10-04", paidDate: "2026-10-02", notes: null },
    ];
    expect(rowIdsForMonth(rows, "2026-11", 4).sort()).toEqual(["27ccf731-f0a3-4635-a7cf-2cb2edca1c7e", "rem"]);
  });

  it("does not let a small older remainder swallow a later full rent transfer", () => {
    const pending = [
      { id: "rem", amount: "25.00", dueDate: "2026-11-04", notes: REMAINDER_NOTE },
      { id: "dec", amount: "925.00", dueDate: "2026-12-04", notes: "auto-generated expected payment" },
    ];
    // 900 is neither 25 nor 925: no overpayment pick of the remainder.
    expect(pickPaymentForTransfer(pending, 900)).toBeNull();
    expect(pickPaymentForTransfer(pending, 925)?.id).toBe("dec");
  });

  it("recognises the marker", () => {
    expect(isRemainderNote(REMAINDER_NOTE)).toBe(true);
    expect(isRemainderNote(`${REMAINDER_NOTE}\nAuto-assigned by IBAN match`)).toBe(true);
    expect(isRemainderNote("auto-generated expected payment")).toBe(false);
    expect(isRemainderNote(null)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// D-37: the sweep looks back REMAINDER_LOOKBACK_MONTHS months, but a
// commercial indexation may legitimately start up to about twelve months back.
// Months older than the lookback get no remainder row at all, so that money is
// never billed, collected or chased. unbilledArrearsMonths counts them so the
// indexation apply result can say so. It changes nothing.
// ---------------------------------------------------------------------------

describe("unbilledArrearsMonths (D-37)", () => {
  const TODAY = "2026-11-29";
  const EFFECTIVE = "2025-12-05";

  const arrearsRecords: IndexRecord[] = [
    { effectiveDate: EFFECTIVE, previousRent: 1000, newRent: 1045 },
  ];

  const commercialLease = {
    monthlyRent: "1045.00",
    monthlyCharges: "50.00",
    paymentDay: 5,
    startDate: "2025-01-01",
    endDate: null as string | null,
  };

  const PAID_MONTHS = [
    "2025-12",
    "2026-01",
    "2026-02",
    "2026-03",
    "2026-04",
    "2026-05",
    "2026-06",
    "2026-07",
    "2026-08",
    "2026-09",
    "2026-10",
  ];

  /** One paid row per month, each for 1000 rent plus 50 charges: the old rent. */
  function paidAtOldRent(): Row[] {
    return PAID_MONTHS.map((m) => ({
      id: `p-${m}`,
      status: "paid",
      amount: "1050.00",
      dueDate: `${m}-05`,
      paidDate: `${m}-03`,
      notes: "auto-generated expected payment",
      isIgnored: false,
    }));
  }

  function count(over: Partial<Parameters<typeof unbilledArrearsMonths>[0]> = {}): string[] {
    return unbilledArrearsMonths({
      lease: commercialLease,
      rows: paidAtOldRent(),
      allocations: [],
      records: arrearsRecords,
      deductions: [],
      effectiveDate: EFFECTIVE,
      today: TODAY,
      ...over,
    });
  }

  it("counts the five months of a back-dated commercial indexation the sweep cannot reach", () => {
    // The sweep covers 2026-05 to 2026-11, so everything from the effective
    // month up to 2026-04 is short by 45 and will never be billed.
    expect(count()).toEqual(["2025-12", "2026-01", "2026-02", "2026-03", "2026-04"]);
  });

  it("leaves out a month that was never paid, because its open row is raised by the apply", () => {
    const rows = paidAtOldRent().filter((r) => r.id !== "p-2026-01");
    rows.push({
      id: "jan-open",
      status: "pending",
      amount: "1095.00",
      dueDate: "2026-01-05",
      paidDate: null,
      notes: "auto-generated expected payment",
      isIgnored: false,
    });
    expect(count({ rows })).toEqual(["2025-12", "2026-02", "2026-03", "2026-04"]);
  });

  it("leaves out a month already paid at the new rent", () => {
    const rows = paidAtOldRent().map((r) =>
      r.id === "p-2026-02" ? { ...r, amount: "1095.00" } : r,
    );
    expect(count({ rows })).toEqual(["2025-12", "2026-01", "2026-03", "2026-04"]);
  });

  it("returns nothing for a residential indexation effective three months back", () => {
    expect(
      count({
        effectiveDate: "2026-09-05",
        records: [{ effectiveDate: "2026-09-05", previousRent: 1000, newRent: 1045 }],
      }),
    ).toEqual([]);
  });

  it("leaves out months whose due date falls before the effective date", () => {
    expect(count({ effectiveDate: "2025-12-20" })).toEqual([
      "2026-01",
      "2026-02",
      "2026-03",
      "2026-04",
    ]);
  });

  it("leaves out months before the lease starts", () => {
    expect(count({ lease: { ...commercialLease, startDate: "2026-03-01" } })).toEqual([
      "2026-03",
      "2026-04",
    ]);
  });

  it("never returns a month the sweep itself covers", () => {
    const swept = sweepMonths(commercialLease, TODAY);
    const unbilled = count();
    expect(swept.length).toBeGreaterThan(0);
    for (const m of unbilled) expect(swept).not.toContain(m);
    expect(swept[swept.length - 1]).toBe("2026-05");
  });

  it("keeps the lookback at six months", () => {
    expect(REMAINDER_LOOKBACK_MONTHS).toBe(6);
  });
});

// ---------------------------------------------------------------------------
// The sweep's amount update is a read-then-write on a collectable row. These
// cases pin the compare-and-set: the write binds the row id, the pending state
// and the amount that was read, and a row that changed in between is counted
// as skipped rather than overwritten.
// ---------------------------------------------------------------------------

describe("sweepRemainderRows: the amount update is guarded", () => {
  const TODAY = "2026-11-20";

  /** November 2026 received 1015 of the 1045 owed, so the shortfall is 30. */
  const novPaid: AnyRow = {
    id: "nov-paid",
    status: "paid",
    amount: "1015.00",
    dueDate: "2026-11-05",
    paidDate: "2026-11-03",
    notes: "auto-generated expected payment",
    isIgnored: false,
  };

  /** The remainder row as the sweep reads it: 45.00, now out of date. */
  const staleRemainder: AnyRow = {
    id: "nov-remainder",
    status: "pending",
    amount: "45.00",
    dueDate: "2026-11-05",
    paidDate: null,
    notes: REMAINDER_NOTE,
    isIgnored: false,
  };

  /** A second lease whose partly paid month still needs its first remainder row. */
  const otherLeasePaid: AnyRow = {
    id: "other-paid",
    status: "paid",
    amount: "500.00",
    dueDate: "2026-11-05",
    paidDate: "2026-11-03",
    notes: "auto-generated expected payment",
    isIgnored: false,
  };

  beforeEach(() => {
    resetDbHarness();
    db.leases = [
      {
        id: "lease-1",
        monthlyRent: "1045.00",
        monthlyCharges: "0",
        paymentDay: 5,
        paymentMethod: "bank_transfer",
        startDate: "2025-01-01",
        endDate: null,
      },
      {
        id: "lease-2",
        monthlyRent: "800.00",
        monthlyCharges: "0",
        paymentDay: 5,
        paymentMethod: "bank_transfer",
        startDate: "2025-01-01",
        endDate: null,
      },
    ];
    db.paymentsByLease = {
      "lease-1": [novPaid, staleRemainder],
      "lease-2": [otherLeasePaid],
    };
  });

  it("counts the update when the row was still as it was read", async () => {
    db.updateResults = [[{ affectedRows: 1 }]];

    const counts = await sweepRemainderRows(fakeDb, TODAY);

    expect(counts).toMatchObject({ updated: 1, skipped: 0 });
  });

  it("binds the write to the pending state and the amount it read", async () => {
    db.updateResults = [[{ affectedRows: 1 }]];

    await sweepRemainderRows(fakeDb, TODAY);

    expect(db.updates).toHaveLength(1);
    expect(db.updates[0]!.set).toMatchObject({ amount: "30", rentAmount: "30" });
    const where = db.updates[0]!.where;
    expect(condValue(where, "payments.id")).toBe("nov-remainder");
    expect(condValue(where, "payments.status")).toBe("pending");
    expect(condValue(where, "payments.amount")).toBe("45.00");
  });

  it("leaves a row that was claimed between the read and the write alone", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    db.updateResults = [[{ affectedRows: 0 }]];

    const counts = await sweepRemainderRows(fakeDb, TODAY);

    expect(counts).toMatchObject({ updated: 0, skipped: 1 });
    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines.some((l) => l.includes("nov-remainder") && l.includes("changed since it was read"))).toBe(true);
    // The sweep carries on: the second lease still gets its remainder row.
    expect(counts.inserted).toBe(1);
    expect(db.inserts.some((i) => i.values.notes === REMAINDER_NOTE)).toBe(true);
    log.mockRestore();
  });

  it("treats an empty or shapeless update result as not written", async () => {
    db.updateResults = [[]];
    expect(await sweepRemainderRows(fakeDb, TODAY)).toMatchObject({ updated: 0, skipped: 1 });

    resetDbHarness();
    db.leases = [
      {
        id: "lease-1",
        monthlyRent: "1045.00",
        monthlyCharges: "0",
        paymentDay: 5,
        paymentMethod: "bank_transfer",
        startDate: "2025-01-01",
        endDate: null,
      },
    ];
    db.paymentsByLease = { "lease-1": [novPaid, staleRemainder] };
    db.updateResults = [[{}]];
    expect(await sweepRemainderRows(fakeDb, TODAY)).toMatchObject({ updated: 0, skipped: 1 });
  });

  it("counts a cancel that found no pending row as skipped, not cancelled", async () => {
    // The month is settled, so the leftover remainder row is cancelled.
    db.paymentsByLease = {
      "lease-1": [
        { ...novPaid, amount: "1045.00" },
        staleRemainder,
      ],
      "lease-2": [],
    };
    db.updateResults = [[{ affectedRows: 0 }]];

    const counts = await sweepRemainderRows(fakeDb, TODAY);

    expect(counts).toMatchObject({ cancelled: 0, skipped: 1 });
  });
});
