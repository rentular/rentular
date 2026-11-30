/**
 * Phase 11.1 Plan 05 Task 2 - persisting the OGM outcome per bank statement
 * row (BANK-MATCHER).
 *
 * What is being pinned: the sync used to paint every inserted row that merely
 * carried a 12-digit structured communication with one aggregate status, and
 * never wrote matched_payment_id at all, so a row that matched nothing was
 * stamped "matched" because a different row in the same batch did. A landlord
 * reading that row believes a tenant paid.
 *
 * Only the rows the matcher reports are touched now, one update each, keyed on
 * (connection_id, external_transaction_id) which is the table's unique index.
 *
 * The loop is tested through the exported persistOgmMatches rather than
 * runSync, which would need the provider, the token decryption and three other
 * passes mocked to reach these four lines.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

interface UpdateCall {
  set: Record<string, unknown> | null;
  where: unknown;
}

const updateCalls: UpdateCall[] = [];
const eqCalls: Array<[unknown, unknown]> = [];
let throwOnUpdate: number | null = null;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function chainable(call: UpdateCall, shouldThrow: boolean): any {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const target: any = function () {};
  return new Proxy(target, {
    get(_t, prop: string) {
      if (prop === "then") {
        const r = shouldThrow
          ? Promise.reject(new Error("fk constraint"))
          : Promise.resolve([{ affectedRows: 1 }]);
        return r.then.bind(r);
      }
      if (prop === "catch" || prop === "finally") {
        const r = shouldThrow
          ? Promise.reject(new Error("fk constraint"))
          : Promise.resolve([{ affectedRows: 1 }]);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return (r as any)[prop].bind(r);
      }
      if (prop === "set") {
        return (v: Record<string, unknown>) => {
          call.set = v;
          return chainable(call, shouldThrow);
        };
      }
      if (prop === "where") {
        return (c: unknown) => {
          call.where = c;
          return chainable(call, shouldThrow);
        };
      }
      return () => chainable(call, shouldThrow);
    },
  });
}

const fakeDb = {
  update: () => {
    const call: UpdateCall = { set: null, where: null };
    updateCalls.push(call);
    return chainable(call, throwOnUpdate === updateCalls.length - 1);
  },
};

vi.mock("@rentular/db", () => ({
  getDb: vi.fn(() => fakeDb),
  bankConnections: { id: "bank_connections.id" },
  bankStatements: {
    connectionId: "bank_statements.connection_id",
    externalTransactionId: "bank_statements.external_transaction_id",
  },
}));

vi.mock("drizzle-orm", () => ({
  eq: (col: unknown, val: unknown) => {
    eqCalls.push([col, val]);
    return { op: "eq", col, val };
  },
  and: (...conds: unknown[]) => ({ op: "and", conds }),
  inArray: (col: unknown, val: unknown) => ({ op: "inArray", col, val }),
  sql: () => ({ op: "sql" }),
}));

// Everything the sync module pulls in for its other passes. None of it is
// exercised here, and leaving it real would open a Redis connection on import.
vi.mock("../../lib/bankAccountData", () => ({
  getBankAccountDataProvider: vi.fn(),
}));
vi.mock("../../lib/pontoConnect", () => ({
  refreshAccessToken: vi.fn(),
  syncAccountTransactions: vi.fn(),
}));
vi.mock("../../lib/encryption", () => ({
  decrypt: vi.fn(),
  encrypt: vi.fn(),
}));
vi.mock("../../lib/timezone", () => ({ ymdInZone: vi.fn(() => "2026-11-29") }));
vi.mock("../bankStatementImporter", () => ({ importBankStatements: vi.fn() }));
vi.mock("../transactionMatcher", () => ({
  processIncomingTransactions: vi.fn(),
}));
vi.mock("../ibanMatcher", () => ({ autoAssignByIban: vi.fn() }));
vi.mock("../amountMatcher", () => ({ autoAssignByAmount: vi.fn() }));
vi.mock("../enableBankingSync", () => ({
  fetchEnableBankingTransactions: vi.fn(),
}));
vi.mock("../bankReauthWarnings", () => ({ warnConnectionNow: vi.fn() }));

import { persistOgmMatches } from "../bankConnectionSync";

const CONN = "conn-1";

beforeEach(() => {
  updateCalls.length = 0;
  eqCalls.length = 0;
  throwOnUpdate = null;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("persistOgmMatches", () => {
  it("updates only the matched row of a three-row batch", async () => {
    // Three rows were inserted and all three carry a structured
    // communication; the matcher matched one of them.
    await persistOgmMatches(fakeDb as never, CONN, [
      { transactionId: "tx-2", paymentId: "pay-2", confidence: "exact" },
    ]);

    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0].set).toMatchObject({
      matchedPaymentId: "pay-2",
      matchStatus: "matched",
    });
    expect(updateCalls[0].set?.matchedAt).toBeInstanceOf(Date);
  });

  it("keys the update on the connection and the external transaction id", async () => {
    await persistOgmMatches(fakeDb as never, CONN, [
      { transactionId: "tx-2", paymentId: "pay-2", confidence: "exact" },
    ]);

    expect(
      eqCalls.some(
        ([col, val]) =>
          col === "bank_statements.connection_id" && val === CONN,
      ),
    ).toBe(true);
    expect(
      eqCalls.some(
        ([col, val]) =>
          col === "bank_statements.external_transaction_id" && val === "tx-2",
      ),
    ).toBe(true);
  });

  it("writes mismatched_amount with the payment id for an amount mismatch", async () => {
    await persistOgmMatches(fakeDb as never, CONN, [
      {
        transactionId: "tx-3",
        paymentId: "pay-3",
        confidence: "amount_mismatch",
      },
    ]);

    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0].set).toMatchObject({
      matchedPaymentId: "pay-3",
      matchStatus: "mismatched_amount",
    });
  });

  it("issues no update when the matcher reported no match", async () => {
    await persistOgmMatches(fakeDb as never, CONN, []);

    expect(updateCalls).toHaveLength(0);
  });

  it("logs a failed row and still persists the rest", async () => {
    throwOnUpdate = 0;

    await expect(
      persistOgmMatches(fakeDb as never, CONN, [
        { transactionId: "tx-1", paymentId: "pay-1", confidence: "exact" },
        { transactionId: "tx-2", paymentId: "pay-2", confidence: "exact" },
      ]),
    ).resolves.toBeUndefined();

    expect(console.error).toHaveBeenCalled();
    expect(updateCalls).toHaveLength(2);
    expect(updateCalls[1].set).toMatchObject({ matchedPaymentId: "pay-2" });
  });

  it("logs ids only, never counterparty data", async () => {
    throwOnUpdate = 0;

    await persistOgmMatches(fakeDb as never, CONN, [
      { transactionId: "tx-1", paymentId: "pay-1", confidence: "exact" },
    ]);

    const logged = (console.error as unknown as { mock: { calls: unknown[][] } })
      .mock.calls.flat()
      .map((a) => String(a))
      .join(" ");
    expect(logged).toContain("tx-1");
    expect(logged).toContain("pay-1");
    expect(logged).not.toMatch(/BE\d{2}/);
  });
});
