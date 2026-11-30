import { and, eq, inArray, isNull } from "drizzle-orm";
import { getDb, payments } from "@rentular/db";
import { isRemainderNote } from "./expectedPayments";

/**
 * The one code path that submits or retries a SEPA debit for a payment row.
 *
 * Every SEPA debit in this codebase must go through this file. It exists
 * because a debit takes money out of a real tenant's bank account, and the
 * three guarantees below cannot be provided by a caller that re-implements
 * them. They are database-level and provider-level, never timing:
 *
 *   1. A row leaves `pending` (or `failed`) exactly once. The status check IS
 *      the update: one conditional UPDATE, then branch on affectedRows. No
 *      caller reads the row, decides, and then writes.
 *   2. The claim happens before the GoCardless call. A refusal GoCardless has
 *      positively confirmed gives the row back; any uncertain outcome leaves
 *      the row `processing` and writes nothing, because "we do not know"
 *      must cost a delayed collection and never a second debit.
 *   3. The Idempotency-Key is derived from the row, so a replay after a crash
 *      or a timeout is the same request to GoCardless and cannot create a
 *      second payment. Nothing random or time-based may enter that key.
 *
 * Mandate statuses, from GoCardless: payments can be created against
 * pending_submission, submitted and active. cancelled, failed, expired,
 * consumed, blocked and suspended_by_payer are terminal.
 * pending_customer_approval is not ready yet. Anything else is unknown and
 * never debits.
 */

type Db = ReturnType<typeof getDb>;

/**
 * Days between the failed debit and its one automatic retry. SEPA Core
 * failure reasons can arrive up to two banking days after the charge date, so
 * a sooner retry risks firing while the first attempt's R-transaction is
 * still in flight. Four days also clears a weekend in every case. GoCardless
 * imposes no delay of its own.
 */
export const SEPA_AUTO_RETRY_DELAY_DAYS = 4;

/**
 * How long a `processing` row with no GoCardless id may still be resubmitted
 * under its original key. GoCardless honours an idempotency key for at least
 * 30 days; past that a resubmit would be a fresh create next to a payment
 * that may already exist, so such a row needs a human instead.
 */
export const SEPA_RESUME_MAX_AGE_DAYS = 25;

const USABLE_MANDATE_STATUSES = ["pending_submission", "submitted", "active"];
const DEAD_MANDATE_STATUSES = [
  "cancelled",
  "failed",
  "expired",
  "consumed",
  "blocked",
  "suspended_by_payer",
];

const YMD = /^\d{4}-\d{2}-\d{2}$/;

/** Days since the Unix epoch. Same shape as communicationSchedule.ts:45-47. */
function dayNumber(ymd: string): number {
  return (
    Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10))) /
    86_400_000
  );
}

/** A YYYY-MM-DD string that is also a real calendar date, or null. */
function asCalendarDate(value: unknown): string | null {
  if (typeof value !== "string" || !YMD.test(value)) return null;
  const n = dayNumber(value);
  if (!Number.isFinite(n)) return null;
  // Round-trip, so 2026-02-30 and 2026-13-40 are rejected rather than rolled.
  return new Date(n * 86_400_000).toISOString().slice(0, 10) === value ? value : null;
}

/** An amount in whole cents. Throws rather than produce a key from garbage. */
function toCents(amount: string | number): number {
  const n = typeof amount === "number" ? amount : Number(amount);
  if (!Number.isFinite(n)) {
    throw new TypeError("sepaCollection: amount is not a finite number");
  }
  return Math.round(n * 100);
}

/** The two-decimal form the DECIMAL(10,2) column stores. */
function twoDecimals(amount: string | number): string {
  return (toCents(amount) / 100).toFixed(2);
}

/**
 * The Idempotency-Key for one submission of one row.
 *
 * Pure, and deliberately so: no Date, no crypto, no counter. A replay after a
 * crash or a client timeout must produce the identical string, because that
 * string is the only thing standing between a resubmit and a second debit.
 * GoCardless honours a key for at least 30 days, which covers a rent cycle.
 *
 * The amount in cents is part of the key so that a resubmit at a NEW amount
 * (an indexation raise) is a distinct create, while a replay of the same
 * submit deduplicates.
 *
 * `attempt` is the row's payments.sepa_attempt, which goes up only when
 * GoCardless cancels this row's debit and the rent stays owed. That event
 * returns the row to `pending`, and collecting it again must be a new
 * payment rather than a conflict answered with the old cancelled one. A
 * retry or a resume never touches the counter, so a replay still sends the
 * identical key. The mandate id is deliberately not in the key: a row
 * resumed after its lease switched mandates would then get a new key while
 * the first payment may still exist.
 *
 * Length, worst case: 13 + 36 (uuid) + 1 + 10 + 1 + 4 = 65, inside the
 * 128-character limit.
 */
export function buildIdempotencyKey(
  paymentId: string,
  amount: string | number,
  attempt: number,
): string {
  return `rentular-pay-${paymentId}-${toCents(amount)}-${attempt}`;
}

/**
 * The charge date to send, or undefined to send none.
 *
 * GoCardless refuses to create a payment whose charge_date is before the
 * mandate's next_possible_charge_date, so the due date is clamped UP to that
 * date and never down. When the mandate's date is not a date we can read,
 * the field is omitted entirely and GoCardless collects as soon as possible,
 * which is strictly safer than guessing. No date is ever constructed from a
 * partially parsed value.
 */
