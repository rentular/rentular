/**
 * Re-derive the payment link on historical bank_statements rows.
 *
 *   pnpm --filter @rentular/api exec tsx src/scripts/backfillBankStatementMatches.ts [--apply]
 *
 * Until this phase the sync stamped match_status on every imported row that
 * carried a 12-digit structured communication and never wrote
 * matched_payment_id, so rows exist that claim "matched" or
 * "mismatched_amount" without naming any payment, some of which matched
 * nothing at all. This script rebuilds the link from the only evidence left:
 * the note line the matcher wrote on the payment, which carries the
 * transaction id. It writes only where exactly one payment of that statement's
 * own landlord names the transaction.
 *
 * The script is optional. Leaving the old rows as they are is a valid outcome:
 * nothing reads match_status for a money decision, and the rows are an audit
 * trail of a pre-release product. Run it only if a landlord would otherwise be
 * misled by a reconciliation screen, and on m1 only after the mysqldump
 * backup.
 *
 * It never sets a row back to "unmatched". An unmatched row is picked up again
 * by the automatic IBAN and amount passes, where an old transfer could settle a
 * currently open month.
 *
 * Output carries statement, payment and transaction ids only: no counterparty
 * name, no IBAN, no decrypted payload.
 *
 * Exit codes: 0 the run finished, 1 an error, 2 bad arguments.
 */

import { fileURLToPath } from "node:url";
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import {
  getDb,
  bankConnections,
  bankStatements,
  leases,
  payments,
} from "@rentular/db";

const USAGE =
  "Usage: pnpm --filter @rentular/api exec tsx src/scripts/backfillBankStatementMatches.ts [--apply]";

/** The statuses that can only have come from the old blanket update. */
const CLAIMED_STATUSES = ["matched", "mismatched_amount"] as const;

export interface BackfillStatement {
  id: string;
  ownerId: string;
  externalTransactionId: string;
  matchStatus: string;
  matchedPaymentId: string | null;
}

export interface BackfillPayment {
  id: string;
  ownerId: string;
  notes: string | null;
}

export type BackfillDecision =
  | {
      statementId: string;
      kind: "link";
      paymentId: string;
      matchStatus: "matched" | "mismatched_amount";
    }
  | { statementId: string; kind: "ambiguous" }
  | { statementId: string; kind: "no_evidence" };

/**
 * Read the kind of match a payment's notes record for one transaction.
 *
 * The matcher writes its line as "Auto-matched from bank transfer. Transaction:
 * <id>." or "Amount mismatch from bank transfer. ... Transaction: <id>.", and
 * appends it to whatever the notes already said, so the line is looked up per
 * line rather than on the whole field. The trailing dot is part of the marker:
 * without it "tx-1" would also be found inside "tx-12".
 */
function evidenceStatus(
  notes: string | null,
  externalTransactionId: string,
): "matched" | "mismatched_amount" | null {
  if (!notes) return null;
  const marker = `Transaction: ${externalTransactionId}.`;
  for (const line of notes.split("\n")) {
    if (!line.includes(marker)) continue;
    if (line.startsWith("Auto-matched from bank transfer")) return "matched";
    if (line.startsWith("Amount mismatch from bank transfer")) {
      return "mismatched_amount";
    }
  }
  return null;
}

/**
 * Decide what to do with each statement, without touching the database.
 *
 * A candidate payment must belong to the same landlord as the statement's
 * connection. Two candidates mean the evidence cannot say which period the
 * transfer settled, and that is left for a human rather than guessed.
 */
export function planBackfill(
  statements: BackfillStatement[],
  candidatePayments: BackfillPayment[],
): BackfillDecision[] {
  const decisions: BackfillDecision[] = [];

  for (const st of statements) {
    const claimed = (CLAIMED_STATUSES as readonly string[]).includes(
      st.matchStatus,
    );
    if (!claimed || st.matchedPaymentId !== null) continue;

    const hits = candidatePayments
      .filter((p) => p.ownerId === st.ownerId)
      .map((p) => ({
        id: p.id,
        status: evidenceStatus(p.notes, st.externalTransactionId),
      }))
      .filter((p) => p.status !== null);

    if (hits.length === 0) {
      decisions.push({ statementId: st.id, kind: "no_evidence" });
      continue;
    }
    if (hits.length > 1) {
      decisions.push({ statementId: st.id, kind: "ambiguous" });
      continue;
    }

    decisions.push({
      statementId: st.id,
      kind: "link",
      paymentId: hits[0].id,
      matchStatus: hits[0].status as "matched" | "mismatched_amount",
    });
  }

  return decisions;
}

