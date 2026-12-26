import { getScheduleTimezone } from "../lib/timezone";
import { Worker, Queue } from "bullmq";
import { pollOpenRequests } from "../services/holosignConnect";

const QUEUE_NAME = "holosign-connect-poll";

const connection = {
  host: process.env.REDIS_HOST || "localhost",
  port: Number(process.env.REDIS_PORT) || 6379,
  maxRetriesPerRequest: null,
};

const holosignConnectPollQueue = new Queue(QUEUE_NAME, { connection });

const worker = new Worker(
  QUEUE_NAME,
  async (_job) => {
    const summary = await pollOpenRequests();
    console.log(`[HolosignConnectPoll] Run complete: ${JSON.stringify(summary)}`);
  },
  { connection }
);

worker.on("failed", (job, err) => {
  console.error(
    `[HolosignConnectPoll] Job ${job?.id} failed after ${job?.attemptsMade} attempts:`,
    err.message
  );
});

worker.on("completed", (job) => {
  console.log(`[HolosignConnectPoll] Job ${job.id} completed`);
});

/**
 * Poll every open Holosign account request once a minute.
 *
 * There is no webhook for approvals, so this job is the only way an approval is
 * ever noticed, and the provider documents polling at about once a minute per
 * request. The job payload is empty: the service reads its own rows, and
 * nothing key shaped ever enters a queue.
 */
export async function setupHolosignConnectPollSchedule(): Promise<void> {
  const existing = await holosignConnectPollQueue.getRepeatableJobs();
  for (const job of existing) {
    await holosignConnectPollQueue.removeRepeatableByKey(job.key);
  }

  const tz = getScheduleTimezone();
  await holosignConnectPollQueue.add(
    "poll-holosign-account-requests",
    {},
    {
      repeat: { pattern: "* * * * *", tz },
      removeOnComplete: { count: 100 },
      removeOnFail: { count: 50 },
    }
  );

  console.log(`[HolosignConnectPoll] Account request poll scheduled every minute ${tz}`);
}

export { holosignConnectPollQueue, worker };
