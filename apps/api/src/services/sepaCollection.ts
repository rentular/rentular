import { and, eq, inArray, isNull } from "drizzle-orm";
import { getDb, payments } from "@rentular/db";
import {
  conflictingResourceId,
  createPayment,
  getMandate,
  isDefiniteFailure,
  isRetryFailed,
  retryPayment,
} from "../lib/gocardless";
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

// ---------------------------------------------------------------------------
// Submitting a debit
// ---------------------------------------------------------------------------

const LOG = "[SepaCollection]";
const WEBHOOK_REVIEW_NOTE = "Auto-created from webhook";
/** Statuses a webhook may already have recorded that must not be lost. */
const TERMINAL_REVIEW_STATUSES = ["paid", "failed", "cancelled"];

export type CollectOutcome =
  | { kind: "submitted"; gocardlessPaymentId: string; chargeDate: string | null }
  | { kind: "attached"; gocardlessPaymentId: string }
  | { kind: "not_claimed" }
  | {
      kind: "mandate_unusable";
      usability: "dead" | "not_ready" | "unknown";
      mandateStatus: string | null;
    }
  | { kind: "mandate_lookup_failed" }
  | { kind: "rejected"; message: string }
  | { kind: "uncertain" };

export type RetryOutcome =
  | { kind: "retried" }
  | { kind: "not_claimed" }
  | { kind: "not_retryable" }
  | { kind: "rejected"; message: string }
  | { kind: "uncertain" };

/** mysql2 reports the unique index both ways; accept either, as bankStatementImporter does. */
function isDuplicateKeyError(err: unknown): boolean {
  if (!err) return false;
  const e = err as { code?: string; message?: string };
  if (e.code === "ER_DUP_ENTRY") return true;
  return typeof e.message === "string" && e.message.includes("Duplicate entry");
}

/**
 * A short reason for the landlord, taken from the error's own message text and
 * nothing else. The error object is never logged or returned: `err.response`
 * is got's response, and its `request.options.headers` carries the bearer
 * token.
 */
function shortMessage(err: unknown, fallback: string): string {
  try {
    const m = (err as { message?: unknown }).message;
    if (typeof m === "string" && m.trim()) return m.trim().slice(0, 200);
  } catch {
    // an exotic error object: fall through to the fallback
  }
  return fallback;
}

/** The mandate's status as a plain string, for reporting. */
function mandateStatusOf(mandate: unknown): string | null {
  const s = (mandate as { status?: unknown })?.status;
  return typeof s === "string" ? s : null;
}

type PreCreateRow = {
  status: string;
  gocardlessPaymentId: string | null;
  amount: string;
  sepaAttempt: number | null;
};

/** The row as it stands right now: status, id, amount and attempt counter. */
async function readRow(db: Db, paymentId: string): Promise<PreCreateRow | null> {
  const rows = (await db
    .select({
      status: payments.status,
      gocardlessPaymentId: payments.gocardlessPaymentId,
      amount: payments.amount,
      sepaAttempt: payments.sepaAttempt,
    })
    .from(payments)
    .where(eq(payments.id, paymentId))
    .limit(1)) as unknown as PreCreateRow[];
  return rows[0] ?? null;
}

/**
 * Write the GoCardless id onto the row we claimed.
 *
 * The unique index on payments.gocardless_payment_id means this can fail
 * because another row already holds the id. Exactly one such holder is safe to
 * resolve automatically: the 0.00 placeholder a webhook creates when it sees a
 * payment Rentular has no row for. That row is a stand-in for this one, so it
 * is deleted and anything terminal the webhook already recorded is carried
 * over. Any other holder is a real row for real money and is left alone, which
 * leaves the caller with an uncertain outcome and a log line to act on.
 *
 * Never throws. By the time this runs a debit may already have been taken, and
 * a throw escaping into a batch of rows would abandon the rest of them. False
 * means "the id is not on the row", which the caller reports as uncertain: the
 * row stays `processing` with no id, and the resume pass resubmits under the
 * same key, which comes back with the payment that already exists.
 */
