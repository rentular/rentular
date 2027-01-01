import type { SupportedLanguage } from "@rentular/shared";
import { isSmsConfigured, normalizePhoneNumber } from "../lib/sms";
import { isWhatsAppConfigured } from "../lib/whatsapp";
import { sendWhatsAppLogged, type TriggerMeta } from "../lib/communicationLog";
import { queueSms } from "../jobs/smsQueueWorker";
import { getSmsAllowance, SmsNotAllowedError } from "../lib/billing";
import type { CommunicationMeta } from "../jobs/emailQueueWorker";
import {
  getTemplateVariables,
  resolveSmsTemplate,
  sendReminder,
  FALLBACK_TENANT_LANGUAGE,
  type ReminderLevel,
} from "./paymentFollowUp";
import { renderReminderTemplate } from "./reminderText";
import { copyAlreadyQueued } from "./tenantCopyEmail";

export type ReminderChannel = "email" | "sms" | "whatsapp";

// Derive the service's own shapes from sendReminder so this module stays in
// lockstep with paymentFollowUp without re-declaring the interfaces.
type OverduePayment = Parameters<typeof sendReminder>[0];
type FollowUpSettings = Parameters<typeof sendReminder>[2];

/** dd/mm/yyyy without timezone drift. */
export function fmtDueDate(d: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : d;
}

export function isReminderTestPhase(): boolean {
  const v = (process.env.PAYMENT_EMAIL_TEST_PHASE || "").toLowerCase();
  return v === "true" || v === "1" || v === "yes";
}

/** Just the part of the landlord's settings the SMS resolver reads. */
export type SmsTemplateSettings = Pick<
  FollowUpSettings,
  "smsTemplates" | "smsFriendlyMessage" | "smsFormalMessage" | "smsFinalMessage"
>;

/**
 * Short reminder text (SMS/WhatsApp) for a level, in the tenant's language:
 * the landlord's stored per-language override when there is one, otherwise the
 * built-in default. A tenant with no recorded language gets Dutch (D-31).
 */
export function shortReminderBody(
  lang: SupportedLanguage | null | undefined,
  level: ReminderLevel,
  vars: Record<string, string>,
  settings: SmsTemplateSettings,
): string {
  const flat =
    level === "friendly"
      ? settings.smsFriendlyMessage
      : level === "formal"
        ? settings.smsFormalMessage
        : settings.smsFinalMessage;
  const template = resolveSmsTemplate(
    settings.smsTemplates,
    flat,
    lang || FALLBACK_TENANT_LANGUAGE,
    level,
  );
  return renderReminderTemplate(template, vars, "short");
}

/**
 * The channel a tenant reminder will actually use: the preferred phone channel
 * when it is configured, the tenant has a phone and the test phase is off,
 * otherwise email.
 *
 * `opts.smsAllowed` is the landlord's plan answer (getSmsAllowance). When it is
 * explicitly false, a tenant who prefers SMS is moved to WhatsApp if the bridge
 * is configured and to email otherwise, so a free or over-limit account still
 * reaches the tenant (BILL-03, D-17). Leaving the option out keeps the old
 * answer, which is what the read-only callers (schedule previews, the landlord
 * late email) want.
 */
export function resolveReminderChannel(
  preferredChannel: ReminderChannel | null | undefined,
  phone: string | null | undefined,
  opts?: { smsAllowed?: boolean },
): ReminderChannel {
  const pref = preferredChannel || "email";
  if (pref === "whatsapp" && isWhatsAppConfigured() && phone && !isReminderTestPhase()) {
    return "whatsapp";
  }
  if (pref === "sms" && phone && !isReminderTestPhase()) {
    if (opts?.smsAllowed === false) {
      return isWhatsAppConfigured() ? "whatsapp" : "email";
    }
    if (isSmsConfigured()) return "sms";
  }
  return "email";
}

/**
 * Route one reminder to the tenant's preferred channel and return the channel
 * actually used. WhatsApp and SMS send the short template in the tenant's
 * language; email is the fallback whenever the preferred channel is
 * unconfigured, the tenant has no phone, or the test phase is active. Shared by
 * the 19:15 payment-check worker and the manual send-reminder path so both
 * dispatch identically.
 *
 * An SMS the landlord's plan does not cover never becomes an error here: the
 * reminder degrades to WhatsApp, then to email, and the reason is logged
 * (BILL-03, D-17). That holds both for the plan answer read up front and for a
 * refusal that only shows up at the queue because another send took the last
 * slot in the meantime.
 */
