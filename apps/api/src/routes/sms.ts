import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import crypto from "crypto";
import { getDb, communications } from "@rentular/db";
import { getRequiredUserId } from "../lib/routeAuth";
import { getSmsAllowance, smsBlockedMessage } from "../lib/billing";
import { sendSms, normalizePhoneNumber } from "../lib/sms";

export const smsRouter = new Hono();

const DEFAULT_TEST_BODY = "Rentular test SMS -- the gateway works.";

// Send a test SMS to verify the configured provider/gateway end-to-end.
// POST /api/v1/sms/test  { "to": "+32...", "body": "optional" }
smsRouter.post(
  "/test",
  zValidator(
    "json",
    z.object({ to: z.string().min(6), body: z.string().optional() })
  ),
  async (c) => {
    const userId = getRequiredUserId(c);

    // A test SMS costs exactly as much as a real one, so it goes through the
    // same plan and fair-use gate (BILL-03) and is counted below.
    const allowance = await getSmsAllowance(userId);
    if (!allowance.allowed) {
      const reason = allowance.reason ?? "plan";
      return c.json(
        {
          error: smsBlockedMessage(reason),
          code: reason === "limit" ? "SMS_LIMIT" : "SMS_PLAN",
          used: allowance.used,
          limit: allowance.limit,
          upgradeUrl: "/settings?tab=billing",
        },
        402
      );
    }

    const { to, body } = c.req.valid("json");
    const provider = process.env.SMS_PROVIDER || "console";
    const normalized = normalizePhoneNumber(to);
    const text = body || DEFAULT_TEST_BODY;
    try {
      const result = await sendSms({ to: normalized, body: text });

      // Log it so the monthly count includes it. A logging failure must not
      // turn a delivered SMS into an error for the landlord.
      try {
        const db = getDb();
        await db.insert(communications).values({
          id: crypto.randomUUID(),
          ownerId: userId,
          leaseId: null,
          channel: "sms",
          type: "other",
          recipientName: "Test SMS",
          recipientPhone: normalized,
          subject: null,
          body: text,
          status: "sent",
          sentAt: new Date(),
          externalId: result.messageId,
        });
      } catch (logErr) {
        console.error("[Sms] failed to log test SMS", logErr);
      }

      return c.json({
        data: { provider, to: normalized, messageId: result.messageId },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return c.json({ error: `SMS send failed via ${provider}: ${message}` }, 502);
    }
  }
);