export async function run(opts: { apply: boolean }): Promise<void> {
  console.log(
    opts.apply
      ? "APPLY: changes will be written"
      : "DRY RUN: nothing will be written",
  );

  const db = getDb();

  // Every row that claims a match but names no payment, with the owner taken
  // from its own connection. The owner is never an argument: a statement may
  // only ever be linked to a payment of the landlord who owns the connection.
  const statements = (await db
    .select({
      id: bankStatements.id,
      ownerId: bankConnections.ownerId,
      externalTransactionId: bankStatements.externalTransactionId,
      matchStatus: bankStatements.matchStatus,
      matchedPaymentId: bankStatements.matchedPaymentId,
    })
    .from(bankStatements)
    .innerJoin(
      bankConnections,
      eq(bankStatements.connectionId, bankConnections.id),
    )
    .where(
      and(
        inArray(bankStatements.matchStatus, [...CLAIMED_STATUSES]),
        isNull(bankStatements.matchedPaymentId),
      ),
    )) as BackfillStatement[];

  if (statements.length === 0) {
    console.log("0 to link, 0 ambiguous, 0 without evidence");
    return;
  }

  const owners = [...new Set(statements.map((s) => s.ownerId))];

  // One pass over the candidate landlords' payments that carry any notes. This
  // is a one-shot operator script, so a single wide read is simpler and safer
  // than a query per statement.
  const candidatePayments = (await db
    .select({
      id: payments.id,
      ownerId: leases.ownerId,
      notes: payments.notes,
    })
    .from(payments)
    .innerJoin(leases, eq(payments.leaseId, leases.id))
    .where(
      and(inArray(leases.ownerId, owners), isNotNull(payments.notes)),
    )) as BackfillPayment[];

  const decisions = planBackfill(statements, candidatePayments);

  let links = 0;
  let ambiguous = 0;
  let noEvidence = 0;

  for (const d of decisions) {
    if (d.kind === "ambiguous") {
      ambiguous++;
      console.log(
        `ambiguous statement ${d.statementId}: more than one payment names this transaction, left untouched`,
      );
      continue;
    }
    if (d.kind === "no_evidence") {
      noEvidence++;
      console.log(
        `no evidence for statement ${d.statementId}: no payment names this transaction, left untouched`,
      );
      continue;
    }

    links++;
    if (!opts.apply) {
      console.log(
        `would link statement ${d.statementId} to payment ${d.paymentId} as ${d.matchStatus}`,
      );
      continue;
    }

    // matched_at is left as it is: the old blanket update already stamped a
    // time, and inventing a new one would hide when the row was imported.
    await db
      .update(bankStatements)
      .set({ matchedPaymentId: d.paymentId, matchStatus: d.matchStatus })
      .where(
        and(
          eq(bankStatements.id, d.statementId),
          isNull(bankStatements.matchedPaymentId),
        ),
      );
    console.log(
      `linked statement ${d.statementId} to payment ${d.paymentId} as ${d.matchStatus}`,
    );
  }

  console.log(
    `${links} to link, ${ambiguous} ambiguous, ${noEvidence} without evidence`,
  );
}

export async function main(argv: string[]): Promise<number> {
  if (argv.length > 1 || (argv.length === 1 && argv[0] !== "--apply")) {
    console.log(USAGE);
    return 2;
  }

  await run({ apply: argv[0] === "--apply" });
  return 0;
}

// Only run main() when this module is the process entrypoint, so importing it
// from the unit test never opens a database connection.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error("[BackfillMatches] Failed:", err);
      process.exit(1);
    });
}
