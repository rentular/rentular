import type { SupportedLanguage } from "@rentular/shared";
import { isSmsConfigured, normalizePhoneNumber } from "../lib/sms";
import { isWhatsAppConfigured } from "../lib/whatsapp";
import { sendWhatsAppLogged, type TriggerMeta } from "../lib/communicationLog";
import { queueSms } from "../jobs/smsQueueWorker";
import type { CommunicationMeta } from "../jobs/emailQueueWorker";
import {
  getTemplateVariables,
  resolveSmsTemplate,
  sendReminder,
  FALLBACK_TENANT_LANGUAGE,
  type ReminderLevel,
} from "./paymentFollowUp";
import { renderReminderTemplate } from "./reminderText";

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
 */
export function resolveReminderChannel(
  preferredChannel: ReminderChannel | null | undefined,
  phone: string | null | undefined,
): ReminderChannel {
  const pref = preferredChannel || "email";
  if (pref === "whatsapp" && isWhatsAppConfigured() && phone && !isReminderTestPhase()) {
    return "whatsapp";
  }
  if (pref === "sms" && isSmsConfigured() && phone && !isReminderTestPhase()) {
    return "sms";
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
  /** Who set the reminder off; the automatic schedule when omitted. */
  trigger?: TriggerMeta;
}): Promise<ReminderChannel> {
  const { payment, level, settings, ownerId, ownerEmail } = input;
  const trigger: TriggerMeta = input.trigger ?? { trigger: "schedule" };
  const phone = payment.tenantPhone;
  const channel = resolveReminderChannel(input.preferredChannel, phone);
  const shortVars = getTemplateVariables(payment, settings, "short");
  const type = `payment_reminder_${level}` as CommunicationMeta["type"];
  const metadata = {
    trigger: trigger.trigger,
    ...(trigger.triggeredBy ? { triggeredBy: trigger.triggeredBy } : {}),
    paymentId: payment.paymentId,
    level,
    amount: payment.amount,
  };

  if (channel === "whatsapp" && phone) {
    await sendWhatsAppLogged(
      {
        to: normalizePhoneNumber(phone),
        body: shortReminderBody(payment.tenantLanguage, level, shortVars, settings),
      },
      { ownerId, leaseId: payment.leaseId, type, recipientName: payment.tenantName, metadata },
    );
    return "whatsapp";
  }

  if (channel === "sms" && phone) {
    await queueSms(
      {
        to: normalizePhoneNumber(phone),
        body: shortReminderBody(payment.tenantLanguage, level, shortVars, settings),
      },
      undefined,
      { ownerId, leaseId: payment.leaseId, type, recipientName: payment.tenantName, metadata },
    );
    return "sms";
  }

  await sendReminder(payment, level, settings, ownerId, ownerEmail, input.cc, trigger);
  return "email";
}
