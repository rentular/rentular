import { Hono, type Context } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { eq, and, desc, lt, gte, lte, inArray, like, sql } from "drizzle-orm";
import { getDb, payments, paymentAllocations, leases, properties, leaseTenants, tenants, rentDeductions } from "@rentular/db";
import { getRequiredUserId } from "../lib/routeAuth";
import {
  cancelPayment as gcCancelPayment,
  getGoCardlessAvailability,
  isGoCardlessUnavailable,
} from "../lib/gocardless";
import { ownerOfProperty } from "../lib/gocardlessConnections";
import {
  collectPaymentRow,
  previewCharge,
  retryFailedDebit,
  type CollectOutcome,
  type RetryOutcome,
} from "../services/sepaCollection";
import {
  ensureExpectedPaymentsForAllActive,
  ensureCurrentMonthPayment,
  isDepositNote,
  keepDepositMarker,
} from "../services/expectedPayments";
import { muteNames, muteView, nextRentDueDate, type MuteView } from "../services/reminderMuteStore";
import {
  dueDateForMonth,
  loadIndexRecords,
  loadMonthStatus,
  type MonthSettlement,
} from "../services/monthReceived";
import { makeSettler, monthHistory, monthTotals } from "../services/monthTotals";
import { beforeTrackingWindow, contractBalance, type ContractBalance } from "../services/contractBalance";
import type { DeductionRow } from "../services/rentDeductions";
import { NOTHING_OWED_ERROR, sendManualReminder } from "../services/manualReminder";
import { generateFormalNotice } from "../services/formalNotice";
import {
  getAccessiblePropertyIds,
  getUserPropertyRole,
  hasMinimumRole,
} from "../lib/propertyAccess";
import { todayInZone } from "../lib/timezone";
import {
  markMonthPaid,
  markPaymentPaid,
  undoMonthPaid,
  type ManualMarkView,
  type MarkSource,
} from "../services/manualMarks";
import { drizzleMarkStore, loadLeaseForMark, loadMarkViews } from "../services/manualMarksStore";

const db = getDb();

export const paymentsRouter = new Hono();

// Manual paid marks for the lists. Never fails the page: without marks the
// undo buttons are simply not shown.
async function markViewsOrEmpty(
  filter: Parameters<typeof loadMarkViews>[1],
): Promise<ManualMarkView[]> {
  try {
    return await loadMarkViews(db, filter);
  } catch (err) {
    console.error("[Payments] loading manual marks failed:", err);
    return [];
  }
}

// --------------------------------------------------------------------------
// Collecting one payment row by SEPA direct debit
// --------------------------------------------------------------------------

type EligiblePayment = {
  status: string;
  isIgnored: boolean | null;
  amount: string | number;
  notes: string | null;
};

type EligibleLease = {
  paymentMethod: string;
  gocardlessMandateId: string | null;
};

/**
 * Can this row be collected by direct debit right now? The payments list ships
 * the answer as a boolean so the browser never sees the mandate id, and the
 * collect endpoint gates on this same function, so the button and the endpoint
 * cannot drift apart.
 *
 * A `processing` row is deliberately excluded (D-10): it is already claimed at
 * GoCardless, and a second manual debit on it is the failure this whole path
 * exists to prevent. A remainder row is included (D-33): indexation arrears and
 * partly paid months are collectable like any other rent.
 */
export function canCollectSepa(payment: EligiblePayment, lease: EligibleLease): boolean {
  return (
    lease.paymentMethod === "gocardless" &&
    !!lease.gocardlessMandateId &&
    (payment.status === "pending" || payment.status === "failed") &&
    !payment.isIgnored &&
    !isDepositNote(payment.notes) &&
    Number(payment.amount) > 0
  );
}

type CollectableRow = {
  payments: typeof payments.$inferSelect;
  leases: typeof leases.$inferSelect;
};

type RowGate =
  | { ok: true; row: CollectableRow }
  | { ok: false; status: 403 | 404; body: { error: string } };

/**
 * Load one payment row for the collect, preview and retry handlers, with the
 * caller's access filter inside the WHERE clause, then the manager role check.
 *
 * The filter has to be in the WHERE rather than applied to a row already read:
 * see the cross-landlord IDOR this codebase shipped in bankAccounts.ts, fixed
 * in 431f8c2. A row on a property the caller cannot reach is reported as not
 * found, identically to a row that does not exist, so a payment id cannot be
 * enumerated through the difference between 403 and 404. No field of the row is
 * returned or logged before both checks have passed.
 */
async function loadCollectableRow(userId: string, paymentId: string): Promise<RowGate> {
  const notFound = { ok: false, status: 404, body: { error: "Payment not found" } } as const;

  const accessibleIds = await getAccessiblePropertyIds(userId);
  if (accessibleIds.length === 0) return notFound;

  const found = await db
    .select()
    .from(payments)
    .innerJoin(leases, eq(payments.leaseId, leases.id))
    .where(and(eq(payments.id, paymentId), inArray(leases.propertyId, accessibleIds)))
    .limit(1);

  const row = found[0];
  if (!row) return notFound;

  const role = await getUserPropertyRole(userId, row.leases.propertyId);
  if (!role || !hasMinimumRole(role, "manager")) {
    return { ok: false, status: 403, body: { error: "Insufficient permissions" } };
  }

  return { ok: true, row };
}

/** Every refusal the collect endpoint can produce, as status and code. */
const COLLECT_ERRORS = {
  no_mandate: [400, "This contract has no usable GoCardless mandate."],
  not_gocardless: [400, "This contract is not collected by direct debit."],
  rejected: [400, "GoCardless refused the direct debit."],
  already_in_progress: [409, "This payment is already being collected."],
  not_collectable: [409, "This payment cannot be collected by direct debit."],
  gocardless_unavailable: [409, "GoCardless is not available for this property."],
  submission_uncertain: [502, "The direct debit may have been submitted. Do not submit it again."],
} as const;

type CollectErrorCode = keyof typeof COLLECT_ERRORS;

function collectError(
  c: Context,
  code: CollectErrorCode,
  message?: string,
): Response {
  const [status, fallback] = COLLECT_ERRORS[code];
  return c.json({ error: message || fallback, code }, status);
}

// Helper: resolve date range from period or custom from/to (D-16)
function resolveDateRange(
  period?: string,
  from?: string,
  to?: string
): { fromDate: string; toDate: string } {
  const today = new Date();
  if (period === "monthly") {
    const year = today.getFullYear();
    const month = String(today.getMonth() + 1).padStart(2, "0");
    return {
      fromDate: `${year}-${month}-01`,
      toDate: `${year}-${month}-${String(new Date(year, today.getMonth() + 1, 0).getDate()).padStart(2, "0")}`,
    };
  }
  if (period === "yearly") {
    const year = today.getFullYear();
    return { fromDate: `${year}-01-01`, toDate: `${year}-12-31` };
  }
  if (from && to) {
    // Normalize: if from is YYYY-MM, append -01. If to is YYYY-MM, append last day.
    const fromDate = from.length === 7 ? `${from}-01` : from;
    const toDate =
      to.length === 7
        ? `${to}-${String(new Date(Number(to.slice(0, 4)), Number(to.slice(5, 7)), 0).getDate()).padStart(2, "0")}`
        : to;
    return { fromDate, toDate };
  }
  // Default: current month
  const year = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, "0");
  return {
    fromDate: `${year}-${month}-01`,
    toDate: `${year}-${month}-${String(new Date(year, today.getMonth() + 1, 0).getDate()).padStart(2, "0")}`,
  };
}

