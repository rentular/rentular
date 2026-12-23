import { Worker, Queue, UnrecoverableError } from "bullmq";
import { sendSms, type SmsOptions } from "../lib/sms";
import { getDb, communications } from "@rentular/db";
import { eq } from "drizzle-orm";
import crypto from "crypto";
import { SMS_FAIR_USE_LIMIT } from "@rentular/shared";
import { getSmsAllowance, SmsNotAllowedError } from "../lib/billing";
import type { CommunicationMeta } from "./emailQueueWorker";

const QUEUE_NAME = "sms-queue";

// SMS rate limiting: typically stricter than email
const MAX_SMS_PER_MINUTE = Number(process.env.SMS_RATE_LIMIT) || 10;

const connection = {
  host: process.env.REDIS_HOST || "localhost",
  port: Number(process.env.REDIS_PORT) || 6379,
  maxRetriesPerRequest: null,
};

/**
 * Why an SMS was refused, in the one wording the worker, the API routes and
 * the communications log all use. One source so a landlord reading the log
 * sees the same sentence the API gave the browser.
 */
export function smsBlockedMessage(reason: "plan" | "limit"): string {
  return reason === "limit"
    ? `SMS fair-use limit reached (${SMS_FAIR_USE_LIMIT} per month)`
    : "SMS requires the Onbeperkt plan";
}

export const smsQueue = new Queue(QUEUE_NAME, {
  connection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 10000 },
    removeOnComplete: { count: 500 },
    removeOnFail: { count: 200 },
  },
});

const worker = new Worker(
  QUEUE_NAME,
  async (job) => {
    const { to, body, from, communicationId, ownerId } = job.data as SmsOptions & {
      communicationId?: string;
      ownerId?: string;
    };

    // Second gate, immediately before the provider call. Queue time counts
    // queued rows as well, which stops an evening burst from all passing while
    // none is sent yet, but it cannot know how many of that burst will still
    // fit under the ceiling by the time each one is handed over. The sent-only
    // count decides here, and worker concurrency is 1 so the check is serial.
    // A job queued before this gate existed carries no ownerId and goes
    // through: it was already allowed once and is not worth failing now.
    if (ownerId) {
      const allowance = await getSmsAllowance(ownerId, { sentOnly: true });
      if (!allowance.allowed) {
        const reason = allowance.reason ?? "plan";
        const message = smsBlockedMessage(reason);
        console.log(`[SmsQueue] blocked (${reason}) for owner ${ownerId}`);

        if (communicationId) {
          try {
            const db = getDb();
            await db
              .update(communications)
              .set({ status: "failed", errorMessage: message })
              .where(eq(communications.id, communicationId));
          } catch (dbErr) {
            console.error(`[SmsQueue] Failed to update communications record ${communicationId}:`, dbErr);
          }
        }

        // Not a transient failure: retrying would only burn attempts against a
        // limit that will not move until next month.
        throw new UnrecoverableError(message);
      }
    }

    console.log(`[SmsQueue] Sending SMS to ${to}`);
    try {
      const result = await sendSms({ to, body, from });
      console.log(`[SmsQueue] Sent successfully, messageId: ${result.messageId}`);

      // Update communications record on success
      if (communicationId) {
        try {
          const db = getDb();
          await db
            .update(communications)
            .set({ status: "sent", sentAt: new Date(), externalId: result.messageId })
            .where(eq(communications.id, communicationId));
        } catch (dbErr) {
          console.error(`[SmsQueue] Failed to update communications record ${communicationId}:`, dbErr);
        }
      }

      return result;
    } catch (err) {
      // Update communications record on failure
      if (communicationId) {
        try {
          const db = getDb();
          await db
            .update(communications)
            .set({ status: "failed", errorMessage: String(err) })
            .where(eq(communications.id, communicationId));
        } catch (dbErr) {
          console.error(`[SmsQueue] Failed to update communications record ${communicationId}:`, dbErr);
        }
      }
      throw err; // Re-throw for BullMQ retry
    }
  },
  {
    connection,
    concurrency: 1,
    limiter: {
      max: MAX_SMS_PER_MINUTE,
      duration: 60000,
    },
  }
);

worker.on("failed", (job, err) => {
  console.error(`[SmsQueue] Job ${job?.id} failed after ${job?.attemptsMade} attempts:`, err.message);
});

/**
 * Queue an SMS for delivery with rate limiting.
 *
 * Every SMS the product sends goes through here, which is why the plan and
 * fair-use gate sits at the top: a refused message is never logged, never
 * queued and never costs anything.
 *
 * `meta` is required. The gate needs the landlord the SMS is billed to, which
 * is the lease owner and never the manager acting on their behalf, and a
 * communications row is what the monthly count is read from.
 *
 * @throws SmsNotAllowedError when the account may not send an SMS right now.
 */
export async function queueSms(
  options: SmsOptions,
  opts: {
    priority?: number;
    delay?: number;
  } | undefined,
  meta: CommunicationMeta,
): Promise<string> {
  const allowance = await getSmsAllowance(meta.ownerId);
  if (!allowance.allowed) {
    throw new SmsNotAllowedError(
      allowance.reason ?? "plan",
      allowance.used,
      allowance.limit ?? SMS_FAIR_USE_LIMIT,
    );
  }

  const communicationId = crypto.randomUUID();
  try {
    const db = getDb();
    await db.insert(communications).values({
      id: communicationId,
      ownerId: meta.ownerId,
      leaseId: meta.leaseId || null,
      channel: "sms",
      type: meta.type,
      recipientName: meta.recipientName,
      recipientPhone: options.to,
      subject: null,
      body: options.body,
      status: "queued",
      metadata: meta.metadata && Object.keys(meta.metadata).length > 0 ? meta.metadata : undefined,
    });
  } catch (dbErr) {
    console.error(`[SmsQueue] Failed to insert communications record:`, dbErr);
  }

  const jobData = { ...options, communicationId, ownerId: meta.ownerId };

  const job = await smsQueue.add("send-sms", jobData, {
    priority: opts?.priority,
    delay: opts?.delay,
  });

  // Update the communications record with the job ID as externalId
  if (job.id) {
    try {
      const db = getDb();
      await db
        .update(communications)
        .set({ externalId: job.id })
        .where(eq(communications.id, communicationId));
    } catch (dbErr) {
      console.error(`[SmsQueue] Failed to update externalId for ${communicationId}:`, dbErr);
    }
  }

  return job.id!;
}

export { worker as smsWorker };