async function attachGoCardlessId(
  db: Db,
  paymentId: string,
  leaseId: string,
  gcId: string,
): Promise<boolean> {
  try {
    await db
      .update(payments)
      .set({ gocardlessPaymentId: gcId, updatedAt: new Date() })
      .where(eq(payments.id, paymentId));
    return true;
  } catch (err) {
    if (!isDuplicateKeyError(err)) {
      console.error(`${LOG} payment ${paymentId}: could not store GoCardless id ${gcId}`);
      return false;
    }
  }

  try {
    return await resolveIdHolder(db, paymentId, leaseId, gcId);
  } catch {
    console.error(`${LOG} payment ${paymentId}: could not resolve the holder of ${gcId}`);
    return false;
  }
}

/** The duplicate-key half of attachGoCardlessId; its caller turns a throw into false. */
async function resolveIdHolder(
  db: Db,
  paymentId: string,
  leaseId: string,
  gcId: string,
): Promise<boolean> {
  const holders = (await db
    .select({
      id: payments.id,
      leaseId: payments.leaseId,
      amount: payments.amount,
      notes: payments.notes,
      status: payments.status,
      paidDate: payments.paidDate,
    })
    .from(payments)
    .where(eq(payments.gocardlessPaymentId, gcId))
    .limit(1)) as unknown as Array<{
    id: string;
    leaseId: string;
    amount: string;
    notes: string | null;
    status: string;
    paidDate: string | null;
  }>;

  const holder = holders[0];
  const mergeable =
    !!holder &&
    holder.id !== paymentId &&
    holder.leaseId === leaseId &&
    Number(holder.amount) === 0 &&
    (holder.notes ?? "").startsWith(WEBHOOK_REVIEW_NOTE);

  if (!mergeable) {
    console.error(
      `${LOG} cannot attach ${gcId} to payment ${paymentId}: held by payment ${holder?.id ?? "unknown"}`,
    );
    return false;
  }

  await db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    await t.delete(payments).where(eq(payments.id, holder.id));
    const set: Record<string, unknown> = {
      gocardlessPaymentId: gcId,
      updatedAt: new Date(),
    };
    if (TERMINAL_REVIEW_STATUSES.includes(holder.status)) {
      set.status = holder.status;
      set.paidDate = holder.paidDate;
    }
    await t.update(payments).set(set).where(eq(payments.id, paymentId));
  });

  console.log(`${LOG} payment ${paymentId}: merged webhook review row ${holder.id} for ${gcId}`);
  return true;
}

/**
 * Submit one SEPA debit for one payment row.
 *
 * The order is the whole point:
 *
 *   mandate lookup -> usability -> claim -> read the row -> create -> stamp
 *
 * Nothing is written before the mandate is known good, nothing is sent before
 * the row is claimed, and the read of the attempt counter is the last database
 * step before the create so the key is built from the row as it stands at that
 * moment.
 *
 * `from` is the status the row is being taken out of. "resume" means the row
 * is already `processing` with no GoCardless id, because an earlier submit's
 * outcome was never learned; it is resubmitted under its original key, which
 * is what makes resuming safe.
 */