const overviewQuerySchema = z.object({
  period: z.enum(["monthly", "yearly"]).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  propertyId: z.string().uuid().optional(),
  leaseId: z.string().uuid().optional(),
  detail: z.coerce.boolean().optional().default(false),
});

// Payment overview with summary stats (PAY-10, D-14 through D-17)
// Must be registered BEFORE /:id to avoid route collision
paymentsRouter.get(
  "/overview",
  zValidator("query", overviewQuerySchema),
  async (c) => {
    const userId = getRequiredUserId(c);
    const accessibleIds = await getAccessiblePropertyIds(userId);
    if (accessibleIds.length === 0) return c.json({ data: { summary: { period: { from: "", to: "" }, totalExpected: 0, totalCollected: 0, totalOverdue: 0, totalProcessing: 0, totalFees: 0, totalInterest: 0, countByStatus: { paid: 0, pending: 0, processing: 0, failed: 0, cancelled: 0, refunded: 0 }, totalPayments: 0, currentMonthOverdue: 0 } } });

    const query = c.req.valid("query");
    const { fromDate, toDate } = resolveDateRange(
      query.period,
      query.from,
      query.to
    );

    // Build conditions
    const conditions = [
      inArray(leases.propertyId, accessibleIds),
      gte(payments.dueDate, fromDate),
      lte(payments.dueDate, toDate),
    ];
    if (query.propertyId) conditions.push(eq(leases.propertyId, query.propertyId));
    if (query.leaseId) conditions.push(eq(payments.leaseId, query.leaseId));

    const result = await db
      .select({
        id: payments.id,
        leaseId: payments.leaseId,
        status: payments.status,
        amount: payments.amount,
        dueDate: payments.dueDate,
        paidDate: payments.paidDate,
        method: payments.method,
        latePaymentFee: payments.latePaymentFee,
        interestCharged: payments.interestCharged,
        isIgnored: payments.isIgnored,
      })
      .from(payments)
      .innerJoin(leases, eq(payments.leaseId, leases.id))
      .where(and(...conditions));

    // Filter out ignored payments from stats
    const activePayments = result.filter((p) => !p.isIgnored);

    const summary = {
      period: { from: fromDate, to: toDate },
      totalExpected: activePayments.reduce(
        (sum, p) => sum + Number(p.amount),
        0
      ),
      totalCollected: activePayments
        .filter((p) => p.status === "paid")
        .reduce((sum, p) => sum + Number(p.amount), 0),
      totalOverdue: activePayments
        .filter((p) => p.status === "pending" || p.status === "failed")
        .reduce((sum, p) => sum + Number(p.amount), 0),
      totalProcessing: activePayments
        .filter((p) => p.status === "processing")
        .reduce((sum, p) => sum + Number(p.amount), 0),
      totalFees: activePayments.reduce(
        (sum, p) => sum + Number(p.latePaymentFee || 0),
        0
      ),
      totalInterest: activePayments.reduce(
        (sum, p) => sum + Number(p.interestCharged || 0),
        0
      ),
      countByStatus: {
        paid: activePayments.filter((p) => p.status === "paid").length,
        pending: activePayments.filter((p) => p.status === "pending").length,
        processing: activePayments.filter((p) => p.status === "processing")
          .length,
        failed: activePayments.filter((p) => p.status === "failed").length,
        cancelled: activePayments.filter((p) => p.status === "cancelled")
          .length,
        refunded: activePayments.filter((p) => p.status === "refunded").length,
      },
      totalPayments: activePayments.length,
    };

    // D-17: Always include current month overdue as a top-level field
    const now = new Date();
    const currentMonthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
    const currentMonthEnd = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()).padStart(2, "0")}`;

    // If the query period already covers current month, compute from existing data
    // Otherwise, run a separate query
    let currentMonthOverdue = 0;
    if (fromDate <= currentMonthStart && toDate >= currentMonthEnd) {
      currentMonthOverdue = activePayments
        .filter(
          (p) =>
            p.dueDate >= currentMonthStart &&
            p.dueDate <= currentMonthEnd &&
            (p.status === "pending" || p.status === "failed")
        )
        .reduce((sum, p) => sum + Number(p.amount), 0);
    } else {
      const currentMonthResult = await db
        .select({ amount: payments.amount, status: payments.status })
        .from(payments)
        .innerJoin(leases, eq(payments.leaseId, leases.id))
        .where(
          and(
            inArray(leases.propertyId, accessibleIds),
            gte(payments.dueDate, currentMonthStart),
            lte(payments.dueDate, currentMonthEnd),
            inArray(payments.status, ["pending", "failed"]),
            eq(payments.isIgnored, false)
          )
        );
      currentMonthOverdue = currentMonthResult.reduce(
        (sum, p) => sum + Number(p.amount),
        0
      );
    }

    // D-14: summary by default, detail when ?detail=true
    const response: Record<string, unknown> = {
      summary: { ...summary, currentMonthOverdue },
    };

    if (query.detail) {
      response.payments = result;
    }

    return c.json({ data: response });
  }
);

// List all payments with filtering (PAY-01)
paymentsRouter.get(
  "/",
  zValidator(
    "query",
    z.object({
      status: z
        .enum([
          "pending",
          "processing",
          "paid",
          "failed",
          "cancelled",
          "refunded",
        ])
        .optional(),
      leaseId: z.string().uuid().optional(),
      page: z.coerce.number().int().positive().default(1).optional(),
      perPage: z.coerce.number().int().positive().max(100).default(50).optional(),
    })
  ),
  async (c) => {
    const userId = getRequiredUserId(c);
    const accessibleIds = await getAccessiblePropertyIds(userId);
    if (accessibleIds.length === 0) return c.json({ data: [], meta: { total: 0, page: 1, perPage: 50 } });

    const { status, leaseId, page = 1, perPage = 50 } = c.req.valid("query");

    const conditions = [inArray(leases.propertyId, accessibleIds)];
    if (status) {
      conditions.push(eq(payments.status, status));
    }
    if (leaseId) {
      conditions.push(eq(payments.leaseId, leaseId));
    }

    const result = await db
      .select()
      .from(payments)
      .innerJoin(leases, eq(payments.leaseId, leases.id))
      .where(and(...conditions))
      .orderBy(desc(payments.dueDate))
      .limit(perPage)
      .offset((page - 1) * perPage);

    const marks = await markViewsOrEmpty({ paymentIds: result.map((r) => r.payments.id) });
    const markByPayment = new Map(marks.map((m) => [m.paymentId, m]));
    // Whether a row can be collected is decided here rather than in the
    // browser, so the mandate id never leaves the server. The query already
    // joins leases, so this costs no extra read, and only the payment columns
    // are spread into the row.
    return c.json({
      data: result.map((r) => ({
        ...r.payments,
        manualMark: markByPayment.get(r.payments.id) ?? null,
        canCollectSepa: canCollectSepa(r.payments, r.leases),
      })),
      meta: { total: result.length, page, perPage },
    });
  }
);

// Get overdue payments summary (must be before /:id to avoid route conflict)
paymentsRouter.get("/summary/overdue", async (c) => {
  const userId = getRequiredUserId(c);
  const accessibleIds = await getAccessiblePropertyIds(userId);
  if (accessibleIds.length === 0) return c.json({ data: { totalOverdue: 0, count: 0, payments: [] } });

  const today = todayInZone();

  const result = await db
    .select()
    .from(payments)
    .innerJoin(leases, eq(payments.leaseId, leases.id))
    .where(
      and(
        inArray(leases.propertyId, accessibleIds),
        sql`${payments.status} IN ('pending', 'failed')`,
        lt(payments.dueDate, today)
      )
    );

  const overduePayments = result.map((r) => ({
    id: r.payments.id,
    leaseId: r.payments.leaseId,
    amount: r.payments.amount,
    dueDate: r.payments.dueDate,
    status: r.payments.status,
  }));

  const totalOverdue = overduePayments.reduce(
    (sum, p) => sum + Number(p.amount),
    0
  );

  return c.json({
    data: {
      totalOverdue: Math.round(totalOverdue * 100) / 100,
      count: overduePayments.length,
      payments: overduePayments,
    },
  });
});

// Financial dashboard: current-calendar-month cash flow + total overdue + deposits.
// NOTE: mounted at /dashboard because /overview is already the (date-ranged)
// payments summary endpoint.
paymentsRouter.get("/dashboard", async (c) => {
  const userId = getRequiredUserId(c);
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const requestedMonth = c.req.query("month");
  const monthValid = !!requestedMonth && /^\d{4}-\d{2}$/.test(requestedMonth);
  const targetY = monthValid ? Number(requestedMonth!.slice(0, 4)) : now.getFullYear();
  const targetM = monthValid ? Number(requestedMonth!.slice(5, 7)) - 1 : now.getMonth();
  const month = `${targetY}-${pad(targetM + 1)}`;
  const isCurrentMonth = targetY === now.getFullYear() && targetM === now.getMonth();
  const empty = {
    month,
    expectedThisMonth: 0,
    paidThisMonth: 0,
    toComeThisMonth: 0,
    overdueTotal: 0,
    overdueThisMonth: 0,
    totalWarranty: 0,
    currency: "EUR",
    history: [] as Array<{ month: string; paid: number; expected: number }>,
    portfolio: { properties: 0, tenants: 0, activeLeases: 0 },
  };

  const accessibleIds = await getAccessiblePropertyIds(userId);
  if (accessibleIds.length === 0) return c.json({ data: empty });

  const y = targetY;
  const m = targetM;
  const monthStart = `${y}-${pad(m + 1)}-01`;
  const monthEnd = `${y}-${pad(m + 1)}-${pad(new Date(y, m + 1, 0).getDate())}`;
  // Real today: overdue-vs-still-to-come is split against the actual date, so a
  // past month is all due and a future month is all still to come.
  const todayStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

  // Monthly income = the rent roll: what all active leases should bring in per
  // month (rent + charges), regardless of whether a payment row exists yet.
  const activeLeaseRows = await db
    .select()
    .from(leases)
    .where(and(inArray(leases.propertyId, accessibleIds), eq(leases.status, "active")));

  // Ensure a rent record exists for the current month for each active lease, so
  // the figures reconcile. Only for the live month: navigating to other months
  // must never materialize records. Best-effort: never fail on error.
  if (isCurrentMonth) {
    for (const l of activeLeaseRows) {
      try {
        await ensureCurrentMonthPayment(l);
      } catch (err) {
        console.error("[Payments] dashboard current-month generation failed:", err);
      }
    }
  }

  // Total deposits/warranty held across active leases.
  const totalWarranty = activeLeaseRows.reduce(
    (sum, l) => sum + Number(l.deposit || 0),
    0
  );

  const rows = await db
    .select({
      id: payments.id,
      leaseId: payments.leaseId,
      status: payments.status,
      amount: payments.amount,
      dueDate: payments.dueDate,
      paidDate: payments.paidDate,
      isIgnored: payments.isIgnored,
      notes: payments.notes,
      propertyId: leases.propertyId,
      monthlyRent: leases.monthlyRent,
      monthlyCharges: leases.monthlyCharges,
      paymentDay: leases.paymentDay,
      startDate: leases.startDate,
      endDate: leases.endDate,
    })
    .from(payments)
    .innerJoin(leases, eq(payments.leaseId, leases.id))
    .where(inArray(leases.propertyId, accessibleIds));

  const byLease = new Map<string, typeof rows>();
  for (const r of rows) {
    if (r.isIgnored) continue;
    const arr = byLease.get(r.leaseId) ?? [];
    arr.push(r);
    byLease.set(r.leaseId, arr);
  }

  // Ledger allocations per lease and month. When the landlord assigned money
  // to a month, that counts as received for it, so the month is settled
  // regardless of how the raw payment dates line up. Each month only reads its
  // own key; all months are loaded for the contract balance below.
  const allocRows = await db
    .select({
      leaseId: paymentAllocations.leaseId,
      periodMonth: paymentAllocations.periodMonth,
      amount: paymentAllocations.amount,
      paymentId: paymentAllocations.paymentId,
    })
    .from(paymentAllocations)
    .innerJoin(leases, eq(paymentAllocations.leaseId, leases.id))
    .where(inArray(leases.propertyId, accessibleIds));
  const allocByLeaseMonth = new Map<string, number>();
  for (const a of allocRows) {
    const key = `${a.leaseId}|${a.periodMonth}`;
    allocByLeaseMonth.set(key, (allocByLeaseMonth.get(key) ?? 0) + Number(a.amount));
  }

  // Indexations and rent deductions for every lease in view, loaded once.
  const leaseIdsInView = [...new Set([...rows.map((r) => r.leaseId), ...activeLeaseRows.map((l) => l.id)])];
  const recordsByLease = await loadIndexRecords(db, leaseIdsInView);
  const deductionsByLease = new Map<string, DeductionRow[]>();
  if (leaseIdsInView.length > 0) {
    const dedRows = await db
      .select({
        leaseId: rentDeductions.leaseId,
        id: rentDeductions.id,
        type: rentDeductions.type,
        amount: rentDeductions.amount,
        startDate: rentDeductions.startDate,
        endDate: rentDeductions.endDate,
        reason: rentDeductions.reason,
      })
      .from(rentDeductions)
      .where(inArray(rentDeductions.leaseId, leaseIdsInView));
    for (const d of dedRows) {
      const arr = deductionsByLease.get(d.leaseId) ?? [];
      arr.push(d as DeductionRow);
      deductionsByLease.set(d.leaseId, arr);
    }
  }
  type LeaseTerms = {
    id: string;
    monthlyRent: string | null;
    monthlyCharges: string | null;
    paymentDay: number | null;
  };
  const settle = makeSettler({
    rowsByLease: byLease,
    allocations: allocByLeaseMonth,
    recordsByLease,
    deductionsByLease,
  });

  // The balance of each active contract today: what is still owed over all
  // tracked months, or the credit when more came in than was due. A contract
  // that is even or in credit is never listed as overdue.
  const balanceByLease = new Map<string, ContractBalance>();
  for (const l of activeLeaseRows) {
    if (!(Number(l.monthlyRent || 0) > 0)) continue;
    balanceByLease.set(
      l.id,
      contractBalance({
        lease: l,
        rows: rows.filter((r) => r.leaseId === l.id),
        allocations: allocRows.filter((a) => a.leaseId === l.id),
        records: recordsByLease.get(l.id) ?? [],
        deductions: deductionsByLease.get(l.id) ?? [],
        today: todayStr,
      }),
    );
  }
  const balanceFields = (leaseId: string) => {
    const b = balanceByLease.get(leaseId);
    if (!b) return {};
    return {
      contractOwed: b.owed,
      ...(b.credit > 0 ? { contractCredit: b.credit } : {}),
    };
  };
  const owesNothing = (leaseId: string) => {
    const b = balanceByLease.get(leaseId);
    return !!b && !(b.owed > 0);
  };
  // A month before the contract's tracking window was paid before the bank
  // data came in: its open row is a generator leftover, never overdue.
  const beforeWindow = (leaseId: string, m: string) => {
    const b = balanceByLease.get(leaseId);
    return !!b && beforeTrackingWindow(b, m);
  };
  // The contract's reminder mute and the due date of its next rent (for the
  // "next rent" choice). A mute changes nothing in the figures: the amount
  // stays overdue, only reminders are paused.
  const mutePeople = await muteNames(db, activeLeaseRows);
  const leaseById = new Map(activeLeaseRows.map((l) => [l.id, l]));
  const muteFields = (leaseId: string) => {
    const l = leaseById.get(leaseId);
    if (!l) return {};
    const mute = muteView(l, todayStr, mutePeople);
    return { nextDueDate: nextRentDueDate(l.paymentDay, todayStr), ...(mute ? { mute } : {}) };
  };
  // Overdue per lease, so the total never exceeds what each contract owes.
  const overdueByLease = new Map<string, number>();
  const addOverdue = (leaseId: string, amount: number) =>
    overdueByLease.set(leaseId, (overdueByLease.get(leaseId) ?? 0) + amount);

  // Names for the overdue breakdown.
  const propRows = await db
    .select({ id: properties.id, name: properties.name })
    .from(properties)
    .where(inArray(properties.id, accessibleIds));
  const propName = new Map(propRows.map((p) => [p.id, p.name]));
  const leaseIds = activeLeaseRows.map((l) => l.id);
  const tenantName = new Map<string, string[]>();
  const activeTenantIds = new Set<string>();
  if (leaseIds.length > 0) {
    const ltRows = await db
      .select({
        leaseId: leaseTenants.leaseId,
        tenantId: tenants.id,
        first: tenants.firstName,
        last: tenants.lastName,
      })
      .from(leaseTenants)
      .innerJoin(tenants, eq(leaseTenants.tenantId, tenants.id))
      .where(inArray(leaseTenants.leaseId, leaseIds));
    for (const r of ltRows) {
      activeTenantIds.add(r.tenantId);
      const arr = tenantName.get(r.leaseId) ?? [];
      arr.push(`${r.first} ${r.last}`.trim());
      tenantName.set(r.leaseId, arr);
    }
  }

  // Per-lease this-month status. Rent counts as paid only when the full amount
  // for the month came in (a payment made a few days early counts), so early
  // payers are not shown overdue and partial payments show what is missing.
  type BucketItem = {
    leaseId: string;
    propertyName: string;
    tenantName: string;
    rentDue: number;
    dueDate: string;
    recentPayments: Array<{ amount: number; date: string; status: string }>;
    /**
     * Set when only part of the rent came in. In the overdue and to-come lists
     * rentDue is what is still missing; in the paid list it is what was received.
     */
    shortfall?: boolean;
    expected?: number;
    received?: number;
    /** What is still missing for the month. */
    remaining?: number;
    /** The rent from before the indexation, when that is exactly what was paid. */
    oldRent?: number;
    /** What the whole contract still owes today. */
    contractOwed?: number;
    /** What the tenant paid more than was due over the whole contract. */
    contractCredit?: number;
    /** The contract's late-payment reminders are muted until a date. */
    mute?: MuteView;
    /** Due date of the lease's next rent, for the "next rent" choice. */
    nextDueDate?: string;
    /** The month was marked paid by hand: the mark, and whether it can be undone. */
    manualMark?: ManualMarkView;
  };
  const recentPaymentsFor = (leaseId: string) =>
    (byLease.get(leaseId) ?? [])
      .filter((p) => p.status === "paid")
      .sort((a, b) =>
        String(b.paidDate || b.dueDate).localeCompare(String(a.paidDate || a.dueDate)),
      )
      .slice(0, 3)
      .map((p) => ({
        amount: Number(p.amount),
        date: String(p.paidDate || p.dueDate).slice(0, 10),
        status: p.status,
      }));
  const shortfallFields = (s: MonthSettlement) => ({
    rentDue: s.shortfall,
    shortfall: true as const,
    expected: s.expected,
    received: s.received,
    remaining: s.shortfall,
    ...(s.oldRent != null ? { oldRent: s.oldRent } : {}),
  });
  const overdueItems: BucketItem[] = [];
  const toComeItems: BucketItem[] = [];
  const paidItems: BucketItem[] = [];
  // The month's figures come from monthTotals, the same computation the
  // 12-month history uses, so each history bar equals the overview's "paid"
  // for that month.
  const totals = monthTotals({ leases: activeLeaseRows, month, today: todayStr, settle });
  for (const r of totals.leases) {
    const l = r.lease;
    const s = r.settlement;
    const item: BucketItem = {
      leaseId: l.id,
      propertyName: propName.get(l.propertyId) || l.propertyId,
      tenantName: (tenantName.get(l.id) || []).join(", ") || "-",
      rentDue: r.rent,
      dueDate: r.due,
      recentPayments: recentPaymentsFor(l.id),
      ...balanceFields(l.id),
      ...(r.status === "paid" ? {} : muteFields(l.id)),
    };
    if (r.status === "paid") {
      // The paid list shows what was due and received, so it adds up to paidThisMonth.
      paidItems.push({ ...item, rentDue: s.expected });
    } else if (r.status === "partial") {
      // Partly paid: the paid list shows the received amount, flagged as
      // partial; the missing part is overdue from the due day on, else to come.
      const partial: BucketItem = { ...item, ...shortfallFields(s) };
      paidItems.push({ ...partial, rentDue: s.received });
      if (r.due > todayStr) toComeItems.push(partial);
      else if (!beforeWindow(l.id, month)) {
        addOverdue(l.id, s.shortfall);
        if (!owesNothing(l.id)) overdueItems.push(partial);
      }
    } else if (r.status === "overdue") {
      if (beforeWindow(l.id, month)) continue;
      addOverdue(l.id, r.rent);
      if (!owesNothing(l.id)) overdueItems.push(item);
    } else {
      toComeItems.push(item);
    }
  }
  // A month marked paid by hand can be undone from the paid list.
  if (paidItems.length > 0) {
    const marks = await markViewsOrEmpty({ leaseIds: [...new Set(paidItems.map((i) => i.leaseId))], month });
    const markByLease = new Map<string, ManualMarkView>();
    for (const m of marks) {
      const cur = markByLease.get(m.leaseId);
      if (!cur || m.markedAt > cur.markedAt) markByLease.set(m.leaseId, m);
    }
    for (const item of paidItems) {
      const m = markByLease.get(item.leaseId);
      if (m) item.manualMark = m;
    }
  }
  const paidThisMonth = totals.paid;
  const toComeThisMonth = totals.toCome;
  const overdueThisMonth = totals.overdue;
  const expectedThisMonth = totals.expected;

  // Total overdue = this month's overdue (same lease-centric basis) plus what is
  // still missing for earlier months. Only rent that is really past due counts:
  // when looking at a future month, the rows between today and that month are
  // not due yet, so the cutoff is the earlier of the month start and today.
  //
  // Each lease+month is evaluated once, so a pending row and a shortfall for the
  // same month are never both counted. Candidate months are those with a past-due
  // pending or failed rent row, plus the last six months of each active lease (a
  // partly paid month may have no pending row left). A settled month counts 0, a
  // partly paid month counts its shortfall, and a month with nothing received
  // counts its pending rows (a lookback month without one has nothing to chase).
  const priorCutoff = monthStart < todayStr ? monthStart : todayStr;
  type PriorCandidate = {
    lease: LeaseTerms & { propertyId: string };
    pendingSum: number;
  };
  const priorCandidates = new Map<string, PriorCandidate>();
  for (const p of rows) {
    if (p.isIgnored) continue;
    if (isDepositNote(p.notes)) continue; // deposits are not rent overdue
    const unpaid = p.status === "pending" || p.status === "failed";
    if (!unpaid || String(p.dueDate).slice(0, 10) >= priorCutoff) continue;
    const key = `${p.leaseId}|${String(p.dueDate).slice(0, 7)}`;
    const cand = priorCandidates.get(key) ?? {
      lease: {
        id: p.leaseId,
        propertyId: p.propertyId,
        monthlyRent: p.monthlyRent,
        monthlyCharges: p.monthlyCharges,
        paymentDay: p.paymentDay,
      },
      pendingSum: 0,
    };
    cand.pendingSum += Number(p.amount);
    priorCandidates.set(key, cand);
  }
  for (const l of activeLeaseRows) {
    if (!(Number(l.monthlyRent || 0) > 0)) continue;
    const startMonth = l.startDate ? String(l.startDate).slice(0, 7) : undefined;
    const startStr = l.startDate ? String(l.startDate).slice(0, 10) : undefined;
    const endStr = l.endDate ? String(l.endDate).slice(0, 10) : undefined;
    const saneEnd = endStr && (!startStr || endStr >= startStr) ? endStr : undefined;
    for (let back = 1; back <= 6; back++) {
      const d = new Date(targetY, targetM - back, 1);
      const pm = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
      const pmDue = dueDateForMonth(pm, l.paymentDay);
      if (pmDue >= priorCutoff) continue;
      if (startMonth && pm < startMonth) continue;
      if (saneEnd && pmDue > saneEnd) continue;
      const key = `${l.id}|${pm}`;
      if (!priorCandidates.has(key)) priorCandidates.set(key, { lease: l, pendingSum: 0 });
    }
  }
  for (const [key, cand] of priorCandidates) {
    const pm = key.slice(key.lastIndexOf("|") + 1);
    if (beforeWindow(cand.lease.id, pm)) continue;
    if (!(Number(cand.lease.monthlyRent || 0) > 0)) {
      addOverdue(cand.lease.id, cand.pendingSum);
      continue;
    }
    const s = settle(cand.lease, pm);
    if (s.settled) continue;
    if (s.received > 0.01) {
      addOverdue(cand.lease.id, s.shortfall);
      if (owesNothing(cand.lease.id)) continue;
      overdueItems.push({
        leaseId: cand.lease.id,
        propertyName: propName.get(cand.lease.propertyId) || cand.lease.propertyId,
        tenantName: (tenantName.get(cand.lease.id) || []).join(", ") || "-",
        dueDate: s.dueDate,
        recentPayments: recentPaymentsFor(cand.lease.id),
        ...shortfallFields(s),
        ...balanceFields(cand.lease.id),
        ...muteFields(cand.lease.id),
      });
    } else {
      addOverdue(cand.lease.id, cand.pendingSum);
    }
  }
  // Total overdue, per contract never more than the contract owes today.
  let overdueTotal = 0;
  for (const [leaseId, amount] of overdueByLease) {
    const b = balanceByLease.get(leaseId);
    overdueTotal += b ? Math.min(amount, b.owed) : amount;
  }

  // Paid and expected for each of the last 12 months up to the selected month,
  // computed exactly as the figures above would be with that month selected.
  const history = monthHistory({
    leases: activeLeaseRows,
    endMonth: month,
    months: 12,
    today: todayStr,
    settle,
  });

  const r2 = (n: number) => Math.round(n * 100) / 100;
  return c.json({
    data: {
      month,
      isCurrentMonth,
      expectedThisMonth: r2(expectedThisMonth),
      paidThisMonth: r2(paidThisMonth),
      toComeThisMonth: r2(toComeThisMonth),
      overdueThisMonth: r2(overdueThisMonth),
      overdueTotal: r2(overdueTotal),
      totalWarranty: r2(totalWarranty),
      overdueItems: overdueItems.sort((a, b) => b.rentDue - a.rentDue),
      toComeItems: toComeItems.sort((a, b) => a.dueDate.localeCompare(b.dueDate)),
      paidItems: paidItems.sort((a, b) => b.rentDue - a.rentDue),
      currency: "EUR",
      history,
      portfolio: {
        properties: accessibleIds.length,
        tenants: activeTenantIds.size,
        activeLeases: activeLeaseRows.length,
      },
    },
  });
});

// Active manual paid marks of a lease (optionally one month), with whether
// each can be undone and why not. Registered before /:id.
paymentsRouter.get(
  "/manual-marks",
  zValidator(
    "query",
    z.object({
      leaseId: z.string().min(1),
      month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
    })
  ),
  async (c) => {
    const userId = getRequiredUserId(c);
    const { leaseId, month } = c.req.valid("query");
    const lease = await loadLeaseForMark(db, leaseId);
    if (!lease) return c.json({ error: "Lease not found" }, 404);
    const role = await getUserPropertyRole(userId, lease.propertyId);
    if (!role) return c.json({ error: "Lease not found" }, 404);
    const marks = await loadMarkViews(db, { leaseIds: [leaseId], month });
    return c.json({ data: marks });
  }
);

// Get payment details (PAY-02)
paymentsRouter.get("/:id", async (c) => {
  const id = c.req.param("id");
  const userId = getRequiredUserId(c);

  const result = await db
    .select()
    .from(payments)
    .innerJoin(leases, eq(payments.leaseId, leases.id))
    .where(eq(payments.id, id));

  if (!result[0]) {
    return c.json({ error: "Payment not found" }, 404);
  }

  // Verify user has access to the lease's property
  const role = await getUserPropertyRole(userId, result[0].leases.propertyId);
  if (!role) {
    return c.json({ error: "Payment not found" }, 404);
  }

  return c.json({ data: result[0].payments });
});

// Manually record a payment (bank transfer, cash, etc.) (PAY-03)
paymentsRouter.post(
  "/record",
  zValidator(
    "json",
    z.object({
      leaseId: z.string().uuid(),
      amount: z.number().positive(),
      date: z.string().date(),
      method: z.enum(["bank_transfer", "cash", "gocardless", "other"]),
      reference: z.string().optional(), // Belgian structured communication
      notes: z.string().optional(),
    })
  ),
  async (c) => {
    const userId = getRequiredUserId(c);
    const data = c.req.valid("json");

    // Verify lease access with accountant+ role (recording payments)
    const lease = await db
      .select()
      .from(leases)
      .where(eq(leases.id, data.leaseId));

    if (!lease[0]) {
      return c.json({ error: "Lease not found" }, 404);
    }

    const role = await getUserPropertyRole(userId, lease[0].propertyId);
    if (!role || !hasMinimumRole(role, "accountant")) {
      return c.json({ error: "Insufficient permissions" }, 403);
    }

    const id = crypto.randomUUID();

    await db.insert(payments).values({
      id,
      leaseId: data.leaseId,
      amount: String(data.amount),
      dueDate: data.date,
      paidDate: data.date,
      status: "paid",
      method: data.method,
      structuredCommunication: data.reference || null,
      notes: data.notes || null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    return c.json(
      { data: { id, ...data, status: "paid" } },
      201
    );
  }
);

// Where a manual mark came from: a Bearer token is the API (MCP when the MCP
// server's tool header is present); a cookie session is the web app, which
// says whether it was the overview or another page.
function markSource(c: Context, web?: "overview" | "other"): MarkSource {
  if (c.get("tokenId")) return c.req.header("X-Rentular-Tool") ? "mcp" : "api";
  return web ?? "overview";
}

// Mark an existing pending/processing payment as paid (cash, transfer to another
// account, etc.) -- e.g. a deposit or rent paid outside the app. Recorded as a
// manual mark, so it can be undone.
paymentsRouter.post(
  "/:id/mark-paid",
  zValidator(
    "json",
    z.object({
      method: z.enum(["cash", "bank_transfer", "other"]).optional().default("cash"),
      date: z.string().date().optional(),
      notes: z.string().optional(),
    })
  ),
  async (c) => {
    const id = c.req.param("id");
    const userId = getRequiredUserId(c);

    const result = await db
      .select()
      .from(payments)
      .innerJoin(leases, eq(payments.leaseId, leases.id))
      .where(eq(payments.id, id));
    if (!result[0]) return c.json({ error: "Payment not found" }, 404);

    const role = await getUserPropertyRole(userId, result[0].leases.propertyId);
    if (!role || !hasMinimumRole(role, "manager")) {
      return c.json({ error: "Insufficient permissions" }, 403);
    }

    const payment = result[0].payments;
    if (payment.status === "paid") {
      return c.json({ data: { id: payment.id, status: "paid" } });
    }
    if (payment.status !== "pending" && payment.status !== "processing") {
      return c.json(
        { error: "Only pending or processing payments can be marked paid" },
        400
      );
    }

    const data = c.req.valid("json");
    const paidDate = data.date || todayInZone();
    const marked = await markPaymentPaid(drizzleMarkStore(db), {
      lease: result[0].leases,
      paymentId: payment.id,
      paidDate,
      method: data.method,
      ...(data.notes ? { notes: keepDepositMarker(payment.notes, data.notes) } : {}),
      actor: userId,
      source: markSource(c, "other"),
    });

    return c.json({
      data: { id: payment.id, status: "paid", method: data.method, paidDate, markId: marked?.markId ?? null },
    });
  }
);

// Mark a lease's rent for a given month as paid, finding or creating the record.
// Lets the overview mark rent received (cash / other account) in one tap, even
// before a payment record has been materialised. Every mark is recorded so it
// can be undone with /unmark-month-paid.
paymentsRouter.post(
  "/mark-month-paid",
  zValidator(
    "json",
    z.object({
      leaseId: z.string().min(1),
      month: z.string().regex(/^\d{4}-\d{2}$/),
      method: z.enum(["cash", "bank_transfer", "other"]).optional().default("cash"),
      date: z.string().date().optional(),
      source: z.enum(["overview", "other"]).optional(),
    })
  ),
  async (c) => {
    const userId = getRequiredUserId(c);
    const { leaseId, month, method, date, source } = c.req.valid("json");

    const lease = await loadLeaseForMark(db, leaseId);
    if (!lease) return c.json({ error: "Lease not found" }, 404);

    const role = await getUserPropertyRole(userId, lease.propertyId);
    if (!role || !hasMinimumRole(role, "manager")) {
      return c.json({ error: "Insufficient permissions" }, 403);
    }

    const result = await markMonthPaid(drizzleMarkStore(db), {
      lease,
      month,
      method,
      date,
      today: todayInZone(),
      actor: userId,
      source: markSource(c, source),
    });
    return c.json({ data: result });
  }
);

// Undo a manual paid mark: the latest one for the lease and month, or the
// given markId. The payment row goes back exactly to how it was before the
// mark (or is removed when the mark created it). Refused with 409 when the
// row was matched to a bank transaction, got ledger allocations, or changed
// since. Undoing a mark that is already undone returns already: true.
paymentsRouter.post(
  "/unmark-month-paid",
  zValidator(
    "json",
    z
      .object({
        leaseId: z.string().min(1),
        month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
        markId: z.string().min(1).optional(),
      })
      .refine((v) => !!v.month || !!v.markId, { message: "month or markId is required" })
  ),
  async (c) => {
    const userId = getRequiredUserId(c);
    const { leaseId, month, markId } = c.req.valid("json");

    const lease = await loadLeaseForMark(db, leaseId);
    if (!lease) return c.json({ error: "Lease not found" }, 404);
    const role = await getUserPropertyRole(userId, lease.propertyId);
    if (!role) return c.json({ error: "Lease not found" }, 404);
    if (!hasMinimumRole(role, "manager")) {
      return c.json({ error: "Insufficient permissions" }, 403);
    }

    const result = await undoMonthPaid(drizzleMarkStore(db), { lease, month, markId, actor: userId });
    if (!result.ok) return c.json({ error: result.error, code: result.code }, result.status);
    const { ok: _ok, ...data } = result;
    return c.json({ data });
  }
);

// Generate the expected (pending) rent payments for all active leases.
// Forward-only: never creates a past-due payment. Safe to run repeatedly.
paymentsRouter.post("/generate-expected", async (c) => {
  getRequiredUserId(c);
  const result = await ensureExpectedPaymentsForAllActive();
  console.log(
    `[Payments] generate-expected: ${result.created} payment(s) created across ${result.leases} active lease(s)`
  );
  return c.json({ data: result });
});

// The lease-scoped collect endpoint, replaced by POST /:id/collect below.
//
// It took a leaseId rather than a payment row, so it could not find the month's
// pending row and inserted a second one with due_date set to the charge date and
// no notes. That row was unreclaimable: the month dedupe saw it and resetFuture
// would not delete it, so the month's real rent was suppressed for good while
// the webhook matched the duplicate and left the real row pending.
//
// It is kept registered and answers 410 rather than being deleted, because
// whether anything outside this repository still calls it is unknown, and a
// route that is gone fails silently while a 410 is visible and diagnosable.
// There is no body validator: a caller with a stale body deserves the 410, not
// a validation error that hides it.
paymentsRouter.post("/collect", async (c) => {
  getRequiredUserId(c);
  return c.json(
    {
      error: "This endpoint was replaced by POST /payments/:id/collect, which collects one payment row.",
      code: "gone",
    },
    410,
  );
});

/** The 200 body for a collect, shared by the submit and the retry path. */
function collectedBody(
  c: Context,
  payment: { id: string; amount: string | number },
  gocardlessPaymentId: string,
  chargeDate: string | null,
): Response {
  return c.json({
    data: {
      id: payment.id,
      status: "processing",
      gocardlessPaymentId,
      chargeDate,
      amount: Number(payment.amount),
    },
  });
}

// Collect one payment row by SEPA direct debit (PAY-04).
//
// No body: the row named in the path decides the amount, the due date and the
// mandate (D-09). The preconditions below exist to give the landlord a clear
// reason for a refusal; the guarantee against a double debit is the
// compare-and-set claim inside collectPaymentRow, so this handler deliberately
// writes nothing of its own and re-reads no status.
paymentsRouter.post("/:id/collect", async (c) => {
  const id = c.req.param("id");
  const userId = getRequiredUserId(c);

  const gate = await loadCollectableRow(userId, id);
  if (!gate.ok) return c.json(gate.body, gate.status);
  const { payments: payment, leases: lease } = gate.row;

  if (payment.status !== "pending" && payment.status !== "failed") {
    return collectError(c, "not_collectable", "Only a pending or failed payment can be collected.");
  }
  if (payment.isIgnored || isDepositNote(payment.notes) || !(Number(payment.amount) > 0)) {
    return collectError(c, "not_collectable");
  }
  if (lease.paymentMethod !== "gocardless") {
    return collectError(c, "not_gocardless");
  }
  if (!lease.gocardlessMandateId) {
    return collectError(c, "no_mandate", "Set up a GoCardless mandate for this contract first.");
  }
  // Collect with the property owner's GoCardless account, never the acting
  // manager's.
  const ownerId = await ownerOfProperty(lease.propertyId);
  if (!ownerId) return c.json({ error: "Payment not found" }, 404);

  const availability = await getGoCardlessAvailability({ ownerId });
  if (!availability.available) {
    return collectError(c, "gocardless_unavailable");
  }
  // The same predicate the payments list ships as canCollectSepa. If the checks
  // above ever disagree with it, refuse rather than debit.
  if (!canCollectSepa(payment, lease)) {
    return collectError(c, "not_collectable");
  }

  // A failed row that already holds a GoCardless payment is retried at
  // GoCardless so it stays the same payment, instead of becoming a second one.
  if (payment.status === "failed" && payment.gocardlessPaymentId) {
    const gcId = payment.gocardlessPaymentId;
    const outcome: RetryOutcome = await retryFailedDebit(db, {
      paymentId: payment.id,
      ownerId,
      gocardlessPaymentId: gcId,
      automatic: false,
    });
    console.log(`[Payments] collect ${payment.id}: ${outcome.kind}`);
    switch (outcome.kind) {
      case "retried":
        return collectedBody(c, payment, gcId, null);
      case "not_claimed":
        return collectError(c, "already_in_progress");
      case "not_retryable":
        return collectError(c, "not_collectable", "GoCardless will not retry this direct debit.");
      case "rejected":
        return collectError(c, "rejected", outcome.message);
      default:
        return collectError(c, "submission_uncertain");
    }
  }

  const outcome: CollectOutcome = await collectPaymentRow(db, {
    paymentId: payment.id,
    leaseId: payment.leaseId,
    ownerId,
    mandateId: lease.gocardlessMandateId,
    amount: payment.amount,
    dueDate: payment.dueDate,
    from: payment.status,
  });
  console.log(`[Payments] collect ${payment.id}: ${outcome.kind}`);

  switch (outcome.kind) {
    case "submitted":
      return collectedBody(c, payment, outcome.gocardlessPaymentId, outcome.chargeDate);
    case "attached":
      return collectedBody(c, payment, outcome.gocardlessPaymentId, null);
    case "not_claimed":
      return collectError(c, "already_in_progress");
    case "mandate_unusable":
      return collectError(c, "no_mandate");
    case "mandate_lookup_failed":
      return collectError(c, "gocardless_unavailable");
    case "rejected":
      return collectError(c, "rejected", outcome.message);
    default:
      return collectError(c, "submission_uncertain");
  }
});

// What collecting this row would do: the amount, who is being debited, and the
// date GoCardless would actually be asked for. Reads only, so the confirm
// dialog can show real figures without any risk of a write.
paymentsRouter.get("/:id/collect/preview", async (c) => {
  const id = c.req.param("id");
  const userId = getRequiredUserId(c);

  const gate = await loadCollectableRow(userId, id);
  if (!gate.ok) return c.json(gate.body, gate.status);
  const { payments: payment, leases: lease } = gate.row;

  const tenantRows = await db
    .select({ first: tenants.firstName, last: tenants.lastName })
    .from(leaseTenants)
    .innerJoin(tenants, eq(leaseTenants.tenantId, tenants.id))
    .where(eq(leaseTenants.leaseId, payment.leaseId));
  const tenantName = tenantRows
    .map((t) => `${t.first ?? ""} ${t.last ?? ""}`.trim())
    .filter((n) => n.length > 0)
    .join(", ");

  let chargeDate: string | null = null;
  let mandateUsable = false;
  if (lease.gocardlessMandateId) {
    const ownerId = await ownerOfProperty(lease.propertyId);
    if (ownerId) {
      const preview = await previewCharge({
        ownerId,
        mandateId: lease.gocardlessMandateId,
        dueDate: payment.dueDate,
      });
      chargeDate = preview.chargeDate;
      mandateUsable = preview.usability === "usable";
    }
  }

  return c.json({
    data: { amount: Number(payment.amount), tenantName, chargeDate, mandateUsable },
  });
});

// Retry a failed GoCardless payment (PAY-05).
//
// The response shape is unchanged for existing callers. What changed is that
// the row is loaded with the access filter in its WHERE clause, and the retry
// goes through the claim instead of a read, a GoCardless call and then a
// transitionPayment, which was the same read-then-write race as the collect.
paymentsRouter.post("/:id/retry", async (c) => {
  const id = c.req.param("id");
  const userId = getRequiredUserId(c);

  const gate = await loadCollectableRow(userId, id);
  if (!gate.ok) return c.json(gate.body, gate.status);
  const { payments: payment, leases: lease } = gate.row;

  if (payment.status !== "failed") {
    return c.json({ error: "Only failed payments can be retried" }, 400);
  }
  if (!payment.gocardlessPaymentId) {
    return c.json({ error: "Only GoCardless payments can be retried" }, 400);
  }

  const ownerId = await ownerOfProperty(lease.propertyId);
  if (!ownerId) {
    return c.json({ error: "Payment not found" }, 404);
  }

  const outcome = await retryFailedDebit(db, {
    paymentId: payment.id,
    ownerId,
    gocardlessPaymentId: payment.gocardlessPaymentId,
    automatic: false,
  });
  console.log(`[Payments] retry ${payment.id}: ${outcome.kind}`);

  switch (outcome.kind) {
    case "retried":
      return c.json({ data: { id: payment.id, status: "processing" } });
    case "not_claimed":
      return collectError(c, "already_in_progress");
    case "not_retryable":
      return collectError(c, "not_collectable", "GoCardless will not retry this direct debit.");
    case "rejected":
      return collectError(c, "rejected", outcome.message);
    default:
      return collectError(c, "submission_uncertain");
  }
});

// Cancel a pending GoCardless payment (PAY-06).
//
// The cancel at GoCardless comes first and the row is only written afterwards,
// under a conditional UPDATE. A lost claim is reported as 409
// already_in_progress, the same code the collect path uses for a lost claim,
// so the UI already handles it and no new locale key is needed.
paymentsRouter.post("/:id/cancel", async (c) => {
  const id = c.req.param("id");
  const userId = getRequiredUserId(c);

  // Find payment with lease join
  const result = await db
    .select()
    .from(payments)
    .innerJoin(leases, eq(payments.leaseId, leases.id))
    .where(eq(payments.id, id));

  if (!result[0]) {
    return c.json({ error: "Payment not found" }, 404);
  }

  // Check manager+ role on the lease's property
  const role = await getUserPropertyRole(userId, result[0].leases.propertyId);
  if (!role || !hasMinimumRole(role, "manager")) {
    return c.json({ error: "Insufficient permissions" }, 403);
  }

  const payment = result[0].payments;

  if (payment.status !== "pending" && payment.status !== "processing") {
    return c.json(
      { error: "Only pending or processing payments can be cancelled" },
      400
    );
  }

  try {
    if (payment.gocardlessPaymentId) {
      const ownerId = await ownerOfProperty(result[0].leases.propertyId);
      if (!ownerId) {
        return c.json({ error: "Property not found" }, 404);
      }
      await gcCancelPayment({ ownerId }, payment.gocardlessPaymentId);
    }

    // Compare-and-set on the status this handler read, not a second read
    // (D-26). The status check above is for the caller's error message; this
    // WHERE is the guarantee. A cancel that interleaves with a collection
    // claim would otherwise write "cancelled" over a row that has since moved
    // to processing with a live debit at GoCardless, leaving the ledger saying
    // nothing is owed while the money was taken from the tenant. Neither a
    // reminder nor reconciliation would ever surface that, because both read
    // the status this write just falsified.
    const claimed = (await db
      .update(payments)
      .set({ status: "cancelled", updatedAt: new Date() })
      .where(
        and(
          eq(payments.id, payment.id),
          eq(payments.status, payment.status),
        ),
      )) as unknown as Array<{ affectedRows?: number }>;

    // An unreadable affectedRows means the claim FAILED, as in claimPayment.
    // No "undefined means true" fallback: that would report a cancellation
    // that never happened.
    if (!((claimed?.[0]?.affectedRows ?? 0) > 0)) {
      return collectError(c, "already_in_progress", "This payment changed while it was being cancelled.");
    }

    return c.json({ data: { id: payment.id, status: "cancelled" } });
  } catch (err) {
    if (isGoCardlessUnavailable(err)) {
      return c.json({ error: err.message, code: err.code }, 409);
    }
    console.error("[Payments] GoCardless cancelPayment failed:", err);
    const message =
      err instanceof Error ? err.message : "GoCardless payment cancellation failed";
    return c.json({ error: message }, 500);
  }
});

// Send payment reminder
paymentsRouter.post(
  "/:id/remind",
  zValidator(
    "json",
    z.object({
      type: z.enum(["friendly", "formal", "final"]),
      channel: z.enum(["email", "sms", "letter"]).default("email"),
    })
  ),
  async (c) => {
    // Phase 4: implement payment reminders
    return c.json(
      { error: "Payment reminders are not implemented yet." },
      501
    );
  }
);

// Send a rent reminder for a lease's rent in a given month, at a chosen level
// (friendly / formal / final). Works even for rent that is not yet due.
paymentsRouter.post(
  "/send-reminder",
  zValidator(
    "json",
    z.object({
      leaseId: z.string().min(1),
      month: z.string().regex(/^\d{4}-\d{2}$/),
      level: z.enum(["friendly", "formal", "final"]),
    }),
  ),
  async (c) => {
    const userId = getRequiredUserId(c);
    const { leaseId, month, level } = c.req.valid("json");

    // Confirm the user can access this lease's property.
    const leaseRow = await db
      .select({ propertyId: leases.propertyId })
      .from(leases)
      .where(eq(leases.id, leaseId))
      .limit(1);
    if (!leaseRow[0]) return c.json({ error: "Lease not found" }, 404);
    const accessible = await getAccessiblePropertyIds(userId);
    if (!accessible.includes(leaseRow[0].propertyId)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    // T-11-04 / CONTEXT: writes require manager+. Sending a reminder is a write,
    // so a viewer or accountant with property access must still be refused.
    const role = await getUserPropertyRole(userId, leaseRow[0].propertyId);
    if (!role || !hasMinimumRole(role, "manager")) {
      return c.json({ error: "Forbidden" }, 403);
    }

    try {
      // A request authenticated by an API token (MCP tools) is logged as such.
      const viaToken = !!c.get("tokenId");
      const result = await sendManualReminder({
        leaseId,
        periodMonth: month,
        level,
        ownerId: userId,
        trigger: { trigger: viaToken ? "api" : "manual", triggeredBy: userId },
      });
      if (!result.ok) {
        return c.json(
          { error: result.error, ...(result.error === NOTHING_OWED_ERROR ? { code: "nothing_owed" } : {}) },
          400,
        );
      }
      return c.json({ data: result });
    } catch (err) {
      console.error("[Payments] manual reminder failed:", err);
      return c.json({ error: "Could not send the reminder" }, 500);
    }
  },
);

// Generate the registered formal notice of default for a contract in arrears:
// one individually addressed letter per liable tenant, each returned as base64
// inside this JSON envelope and each logged in communications as proof.
//
// Authorisation is the send-reminder chain, not a lighter one: the response
// carries tenant names, their postal addresses and what they owe, so the lease
// is authorised as an object before the service reads anything.
paymentsRouter.post(
  "/formal-notice",
  zValidator(
    "json",
    z.object({
      leaseId: z.string().min(1).max(64),
      deadlineDays: z.number().int().min(1).max(90).optional(),
      extraParagraph: z.string().max(2000).optional(),
    }),
  ),
  async (c) => {
    const userId = getRequiredUserId(c);
    const { leaseId, deadlineDays, extraParagraph } = c.req.valid("json");

    // Confirm the user can access this lease's property.
    const leaseRow = await db
      .select({ propertyId: leases.propertyId })
      .from(leases)
      .where(eq(leases.id, leaseId))
      .limit(1);
    if (!leaseRow[0]) return c.json({ error: "Lease not found" }, 404);
    const accessible = await getAccessiblePropertyIds(userId);
    if (!accessible.includes(leaseRow[0].propertyId)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    // T-11.2-19: a legal notice is a write, so a viewer or an accountant with
    // property access is still refused. Write scope for API tokens and the
    // audit record come from the global middleware on /payments.
    const role = await getUserPropertyRole(userId, leaseRow[0].propertyId);
    if (!role || !hasMinimumRole(role, "manager")) {
      return c.json({ error: "Forbidden" }, 403);
    }

    try {
      // A request authenticated by an API token (MCP tools) is logged as such.
      const viaToken = !!c.get("tokenId");
      const result = await generateFormalNotice({
        leaseId,
        deadlineDays,
        extraParagraph,
        trigger: { trigger: viaToken ? "api" : "manual", triggeredBy: userId },
      });
      if (!result.ok) {
        return c.json({ error: result.error, code: result.code }, 400);
      }
      return c.json({
        data: {
          letters: result.letters,
          totals: { ...result.totals, currency: "EUR" },
          arrears: result.arrears,
          letterDate: result.letterDate,
          deadline: result.deadline,
          deadlineDays: result.deadlineDays,
        },
      });
    } catch (err) {
      console.error("[Payments] formal notice failed:", err);
      return c.json({ error: "Could not generate the formal notice" }, 500);
    }
  },
);

// Mark a payment as ignored (not rent-related)
paymentsRouter.post(
  "/:id/ignore",
  zValidator(
    "json",
    z.object({
      reason: z.string().min(1, "Please provide a reason"),
    })
  ),
  async (c) => {
    const id = c.req.param("id");
    const userId = getRequiredUserId(c);
    const data = c.req.valid("json");

    // Find payment with lease join
    const result = await db
      .select()
      .from(payments)
      .innerJoin(leases, eq(payments.leaseId, leases.id))
      .where(eq(payments.id, id));

    if (!result[0]) {
      return c.json({ error: "Payment not found" }, 404);
    }

    // Check accountant+ role
    const role = await getUserPropertyRole(userId, result[0].leases.propertyId);
    if (!role || !hasMinimumRole(role, "accountant")) {
      return c.json({ error: "Insufficient permissions" }, 403);
    }

    await db
      .update(payments)
      .set({
        isIgnored: true,
        ignoreReason: data.reason,
        updatedAt: new Date(),
      })
      .where(eq(payments.id, id));

    return c.json({ data: { id, isIgnored: true, ignoreReason: data.reason } });
  }
);

// Unmark a payment as ignored (restore it to normal tracking)
paymentsRouter.post("/:id/unignore", async (c) => {
  const id = c.req.param("id");
  const userId = getRequiredUserId(c);

  // Find payment with lease join
  const result = await db
    .select()
    .from(payments)
    .innerJoin(leases, eq(payments.leaseId, leases.id))
    .where(eq(payments.id, id));

  if (!result[0]) {
    return c.json({ error: "Payment not found" }, 404);
  }

  // Check accountant+ role
  const role = await getUserPropertyRole(userId, result[0].leases.propertyId);
  if (!role || !hasMinimumRole(role, "accountant")) {
    return c.json({ error: "Insufficient permissions" }, 403);
  }

  await db
    .update(payments)
    .set({
      isIgnored: false,
      ignoreReason: null,
      updatedAt: new Date(),
    })
    .where(eq(payments.id, id));

  return c.json({ data: { id, isIgnored: false, ignoreReason: null } });
});
