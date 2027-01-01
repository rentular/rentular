import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  computeExpectedDueDates,
  DEPOSIT_NOTE,
  depositNoteLike,
  ensureCurrentMonthPayment,
  ensureExpectedPayments,
  isDepositNote,
  keepDepositMarker,
  occupiesRentMonth,
  REMAINDER_NOTE,
} from "../expectedPayments";

const APPENDED_DEPOSIT_NOTE = `${DEPOSIT_NOTE}\nAuto-assigned by IBAN match`;

// ---------------------------------------------------------------------------
// Database harness for the two generator functions.
//
// Routes every select by the table it reads and the keys of its projection, so
// one fixture describes a lease's whole ledger, and records every insert and
// delete so a test can assert that a month's rent row was (or was not) created
// and that no existing row was removed.
// ---------------------------------------------------------------------------

type AnyRow = Record<string, unknown>;

const calls = {
  inserts: [] as Array<{ table: string; values: AnyRow }>,
  deletes: [] as Array<{ table: string; where: unknown }>,
  updates: [] as Array<{ table: string; set: AnyRow; where: unknown }>,
};

const fixture: {
  rows: AnyRow[];
  allocations: Array<{ amount: string; periodMonth?: string }>;
  records: AnyRow[];
  deductions: AnyRow[];
} = { rows: [], allocations: [], records: [], deductions: [] };

function routeSelect(q: { projection: string[]; table: string }): unknown[] {
  if (q.table === "payments") {
    // The deposit lookup in ensureExpectedPayments selects only the id and
    // filters on the deposit note prefix.
    if (q.projection.length === 1 && q.projection[0] === "id") {
      return fixture.rows
        .filter((r) => isDepositNote(r.notes as string | null))
        .map((r) => ({ id: r.id }));
    }
    return fixture.rows;
  }
  if (q.table === "payment_allocations") return fixture.allocations;
  if (q.table === "indexation_records") return fixture.records;
  if (q.table === "rent_deductions") return fixture.deductions;
  return [];
}

function selectBuilder(projection: AnyRow): AnyRow {
  let table = "";
  const result = () => routeSelect({ projection: Object.keys(projection ?? {}), table });
  const node: AnyRow = {
    from: (t: AnyRow) => {
      table = String(t.__table);
      return node;
    },
    where: () => node,
    orderBy: () => node,
    limit: () => node,
    then: (onOk: (v: unknown[]) => unknown, onErr?: (e: unknown) => unknown) =>
      Promise.resolve(result()).then(onOk, onErr),
    catch: (f: (e: unknown) => unknown) => Promise.resolve(result()).catch(f),
  };
  return node;
}