export async function collectPaymentRow(
  db: Db,
  input: {
    paymentId: string;
    leaseId: string;
    ownerId: string;
    mandateId: string;
    amount: string | number;
    dueDate: string;
    from: "pending" | "failed" | "resume";
  },
): Promise<CollectOutcome> {
  const { paymentId, leaseId, ownerId, mandateId, amount, dueDate, from } = input;
  const releaseTo = from === "resume" ? "pending" : from;

  // A debit is money leaving an account, so the amount is checked before
  // anything else happens rather than trusted into a key and a request body.
  let cents: number;
  try {
    cents = toCents(amount);
  } catch {
    cents = NaN;
  }
  if (!Number.isFinite(cents) || cents <= 0) {
    console.log(`${LOG} payment ${paymentId}: rejected, amount is not a positive number`);
    return { kind: "rejected", message: "Amount must be a positive number" };
  }

  // 1. The mandate decides whether a debit is possible at all, and carries the
  //    earliest date GoCardless will accept.
  let mandate: Record<string, unknown>;
  try {
    mandate = (await getMandate({ ownerId }, mandateId)) as Record<string, unknown>;
  } catch {
    console.log(`${LOG} payment ${paymentId}: mandate lookup failed`);
    return { kind: "mandate_lookup_failed" };
  }

  // 2. Anything but a usable mandate writes nothing and sends nothing.
  const usability = mandateUsability(mandate?.status);
  if (usability !== "usable") {
    console.log(`${LOG} payment ${paymentId}: mandate ${usability}`);
    return { kind: "mandate_unusable", usability, mandateStatus: mandateStatusOf(mandate) };
  }

  // 3. The claim, bound to the amount about to be submitted. A resume already
  //    holds the row, so it claims nothing.
  if (from !== "resume") {
    const claimed = await claimPayment(db, paymentId, [from], amount);
    if (!claimed) {
      console.log(`${LOG} payment ${paymentId}: not claimed`);
      return { kind: "not_claimed" };
    }
  }

  // 4. The last database step before the create. Nothing is awaited between
  //    this read and the request except building the key and the charge date
  //    from values already in memory.
  const row = await readRow(db, paymentId);
  if (!row) {
    // The row we just claimed cannot be read. Submit nothing and guess
    // nothing: a wrong attempt counter is a new key, which is a second debit.
    console.log(`${LOG} payment ${paymentId}: row unreadable after claim, not submitting`);
    return { kind: "uncertain" };
  }

  if (from === "resume") {
    const stillOurs =
      row.status === "processing" && row.gocardlessPaymentId === null && toCents(row.amount) === cents;
    if (!stillOurs) {
      // The landlord cancelled it, a webhook attached an id, or an indexation
      // changed the amount since this row was picked up.
      console.log(`${LOG} payment ${paymentId}: resume abandoned, the row moved on`);
      return { kind: "not_claimed" };
    }
  }

  const attempt = row.sepaAttempt ?? 0;

  if (from !== "resume" && row.gocardlessPaymentId !== null && attempt === 0) {
    // A row that has never had a debit cancelled should not be carrying a
    // GoCardless payment id. Submitting here could be a second debit for the
    // same period, so it stops and waits for a human instead; the row keeps
    // the claim so the daily job does not keep finding it.
    console.error(
      `${LOG} payment ${paymentId}: claimed row already holds ${row.gocardlessPaymentId} at attempt 0, not submitting`,
    );
    return { kind: "uncertain" };
  }

  const chargeDate = clampChargeDate(dueDate, mandate?.next_possible_charge_date);
  const idempotencyKey = buildIdempotencyKey(paymentId, amount, attempt);

  try {
    // 5. A duplicate create does not raise: with this client the SDK answers
    //    an idempotency conflict by fetching and returning the payment that
    //    already exists (gocardless-nodejs 4.8.2, api/api.js:93-95). So this
    //    branch covers both a fresh create and a replay of one, and either
    //    way the right action is the same: stamp the row with the id it came
    //    back with. It is never treated as "nothing exists yet".
    const gc = await createPayment(
      { ownerId },
      {
        mandateId,
        amount: cents / 100,
        description: "Rent payment",
        chargeDate,
        metadata: { lease_id: leaseId, payment_id: paymentId },
        idempotencyKey,
      },
    );

    const attached = await attachGoCardlessId(db, paymentId, leaseId, gc.paymentId);
    if (!attached) return { kind: "uncertain" };

    console.log(
      `${LOG} payment ${paymentId}: submitted as ${gc.paymentId}, charge date ${gc.chargeDate ?? "earliest possible"}`,
    );
    return {
      kind: "submitted",
      gocardlessPaymentId: gc.paymentId,
      chargeDate: gc.chargeDate ?? null,
    };
  } catch (err) {
    // The safety net for a conflict that does raise, which happens only on a
    // client built with raiseOnIdempotencyConflict or on a conflict arriving
    // by another route. The returned-payment path above is the live one.
    const existing = conflictingResourceId(err);
    if (existing) {
      const attached = await attachGoCardlessId(db, paymentId, leaseId, existing);
      if (!attached) return { kind: "uncertain" };
      console.log(`${LOG} payment ${paymentId}: attached existing payment ${existing}`);
      return { kind: "attached", gocardlessPaymentId: existing };
    }

    if (isDefiniteFailure(err)) {
      // GoCardless refused and created nothing, so the row goes back and the
      // normal reminders apply. The WHERE also requires the row to still be
      // the one we claimed and to carry no id.
      await db
        .update(payments)
        .set({ status: releaseTo, updatedAt: new Date() })
        .where(
          and(
            eq(payments.id, paymentId),
            eq(payments.status, "processing"),
            isNull(payments.gocardlessPaymentId),
          ),
        );
      const message = shortMessage(err, "GoCardless refused the payment");
      console.log(`${LOG} payment ${paymentId}: rejected, released to ${releaseTo}`);
      return { kind: "rejected", message };
    }

    // Unknown outcome: the payment may exist. Write nothing. The row stays
    // processing, and the next run resubmits with the same key, which cannot
    // double charge. Never reset to pending here: that would expose the row
    // to a second create under a key GoCardless might no longer honour.
    console.log(`${LOG} payment ${paymentId}: outcome uncertain, row left processing`);
    return { kind: "uncertain" };
  }
}

