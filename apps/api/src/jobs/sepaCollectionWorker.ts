/**
 * The daily SEPA collection run: submit the rent GoCardless leases owe, resume
 * a submit whose outcome was never learned, retry a failed debit once, and tell
 * the landlord when a mandate needs attention.
 *
 * Two things about this file matter more than what it does.
 *
 * It is OFF unless SEPA_AUTO_COLLECT says otherwise, so deploying this and
 * starting to take money from real tenants stay two separate operator actions.
 * Be precise about what OFF means: no NEW debit is ever initiated, but Pass A
 * still runs, and Pass A resumes a submit whose outcome was never learned by
 * calling GoCardless again with the original idempotency key. GoCardless
 * dedupes on that key, so the resume cannot create a second debit; it finishes
 * work a manual collect already started. An operator who reads OFF as "nothing
 * reaches GoCardless at 07:00" is wrong, and that is worth knowing before a
 * rollout rather than after. Pass D also runs with the flag off, because a
 * failed debit on a dead mandate must still reach the landlord.
 * The flag helper lives in services/sepaCollection.ts, not here, because the
 * reminder worker needs the same answer and importing a worker module starts a
 * BullMQ worker.
 *
 * It writes no payment state of its own. Every debit goes through
 * collectPaymentRow or retryFailedDebit, whose single conditional UPDATE is
 * what decides who may debit a row; the webhook owns everything after that.
 * A row this job refuses stays exactly as it was, so the ordinary reminder
 * ladder keeps chasing it.
 */

import { Queue, Worker } from "bullmq";
import { and, eq, gt, isNotNull, isNull, like, lt, lte, notLike, or, sql } from "drizzle-orm";
import { getDb, leases, payments } from "@rentular/db";
import { getScheduleTimezone, todayInZone } from "../lib/timezone";
import { ownerOfProperty } from "../lib/gocardlessConnections";
import { REMAINDER_NOTE, depositNoteLike, isDepositNote } from "../services/expectedPayments";
import {
  SEPA_AUTO_RETRY_DELAY_DAYS,
  SEPA_RESUME_MAX_AGE_DAYS,
  collectPaymentRow,
  isSepaAutoCollectEnabled,
  maxCollectAgeDays,
  retryFailedDebit,
  willAutoRetryFailedDebit,
} from "../services/sepaCollection";
import { sendMandateNotice } from "../services/sepaMandateNotice";

type Db = ReturnType<typeof getDb>;

const QUEUE_NAME = "sepa-collection";
/** 07:00 local: after the 06:00 health index job, before the 08:00 report. */
const CRON_PATTERN = "0 7 * * *";
const LOG = "[SepaCollection]";

/**
 * Rows per pass. A slow GoCardless call must not let one morning's run still
 * be going when the next one starts (R3-9); the leftovers are picked up
 * tomorrow, and nothing is lost because the passes are all re-entrant.
 */
const PASS_LIMIT = 200;

/**
 * How long a submit may be in flight before the recovery pass treats it as
 * never answered. Short enough to recover the same morning, long enough that a
 * submit still running is not resumed underneath itself.
 */
const RESUME_MIN_AGE_MINUTES = 30;

const REMAINDER_NOTE_LIKE = `${REMAINDER_NOTE}%`;
/** One definition of the age floor, shared by the SQL and the in-code re-check. */
const REMAINDER_MAX_AGE = maxCollectAgeDays(REMAINDER_NOTE);
const ORDINARY_MAX_AGE = maxCollectAgeDays(null);

const connection = {
  host: process.env.REDIS_HOST || "localhost",
  port: Number(process.env.REDIS_PORT) || 6379,
  maxRetriesPerRequest: null,
};

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const YMD = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Days since the Unix epoch, so two calendar dates can be compared without a
 * timezone anywhere near them. Same shape as communicationSchedule.ts:45-47.
 * Null for anything that is not a plain YYYY-MM-DD: both inputs come from a
 * DATE column or from todayInZone, so this is a guard, not a parser.
 */
