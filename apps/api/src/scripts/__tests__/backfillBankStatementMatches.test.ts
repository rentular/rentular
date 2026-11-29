/**
 * Phase 11.1 Plan 05 Task 3 - the historical match backfill (BANK-MATCHER).
 *
 * The old sync stamped match_status on every row carrying a structured
 * communication and never wrote matched_payment_id, so rows exist today that
 * claim a match nobody can trace. This script re-derives the link from the
 * note the matcher left on the payment, and only where the evidence names
 * exactly one payment of that statement's own landlord.
 *
 * What is pinned here: a dry run writes nothing, another landlord's payment is
 * never a candidate even when its notes carry the same transaction id, and an
 * ambiguous or unevidenced row is left exactly as it is (resetting it to
 * unmatched would feed an old transfer back into the automatic passes, where it
 * could settle a currently open month).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

interface UpdateCall {
  set: Record<string, unknown> | null;
  where: unknown;
}

const updateCalls: UpdateCall[] = [];
let selectCount = 0;
let resultQueue: unknown[][] = [];

function nextResult(): unknown[] {
  return resultQueue.length ? (resultQueue.shift() as unknown[]) : [];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function chainable(call?: UpdateCall): any {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const target: any = function () {};
  return new Proxy(target, {
    get(_t, prop: string) {
      if (prop === "then") {
        const r = Promise.resolve(nextResult());
        return r.then.bind(r);
      }
      if (prop === "catch" || prop === "finally") {
        const r = Promise.resolve(nextResult());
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

const fakeDb = {
  select: () => {
    selectCount++;
    return chainable();
  },
  update: () => {
    const call: UpdateCall = { set: null, where: null };
    updateCalls.push(call);
    return chainable(call);
  },
};

vi.mock("@rentular/db", () => ({
  getDb: vi.fn(() => fakeDb),
  bankStatements: {
    id: "bank_statements.id",
    connectionId: "bank_statements.connection_id",
    externalTransactionId: "bank_statements.external_transaction_id",
    matchStatus: "bank_statements.match_status",
    matchedPaymentId: "bank_statements.matched_payment_id",
  },
  bankConnections: {
    id: "bank_connections.id",
    ownerId: "bank_connections.owner_id",
  },
  payments: {
    id: "payments.id",
    leaseId: "payments.lease_id",
    notes: "payments.notes",
  },
  leases: { id: "leases.id", ownerId: "leases.owner_id" },
}));

vi.mock("drizzle-orm", () => ({
  eq: (col: unknown, val: unknown) => ({ op: "eq", col, val }),
  and: (...conds: unknown[]) => ({ op: "and", conds }),
  inArray: (col: unknown, val: unknown) => ({ op: "inArray", col, val }),
  isNull: (col: unknown) => ({ op: "isNull", col }),
  isNotNull: (col: unknown) => ({ op: "isNotNull", col }),
}));

import {
  planBackfill,
  run,
  main,
  type BackfillPayment,
  type BackfillStatement,
} from "../backfillBankStatementMatches";

const AUTO = (tx: string): string =>
  `Auto-matched from bank transfer. Transaction: ${tx}. Debtor: Tenant.`;
const MISMATCH = (tx: string): string =>
  `Amount mismatch from bank transfer. Expected: 850 EUR, Received: 800 EUR. Transaction: ${tx}. Debtor: Tenant. Requires landlord review.`;

function statement(over: Partial<BackfillStatement> = {}): BackfillStatement {
  return {
    id: "st-1",
    ownerId: "owner-A",
    externalTransactionId: "tx-1",
    matchStatus: "matched",
    matchedPaymentId: null,
    ...over,
  };
}

function payment(over: Partial<BackfillPayment> = {}): BackfillPayment {
  return {
    id: "pay-1",
    ownerId: "owner-A",
    notes: AUTO("tx-1"),
    ...over,
  };
}

let logged: string[] = [];

beforeEach(() => {
  updateCalls.length = 0;
  selectCount = 0;
  resultQueue = [];
  logged = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    logged.push(args.map((a) => String(a)).join(" "));
  });
});

describe("planBackfill", () => {
  it("links a statement to the one payment whose notes name the transaction", () => {
    const plan = planBackfill([statement()], [payment()]);

    expect(plan).toEqual([
      {
        statementId: "st-1",
        kind: "link",
        paymentId: "pay-1",
        matchStatus: "matched",
      },
    ]);
  });

  it("stores mismatched_amount when the note line is a mismatch", () => {
    const plan = planBackfill(
      [statement({ matchStatus: "mismatched_amount" })],
      [payment({ notes: MISMATCH("tx-1") })],
    );

    expect(plan[0]).toMatchObject({
      kind: "link",
      matchStatus: "mismatched_amount",
    });
  });

  it("keeps the evidence line even when the payment has other notes above it", () => {
    const plan = planBackfill(
      [statement()],
      [payment({ notes: `auto-generated deposit\n${AUTO("tx-1")}` })],
    );

    expect(plan[0]).toMatchObject({ kind: "link", paymentId: "pay-1" });
  });

  it("never links a payment of another landlord", () => {
    const plan = planBackfill(
      [statement()],
      [payment({ id: "pay-other", ownerId: "owner-B" })],
    );

    expect(plan).toEqual([{ statementId: "st-1", kind: "no_evidence" }]);
  });

  it("reports ambiguous when two payments of the owner name the transaction", () => {
    const plan = planBackfill(
      [statement()],
      [payment(), payment({ id: "pay-2" })],
    );

    expect(plan[0]).toMatchObject({ kind: "ambiguous" });
  });

  it("does not confuse a transaction id that is a prefix of another", () => {
    const plan = planBackfill(
      [statement({ externalTransactionId: "tx-1" })],
      [payment({ id: "pay-12", notes: AUTO("tx-12") })],
    );

    expect(plan[0]).toMatchObject({ kind: "no_evidence" });
  });

  it("skips a statement that already carries a link or was never claimed matched", () => {
    const plan = planBackfill(
      [
        statement({ id: "st-linked", matchedPaymentId: "pay-9" }),
        statement({ id: "st-unmatched", matchStatus: "unmatched" }),
        statement({ id: "st-ignored", matchStatus: "ignored" }),
      ],
      [payment()],
    );

    expect(plan).toEqual([]);
  });
});

describe("run", () => {
  const twoLinkable = (): void => {
    resultQueue = [
      [
        statement({ id: "st-1", externalTransactionId: "tx-1" }),
        statement({ id: "st-2", externalTransactionId: "tx-2" }),
      ],
      [payment({ id: "pay-1" }), payment({ id: "pay-2", notes: AUTO("tx-2") })],
      [{ affectedRows: 1 }],
      [{ affectedRows: 1 }],
    ];
  };

  it("writes nothing in a dry run and says so on the first line", async () => {
    twoLinkable();

    await run({ apply: false });

    expect(updateCalls).toHaveLength(0);
    expect(logged[0]).toBe("DRY RUN: nothing will be written");
    expect(logged.filter((l) => l.startsWith("would link"))).toHaveLength(2);
    expect(logged[logged.length - 1]).toBe(
      "2 to link, 0 ambiguous, 0 without evidence",
    );
  });

  it("writes one update per link in apply mode", async () => {
    twoLinkable();

    await run({ apply: true });

    expect(logged[0]).toBe("APPLY: changes will be written");
    expect(updateCalls).toHaveLength(2);
    expect(updateCalls[0].set).toMatchObject({
      matchedPaymentId: "pay-1",
      matchStatus: "matched",
    });
    expect(updateCalls[0].set).not.toHaveProperty("matchedAt");
    expect(logged.filter((l) => l.startsWith("linked"))).toHaveLength(2);
  });

  it("writes nothing for an ambiguous or unevidenced statement in apply mode", async () => {
    resultQueue = [
      [
        statement({ id: "st-amb", externalTransactionId: "tx-1" }),
        statement({ id: "st-none", externalTransactionId: "tx-none" }),
      ],
      [payment({ id: "pay-1" }), payment({ id: "pay-2" })],
    ];

    await run({ apply: true });

    expect(updateCalls).toHaveLength(0);
    expect(logged[logged.length - 1]).toBe(
      "0 to link, 1 ambiguous, 1 without evidence",
    );
  });

  it("never sets a row back to unmatched", async () => {
    twoLinkable();

    await run({ apply: true });

    for (const call of updateCalls) {
      expect(call.set?.matchStatus).not.toBe("unmatched");
    }
  });
});

describe("main", () => {
  it("exits 2 and reads nothing when the argument is not --apply", async () => {
    const code = await main(["--force"]);

    expect(code).toBe(2);
    expect(selectCount).toBe(0);
    expect(updateCalls).toHaveLength(0);
  });

  it("treats no argument as a dry run", async () => {
    resultQueue = [[]];

    const code = await main([]);

    expect(code).toBe(0);
    expect(logged[0]).toBe("DRY RUN: nothing will be written");
    expect(updateCalls).toHaveLength(0);
  });
});
