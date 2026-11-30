import { willAutoRetryFailedDebit } from "./sepaCollection";

/**
 * Which rows the evening overdue pass reminds.
 *
 * A failed SEPA debit is either retried by the daily job or reminded like any
 * other unpaid rent, never neither. Cancelling or losing a payment instrument
 * must not drop the debt: the rent is owed whichever way it was going to be
 * paid (D-04, D-39).
 *
 * The retry side is defined once, in willAutoRetryFailedDebit, and this
 * function is its negation, so changing one changes both (D-06). That is why
 * the conditions are not restated here: a second copy of "the job will take
 * care of it" is how a row ends up in the gap between the two rules, retried
 * by nothing and chased by nothing. In particular this covers automatic
 * collection being switched off, which is how the phase ships, a lease whose
 * mandate died, and a row too old for the retry pass.
 *
 * Pure, and in its own file, because paymentCheckWorker.ts starts a BullMQ
 * worker on import and so cannot be imported by a test.
 */

type FailedDebitRow = Parameters<typeof willAutoRetryFailedDebit>[0];
type FailedDebitLease = Parameters<typeof willAutoRetryFailedDebit>[1];

export function isOverdueReminderRow(
  row: FailedDebitRow,
  lease: FailedDebitLease,
  ctx: { today: string; autoCollectEnabled: boolean },
): boolean {
  // Rent nothing has been done about yet.
  if (row.status === "pending") return true;
  // processing is a debit in flight and the rest are settled or closed:
  // neither is chased.
  if (row.status !== "failed") return false;
  return !willAutoRetryFailedDebit(row, lease, {
    today: ctx.today,
    enabled: ctx.autoCollectEnabled,
  });
}
