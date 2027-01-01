import { eq, and, gte, like } from "drizzle-orm";
import { getDb, leases, paymentAllocations, payments } from "@rentular/db";
import { loadIndexRecords, monthSettlement } from "./monthReceived";
import { loadLeaseDeductions } from "./rentDeductions";
import { ymdInZone } from "../lib/timezone";

type LeaseRow = typeof leases.$inferSelect;

/** Marks an auto-generated deposit (waarborg) payment; excluded from reminders. */
export const DEPOSIT_NOTE = "auto-generated deposit";

/**
 * Is this payment a deposit? Matches on the DEPOSIT_NOTE prefix because
 * reconciliation appends lines to the notes (e.g. "Auto-assigned by ...")
 * when a bank transfer is assigned to the deposit.
 */
export function isDepositNote(notes: string | null | undefined): boolean {
  return notes != null && notes.startsWith(DEPOSIT_NOTE);
}

/** SQL `like` / `notLike` pattern matching any deposit note. */
export const depositNoteLike = `${DEPOSIT_NOTE}%`;

/**
 * Does this row occupy its calendar month for the rent generators (D-34, D-35)?
 *
 * The rule is exclusion-based: a row occupies its month unless it is a known
 * non-rent kind, and today the only such kind is the deposit. The deposit is
 * dated at the lease start, so a lease starting on the 1st with rent due later
 * in the month used to lose its first rent row entirely.
 *
 * Everything else keeps its month:
 * - A remainder row stands for the unpaid part of that month's rent. The month
 *   already received money, so a full rent row beside it would bill the paid
 *   part a second time.
 * - A webhook review row means GoCardless holds a payment on this mandate that
 *   Rentular did not create. Generating rent next to it would let the daily job
 *   debit the month twice; staying silent until a human has looked is safe.
 * - A rent row with edited, appended or null notes still occupies its month.
 *   An inclusion rule on RENT_NOTE would be wrong here: reconciliation appends
 *   lines to a rent row's notes when a transfer is booked
 *   (reconciliationAssign.ts), so such a rule would stop matching an already
 *   paid month and generate a second rent row for it.
 */
export function occupiesRentMonth(notes: string | null | undefined): boolean {
  return !isDepositNote(notes);
}

/**
 * Notes to store when a payment's notes are replaced. A deposit keeps its
 * DEPOSIT_NOTE prefix, so editing its notes never turns it into rent.
 */
export function keepDepositMarker(
  existingNotes: string | null | undefined,
  newNotes: string
): string {
  if (!isDepositNote(existingNotes) || isDepositNote(newNotes)) return newNotes;
  return `${DEPOSIT_NOTE}\n${newNotes}`;
}
const RENT_NOTE = "auto-generated expected payment";

/**
 * Compute the due dates (YYYY-MM-DD) for the expected rent payments of a lease,
 * for the current month plus `monthsAhead` future months.
 *
 * SAFETY: this only ever returns dates that are TODAY or in the FUTURE. It never
 * returns a past-due date, so generated payments can never trigger the overdue
 * reminder worker for rent that is (as far as the system knows) already paid.
 *
 * - The due day is the contract payment day, clamped to the last day of each
 *   month (e.g. day 31 becomes 30/28).
 * - The current month is only included when its due date is today or later.
 * - Months before the lease start date are excluded.
 * - Months whose due date falls after the lease end date are excluded, so the
 *   last in-term month is still billed and nothing is billed beyond it. A lease
 *   without an end date (or with one earlier than its start date) is unbounded,
 *   exactly as before.
 */
