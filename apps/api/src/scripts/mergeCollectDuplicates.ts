/**
 * Merge the duplicate payment rows the old lease-scoped /collect endpoint left.
 *
 *   pnpm --filter @rentular/api exec tsx src/scripts/mergeCollectDuplicates.ts [--apply]
 *
 * The old endpoint took a lease id instead of a payment row, so it could not
 * find the month's pending rent row and inserted a second one of its own,
 * carrying the GoCardless payment id, dated on the charge date and with no
 * notes. Two things follow. The rent generator dedupes by calendar month
 * across every row, and its reset only removes rows whose notes are exactly
 * the generated-rent note, so the stray row is unreclaimable and permanently
 * suppresses that month's real rent row. And the webhook finds payments by
 * GoCardless id, so every later confirmation lands on the stray while the real
 * row stays pending forever. This script merges each such pair: the three
 * child references move to the surviving rent row, the GoCardless id moves
 * with them, and the stray is deleted.
 *
 * Run it before creating the payments_gc_payment_id_uniq unique index. The
 * index cannot be created while two rows carry one GoCardless id, and until
 * the id sits on the surviving row the index would pin it to a row that is
 * about to be deleted.
 *
 * Default is a dry run. Nothing is written without --apply.
 *
 * Run it on m1 only after the `mysqldump rentular` backup, and read the dry
 * run before deciding. It is idempotent: a second run over merged data has
 * nothing left to do, because the stray row it would have paired is gone.
 *
 * What it refuses rather than guesses, in either mode: a month holding two
 * rent rows or two stray rows, a GoCardless id carried by more than one row,
 * and a surviving row that is no longer pending or already carries an id.
 * Those are reported for a human and never written.
 *
 * A pair whose amounts differ IS merged by --apply, and the surviving row then
 * takes the stray row's amount, because that is the amount the bank actually
 * debited. Such pairs are marked AMOUNT DIFFERS in the report; there is no
 * flag that merges only the matching ones, so check them in the dry run first
 * and merge them by hand if the stray's amount is wrong.
 *
 * Output carries row ids, statuses and counts only: no GoCardless payment id,
 * no tenant name, no IBAN, no amount.
 *
 * Exit codes: 0 the run finished, 1 at least one pair was rolled back, 2 bad
 * arguments.
 */

import { fileURLToPath } from "node:url";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import {
  getDb,
  bankStatements,
  paymentAllocations,
  paymentReminders,
  payments,
} from "@rentular/db";

type Db = ReturnType<typeof getDb>;

const USAGE =
  "Usage: pnpm --filter @rentular/api exec tsx src/scripts/mergeCollectDuplicates.ts [--apply]";

/**
 * The notes the rent generator writes, matched exactly.
 *
 * Mirrors RENT_NOTE in services/expectedPayments.ts, which is not exported.
 * Exact equality is right here and nowhere else: the question this script asks
 * is which rows the generator made and nobody has touched since. A row whose
 * notes reconciliation has appended to is not a safe merge target, because
 * something already happened to it.
 */
const RENT_NOTE = "auto-generated expected payment";

export type PaymentStatus =
  | "pending"
  | "processing"
  | "paid"
  | "failed"
  | "cancelled"
  | "refunded";

export interface CandidateRow {
  id: string;
  leaseId: string;
  status: PaymentStatus;
  amount: string;
  dueDate: string;
  notes: string | null;
  method: string;
  gocardlessPaymentId: string | null;
  paidDate: string | null;
}

export interface MergePlan {
  merges: Array<{
    collectId: string;
    expectedId: string;
    amountDiffers: boolean;
    collectStatus: string;
  }>;
  ambiguous: Array<{ collectId: string; reason: string }>;
  orphans: string[];
  sharedGcIds: string[];
}

/** A plan plus what went wrong while applying it. */
export interface MergeOutcome extends MergePlan {
  failed: Array<{ collectId: string; reason: string }>;
}

