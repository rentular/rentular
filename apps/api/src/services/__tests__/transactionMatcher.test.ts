/**
 * Phase 11.1 Plan 05 Task 1 - processIncomingTransactions (BANK-MATCHER).
 *
 * Pins the contract the sync layer needs:
 *  - one `results` entry per transaction that actually matched a payment, with
 *    the payment id and the confidence, and none for a transaction that matched
 *    nothing (T-11.1-12: the owner filter stays on the pending query)
 *  - the oldest open period is settled first when several pending rows of one
 *    lease share the same structured communication, and two transfers in one
 *    batch settle two different periods (T-11.1-13)
 *  - a payment that stopped being pending between the select and the update is
 *    not counted as matched (compare-and-set via affectedRows)
 *  - a match appends to the payment's notes instead of replacing them, so the
 *    deposit and remainder markers that expectedPayments.ts reads survive
 *
 * The db is faked through a settable result queue (the harness of
 * lib/__tests__/apiTokens.test.ts), because the zero-affected-rows case cannot
 * be expressed with a fake whose updates always resolve to an empty array.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

interface UpdateCall {
  set: Record<string, unknown> | null;
  where: unknown;
}

const updateCalls: UpdateCall[] = [];
const eqCalls: Array<[unknown, unknown]> = [];
const orderByArgs: unknown[] = [];
let resultQueue: unknown[][] = [];

function nextResult(): unknown[] {
  return resultQueue.length ? (resultQueue.shift() as unknown[]) : [];
}

/** A thenable proxy: every method returns itself, awaiting it pops the queue. */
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
      if (prop === "orderBy") {
        return (...cols: unknown[]) => {
          orderByArgs.push(...cols);
          return chainable(call);
        };
      }
      return () => chainable(call);
    },
  });
}

const fakeDb = {
  select: () => chainable(),
  update: () => {
    const call: UpdateCall = { set: null, where: null };
    updateCalls.push(call);
    return chainable(call);
  },
};

vi.mock("@rentular/db", () => ({
  getDb: vi.fn(() => fakeDb),
  payments: {
    id: "payments.id",
    leaseId: "payments.lease_id",
    status: "payments.status",
    structuredCommunication: "payments.structured_communication",
    amount: "payments.amount",
    notes: "payments.notes",
    dueDate: "payments.due_date",
  },
  leases: { id: "leases.id", ownerId: "leases.owner_id" },
}));

vi.mock("drizzle-orm", () => ({
  eq: (col: unknown, val: unknown) => {
    eqCalls.push([col, val]);
    return { op: "eq", col, val };
  },
  and: (...conds: unknown[]) => ({ op: "and", conds }),
  inArray: (col: unknown, val: unknown) => ({ op: "inArray", col, val }),
}));

import { processIncomingTransactions } from "../transactionMatcher";
import type { IncomingTransaction } from "../../lib/bankAccountData";

const OGM = "123456789012";
const OTHER_OGM = "999888777666";

function tx(over: Partial<IncomingTransaction> = {}): IncomingTransaction {
  return {
    transactionId: "tx-1",
    amount: 850,
    currency: "EUR",
    bookingDate: "2026-11-05",
    remittanceStructured: `+++${OGM.slice(0, 3)}/${OGM.slice(3, 7)}/${OGM.slice(7)}+++`,
    debtorName: "Tenant",
    ...over,
  };
}

function pending(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "pay-oct",
    structuredCommunication: OGM,
    amount: "850.00",
    notes: null,
    dueDate: "2026-10-05",
    ...over,
  };
}

/** Each update call reports one affected row. */
function affected(n: number): unknown[] {
  return [{ affectedRows: n }];
}

