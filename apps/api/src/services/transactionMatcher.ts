import { eq, and, inArray } from "drizzle-orm";
import { getDb } from "@rentular/db";
import { payments, leases } from "@rentular/db";
import type { IncomingTransaction } from "../lib/bankAccountData";

export interface MatchResult {
  paymentId: string;
  transactionId: string;
  confidence: "exact" | "amount_mismatch" | "unmatched";
  matchedAmount: number;
  expectedAmount: number;
}

/**
 * Match a single incoming bank transaction to an expected pending payment.
 * Per D-04: Match by Belgian structured communication (+++xxx/xxxx/xxxxx+++).
 * Per D-05: Exact amount + structured communication = auto-mark paid.
 * Per D-06: Amount mismatch = flagged for landlord review.
 */
export function matchTransaction(
  tx: IncomingTransaction,
  expectedPayments: Array<{
    id: string;
    structuredCommunication: string | null;
    amount: string;
  }>
): MatchResult | null {
  if (!tx.remittanceStructured) return null;
  if (tx.amount <= 0) return null; // Only match credits (incoming payments)

  // Normalize: strip non-digit characters, compare 12-digit Belgian OGM-VCS
  const txDigits = tx.remittanceStructured.replace(/[^0-9]/g, "");
  if (txDigits.length < 12) return null;

  for (const payment of expectedPayments) {
    if (!payment.structuredCommunication) continue;
    const paymentDigits = payment.structuredCommunication.replace(
      /[^0-9]/g,
      ""
    );

    if (txDigits === paymentDigits) {
      const expectedAmount = Number(payment.amount);
      const tolerance = 0.01; // Per Pitfall 4: decimal precision tolerance

      if (Math.abs(tx.amount - expectedAmount) < tolerance) {
        return {
          paymentId: payment.id,
          transactionId: tx.transactionId,
          confidence: "exact",
          matchedAmount: tx.amount,
          expectedAmount,
        };
      }

      return {
        paymentId: payment.id,
        transactionId: tx.transactionId,
        confidence: "amount_mismatch",
        matchedAmount: tx.amount,
        expectedAmount,
      };
    }
  }

  return null;
}

export interface ProcessOutcome {
  matched: number;
  mismatched: number;
  unmatched: number;
  /** One entry per transaction that matched a payment, exact or mismatched. */
  results: Array<{
    transactionId: string;
    paymentId: string;
    confidence: "exact" | "amount_mismatch";
  }>;
}

/**
 * Append a line to a payment's notes, keeping what is already there.
 *
 * The first line has to survive: a deposit row and the remainder row of a
 * partly paid month are recognised by their note prefix (isDepositNote and
 * isRemainderNote in expectedPayments.ts), and the nightly remainder sweep
 * that bills indexation arrears reads those markers. Replacing the notes on a
 * match would turn such a row into an ordinary one.
 */
function appendNote(existing: string | null | undefined, line: string): string {
  return [existing, line].filter(Boolean).join("\n");
}

/**
 * Process a batch of incoming transactions against pending payments for an owner.
 * Per D-05: Exact matches are auto-marked as paid.
 * Per D-06: Mismatches are flagged (notes added) for landlord review.
 *
 * Returns the three counts plus one `results` entry per transaction that
 * matched a payment, so the caller can link the bank statement row it came
 * from to that payment instead of guessing from the aggregate.
 */
export async function processIncomingTransactions(
  ownerId: string,
  transactions: IncomingTransaction[]
): Promise<ProcessOutcome> {
  const db = getDb();

  // Get all pending payments for this owner's leases that have structured
  // communication. Oldest due date first: a structured communication belongs
  // to the lease, not to the period, so several open rows can carry the same
  // one and the oldest open period must be the one that gets settled.
  const pendingPayments = await db
    .select({
      id: payments.id,
      structuredCommunication: payments.structuredCommunication,
      amount: payments.amount,
      notes: payments.notes,
      dueDate: payments.dueDate,
    })
    .from(payments)
    .innerJoin(leases, eq(payments.leaseId, leases.id))
    .where(
      and(eq(leases.ownerId, ownerId), inArray(payments.status, ["pending"]))
    )
    .orderBy(payments.dueDate);

  // Filter to payments with structured communication
  const matchablePayments = pendingPayments.filter(
    (p) => p.structuredCommunication
  );

  let matched = 0;
  let mismatched = 0;
  let unmatched = 0;
  const results: ProcessOutcome["results"] = [];

  for (const tx of transactions) {
    const result = matchTransaction(tx, matchablePayments);

    if (!result) {
      unmatched++;
      continue;
    }

    const row = matchablePayments.find((p) => p.id === result.paymentId);

    if (result.confidence === "exact") {
      // D-05: Auto-mark as paid. Conditional on the row still being pending,
      // so a run that already settled it is never overwritten.
      const updateResult = (await db
        .update(payments)
        .set({
          status: "paid",
          paidDate: tx.bookingDate,
          notes: appendNote(
            row?.notes,
            `Auto-matched from bank transfer. Transaction: ${tx.transactionId}. Debtor: ${tx.debtorName || "unknown"}.`
          ),
          updatedAt: new Date(),
        })
        .where(
          and(eq(payments.id, result.paymentId), eq(payments.status, "pending"))
        )) as Array<{ affectedRows?: number }>;

      if (!((updateResult?.[0]?.affectedRows ?? 0) > 0)) {
        // The payment stopped being pending between the select and the update.
        // Claim nothing: the transaction is left for a later pass.
        unmatched++;
        console.log(
          `[TransactionMatcher] Payment ${result.paymentId} was no longer pending; transaction ${tx.transactionId} left unmatched`
        );
        continue;
      }

      // Settled, so it can no longer take a second transfer in this batch.
      const idx = matchablePayments.findIndex((p) => p.id === result.paymentId);
      if (idx >= 0) matchablePayments.splice(idx, 1);

      matched++;
      results.push({
        transactionId: tx.transactionId,
        paymentId: result.paymentId,
        confidence: "exact",
      });
      console.log(
        `[TransactionMatcher] Exact match: payment ${result.paymentId} marked paid (${tx.amount} EUR)`
      );
    } else if (result.confidence === "amount_mismatch") {
      // D-06: Flag for landlord review
      await db
        .update(payments)
        .set({
          notes: appendNote(
            row?.notes,
            `Amount mismatch from bank transfer. Expected: ${result.expectedAmount} EUR, Received: ${result.matchedAmount} EUR. Transaction: ${tx.transactionId}. Debtor: ${tx.debtorName || "unknown"}. Requires landlord review.`
          ),
          updatedAt: new Date(),
        })
        .where(eq(payments.id, result.paymentId));

      mismatched++;
      results.push({
        transactionId: tx.transactionId,
        paymentId: result.paymentId,
        confidence: "amount_mismatch",
      });
      console.log(
        `[TransactionMatcher] Amount mismatch: payment ${result.paymentId} (expected ${result.expectedAmount}, got ${result.matchedAmount})`
      );
    }
  }

  return { matched, mismatched, unmatched, results };
}
