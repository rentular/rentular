/**
 * The quarter-hourly reconciliation of every open signing document.
 *
 * Fifteen minutes is not a guess. Holosign drains its webhook retry queue with
 * a cron that runs once a day in the deployment we are on, and `expired` and
 * `send_failed` have no webhook event at all, so a landlord whose receiver
 * missed one delivery would otherwise wait until the next daily drain to learn
 * that their lease was signed. The interval stays where it is until the
 * provider replaces that drain; relaxing it is a deferred idea and not part of
 * this phase.
 *
 * The job payload is empty on purpose. Everything the pass needs it reads
 * inside the job, because a Buffer in a BullMQ payload comes back as
 * `{ type: "Buffer", data: [...] }` and is not a PDF any more.
 *
 * Concurrency is one, explicitly. `recordSignerDelivery` reads, changes and
 * writes the whole `signers` JSON column without a row lock, so two passes
 * running at once could lose a signer's delivery record with nothing in the
 * logs to say so.
 */

import { Worker, Queue } from "bullmq";
import { getScheduleTimezone } from "../lib/timezone";
import {
  HOLOSIGN_RECONCILE_CONCURRENCY,
  runReconciliation,
} from "../services/holosignReconcile";

const QUEUE_NAME = "holosign-reconcile";

const connection = {
  host: process.env.REDIS_HOST || "localhost",
  port: Number(process.env.REDIS_PORT) || 6379,
  maxRetriesPerRequest: null,
};

const holosignReconcileQueue = new Queue(QUEUE_NAME, { connection });

const worker = new Worker(
  QUEUE_NAME,
  async (_job) => {
    const summary = await runReconciliation();
    console.log(`[HolosignReconcile] Pass complete: ${JSON.stringify(summary)}`);
  },
  { connection, concurrency: HOLOSIGN_RECONCILE_CONCURRENCY },
);

worker.on("failed", (job, err) => {
  console.error(
    `[HolosignReconcile] Job ${job?.id} failed after ${job?.attemptsMade} attempts:`,
    err.message,
  );
});

worker.on("completed", (job) => {
  console.log(`[HolosignReconcile] Job ${job.id} completed`);
});

/** Replace the repeatable with the quarter-hourly one, in the schedule timezone. */
export async function setupHolosignReconcileSchedule(): Promise<void> {
  const existing = await holosignReconcileQueue.getRepeatableJobs();
  for (const job of existing) {
    await holosignReconcileQueue.removeRepeatableByKey(job.key);
  }

  const tz = getScheduleTimezone();
  await holosignReconcileQueue.add(
    "reconcile-holosign",
    {},
    {
      repeat: { pattern: "*/15 * * * *", tz },
      removeOnComplete: { count: 100 },
      removeOnFail: { count: 50 },
    },
  );

  console.log(`[HolosignReconcile] Reconciliation scheduled every 15 minutes ${tz}`);
}

export { holosignReconcileQueue, worker };