function dayNumber(ymd: unknown): number | null {
  if (typeof ymd !== "string" || !YMD.test(ymd)) return null;
  const y = Number(ymd.slice(0, 4));
  const m = Number(ymd.slice(5, 7));
  const d = Number(ymd.slice(8, 10));
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const n = Date.UTC(y, m - 1, d) / 86_400_000;
  return Number.isFinite(n) ? n : null;
}

/** Age of a timestamp in whole milliseconds, or null when it is unreadable. */
function ageMs(at: unknown, now: Date): number | null {
  const t = at instanceof Date ? at.getTime() : new Date(String(at)).getTime();
  return Number.isFinite(t) ? now.getTime() - t : null;
}

// ---------------------------------------------------------------------------
// The candidate rule
// ---------------------------------------------------------------------------

type CandidateRow = {
  status: string;
  isIgnored: boolean;
  amount: string | number;
  dueDate: string;
  notes: string | null;
};

type CandidateLease = {
  status: string;
  paymentMethod: string;
  sepaLeadDays: number;
};

/**
 * May this row be submitted for automatic collection today?
 *
 * The same rule the collect pass puts in its WHERE, applied again per row
 * before anything is submitted. The duplication is deliberate: the SQL keeps
 * the batch small, this decides, and a row the query should not have returned
 * is skipped rather than debited.
 *
 * The mandate id is NOT checked here. Its absence leads to a notice, not to
 * silence, so the caller handles it.
 */
export function isCollectCandidate(
  row: CandidateRow,
  lease: CandidateLease,
  today: string,
): boolean {
  if (row.status !== "pending") return false;
  if (row.isIgnored) return false;
  if (isDepositNote(row.notes)) return false;
  if (!(Number(row.amount) > 0)) return false;
  if (lease.status !== "active") return false;
  if (lease.paymentMethod !== "gocardless") return false;

  const due = dayNumber(row.dueDate);
  const now = dayNumber(today);
  if (due === null || now === null) return false;

  // The lead window is per lease: submit this many days before the due date.
  const lead = Number(lease.sepaLeadDays);
  if (!Number.isFinite(lead) || lead < 0) return false;
  if (due - now > lead) return false;

  // The floor. A remainder row reaches back further because the nightly sweep
  // dates indexation arrears to the month they cover, up to REMAINDER_LOOKBACK
  // _MONTHS back (D-36, D-38); a 60-day floor would create rows that automatic
  // collection then ignores forever.
  return now - due <= maxCollectAgeDays(row.notes);
}

/** Is this row still inside the window its own kind may be collected in? */
function withinAgeFloor(row: { dueDate: string; notes: string | null }, today: string): boolean {
  const due = dayNumber(row.dueDate);
  const now = dayNumber(today);
  if (due === null || now === null) return false;
  return now - due <= maxCollectAgeDays(row.notes);
}

/**
 * The age floor in SQL, in the same two cases as maxCollectAgeDays, built from
 * that function's own numbers so the two cannot drift. DATEDIFF rather than
 * DATE_SUB with an INTERVAL, because a plain function call over two columns
 * needs no interval-expression parsing.
 */