/** A row the old endpoint inserted: a GoCardless id and no notes at all. */
function isCollectRow(r: CandidateRow): boolean {
  return (
    r.gocardlessPaymentId !== null &&
    r.notes === null &&
    r.method === "gocardless"
  );
}

/**
 * A row the rent generator made for its month.
 *
 * The webhook's own review rows and the deposit rows are excluded by this one
 * test and by the null-notes test above, because both carry notes of their
 * own: "Auto-created from webhook - amount unknown, needs review" and the
 * "auto-generated deposit" prefix. Neither is ever a side of a merge.
 */
function isExpectedRow(r: CandidateRow): boolean {
  return r.notes === RENT_NOTE;
}

function monthOf(dueDate: string): string {
  return String(dueDate).slice(0, 7);
}

function cents(amount: string): number {
  return Math.round(Number(amount) * 100);
}

function monthKey(r: CandidateRow): string {
  return `${r.leaseId}|${monthOf(r.dueDate)}`;
}

function groupBy(
  rows: CandidateRow[],
  key: (r: CandidateRow) => string,
): Map<string, CandidateRow[]> {
  const out = new Map<string, CandidateRow[]>();
  for (const r of rows) {
    const k = key(r);
    const bucket = out.get(k);
    if (bucket) bucket.push(r);
    else out.set(k, [r]);
  }
  return out;
}

/**
 * Decide what to do with every row, without touching the database.
 *
 * Pure, so the dry run and the apply run cannot disagree about what is about
 * to happen: the report and the writes come from the same plan.
 */
export function planMerge(rows: CandidateRow[]): MergePlan {
  const plan: MergePlan = {
    merges: [],
    ambiguous: [],
    orphans: [],
    sharedGcIds: [],
  };

  // The two reads overlap on any row that has both a GoCardless id and the
  // generated-rent note, so dedupe before counting anything.
  const byId = new Map<string, CandidateRow>();
  for (const r of rows) byId.set(r.id, r);
  const all = [...byId.values()];

  // A GoCardless id on more than one row is already an anomaly. Merging such
  // rows could move an id that does not belong to the pair, so freeze them and
  // leave them for a human. The one exception is the pair this script exists
  // for in a half-applied state: a stray and its own rent row, same lease,
  // same month. The pendingness and id checks below still gate that pair.
  const byGcId = groupBy(
    all.filter((r) => r.gocardlessPaymentId !== null),
    (r) => r.gocardlessPaymentId as string,
  );
  const frozen = new Set<string>();
  for (const [gcId, group] of byGcId) {
    if (group.length < 2) continue;
    const isOwnPair =
      group.length === 2 &&
      group.filter(isCollectRow).length === 1 &&
      group.filter(isExpectedRow).length === 1 &&
      monthKey(group[0]) === monthKey(group[1]);
    if (isOwnPair) continue;
    plan.sharedGcIds.push(gcId);
    for (const r of group) frozen.add(r.id);
  }

  const collectByMonth = groupBy(
    all.filter((r) => isCollectRow(r) && !frozen.has(r.id)),
    monthKey,
  );
  const expectedByMonth = groupBy(all.filter(isExpectedRow), monthKey);

  for (const [key, strays] of collectByMonth) {
    const survivors = expectedByMonth.get(key) ?? [];

    if (survivors.length === 0) {
      for (const c of strays) plan.orphans.push(c.id);
      continue;
    }
    if (survivors.length > 1) {
      for (const c of strays) {
        plan.ambiguous.push({
          collectId: c.id,
          reason: "more than one expected row in this lease month",
        });
      }
      continue;
    }
    if (strays.length > 1) {
      for (const c of strays) {
        plan.ambiguous.push({
          collectId: c.id,
          reason: "more than one collect row for this expected row",
        });
      }
      continue;
    }

    const c = strays[0];
    const e = survivors[0];

    // Inheriting the stray's status would overwrite whatever already happened
    // to a non-pending survivor, and the guarded UPDATE would refuse it
    // anyway. Say so in the dry run rather than promise a merge that fails.
    if (e.status !== "pending") {
      plan.ambiguous.push({
        collectId: c.id,
        reason: `expected row is not pending (status ${e.status})`,
      });
      continue;
    }
    // A survivor that already carries an id has a debit of its own. Writing
    // the stray's id over it would lose the reference the webhook needs.
    if (e.gocardlessPaymentId !== null) {
      plan.ambiguous.push({
        collectId: c.id,
        reason: "expected row already carries a GoCardless payment id",
      });
      continue;
    }

    plan.merges.push({
      collectId: c.id,
      expectedId: e.id,
      amountDiffers: cents(c.amount) !== cents(e.amount),
      collectStatus: c.status,
    });
  }

  return plan;
}