export function computeExpectedDueDates(
  paymentDay: number,
  startDate: string | undefined,
  today: Date,
  count = 1,
  endDate?: string | null
): string[] {
  const day = Math.max(1, Math.floor(paymentDay) || 1);
  const todayStr = toYMD(today);
  const startStr = startDate ? startDate.slice(0, 10) : undefined;
  const endStr = endDate ? String(endDate).slice(0, 10) : undefined;
  // Same rule as contractBalance.ts, remainderRows.ts and routes/payments.ts:
  // the end date counts only when there is no start date or it is on or after
  // the start. An end date before the start is a data entry slip, ignored so the
  // generator, the balance and the payments overview agree on which months exist.
  const saneEnd = endStr && (!startStr || endStr >= startStr) ? endStr : undefined;

  const baseYear = Number(todayStr.slice(0, 4));
  const baseMonth = Number(todayStr.slice(5, 7)) - 1; // 0-based

  // Return the next `count` upcoming due dates (the soonest payment-day
  // occurrences that are today or later). We only surface the immediate upcoming
  // month(s); the monthly job rolls the schedule forward as each one passes.
  const results: string[] = [];
  for (let i = 0; i < count + 24 && results.length < count; i++) {
    const y = baseYear + Math.floor((baseMonth + i) / 12);
    const m = (baseMonth + i) % 12; // 0-based
    const lastDay = new Date(y, m + 1, 0).getDate();
    const d = Math.min(day, lastDay);
    const due = `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    if (due < todayStr) continue; // never generate a past-due payment
    if (startStr && due < startStr) continue; // not before the lease starts
    // Nothing after the lease ends. Due dates ascend, so break: no later month
    // can qualify and the remaining iterations are wasted work.
    if (saneEnd && due > saneEnd) break;
    results.push(due);
  }
  return results;
}

function toYMD(d: Date): string {
  return ymdInZone(d);
}

/**
 * Ensure the given active lease has pending expected-rent payments for the
 * current and upcoming months. Idempotent: a month already having any payment
 * (paid, pending, or otherwise) is skipped. Returns the number created.
 */
export async function ensureExpectedPayments(
  lease: LeaseRow,
  opts: { resetFuture?: boolean } = {}
): Promise<number> {
  if (lease.status !== "active") return 0;
  const rent = Number(lease.monthlyRent);
  if (!(rent > 0)) return 0;

  const db = getDb();
  const todayStr = toYMD(new Date());

  // When the contract's payment day changes, drop the not-yet-due auto-generated
  // rows so they can be re-created on the new day. Only touches system-generated,
  // still-pending, future rows -- never paid, matched, or past-due payments.
  if (opts.resetFuture) {
    await db
      .delete(payments)
      .where(
        and(
          eq(payments.leaseId, lease.id),
          eq(payments.status, "pending"),
          eq(payments.notes, RENT_NOTE),
          gte(payments.dueDate, todayStr)
        )
      );
  }

  const dueDates = computeExpectedDueDates(
    lease.paymentDay ?? 1,
    lease.startDate,
    new Date(),
    1,
    lease.endDate
  );

  const existing = await db
    .select({ dueDate: payments.dueDate, notes: payments.notes })
    .from(payments)
    .where(eq(payments.leaseId, lease.id));
  // Which months are already taken. Deposits do not take their month; see
  // occupiesRentMonth for why the rule excludes kinds instead of listing them.
  const existingMonths = new Set(
    existing
      .filter((p) => occupiesRentMonth(p.notes))
      .map((p) => String(p.dueDate).slice(0, 7))
  );

  const charges = Number(lease.monthlyCharges ?? 0) || 0;
  const method = lease.paymentMethod === "gocardless" ? "gocardless" : "bank_transfer";

  let created = 0;
  for (const due of dueDates) {
    const month = due.slice(0, 7);
    if (existingMonths.has(month)) continue;
    await db.insert(payments).values({
      id: crypto.randomUUID(),
      leaseId: lease.id,
      status: "pending",
      amount: String(rent + charges),
      dueDate: due,
      method,
      rentAmount: String(rent),
      chargesAmount: String(charges),
      notes: RENT_NOTE,
    });
    existingMonths.add(month);
    created++;
  }

  // Deposit / warranty (waarborg): one payment due at contract start.
  // Idempotent by the deposit marker. Deposits are excluded from the tenant
  // reminder worker, so a past-due deposit does not trigger dunning emails.
  // An older contract (start date before the day the lease was added here)
  // gets its deposit created as already paid, dated at the start, unless the
  // landlord said the earlier payments were not settled. Contracts starting
  // today or later always get a pending deposit. Existing pending deposits are
  // not touched here. The lookup matches the DEPOSIT_NOTE prefix because
  // reconciliation and manual edits can append lines to a deposit's notes.
  const deposit = Number(lease.deposit ?? 0) || 0;
  if (deposit > 0) {
    const existingDeposit = await db
      .select({ id: payments.id })
      .from(payments)
      .where(
        and(eq(payments.leaseId, lease.id), like(payments.notes, depositNoteLike))
      )
      .limit(1);
    if (existingDeposit.length === 0) {
      const depositDue = lease.startDate ? String(lease.startDate).slice(0, 10) : todayStr;
      const createdDay = toYMD(lease.createdAt ? new Date(lease.createdAt) : new Date());
      const olderContract = depositDue < createdDay;
      const presumePaid = olderContract && lease.priorPaymentsSettled !== false;
      await db.insert(payments).values({
        id: crypto.randomUUID(),
        leaseId: lease.id,
        status: presumePaid ? "paid" : "pending",
        paidDate: presumePaid ? depositDue : null,
        amount: String(deposit),
        dueDate: depositDue,
        method,
        notes: DEPOSIT_NOTE,
      });
      created++;
    }
  }

  return created;
}

/** The current month's rent due date (YYYY-MM-DD) for a lease. */
export function currentMonthDueDate(lease: LeaseRow, now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const y = now.getFullYear();
  const m = now.getMonth();
  const lastDay = new Date(y, m + 1, 0).getDate();
  const day = Math.min(Math.max(1, Math.floor(lease.paymentDay ?? 1) || 1), lastDay);
  return `${y}-${pad(m + 1)}-${pad(day)}`;
}

/**
 * Ensure the CURRENT calendar month is represented for this lease so the overview
 * reconciles: if the month's rent is already covered by a (possibly early)
 * payment, remove any stale auto-generated pending record and create nothing; if
 * it is genuinely unpaid, create a single pending record. Never touches a
 * previous month. Returns the number of pending records created.
 */
export async function ensureCurrentMonthPayment(lease: LeaseRow): Promise<number> {
  if (lease.status !== "active") return 0;
  const rent = Number(lease.monthlyRent);
  if (!(rent > 0)) return 0;

  const db = getDb();
  const now = new Date();
  const due = currentMonthDueDate(lease, now);
  const monthPrefix = due.slice(0, 7);

  // Never before the lease starts.
  const startStr = lease.startDate ? String(lease.startDate).slice(0, 10) : undefined;
  if (startStr && due < startStr) return 0;

  // The counterpart: never after the lease ends. An end date earlier than the
  // start date is ignored, the same saneEnd rule computeExpectedDueDates uses.
  const endStr = lease.endDate ? String(lease.endDate).slice(0, 10) : undefined;
  const saneEnd = endStr && (!startStr || endStr >= startStr) ? endStr : undefined;
  if (saneEnd && due > saneEnd) return 0;

  const existing = await db
    .select({
      id: payments.id,
      status: payments.status,
      amount: payments.amount,
      dueDate: payments.dueDate,
      paidDate: payments.paidDate,
      notes: payments.notes,
      isIgnored: payments.isIgnored,
    })
    .from(payments)
    .where(eq(payments.leaseId, lease.id));

  // Rent fully received for this month (including rent paid early last month)?
  const allocs = await db
    .select({ amount: paymentAllocations.amount })
    .from(paymentAllocations)
    .where(
      and(eq(paymentAllocations.leaseId, lease.id), eq(paymentAllocations.periodMonth, monthPrefix))
    );
  const settlement = monthSettlement({
    rows: existing,
    allocationSum: allocs.reduce((s, a) => s + (Number(a.amount) || 0), 0),
    records: (await loadIndexRecords(db, [lease.id])).get(lease.id) ?? [],
    monthlyRent: rent,
    monthlyCharges: Number(lease.monthlyCharges ?? 0) || 0,
    deductions: await loadLeaseDeductions(db, lease.id),
    month: monthPrefix,
    paymentDay: lease.paymentDay,
  });
  if (settlement.settled) {
    // Drop any stale auto-generated pending record for this month (false overdue).
    const stale = existing.filter(
      (p) =>
        p.notes === RENT_NOTE &&
        p.status === "pending" &&
        String(p.dueDate).slice(0, 7) === monthPrefix
    );
    for (const s of stale) {
      await db.delete(payments).where(eq(payments.id, s.id));
    }
    return 0;
  }

  // Already has a record for this month (paid elsewhere, or a pending we made)?
  // Same rule as the generator above: a deposit does not occupy the month.
  if (
    existing.some(
      (p) => occupiesRentMonth(p.notes) && String(p.dueDate).slice(0, 7) === monthPrefix
    )
  )
    return 0;

  const charges = Number(lease.monthlyCharges ?? 0) || 0;
  const method = lease.paymentMethod === "gocardless" ? "gocardless" : "bank_transfer";
  await db.insert(payments).values({
    id: crypto.randomUUID(),
    leaseId: lease.id,
    status: "pending",
    amount: String(rent + charges),
    dueDate: due,
    method,
    rentAmount: String(rent),
    chargesAmount: String(charges),
    notes: RENT_NOTE,
  });
  return 1;
}

/**
 * Generate expected payments for every active lease. Best-effort per lease.
 */
export async function ensureExpectedPaymentsForAllActive(): Promise<{
  leases: number;
  created: number;
}> {
  const db = getDb();
  const active = await db.select().from(leases).where(eq(leases.status, "active"));
  let created = 0;
  for (const lease of active) {
    try {
      created += await ensureExpectedPayments(lease);
    } catch (err) {
      console.error(
        `[Payments] expected-payment generation failed for lease ${lease.id}:`,
        err
      );
    }
  }
  return { leases: active.length, created };
}

/**
 * Marks a pending row for the part of a month's rent still missing after a
 * partial payment. The same text is used when the landlord records the
 * remainder as paid, so a paid remainder reads the same in the ledger.
 */
export const REMAINDER_NOTE = "remaining amount after partial payment";

/** Is this pending row the remainder of a partly paid month? */
export function isRemainderNote(notes: string | null | undefined): boolean {
  return notes != null && notes.startsWith(REMAINDER_NOTE);
}