function ageFloorSql(today: string) {
  return or(
    and(
      like(payments.notes, REMAINDER_NOTE_LIKE),
      sql`DATEDIFF(${today}, ${payments.dueDate}) <= ${REMAINDER_MAX_AGE}`,
    ),
    and(
      or(isNull(payments.notes), notLike(payments.notes, REMAINDER_NOTE_LIKE)),
      sql`DATEDIFF(${today}, ${payments.dueDate}) <= ${ORDINARY_MAX_AGE}`,
    ),
  );
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

export type CollectionCounts = {
  resumed: number;
  submitted: number;
  skipped: number;
  notices: number;
  retried: number;
  errors: number;
};

type JoinedRow = { payments: typeof payments.$inferSelect; leases: typeof leases.$inferSelect };

/**
 * One morning's run.
 *
 * Pass A (recovery) and Pass D (a failed debit with no mandate left) run
 * whatever the flag says, because both only read and notify. Pass B (collect)
 * and Pass C (the one automatic retry) are the passes that move money, and
 * they run only when the operator has switched automatic collection on.
 */
export async function runSepaCollection(
  db: Db,
  today: string,
  now: Date = new Date(),
): Promise<CollectionCounts> {
  const counts: CollectionCounts = {
    resumed: 0,
    submitted: 0,
    skipped: 0,
    notices: 0,
    retried: 0,
    errors: 0,
  };

  await recoverUnconfirmed(db, counts, now);

  const enabled = isSepaAutoCollectEnabled();
  if (enabled) {
    await collectPending(db, today, counts);
    await retryFailed(db, today, counts, now);
  } else {
    console.log(
      `${LOG} automatic collection is off (SEPA_AUTO_COLLECT is not set); recovery and notices only`,
    );
  }

  await noticeForFailedWithoutMandate(db, today, counts);
  return counts;
}

/**
 * Pass A. A row left `processing` with no GoCardless id means an earlier
 * submit's outcome was never learned: the payment may exist at GoCardless or
 * may not.
 *
 * Resubmitting is safe, and only because of how it is done. The row was
 * already claimed by that first submit, and collectPaymentRow rebuilds the
 * SAME idempotency key from the row, which GoCardless honours for at least 30
 * days, so a replay comes back with the payment that already exists instead of
 * creating a second one. Two things end that: the key's guaranteed lifetime,
 * and the mandate. Past either, a resubmit would be a fresh create standing
 * next to a payment that may already be live, so the job stops and asks for a
 * human.
 *
 * The status of such a row is never changed here. Whether money moved is
 * unknown, and only the landlord can find out.
 */
async function recoverUnconfirmed(db: Db, counts: CollectionCounts, now: Date): Promise<void> {
  const cutoff = new Date(now.getTime() - RESUME_MIN_AGE_MINUTES * 60_000);

  const rows = (await db
    .select()
    .from(payments)
    .innerJoin(leases, eq(leases.id, payments.leaseId))
    .where(
      and(
        eq(payments.status, "processing"),
        eq(payments.method, "gocardless"),
        isNull(payments.gocardlessPaymentId),
        eq(payments.isIgnored, false),
        gt(payments.amount, "0"),
        lt(payments.updatedAt, cutoff),
      ),
    )
    .limit(PASS_LIMIT)) as JoinedRow[];

  for (const r of rows) {
    const row = r.payments;
    const lease = r.leases;
    try {
      // The lease's payment method is deliberately not checked: this row was
      // already submitted through GoCardless, and learning the outcome of that
      // submit stays right even if the contract has since moved to transfers.
      if (row.status !== "processing" || row.gocardlessPaymentId !== null) {
        counts.skipped++;
        continue;
      }
      if (!(Number(row.amount) > 0) || row.isIgnored) {
        counts.skipped++;
        continue;
      }

      const age = ageMs(row.updatedAt, now);
      if (age === null) {
        counts.errors++;
        console.error(`${LOG} payment ${row.id}: updatedAt unreadable, not resuming`);
        continue;
      }
      if (age < RESUME_MIN_AGE_MINUTES * 60_000) {
        // The first submit may still be running.
        counts.skipped++;
        continue;
      }

      const tooOld = age > SEPA_RESUME_MAX_AGE_DAYS * 86_400_000;
      if (tooOld || !lease.gocardlessMandateId) {
        console.error(
          `${LOG} payment ${row.id}: processing with no GoCardless id and ${
            tooOld ? `older than ${SEPA_RESUME_MAX_AGE_DAYS} days` : "no mandate on the lease"
          }; not resubmitting, the landlord has to check GoCardless`,
        );
        if (
          await sendMandateNotice(
            db,
            {
              paymentId: row.id,
              leaseId: lease.id,
              propertyId: lease.propertyId,
              ownerId: lease.ownerId,
              amount: row.amount,
              dueDate: row.dueDate,
              reason: "unconfirmed",
            },
            { guard: "since_last_change" },
          )
        ) {
          counts.notices++;
        }
        continue;
      }

      const ownerId = await ownerOfProperty(lease.propertyId);
      if (!ownerId) {
        counts.errors++;
        console.error(`${LOG} payment ${row.id}: no owner for property ${lease.propertyId}`);
        continue;
      }

      const outcome = await collectPaymentRow(db, {
        paymentId: row.id,
        leaseId: lease.id,
        ownerId,
        mandateId: lease.gocardlessMandateId,
        amount: row.amount,
        dueDate: row.dueDate,
        from: "resume",
      });

      if (outcome.kind === "submitted" || outcome.kind === "attached") {
        counts.resumed++;
        continue;
      }
      if (outcome.kind === "not_claimed") {
        // The resume path has no claim, so collectPaymentRow re-reads the row
        // immediately before the create and abandons it when anything moved:
        // the landlord cancelled it, a webhook attached an id, or an
        // indexation changed the amount. That is the row moving on, not a
        // failure. Count it, name it, do not retry it in this run and do not
        // notify anyone.
        counts.skipped++;
        console.log(`${LOG} payment ${row.id}: resume abandoned, the row moved on`);
        continue;
      }
      counts.skipped++;
      console.log(`${LOG} payment ${row.id}: resume outcome ${outcome.kind}`);
    } catch (err) {
      counts.errors++;
      console.error(
        `${LOG} payment ${row.id}: resume failed:`,
        err instanceof Error ? err.message : "unknown error",
      );
    }
  }
}

/**
 * Pass B. The pending rent of GoCardless leases, inside each lease's own lead
 * window. Every exclusion is in the WHERE and then again in
 * isCollectCandidate, and the submit itself goes through collectPaymentRow,
 * whose claim is what makes "exactly once" true rather than likely.
 */
async function collectPending(db: Db, today: string, counts: CollectionCounts): Promise<void> {
  const rows = (await db
    .select()
    .from(payments)
    .innerJoin(leases, eq(leases.id, payments.leaseId))
    .where(
      and(
        eq(payments.status, "pending"),
        eq(payments.isIgnored, false),
        or(isNull(payments.notes), notLike(payments.notes, depositNoteLike)),
        gt(payments.amount, "0"),
        eq(leases.status, "active"),
        eq(leases.paymentMethod, "gocardless"),
        // The lead window comes off the lease's own column, in SQL.
        sql`DATEDIFF(${payments.dueDate}, ${today}) <= ${leases.sepaLeadDays}`,
        ageFloorSql(today),
      ),
    )
    .limit(PASS_LIMIT)) as JoinedRow[];

  for (const r of rows) {
    const row = r.payments;
    const lease = r.leases;
    try {
      if (!isCollectCandidate(row, lease, today)) {
        counts.skipped++;
        continue;
      }

      if (!lease.gocardlessMandateId) {
        // Nothing to debit on. The row stays pending so the normal reminders
        // apply, and the landlord is told once for this period (D-04).
        if (row.landlordMandateNotifiedAt === null) {
          if (
            await sendMandateNotice(db, {
              paymentId: row.id,
              leaseId: lease.id,
              propertyId: lease.propertyId,
              ownerId: lease.ownerId,
              amount: row.amount,
              dueDate: row.dueDate,
              reason: "missing",
            })
          ) {
            counts.notices++;
          }
        }
        continue;
      }

      const ownerId = await ownerOfProperty(lease.propertyId);
      if (!ownerId) {
        counts.errors++;
        console.error(`${LOG} payment ${row.id}: no owner for property ${lease.propertyId}`);
        continue;
      }

      const outcome = await collectPaymentRow(db, {
        paymentId: row.id,
        leaseId: lease.id,
        ownerId,
        mandateId: lease.gocardlessMandateId,
        amount: row.amount,
        dueDate: row.dueDate,
        from: "pending",
      });

      if (outcome.kind === "submitted" || outcome.kind === "attached") {
        counts.submitted++;
        continue;
      }
      if (outcome.kind === "not_claimed") {
        counts.skipped++;
        continue;
      }
      if (
        outcome.kind === "mandate_unusable" &&
        outcome.usability === "dead" &&
        row.landlordMandateNotifiedAt === null
      ) {
        // Only "dead" is reported. not_ready and unknown may yet become
        // usable, and a notice for those would train the landlord to ignore
        // the one that matters.
        if (
          await sendMandateNotice(db, {
            paymentId: row.id,
            leaseId: lease.id,
            propertyId: lease.propertyId,
            ownerId: lease.ownerId,
            amount: row.amount,
            dueDate: row.dueDate,
            reason: "dead",
          })
        ) {
          counts.notices++;
        }
        continue;
      }
      console.log(`${LOG} payment ${row.id}: collect outcome ${outcome.kind}`);
    } catch (err) {
      counts.errors++;
      console.error(
        `${LOG} payment ${row.id}: collect failed:`,
        err instanceof Error ? err.message : "unknown error",
      );
    }
  }
}

/**
 * Pass C. The one automatic retry of a failed debit (D-06), four days later.
 *
 * Candidates are chosen with willAutoRetryFailedDebit, the single definition
 * of "the job will take care of this". Plan 20's reminder rule is its exact
 * negation, so every failed debit is either retried here or chased there.
 * Narrowing one side without the other leaves a tenant's arrears between them.
 *
 * The retry claim stamps sepa_auto_retried_at in the same UPDATE, so a second
 * automatic retry cannot happen even if two runs overlap. A retry that fails
 * again comes back as `failed` through the webhook, and plan 20 reminds it.
 */
async function retryFailed(
  db: Db,
  today: string,
  counts: CollectionCounts,
  now: Date,
): Promise<void> {
  const delayCutoff = new Date(now.getTime() - SEPA_AUTO_RETRY_DELAY_DAYS * 86_400_000);

  const rows = (await db
    .select()
    .from(payments)
    .innerJoin(leases, eq(leases.id, payments.leaseId))
    .where(
      and(
        eq(payments.status, "failed"),
        isNotNull(payments.gocardlessPaymentId),
        isNull(payments.sepaAutoRetriedAt),
        eq(payments.isIgnored, false),
        gt(payments.amount, "0"),
        eq(leases.status, "active"),
        eq(leases.paymentMethod, "gocardless"),
        isNotNull(leases.gocardlessMandateId),
        lte(payments.updatedAt, delayCutoff),
      ),
    )
    .limit(PASS_LIMIT)) as JoinedRow[];

  for (const r of rows) {
    const row = r.payments;
    const lease = r.leases;
    try {
      if (!willAutoRetryFailedDebit(row, lease, { today, enabled: true })) {
        counts.skipped++;
        continue;
      }

      const age = ageMs(row.updatedAt, now);
      if (age === null || age < SEPA_AUTO_RETRY_DELAY_DAYS * 86_400_000) {
        counts.skipped++;
        continue;
      }

      const ownerId = await ownerOfProperty(lease.propertyId);
      if (!ownerId) {
        counts.errors++;
        console.error(`${LOG} payment ${row.id}: no owner for property ${lease.propertyId}`);
        continue;
      }

      const outcome = await retryFailedDebit(db, {
        paymentId: row.id,
        ownerId,
        gocardlessPaymentId: row.gocardlessPaymentId!,
        automatic: true,
      });

      if (outcome.kind === "retried") {
        counts.retried++;
        continue;
      }
      counts.skipped++;
      console.log(`${LOG} payment ${row.id}: retry outcome ${outcome.kind}`);
    } catch (err) {
      counts.errors++;
      console.error(
        `${LOG} payment ${row.id}: retry failed:`,
        err instanceof Error ? err.message : "unknown error",
      );
    }
  }
}

/**
 * Pass D. A debit that already failed, on a lease that has since lost its
 * mandate.
 *
 * willAutoRetryFailedDebit is false for these rows, so Pass C will never touch
 * them, which under plan 20's rule means the tenant is reminded. The landlord
 * still has to be told, because the instrument is gone while the debt is not
 * (D-04, D-39), and a new mandate is the only thing that puts automatic
 * collection back. This runs with the flag off as well: it is the one notice
 * standing between a dead mandate and rent nobody chases.
 */
async function noticeForFailedWithoutMandate(
  db: Db,
  today: string,
  counts: CollectionCounts,
): Promise<void> {
  const rows = (await db
    .select()
    .from(payments)
    .innerJoin(leases, eq(leases.id, payments.leaseId))
    .where(
      and(
        eq(payments.status, "failed"),
        eq(payments.isIgnored, false),
        gt(payments.amount, "0"),
        eq(leases.paymentMethod, "gocardless"),
        isNull(leases.gocardlessMandateId),
        ageFloorSql(today),
      ),
    )
    .limit(PASS_LIMIT)) as JoinedRow[];

  for (const r of rows) {
    const row = r.payments;
    const lease = r.leases;
    try {
      if (row.status !== "failed" || row.isIgnored || !(Number(row.amount) > 0)) {
        counts.skipped++;
        continue;
      }
      if (lease.gocardlessMandateId || lease.paymentMethod !== "gocardless") {
        counts.skipped++;
        continue;
      }
      if (!withinAgeFloor(row, today)) {
        // Too old to collect even with a new mandate, so there is nothing
        // actionable to write about.
        counts.skipped++;
        continue;
      }

      if (
        await sendMandateNotice(
          db,
          {
            paymentId: row.id,
            leaseId: lease.id,
            propertyId: lease.propertyId,
            ownerId: lease.ownerId,
            amount: row.amount,
            dueDate: row.dueDate,
            reason: "missing",
          },
          { guard: "since_last_change" },
        )
      ) {
        counts.notices++;
      }
    } catch (err) {
      counts.errors++;
      console.error(
        `${LOG} payment ${row.id}: mandate notice failed:`,
        err instanceof Error ? err.message : "unknown error",
      );
    }
  }
}

// ---------------------------------------------------------------------------
// The queue
// ---------------------------------------------------------------------------

const sepaCollectionQueue = new Queue(QUEUE_NAME, { connection });

const worker = new Worker(
  QUEUE_NAME,
  async () => {
    const tz = getScheduleTimezone();
    // The calendar day comes from the scheduling timezone and nowhere else: a
    // UTC date is a day behind in Brussels between midnight and 01:00.
    const counts = await runSepaCollection(getDb(), todayInZone(tz));
    console.log(
      `${LOG} run complete: ${counts.resumed} resumed, ${counts.submitted} submitted, ${counts.retried} retried, ${counts.notices} notice(s), ${counts.skipped} skipped, ${counts.errors} error(s)`,
    );
  },
  { connection, concurrency: 1 },
);

worker.on("failed", (job, err) => {
  console.error(`${LOG} Job ${job?.id} failed:`, err);
});

export async function setupSepaCollectionSchedule(): Promise<void> {
  // Remove any existing repeatable jobs to avoid duplicates (idempotent setup).
  const existing = await sepaCollectionQueue.getRepeatableJobs();
  for (const job of existing) {
    await sepaCollectionQueue.removeRepeatableByKey(job.key);
  }

  await sepaCollectionQueue.add(
    "collect-sepa-rent",
    {},
    {
      repeat: { pattern: CRON_PATTERN, tz: getScheduleTimezone() },
      removeOnComplete: { count: 50 },
      removeOnFail: { count: 25 },
    },
  );

  console.log(
    `${LOG} Scheduled daily run at 07:00 (${getScheduleTimezone()}); automatic collection is ${
      isSepaAutoCollectEnabled() ? "ON" : "OFF"
    }`,
  );
}

export { sepaCollectionQueue, worker };