export function clampChargeDate(desired: string, nextPossible: unknown): string | undefined {
  const npcd = asCalendarDate(nextPossible);
  const want = asCalendarDate(desired);
  if (!want) return npcd ?? undefined;
  if (!npcd) return undefined;
  return want >= npcd ? want : npcd;
}

/** Can GoCardless create a payment against a mandate in this status? */
export function mandateUsability(
  status: unknown,
): "usable" | "dead" | "not_ready" | "unknown" {
  if (typeof status !== "string") return "unknown";
  const s = status.trim().toLowerCase();
  if (USABLE_MANDATE_STATUSES.includes(s)) return "usable";
  if (DEAD_MANDATE_STATUSES.includes(s)) return "dead";
  if (s === "pending_customer_approval") return "not_ready";
  return "unknown";
}

/**
 * Take a payment row from `pending` (or `failed`) to `processing`, and tell
 * the caller whether it was this caller that took it.
 *
 * One conditional UPDATE, modelled on revokeToken in lib/apiTokens.ts. The
 * row is never read first, and the generic transition helper in
 * paymentStateMachine.ts is deliberately not used here: it reads, decides in
 * application memory, and then writes with WHERE id only, so two callers can
 * both see `pending` and both submit a debit. That helper stays for
 * webhook-driven transitions, where the provider is the one deciding.
 *
 * `expectedAmount` is the amount the caller read and is about to submit. When
 * it is given, the claim also requires the row's amount to still equal it, so
 * a row whose amount changed between the read and the claim (an indexation
 * raise) is not claimed. Without that condition the raise could rewrite the
 * amount of a row that was just claimed, and a later resume would submit the
 * new amount under a new key next to the debit already made at the old one.
 * Pass null only when retrying an existing GoCardless payment, whose amount
 * GoCardless already holds.
 */
export async function claimPayment(
  db: Db,
  paymentId: string,
  from: Array<"pending" | "failed">,
  expectedAmount: string | number | null,
  extra?: { stampAutoRetry?: boolean },
): Promise<boolean> {
  const now = new Date();
  const set: Record<string, unknown> = { status: "processing", updatedAt: now };
  const conditions = [
    eq(payments.id, paymentId),
    inArray(payments.status, from),
    eq(payments.isIgnored, false),
  ];

  if (expectedAmount !== null) {
    conditions.push(eq(payments.amount, twoDecimals(expectedAmount)));
  }
  if (extra?.stampAutoRetry) {
    // The stamp is set in the same statement that claims the row, so the one
    // automatic retry cannot be used twice even by two simultaneous runs.
    set.sepaAutoRetriedAt = now;
    conditions.push(isNull(payments.sepaAutoRetriedAt));
  }

  const result = (await db
    .update(payments)
    .set(set)
    .where(and(...conditions))) as unknown as Array<{ affectedRows?: number }>;

  // An unreadable affectedRows means the claim FAILED. Do not add an
  // "undefined means true" fallback here, however convenient it is for a
  // mocked test: it would turn a driver quirk into a second debit.
  return (result?.[0]?.affectedRows ?? 0) > 0;
}

/**
 * Is automatic SEPA collection switched on? Unset means off, so a deploy and
 * the decision to start debiting tenants stay two separate operator actions.
 *
 * It lives in this file rather than in the worker because the reminder worker
 * needs the same answer, and importing a worker module starts a BullMQ worker.
 */
export function isSepaAutoCollectEnabled(): boolean {
  const v = (process.env.SEPA_AUTO_COLLECT || "").trim().toLowerCase();
  return v === "true" || v === "1" || v === "yes";
}

/**
 * How far past its due date a row may be and still be collected automatically.
 *
 * A remainder row is billed for the month it covers, which for indexation
 * arrears can be several months back, so a 60-day floor would create rows that
 * automatic collection then ignores. The 200-day window is bounded by the
 * remainder sweep's own lookback.
 */
export function maxCollectAgeDays(notes: string | null | undefined): number {
  return isRemainderNote(notes) ? 200 : 60;
}

/**
 * Will the daily job still retry this failed debit on its own?
 *
 * This is the single definition of "the job will take care of it". The
 * reminder worker chases every failed row for which this is false, so a
 * failed debit is always either retried or chased. Do not narrow one side
 * without the other, or a tenant's arrears fall between them.
 */
export function willAutoRetryFailedDebit(
  row: {
    status: string;
    gocardlessPaymentId: string | null;
    sepaAutoRetriedAt: Date | null;
    isIgnored: boolean;
    amount: string | number;
    dueDate: string;
    notes: string | null | undefined;
  },
  lease: {
    status: string;
    paymentMethod: string;
    gocardlessMandateId: string | null;
  },
  ctx: { today: string; enabled: boolean },
): boolean {
  if (!ctx.enabled) return false;
  if (row.status !== "failed") return false;
  if (!row.gocardlessPaymentId) return false;
  if (row.sepaAutoRetriedAt) return false;
  if (row.isIgnored) return false;
  if (!(Number(row.amount) > 0)) return false;
  if (lease.status !== "active") return false;
  if (lease.paymentMethod !== "gocardless") return false;
  if (!lease.gocardlessMandateId) return false;

  const due = asCalendarDate(row.dueDate);
  const today = asCalendarDate(ctx.today);
  if (!due || !today) return false;
  return dayNumber(today) - dayNumber(due) <= maxCollectAgeDays(row.notes);
}