vi.mock("@rentular/db", () => {
  const table = (name: string, cols: string[]): AnyRow =>
    Object.fromEntries([...cols.map((c) => [c, `${name}.${c}`]), ["__table", name]]);
  const fakeDb = {
    select: (projection: AnyRow) => selectBuilder(projection),
    insert: (t: AnyRow) => ({
      values: async (v: AnyRow) => {
        calls.inserts.push({ table: String(t.__table), values: v });
        return [] as unknown[];
      },
    }),
    delete: (t: AnyRow) => ({
      where: async (w: unknown) => {
        calls.deletes.push({ table: String(t.__table), where: w });
        return [] as unknown[];
      },
    }),
    update: (t: AnyRow) => ({
      set: (s: AnyRow) => ({
        where: async (w: unknown) => {
          calls.updates.push({ table: String(t.__table), set: s, where: w });
          return [{ affectedRows: 1 }];
        },
      }),
    }),
  };
  return {
    getDb: vi.fn(() => fakeDb),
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
    leases: table("leases", ["id", "status", "paymentDay", "startDate", "endDate"]),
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

const RENT_NOTE = "auto-generated expected payment";
const WEBHOOK_REVIEW_NOTE = "Auto-created from webhook - amount unknown, needs review";

type LeaseArg = Parameters<typeof ensureExpectedPayments>[0];

/** A lease of 1000 rent plus 50 charges, rent due on the 4th, no deposit row due. */
function makeLease(over: AnyRow = {}): LeaseArg {
  return {
    id: "lease-1",
    status: "active",
    monthlyRent: "1000.00",
    monthlyCharges: "50.00",
    deposit: "0",
    paymentDay: 4,
    startDate: "2025-01-01",
    endDate: null,
    paymentMethod: "bank_transfer",
    priorPaymentsSettled: true,
    createdAt: new Date("2025-01-01T00:00:00Z"),
    ...over,
  } as unknown as LeaseArg;
}

function setClock(iso: string): void {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(iso));
}

/** The rent rows this run created, by the month they are due in. */
function insertedRentMonths(): string[] {
  return calls.inserts
    .filter((i) => i.table === "payments" && i.values.notes === RENT_NOTE)
    .map((i) => String(i.values.dueDate).slice(0, 7));
}

beforeEach(() => {
  vi.useRealTimers();
  calls.inserts.length = 0;
  calls.deletes.length = 0;
  calls.updates.length = 0;
  fixture.rows = [];
  fixture.allocations = [];
  fixture.records = [];
  fixture.deductions = [];
});

describe("isDepositNote", () => {
  it("recognises the exact deposit marker", () => {
    expect(isDepositNote(DEPOSIT_NOTE)).toBe(true);
  });

  it("recognises a deposit marker with an appended line", () => {
    expect(isDepositNote(APPENDED_DEPOSIT_NOTE)).toBe(true);
  });

  it("is false for null or undefined notes", () => {
    expect(isDepositNote(null)).toBe(false);
    expect(isDepositNote(undefined)).toBe(false);
  });

  it("is false for rent notes", () => {
    expect(isDepositNote("auto-generated expected payment")).toBe(false);
    expect(isDepositNote("rent september")).toBe(false);
  });

  it("exposes a SQL like pattern matching the marker prefix", () => {
    expect(depositNoteLike).toBe(`${DEPOSIT_NOTE}%`);
  });
});

describe("computeExpectedDueDates", () => {
  it("returns only the next upcoming due date by default", () => {
    const today = new Date(2026, 8, 27); // 27 Sept 2026
    // payment day 1 -> Sept 1 already passed, so the next upcoming is Oct 1 (only).
    const dates = computeExpectedDueDates(1, undefined, today);
    expect(dates).toEqual(["2026-10-01"]);
  });

  it("never returns a past-due date", () => {
    const today = new Date(2026, 8, 27); // 27 Sept 2026
    const dates = computeExpectedDueDates(1, undefined, today, 3);
    for (const d of dates) {
      expect(d >= "2026-09-27").toBe(true);
    }
    // Next 3 upcoming after Sept 27, payment day 1.
    expect(dates).toEqual(["2026-10-01", "2026-11-01", "2026-12-01"]);
  });

  it("includes the current month when its due date is today or later", () => {
    const today = new Date(2026, 8, 27); // 27 Sept 2026
    // payment day 28 -> Sept 28 is >= today, so it is the next upcoming.
    const dates = computeExpectedDueDates(28, undefined, today);
    expect(dates).toEqual(["2026-09-28"]);
  });

  it("includes the current month when the due date is exactly today", () => {
    const today = new Date(2026, 8, 27); // 27 Sept 2026
    const dates = computeExpectedDueDates(27, undefined, today);
    expect(dates).toEqual(["2026-09-27"]);
  });

  it("clamps the day to the last day of the month (e.g. February)", () => {
    const today = new Date(2027, 0, 15); // 15 Jan 2027
    // payment day 31 -> Jan 31, then Feb 28 (2027 not a leap year).
    const dates = computeExpectedDueDates(31, undefined, today, 2);
    expect(dates).toEqual(["2027-01-31", "2027-02-28"]);
  });

  it("clamps the day to 29 for February in a leap year", () => {
    const today = new Date(2028, 1, 1); // 1 Feb 2028 (leap year)
    const dates = computeExpectedDueDates(31, undefined, today);
    expect(dates).toEqual(["2028-02-29"]);
  });

  it("excludes months before the lease start date", () => {
    const today = new Date(2026, 8, 27); // 27 Sept 2026
    // Lease starts 1 Nov 2026 -> Sept and Oct excluded, next upcoming is Nov 1.
    const dates = computeExpectedDueDates(1, "2026-11-01", today, 2);
    expect(dates).toEqual(["2026-11-01", "2026-12-01"]);
  });

  it("defaults an invalid payment day to 1", () => {
    const today = new Date(2026, 8, 1); // 1 Sept 2026
    const dates = computeExpectedDueDates(0, undefined, today);
    expect(dates).toEqual(["2026-09-01"]);
  });

  it("rolls the year over into the next January", () => {
    const today = new Date(2026, 10, 20); // 20 Nov 2026
    // Nov 10 already passed -> next upcoming is Dec 10 2026, then Jan 10 2027.
    const dates = computeExpectedDueDates(10, undefined, today, 2);
    expect(dates).toEqual(["2026-12-10", "2027-01-10"]);
  });

  it("keeps the last in-term month and stops after the lease end date", () => {
    const today = new Date(2027, 6, 20); // 20 July 2027
    // Lease ends 31 Aug 2027, rent due on the 5th: Aug 5 is still in term,
    // Sept 5 and Oct 5 are not.
    const dates = computeExpectedDueDates(5, undefined, today, 3, "2027-08-31");
    expect(dates).toEqual(["2027-08-05"]);
  });

  it("returns nothing once the next due date is past the lease end date", () => {
    const today = new Date(2027, 7, 6); // 6 Aug 2027, the 5th has passed
    const dates = computeExpectedDueDates(5, undefined, today, 3, "2027-08-31");
    expect(dates).toEqual([]);
  });

  it("keeps a due date that falls exactly on the lease end date", () => {
    const today = new Date(2027, 7, 1); // 1 Aug 2027
    const dates = computeExpectedDueDates(5, undefined, today, 3, "2027-08-05");
    expect(dates).toEqual(["2027-08-05"]);
  });

  it("accepts a longer end-date string", () => {
    const today = new Date(2027, 6, 20); // 20 July 2027
    const dates = computeExpectedDueDates(
      5,
      undefined,
      today,
      3,
      "2027-08-31T00:00:00.000Z"
    );
    expect(dates).toEqual(["2027-08-05"]);
  });

  it("ignores an end date that is earlier than the start date", () => {
    const today = new Date(2027, 6, 20); // 20 July 2027
    // Same rule as contractBalance.ts and routes/payments.ts: an end date before
    // the start date is a data entry slip, so the lease stays unbounded.
    const dates = computeExpectedDueDates(5, "2027-04-01", today, 2, "2027-03-01");
    expect(dates).toEqual(["2027-08-05", "2027-09-05"]);
  });

  it("is unchanged when the end date is undefined or null", () => {
    const today = new Date(2026, 8, 27); // 27 Sept 2026
    for (const count of [1, 3]) {
      const base = computeExpectedDueDates(1, "2026-01-01", today, count);
      expect(computeExpectedDueDates(1, "2026-01-01", today, count, undefined)).toEqual(
        base
      );
      expect(computeExpectedDueDates(1, "2026-01-01", today, count, null)).toEqual(base);
    }
  });
});

describe("the lease end date stops the current-month generator", () => {
  it("creates nothing for a month after the lease has ended", async () => {
    setClock("2027-09-10T12:00:00Z");
    const created = await ensureCurrentMonthPayment(
      makeLease({ endDate: "2027-08-31", paymentDay: 5 })
    );
    expect(created).toBe(0);
    expect(insertedRentMonths()).toEqual([]);
  });

  it("still creates the month for the same lease without an end date", async () => {
    setClock("2027-09-10T12:00:00Z");
    const created = await ensureCurrentMonthPayment(
      makeLease({ endDate: null, paymentDay: 5 })
    );
    expect(created).toBe(1);
    expect(insertedRentMonths()).toEqual(["2027-09"]);
  });
});

describe("keepDepositMarker", () => {
  it("prefixes the marker when a deposit's notes are replaced by free text", () => {
    expect(keepDepositMarker(DEPOSIT_NOTE, "paid in cash")).toBe(`${DEPOSIT_NOTE}\npaid in cash`);
    expect(keepDepositMarker(APPENDED_DEPOSIT_NOTE, "paid in cash")).toBe(
      `${DEPOSIT_NOTE}\npaid in cash`,
    );
  });

  it("keeps new notes that already start with the marker", () => {
    expect(keepDepositMarker(DEPOSIT_NOTE, APPENDED_DEPOSIT_NOTE)).toBe(APPENDED_DEPOSIT_NOTE);
  });

  it("leaves notes of a non-deposit payment untouched", () => {
    expect(keepDepositMarker("auto-generated expected payment", "paid in cash")).toBe(
      "paid in cash",
    );
    expect(keepDepositMarker(null, "paid in cash")).toBe("paid in cash");
  });

  it("never turns a deposit into rent", () => {
    expect(isDepositNote(keepDepositMarker(DEPOSIT_NOTE, "rent september"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Research open question 10 (D-34): since D-19 was withdrawn, the nightly
// remainder sweep is what bills indexation arrears. If a remainder row could
// suppress an ordinary rent row, that mechanism would be losing rent in
// production. These fixtures are built the way sweepRemainderRows really
// creates rows: status pending, notes REMAINDER_NOTE, due date equal to the
// month's own due date for the lease payment day, amount equal to the
// shortfall, next to the payment that made the month partly paid.
//
// A remainder row exists BECAUSE its month already received part of its rent,
// so a full rent row for that same month would bill the paid part a second
// time. The four criteria (D-40) are therefore: the next month is generated,
// an existing pending rent row in the same month survives without a duplicate,
// a lone remainder row does not cause a full rent row for its own month, and a
// cancelled remainder does not block the next month.
// ---------------------------------------------------------------------------

/** Paid part of November 2026: 500 of the 1050 owed. */
const novPartial: AnyRow = {
  id: "nov-partial",
  status: "paid",
  amount: "500.00",
  dueDate: "2026-11-04",
  paidDate: "2026-11-03",
  notes: RENT_NOTE,
  isIgnored: false,
};

/** The row the sweep adds for the 550 still missing from November 2026. */
const novRemainder: AnyRow = {
  id: "nov-remainder",
  status: "pending",
  amount: "550.00",
  dueDate: "2026-11-04",
  paidDate: null,
  notes: REMAINDER_NOTE,
  isIgnored: false,
};

describe("occupiesRentMonth", () => {
  it("is false for a deposit row, with or without appended lines", () => {
    expect(occupiesRentMonth(DEPOSIT_NOTE)).toBe(false);
    expect(occupiesRentMonth(APPENDED_DEPOSIT_NOTE)).toBe(false);
  });

  it("is true for a rent row, however its notes were edited", () => {
    expect(occupiesRentMonth(RENT_NOTE)).toBe(true);
    expect(occupiesRentMonth(`${RENT_NOTE}\nAuto-assigned by IBAN match`)).toBe(true);
    expect(occupiesRentMonth("rent september, paid in cash")).toBe(true);
    expect(occupiesRentMonth(null)).toBe(true);
    expect(occupiesRentMonth(undefined)).toBe(true);
  });

  it("is true for a remainder row and for a webhook review row", () => {
    expect(occupiesRentMonth(REMAINDER_NOTE)).toBe(true);
    expect(occupiesRentMonth(`${REMAINDER_NOTE}\nAuto-assigned by IBAN match`)).toBe(true);
    expect(occupiesRentMonth(WEBHOOK_REVIEW_NOTE)).toBe(true);
  });
});

describe("remainder rows and the month dedupe (D-34, open question 10)", () => {
  it("generates the next month's rent row next to a remainder row", async () => {
    setClock("2026-11-20T12:00:00Z"); // November's rent was due on the 4th
    fixture.rows = [novPartial, novRemainder];

    const created = await ensureExpectedPayments(makeLease());

    expect(created).toBe(1);
    expect(insertedRentMonths()).toEqual(["2026-12"]);
    expect(calls.inserts).toHaveLength(1);
    expect(calls.inserts[0]!.values).toMatchObject({
      notes: RENT_NOTE,
      dueDate: "2026-12-04",
      amount: "1050",
    });
  });

  it("leaves a pending rent row of the same month alone and adds no duplicate", async () => {
    setClock("2026-11-20T12:00:00Z");
    const novPending: AnyRow = {
      id: "nov-pending",
      status: "pending",
      amount: "1050.00",
      dueDate: "2026-11-04",
      paidDate: null,
      notes: RENT_NOTE,
      isIgnored: false,
    };
    fixture.rows = [
      novPending,
      { ...novPartial, id: "nov-bank", notes: null },
      novRemainder,
    ];

    await ensureExpectedPayments(makeLease());
    await ensureCurrentMonthPayment(makeLease());

    // November is partly paid and already carries an open row: no second row
    // for November, and nothing deleted.
    expect(insertedRentMonths()).toEqual(["2026-12"]);
    expect(calls.deletes).toEqual([]);
  });

  it("adds no full rent row for a month whose only dated row is the remainder", async () => {
    setClock("2026-11-20T12:00:00Z");
    // A bank-imported transfer of 500 dated 29 October, which attributedMonth
    // assigns to November (its due date is 4 November).
    const bankRow: AnyRow = {
      id: "bank-oct-29",
      status: "paid",
      amount: "500.00",
      dueDate: "2026-10-29",
      paidDate: "2026-10-29",
      notes: null,
      isIgnored: false,
    };
    fixture.rows = [bankRow, novRemainder];

    const current = await ensureCurrentMonthPayment(makeLease());
    const ahead = await ensureExpectedPayments(makeLease());

    // A full 1050 row for November would bill the 500 already received again.
    expect(current).toBe(0);
    expect(ahead).toBe(1);
    expect(insertedRentMonths()).toEqual(["2026-12"]);
    expect(calls.deletes).toEqual([]);
  });

  it("keeps the remainder's own month occupied in the generator as well", async () => {
    setClock("2026-11-02T12:00:00Z"); // before the 4th, so November is still generatable
    fixture.rows = [
      {
        id: "bank-oct-29",
        status: "paid",
        amount: "500.00",
        dueDate: "2026-10-29",
        paidDate: "2026-10-29",
        notes: null,
        isIgnored: false,
      },
      novRemainder,
    ];

    const created = await ensureExpectedPayments(makeLease());

    // The month the remainder stands for must not get a full 1050 rent row:
    // 500 of it has already been received.
    expect(created).toBe(0);
    expect(insertedRentMonths()).toEqual([]);
  });

  it("generates the next month's rent row when the remainder was cancelled", async () => {
    setClock("2026-11-20T12:00:00Z");
    fixture.rows = [novPartial, { ...novRemainder, status: "cancelled" }];

    await ensureExpectedPayments(makeLease());

    expect(insertedRentMonths()).toEqual(["2026-12"]);
  });
});

describe("the dedupe is exclusion-based (D-35)", () => {
  it("adds no second rent row for a paid month whose notes carry an appended line", async () => {
    setClock("2026-11-02T12:00:00Z"); // November's rent is not due until the 4th
    fixture.rows = [
      {
        id: "nov-paid",
        status: "paid",
        amount: "1050.00",
        dueDate: "2026-11-04",
        paidDate: "2026-11-01",
        notes: `${RENT_NOTE}\nAuto-assigned by IBAN match\nPaid the rest of the month (550.00)`,
        isIgnored: false,
      },
    ];

    const ahead = await ensureExpectedPayments(makeLease());
    const current = await ensureCurrentMonthPayment(makeLease());

    expect(ahead).toBe(0);
    expect(current).toBe(0);
    expect(insertedRentMonths()).toEqual([]);
  });
});

describe("a deposit row no longer silences its month's rent (D-30 shape)", () => {
  // Lease starting on the 1st with rent due on the 5th: the deposit row is
  // dated the 1st, in the same calendar month as the first rent.
  const depositLease = () =>
    makeLease({ startDate: "2026-11-01", paymentDay: 5, deposit: "2000.00" });
  const depositRow: AnyRow = {
    id: "dep",
    status: "pending",
    amount: "2000.00",
    dueDate: "2026-11-01",
    paidDate: null,
    notes: DEPOSIT_NOTE,
    isIgnored: false,
  };

  it("generates the first month's rent row for ensureExpectedPayments", async () => {
    setClock("2026-11-02T12:00:00Z");
    fixture.rows = [depositRow];

    await ensureExpectedPayments(depositLease());

    expect(insertedRentMonths()).toEqual(["2026-11"]);
    expect(calls.inserts[0]!.values).toMatchObject({ dueDate: "2026-11-05", amount: "1050" });
    // The deposit already exists, so no second deposit is created.
    expect(calls.inserts).toHaveLength(1);
  });

  it("generates the current month's rent row for ensureCurrentMonthPayment", async () => {
    setClock("2026-11-02T12:00:00Z");
    fixture.rows = [depositRow];

    const created = await ensureCurrentMonthPayment(depositLease());

    expect(created).toBe(1);
    expect(insertedRentMonths()).toEqual(["2026-11"]);
    expect(calls.inserts[0]!.values).toMatchObject({ dueDate: "2026-11-05" });
  });
});

describe("rows that keep occupying their month", () => {
  it("cancelled rows occupy their month (recorded, see SUMMARY)", async () => {
    setClock("2026-11-02T12:00:00Z"); // November's rent is not due until the 4th
    fixture.rows = [
      {
        id: "nov-cancelled",
        status: "cancelled",
        amount: "1050.00",
        dueDate: "2026-11-04",
        paidDate: null,
        notes: RENT_NOTE,
        isIgnored: false,
      },
    ];

    const created = await ensureExpectedPayments(makeLease());

    // Today's behaviour, unchanged by this plan: the cancelled row keeps its
    // month, so November's rent is not regenerated. See the SUMMARY heading
    // "Cancelled rows and the mandate cascade".
    expect(created).toBe(0);
    expect(insertedRentMonths()).toEqual([]);
  });

  it("a webhook review row occupies its month", async () => {
    setClock("2026-11-02T12:00:00Z");
    fixture.rows = [
      {
        id: "nov-webhook",
        status: "pending",
        amount: "0.00",
        dueDate: "2026-11-04",
        paidDate: null,
        notes: WEBHOOK_REVIEW_NOTE,
        isIgnored: false,
      },
    ];

    // An unknown GoCardless payment exists for November: generating rent next
    // to it would let the daily job debit the month a second time.
    expect(await ensureExpectedPayments(makeLease())).toBe(0);
    expect(insertedRentMonths()).toEqual([]);
  });
});