export async function sendReminderViaPreferredChannel(input: {
  payment: OverduePayment;
  level: ReminderLevel;
  settings: FollowUpSettings;
  ownerId: string;
  ownerEmail?: string;
  preferredChannel: ReminderChannel | null | undefined;
  /** Co-tenant addresses to copy on the email; SMS and WhatsApp ignore it. */
  cc?: string;
  /**
   * Copy addresses (tenants.cc_email) that get the email when the tenant is
   * served by SMS or WhatsApp. On the email channel they are already part of
   * cc or are the promoted To.
   */
  copy?: { to: string; cc?: string } | null;
  /** Who set the reminder off; the automatic schedule when omitted. */
  trigger?: TriggerMeta;
}): Promise<ReminderChannel> {
  const { payment, level, settings, ownerId, ownerEmail } = input;
  const trigger: TriggerMeta = input.trigger ?? { trigger: "schedule" };
  const phone = payment.tenantPhone;

  // Only an SMS costs the landlord one of their monthly slots, so only an SMS
  // preference is worth a plan lookup. The answer is about the lease owner,
  // never the manager who pressed the button (T-12-28).
  const wantsSms = (input.preferredChannel || "email") === "sms" && !!phone && !isReminderTestPhase();
  const allowance = wantsSms ? await getSmsAllowance(ownerId) : null;
  let channel = resolveReminderChannel(input.preferredChannel, phone, {
    ...(allowance ? { smsAllowed: allowance.allowed } : {}),
  });
  let degraded = false;
  if (allowance && !allowance.allowed) {
    degraded = true;
    console.log(
      `[ReminderChannel] SMS not allowed (${allowance.reason}) for owner ${ownerId}, ${allowance.used}/${allowance.limit} used; sending by ${channel}`,
    );
  }

  const shortVars = getTemplateVariables(payment, settings, "short");
  const type = `payment_reminder_${level}` as CommunicationMeta["type"];
  const metadata = {
    trigger: trigger.trigger,
    ...(trigger.triggeredBy ? { triggeredBy: trigger.triggeredBy } : {}),
    paymentId: payment.paymentId,
    level,
    amount: payment.amount,
  };

  /**
   * Write the administrator the full reminder once the tenant has been served,
   * or an attempt has been made, on a phone channel. The copy does not depend
   * on that send succeeding: a WhatsApp bridge that is down would otherwise
   * block the written demand every evening the reminder is retried. Never
   * throws and never changes what this function returns or raises.
   */
  let copySent = false;
  const sendCopyOnce = async (usedChannel: "sms" | "whatsapp"): Promise<void> => {
    if (!input.copy || copySent) return;
    copySent = true;
    try {
      // A person who pressed send chose to send again, so only the automatic
      // schedule is held to the once-only rule. The reference date is the
      // ladder's, which a mute moves forward, so a copy from before the mute
      // does not suppress the copy of the restarted reminder.
      if (trigger.trigger === "schedule") {
        const already = await copyAlreadyQueued({
          leaseId: payment.leaseId,
          type,
          paymentId: payment.paymentId,
          since: payment.dueDate,
        });
        if (already) return;
      }
      await sendReminder(payment, level, settings, ownerId, ownerEmail, undefined, trigger, {
        copyTo: input.copy,
        copyOf: usedChannel,
      });
    } catch (err) {
      console.error(
        `[ReminderChannel] Could not copy the ${usedChannel} reminder to the copy address on lease ${payment.leaseId}:`,
        err,
      );
    }
  };

  if (channel === "sms" && phone) {
    try {
      await queueSms(
        {
          to: normalizePhoneNumber(phone),
          body: shortReminderBody(payment.tenantLanguage, level, shortVars, settings),
        },
        undefined,
        { ownerId, leaseId: payment.leaseId, type, recipientName: payment.tenantName, metadata },
      );
      await sendCopyOnce("sms");
      return "sms";
    } catch (err) {
      // A refused SMS sent the tenant nothing and moves on to WhatsApp or
      // email, so the copy follows that branch instead of firing here.
      if (!(err instanceof SmsNotAllowedError)) {
        await sendCopyOnce("sms");
        throw err;
      }
      // The gate at the queue said no after the plan lookup said yes: another
      // send took the last slot. Degrade rather than lose the reminder.
      degraded = true;
      channel = isWhatsAppConfigured() ? "whatsapp" : "email";
      console.log(
        `[ReminderChannel] SMS not allowed (${err.reason}) for owner ${ownerId} at queue time, ${err.used}/${err.limit} used; sending by ${channel}`,
      );
    }
  }

  if (channel === "whatsapp" && phone) {
    try {
      await sendWhatsAppLogged(
        {
          to: normalizePhoneNumber(phone),
          body: shortReminderBody(payment.tenantLanguage, level, shortVars, settings),
        },
        { ownerId, leaseId: payment.leaseId, type, recipientName: payment.tenantName, metadata },
      );
      await sendCopyOnce("whatsapp");
      return "whatsapp";
    } catch (err) {
      // A tenant who chose WhatsApp should hear about a broken bridge, so that
      // failure still propagates. One we moved to WhatsApp ourselves has email
      // left to try (D-17), and the email that follows carries the copy
      // address, so only the propagating case copies here.
      if (!degraded) {
        await sendCopyOnce("whatsapp");
        throw err;
      }
      console.error(
        `[ReminderChannel] WhatsApp fallback failed for owner ${ownerId}: ${err instanceof Error ? err.message : String(err)}; sending by email`,
      );
    }
  }

  // With the copy address promoted into "to" by pickLeaseRecipients this
  // should not happen for a lease that has one. The guard stays so that no
  // path can queue an email with an empty To.
  if (!(payment.tenantEmail || "").trim()) {
    throw new Error(
      `[ReminderChannel] No email recipient for the ${level} reminder on lease ${payment.leaseId}`,
    );
  }

  await sendReminder(payment, level, settings, ownerId, ownerEmail, input.cc, trigger);
  return "email";
}