beforeEach(() => {
  updateCalls.length = 0;
  eqCalls.length = 0;
  orderByArgs.length = 0;
  resultQueue = [];
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("processIncomingTransactions - per-transaction results", () => {
  it("returns one exact result for a matched transfer and keeps the three counts", async () => {
    resultQueue = [[pending()], affected(1)];

    const out = await processIncomingTransactions("owner-A", [tx()]);

    expect(out.matched).toBe(1);
    expect(out.mismatched).toBe(0);
    expect(out.unmatched).toBe(0);
    expect(out.results).toEqual([
      { transactionId: "tx-1", paymentId: "pay-oct", confidence: "exact" },
    ]);
  });

  it("scopes the pending query to the owner's leases", async () => {
    resultQueue = [[pending()], affected(1)];

    await processIncomingTransactions("owner-A", [tx()]);

    expect(
      eqCalls.some(
        ([col, val]) => col === "leases.owner_id" && val === "owner-A",
      ),
    ).toBe(true);
  });

  it("records nothing for an OGM that matches no payment", async () => {
    resultQueue = [[pending({ structuredCommunication: OTHER_OGM })]];

    const out = await processIncomingTransactions("owner-A", [tx()]);

    expect(out.results).toEqual([]);
    expect(out.unmatched).toBe(1);
    expect(out.matched).toBe(0);
    expect(updateCalls).toHaveLength(0);
  });

  it("reports an amount mismatch and leaves the payment pending", async () => {
    resultQueue = [[pending({ amount: "900.00" })], affected(1)];

    const out = await processIncomingTransactions("owner-A", [tx()]);

    expect(out.mismatched).toBe(1);
    expect(out.matched).toBe(0);
    expect(out.results).toEqual([
      {
        transactionId: "tx-1",
        paymentId: "pay-oct",
        confidence: "amount_mismatch",
      },
    ]);
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0].set).not.toHaveProperty("status");
  });

  it("settles the oldest open period when two pending rows share one OGM", async () => {
    resultQueue = [
      [pending(), pending({ id: "pay-nov", dueDate: "2026-11-05" })],
      affected(1),
    ];

    const out = await processIncomingTransactions("owner-A", [tx()]);

    expect(out.results.map((r) => r.paymentId)).toEqual(["pay-oct"]);
  });

  it("settles two periods when two transfers carry the same OGM in one batch", async () => {
    resultQueue = [
      [pending(), pending({ id: "pay-nov", dueDate: "2026-11-05" })],
      affected(1),
      affected(1),
    ];

    const out = await processIncomingTransactions("owner-A", [
      tx({ transactionId: "tx-1" }),
      tx({ transactionId: "tx-2" }),
    ]);

    expect(out.matched).toBe(2);
    expect(out.results).toEqual([
      { transactionId: "tx-1", paymentId: "pay-oct", confidence: "exact" },
      { transactionId: "tx-2", paymentId: "pay-nov", confidence: "exact" },
    ]);
  });

  it("orders the pending query by due date", async () => {
    resultQueue = [[pending()], affected(1)];

    await processIncomingTransactions("owner-A", [tx()]);

    expect(orderByArgs).toContain("payments.due_date");
  });

  it("counts the transaction as unmatched when the payment was no longer pending", async () => {
    resultQueue = [[pending()], [{ affectedRows: 0 }]];

    const out = await processIncomingTransactions("owner-A", [tx()]);

    expect(out.results).toEqual([]);
    expect(out.matched).toBe(0);
    expect(out.unmatched).toBe(1);
  });

  it("guards the paid update with status = pending", async () => {
    resultQueue = [[pending()], affected(1)];

    await processIncomingTransactions("owner-A", [tx()]);

    expect(
      eqCalls.some(
        ([col, val]) => col === "payments.status" && val === "pending",
      ),
    ).toBe(true);
  });
});

describe("processIncomingTransactions - note markers survive a match", () => {
  it("keeps the deposit marker as the first line on an exact match", async () => {
    resultQueue = [
      [pending({ notes: "auto-generated deposit" })],
      affected(1),
    ];

    await processIncomingTransactions("owner-A", [tx()]);

    const notes = updateCalls[0].set?.notes as string;
    expect(notes.startsWith("auto-generated deposit")).toBe(true);
    expect(notes).toContain("Transaction: tx-1.");
  });

  it("keeps the remainder marker as the first line on a mismatch", async () => {
    resultQueue = [
      [
        pending({
          notes: "remaining amount after partial payment",
          amount: "900.00",
        }),
      ],
      affected(1),
    ];

    await processIncomingTransactions("owner-A", [tx()]);

    const notes = updateCalls[0].set?.notes as string;
    expect(notes.startsWith("remaining amount after partial payment")).toBe(
      true,
    );
    expect(notes).toContain("Transaction: tx-1.");
  });

  it("writes only the transfer line when the payment had no notes", async () => {
    resultQueue = [[pending()], affected(1)];

    await processIncomingTransactions("owner-A", [tx()]);

    const notes = updateCalls[0].set?.notes as string;
    expect(notes.startsWith("Auto-matched from bank transfer.")).toBe(true);
    expect(notes).not.toContain("\n");
  });
});
