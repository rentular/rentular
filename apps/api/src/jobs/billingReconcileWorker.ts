// Daily convergence of the bank tracking quantity at Stripe with the count in
// the database.
//
// Every connect, disconnect and expiry already calls syncBankTrackingQuantity,
// but those calls swallow their errors on purpose so a Stripe outage cannot
// break a bank connection flow. This job is what makes that safe: once a day it
// re-pushes the current count for every account that could be billed, so a
// missed call costs at most one day of drift.
//
// It runs at 04:30 in the scheduling timezone, clear of the 19:15 reminder run
// and the 03:00 Sunday webhook cleanup.
//
// Scheduling is wired into index.ts by Plan 04.

import { Worker, Queue } from "bullmq";
import { inArray, isNotNull, or, gt } from "drizzle-orm";
import { bankConnections, billingAccounts, getDb } from "@rentular/db";
import { isBillingEnabled } from "../lib/billing";
import { syncBankTrackingQuantity } from "../lib/billingStripe";
import { getScheduleTimezone } from "../lib/timezone";

const QUEUE_NAME = "billing-reconcile";

// Hours a subscription is left alone before quantity 0 may cancel it. A
// landlord who just paid at Checkout and is still in the Ponto consent screen
// has no monitored accounts yet, and must not be cancelled for it.
const GRACE_HOURS = 24;

const connection = {
  host: process.env.REDIS_HOST || "localhost",
  port: Number(process.env.REDIS_PORT) || 6379,
  maxRetriesPerRequest: null,
};

export const billingReconcileQueue = new Queue(QUEUE_NAME, {
  connection,
  defaultJobOptions: {
    // One attempt: the next daily run is the retry, and a retry storm against
    // Stripe buys nothing.
    attempts: 1,
    removeOnComplete: { count: 30 },
    removeOnFail: { count: 30 },
  },
});

/**
 * Accounts worth reconciling: anyone with a bank connection that counts as
 * monitored, plus anyone whose billing row claims a quantity or a subscription
 * (so an account whose last connection was deleted still gets its quantity
 * taken down to zero).
 */
async function accountsToReconcile(): Promise<string[]> {
  const db = getDb();

  const connected = await db
    .selectDistinct({ ownerId: bankConnections.ownerId })
    .from(bankConnections)
    .where(inArray(bankConnections.status, ["active", "error"]));

  const billed = await db
    .select({ userId: billingAccounts.userId })
    .from(billingAccounts)
    .where(
      or(
        gt(billingAccounts.bankTrackingQuantity, 0),
        isNotNull(billingAccounts.stripeSubscriptionId)
      )
    );

  const ids = new Set<string>();
  for (const row of connected) if (row.ownerId) ids.add(row.ownerId);
  for (const row of billed) if (row.userId) ids.add(row.userId);
  return [...ids];
}

const worker = new Worker(
  QUEUE_NAME,
  async () => {
    if (!isBillingEnabled()) {
      console.log("[BillingReconcile] billing disabled, skipping");
      return;
    }

    const ids = await accountsToReconcile();
    let ok = 0;
    let failed = 0;

    // Sequential on purpose. Stripe rate limits per account, and a burst of
    // parallel subscription writes for the same customer would fight itself.
    for (const id of ids) {
      try {
        await syncBankTrackingQuantity(id, { graceHours: GRACE_HOURS });
        ok += 1;
      } catch (err) {
        failed += 1;
        console.error(
          `[BillingReconcile] ${id} failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    console.log(`[BillingReconcile] reconciled ${ok} accounts (${failed} failed)`);
  },
  { connection, concurrency: 1 }
);

worker.on("failed", (job, err) => {
  console.error(`[BillingReconcile] Job ${job?.id} failed: ${err?.message ?? "unknown error"}`);
});

/** Register the daily repeatable job, replacing any existing one. */
export async function setupBillingReconcileSchedule(): Promise<void> {
  const existing = await billingReconcileQueue.getRepeatableJobs();
  for (const job of existing) {
    await billingReconcileQueue.removeRepeatableByKey(job.key);
  }

  await billingReconcileQueue.add(
    "reconcile-bank-tracking",
    {},
    {
      repeat: { pattern: "30 4 * * *", tz: getScheduleTimezone() },
      removeOnComplete: { count: 30 },
      removeOnFail: { count: 30 },
    }
  );

  console.log(
    `[BillingReconcile] Scheduled daily reconcile at 04:30 ${getScheduleTimezone()}`
  );
}

export { worker as billingReconcileWorker };