/**
 * Retry a debit GoCardless already failed, through GoCardless's own retry
 * action so it stays the same payment rather than becoming a second one.
 *
 * `automatic` stamps sepa_auto_retried_at in the claiming UPDATE, which is
 * what limits the daily job to one retry per row. The stamp is never cleared,
 * including when the retry is refused: the landlord's manual retry button
 * stays available either way.
 */
export async function retryFailedDebit(
  db: Db,
  input: {
    paymentId: string;
    ownerId: string;
    gocardlessPaymentId: string;
    automatic: boolean;
  },
): Promise<RetryOutcome> {
  const { paymentId, ownerId, gocardlessPaymentId, automatic } = input;

  // null expectedAmount: GoCardless holds the amount of the payment being
  // retried, so there is nothing of ours for the claim to bind to.
  const claimed = await claimPayment(db, paymentId, ["failed"], null, {
    stampAutoRetry: automatic,
  });
  if (!claimed) {
    console.log(`${LOG} payment ${paymentId}: retry not claimed`);
    return { kind: "not_claimed" };
  }

  const release = async (): Promise<void> => {
    await db
      .update(payments)
      .set({ status: "failed", updatedAt: new Date() })
      .where(and(eq(payments.id, paymentId), eq(payments.status, "processing")));
  };

  try {
    await retryPayment({ ownerId }, gocardlessPaymentId);
    console.log(`${LOG} payment ${paymentId}: retried ${gocardlessPaymentId}`);
    return { kind: "retried" };
  } catch (err) {
    // retry_failed first: it is the specific refusal, and it is also a
    // definite failure, so the general branch would swallow it.
    if (isRetryFailed(err)) {
      await release();
      console.log(`${LOG} payment ${paymentId}: ${gocardlessPaymentId} is not retryable`);
      return { kind: "not_retryable" };
    }
    if (isDefiniteFailure(err)) {
      await release();
      const message = shortMessage(err, "GoCardless refused the retry");
      console.log(`${LOG} payment ${paymentId}: retry rejected`);
      return { kind: "rejected", message };
    }
    // The retry may have reached GoCardless. Leave the row processing: if it
    // did, the webhook moves the row on, and a row put back to failed could
    // not then accept a "confirmed".
    console.log(`${LOG} payment ${paymentId}: retry outcome uncertain, row left processing`);
    return { kind: "uncertain" };
  }
}

/**
 * What would happen if this row were collected now: is the mandate usable, and
 * which date would GoCardless be asked for. Reads only, writes nothing, so a
 * confirm dialog can show the landlord the real charge date.
 */
export async function previewCharge(input: {
  ownerId: string;
  mandateId: string;
  dueDate: string;
}): Promise<{
  usability: "usable" | "dead" | "not_ready" | "unknown";
  chargeDate: string | null;
}> {
  try {
    const mandate = (await getMandate({ ownerId: input.ownerId }, input.mandateId)) as Record<
      string,
      unknown
    >;
    return {
      usability: mandateUsability(mandate?.status),
      chargeDate: clampChargeDate(input.dueDate, mandate?.next_possible_charge_date) ?? null,
    };
  } catch {
    return { usability: "unknown", chargeDate: null };
  }
}