const ROW_COLUMNS = {
  id: payments.id,
  leaseId: payments.leaseId,
  status: payments.status,
  amount: payments.amount,
  dueDate: payments.dueDate,
  notes: payments.notes,
  method: payments.method,
  gocardlessPaymentId: payments.gocardlessPaymentId,
  paidDate: payments.paidDate,
};

function affectedRows(result: unknown): number {
  return (
    (result as Array<{ affectedRows?: number }> | undefined)?.[0]
      ?.affectedRows ?? 0
  );
}

/**
 * Merge one pair inside one transaction.
 *
 * The order is the point. The children move first, so no child ever points at
 * a row that has already gone. The stray's GoCardless id is cleared before it
 * is written onto the survivor, so the unique index cannot be violated part
 * way through even once it exists. The survivor's write is conditional on it
 * still being pending, and a zero count throws, which rolls the whole pair
 * back with the stray still present. The delete is last.
 */
async function mergePair(
  db: Db,
  merge: MergePlan["merges"][number],
  byId: Map<string, CandidateRow>,
): Promise<void> {
  const c = byId.get(merge.collectId);
  const e = byId.get(merge.expectedId);
  if (!c || !e)
    throw new Error("row disappeared between planning and applying");

  await db.transaction(async (tx) => {
    await tx
      .update(paymentAllocations)
      .set({ paymentId: e.id })
      .where(eq(paymentAllocations.paymentId, c.id));
    await tx
      .update(paymentReminders)
      .set({ paymentId: e.id })
      .where(eq(paymentReminders.paymentId, c.id));
    await tx
      .update(bankStatements)
      .set({ matchedPaymentId: e.id })
      .where(eq(bankStatements.matchedPaymentId, c.id));

    await tx
      .update(payments)
      .set({ gocardlessPaymentId: null })
      .where(eq(payments.id, c.id));

    const survivor: {
      gocardlessPaymentId: string | null;
      status: PaymentStatus;
      paidDate: string | null;
      updatedAt: Date;
      amount?: string;
    } = {
      gocardlessPaymentId: c.gocardlessPaymentId,
      status: c.status,
      paidDate: c.paidDate,
      updatedAt: new Date(),
    };
    // The debit that reached the bank was the stray's, so the survivor must
    // show what the tenant was charged rather than what was generated.
    if (merge.amountDiffers) survivor.amount = c.amount;

    const written = await tx
      .update(payments)
      .set(survivor)
      .where(and(eq(payments.id, e.id), eq(payments.status, "pending")));

    if (affectedRows(written) <= 0) {
      throw new Error("expected row is not pending");
    }

    await tx.delete(payments).where(eq(payments.id, c.id));
  });
}

function reasonOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function run(opts: {
  apply: boolean;
  db?: Db;
  log?: (line: string) => void;
}): Promise<MergeOutcome> {
  const log = opts.log ?? ((line: string) => console.log(line));
  log(
    opts.apply
      ? "APPLY: changes will be written"
      : "DRY RUN: nothing will be written",
  );

  const db = opts.db ?? getDb();
  const empty: MergeOutcome = {
    merges: [],
    ambiguous: [],
    orphans: [],
    sharedGcIds: [],
    failed: [],
  };
  const summary = (plan: MergePlan): void => {
    log(
      `${plan.merges.length} to merge, ${plan.ambiguous.length} ambiguous, ` +
        `${plan.orphans.length} orphan collect rows, ` +
        `${plan.sharedGcIds.length} shared GoCardless ids`,
    );
  };

  // Every row carrying a GoCardless id. That is the stray rows, plus whatever
  // else holds an id, which is what the shared-id check needs to see.
  const withGcId = (await db
    .select(ROW_COLUMNS)
    .from(payments)
    .where(isNotNull(payments.gocardlessPaymentId))) as CandidateRow[];

  if (withGcId.length === 0) {
    summary(empty);
    return empty;
  }

  // The rent rows of only those leases. Two reads rather than one with a
  // subquery: this is a one-shot operator script and reading every rent row
  // in the table to find a handful of leases is the wrong trade.
  const leaseIds = [...new Set(withGcId.map((r) => r.leaseId))];
  const expectedRows = (await db
    .select(ROW_COLUMNS)
    .from(payments)
    .where(
      and(inArray(payments.leaseId, leaseIds), eq(payments.notes, RENT_NOTE)),
    )) as CandidateRow[];

  const rows = [...withGcId, ...expectedRows];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const plan = planMerge(rows);
  const failed: MergeOutcome["failed"] = [];

  for (const merge of plan.merges) {
    const suffix = merge.amountDiffers
      ? " AMOUNT DIFFERS: check this pair"
      : "";
    const what = `${merge.collectId} into ${merge.expectedId} (status ${merge.collectStatus})${suffix}`;

    if (!opts.apply) {
      log(`would merge ${what}`);
      continue;
    }

    try {
      await mergePair(db, merge, byId);
      log(`merged ${what}`);
    } catch (err) {
      const reason = reasonOf(err);
      failed.push({ collectId: merge.collectId, reason });
      log(`skipped ${merge.collectId}: ${reason}`);
    }
  }

  if (plan.merges.some((m) => m.amountDiffers)) {
    log(
      "note: AMOUNT DIFFERS pairs are merged by --apply like any other, and " +
        "the surviving row then takes the collect row's amount, because that " +
        "is what the bank debited. Check those pairs before applying: there " +
        "is no flag that merges only the matching ones.",
    );
  }

  for (const a of plan.ambiguous) {
    log(`ambiguous ${a.collectId}: ${a.reason}, left untouched`);
  }
  for (const id of plan.orphans) {
    log(
      `orphan collect row ${id}: no expected row in its lease month, left untouched`,
    );
  }
  for (const gcId of plan.sharedGcIds) {
    // The id itself is not printed. The row ids are enough to go and look, and
    // keep the output free of payment identifiers.
    const sharing = rows
      .filter((r) => r.gocardlessPaymentId === gcId)
      .map((r) => r.id)
      .join(", ");
    log(
      `shared GoCardless payment id on rows ${sharing}: one id on more than one row, left untouched`,
    );
  }
  if (failed.length > 0) {
    log(`${failed.length} pair rolled back, see the skipped lines above`);
  }

  summary(plan);
  return { ...plan, failed };
}

export async function main(argv: string[]): Promise<number> {
  if (argv.length > 1 || (argv.length === 1 && argv[0] !== "--apply")) {
    console.log(USAGE);
    return 2;
  }

  const outcome = await run({ apply: argv[0] === "--apply" });
  return outcome.failed.length > 0 ? 1 : 0;
}

// Only run main() when this module is the process entrypoint, so importing it
// from the unit test never opens a database connection.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error("[MergeCollectDuplicates] Failed:", err);
      process.exit(1);
    });
}
