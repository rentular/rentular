/**
 * Public one-click endpoints for the late-payment landlord email. Each link in
 * that email carries a signed token (see lib/landlordActionToken). No login is
 * required: the token is the authentication. Actions are idempotent.
 *
 *   paid   -> mark the payment paid (recorded as a manual mark); the page
 *             offers an undo link while the email link is valid
 *   unpaid -> undo that mark (asks to confirm first, ?confirm=1 does it)
 *   wait   -> acknowledge, do nothing (no reminder)
 *   remind -> send a reminder to the tenant (reuses the follow-up sender)
 *             ?channel=sms sends it as an SMS instead of email
 *   off    -> turn off late-payment emails for this contract
 *   hold   -> keep the automatic third reminder from going out
 *
 * The daily indexation digest uses the same public mount for its snooze
 * buttons (see lib/indexationSnoozeToken):
 *
 *   GET /indexation/:token -> snooze the indexation alert for one lease by a
 *                             month, three months, or until the next yearly
 *                             indexation, then show when the next reminder
 *                             comes
 *
 * Mounted at /api/v1/landlord-action (public: not behind requireAuth; GET, so
 * the CSRF middleware does not apply).
 */

import { Hono, type Context } from "hono";
import { eq } from "drizzle-orm";
import {
  getDb,
  payments,
  paymentReminders,
  leases,
  properties,
  users,
} from "@rentular/db";
import { signLandlordUndoToken, verifyLandlordActionToken } from "../lib/landlordActionToken";
import { markPaymentPaid, undoMonthPaid } from "../services/manualMarks";
import { drizzleMarkStore, loadLeaseForMark, loadMarkViews } from "../services/manualMarksStore";
import { sendReminder, DEFAULT_SETTINGS } from "../services/paymentFollowUp";
import { getLandlordNotificationRecipients } from "../lib/notificationRecipients";
import { getLeaseEmailRecipients, mergeCc } from "../lib/leaseRecipients";
import { getSmsAllowance, SmsNotAllowedError } from "../lib/billing";
import { isSmsConfigured, normalizePhoneNumber } from "../lib/sms";
import { isWhatsAppConfigured } from "../lib/whatsapp";
import { sendWhatsAppLogged } from "../lib/communicationLog";
import { queueSms } from "../jobs/smsQueueWorker";
import { renderTemplate } from "../lib/email";
import { DEFAULT_SMS_TEMPLATES, type SupportedLanguage } from "@rentular/shared";
import { verifyIndexationSnoozeToken, type SnoozeLang } from "../lib/indexationSnoozeToken";
import { snoozeUntil, nextAnniversaryAfter } from "../services/indexationAlerts";
import { localYmd } from "../services/indexationCalc";
import { formatLongDate } from "../lib/belgianFormat";
import { loadMonthStatus } from "../services/monthReceived";
import { loadContractBalance, reminderAmountFor } from "../services/contractBalance";
import { wallClock } from "../services/communicationSchedule";
import { getScheduleTimezone, todayInZone } from "../lib/timezone";

export const landlordActionsRouter = new Hono();

type MsgKey = "paid" | "wait" | "off" | "hold" | "invalid" | "notfound" | "nothingOwed";

const MESSAGES: Record<string, Record<MsgKey, string>> = {
  en: {
    paid: "Marked as paid. Thank you.",
    wait: "Okay, we'll keep waiting. No reminder was sent.",
    off: "Late-payment emails are now turned off for this property. You can turn them back on from the contract page.",
    hold: "Okay, the third reminder will not be sent automatically. You take it from here.",
    invalid: "This link is invalid or has expired.",
    notfound: "This payment could not be found.",
    nothingOwed: "Nothing is owed on this contract right now: the payments made cover the rent so far. No reminder was sent.",
  },
  nl: {
    paid: "Gemarkeerd als betaald. Bedankt.",
    wait: "Oké, we wachten nog even. Er is geen herinnering verstuurd.",
    off: "E-mails over late betalingen zijn nu uitgeschakeld voor dit pand. Je kunt ze weer inschakelen via de contractpagina.",
    hold: "Oké, de derde herinnering wordt niet automatisch verstuurd. Jij neemt het van hier over.",
    invalid: "Deze link is ongeldig of verlopen.",
    notfound: "Deze betaling kon niet worden gevonden.",
    nothingOwed: "Er staat op dit contract momenteel niets open: de betalingen dekken de huur tot nu toe. Er is geen herinnering verstuurd.",
  },
  fr: {
    paid: "Marqué comme payé. Merci.",
    wait: "D'accord, nous attendons encore. Aucun rappel n'a été envoyé.",
    off: "Les e-mails de retard de paiement sont désactivés pour ce bien. Vous pouvez les réactiver depuis la page du contrat.",
    hold: "D'accord, le troisième rappel ne sera pas envoyé automatiquement. Vous prenez le relais.",
    invalid: "Ce lien est invalide ou a expiré.",
    notfound: "Ce paiement est introuvable.",
    nothingOwed: "Rien n'est dû sur ce contrat pour le moment : les paiements reçus couvrent le loyer jusqu'ici. Aucun rappel n'a été envoyé.",
  },
  de: {
    paid: "Als bezahlt markiert. Danke.",
    wait: "In Ordnung, wir warten noch. Es wurde keine Erinnerung gesendet.",
    off: "E-Mails zu Zahlungsverzug sind für diese Immobilie jetzt deaktiviert. Sie können sie auf der Vertragsseite wieder aktivieren.",
    hold: "In Ordnung, die dritte Erinnerung wird nicht automatisch gesendet. Sie übernehmen ab hier.",
    invalid: "Dieser Link ist ungültig oder abgelaufen.",
    notfound: "Diese Zahlung wurde nicht gefunden.",
    nothingOwed: "Auf diesem Vertrag ist derzeit nichts offen: Die eingegangenen Zahlungen decken die Miete bis heute. Es wurde keine Erinnerung gesendet.",
  },
};

function esc(s: string): string {
  return String(s).replace(/[&<>"]/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&quot;",
  );
}

function fmtDate(d: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : d;
}

function renderHtml(c: Context, lang: string, bodyHtml: string) {
  const html = `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Rentular</title><style>body{font-family:system-ui,-apple-system,sans-serif;background:#f5f5f7;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:1rem}.card{background:#fff;padding:2rem 2.5rem;border-radius:14px;box-shadow:0 6px 24px rgba(0,0,0,.08);max-width:480px;text-align:center}h1{font-size:1.25rem;margin:0 0 .75rem;color:#111}p{color:#444;line-height:1.55;margin:0 0 .6rem}.detail{background:#f5f5f7;border-radius:10px;padding:.75rem 1rem;margin:.75rem 0;text-align:left;font-size:.95rem;color:#333}.muted{color:#777;font-size:.85rem}</style></head><body><div class="card"><h1>Rentular</h1>${bodyHtml}</div></body></html>`;
  return c.html(html);
}

type UndoKey = "prompt" | "button" | "confirmTitle" | "confirmButton" | "undone" | "already" | "bankMatched" | "changed";

const UNDO_MESSAGES: Record<string, Record<UndoKey, string>> = {
  en: {
    prompt: "Not paid after all?",
    button: "Undo",
    confirmTitle: "Undo the paid mark? The rent will be open again, as before.",
    confirmButton: "Yes, undo",
    undone: "The paid mark was undone. The rent is open again.",
    already: "This paid mark was already undone.",
    bankMatched: "This payment has since been matched to a bank transaction, so it can no longer be undone here. Correct it in Rentular.",
    changed: "This payment was changed after it was marked paid, so it can no longer be undone here. Correct it in Rentular.",
  },
  nl: {
    prompt: "Toch niet betaald?",
    button: "Ongedaan maken",
    confirmTitle: "Markering als betaald ongedaan maken? De huur staat dan weer open, zoals voordien.",
    confirmButton: "Ja, ongedaan maken",
    undone: "De markering als betaald is ongedaan gemaakt. De huur staat weer open.",
    already: "Deze markering als betaald was al ongedaan gemaakt.",
    bankMatched: "Deze betaling is intussen gekoppeld aan een banktransactie, dus dit kan hier niet meer ongedaan gemaakt worden. Corrigeer het in Rentular.",
    changed: "Deze betaling is gewijzigd nadat ze als betaald werd gemarkeerd, dus dit kan hier niet meer ongedaan gemaakt worden. Corrigeer het in Rentular.",
  },
  fr: {
    prompt: "Finalement pas payé ?",
    button: "Annuler",
    confirmTitle: "Annuler le marquage comme payé ? Le loyer sera de nouveau ouvert, comme avant.",
    confirmButton: "Oui, annuler",
    undone: "Le marquage comme payé a été annulé. Le loyer est de nouveau ouvert.",
    already: "Ce marquage comme payé avait déjà été annulé.",
    bankMatched: "Ce paiement a depuis été rapproché d'une transaction bancaire, il ne peut donc plus être annulé ici. Corrigez-le dans Rentular.",
    changed: "Ce paiement a été modifié après avoir été marqué comme payé, il ne peut donc plus être annulé ici. Corrigez-le dans Rentular.",
  },
  de: {
    prompt: "Doch nicht bezahlt?",
    button: "Rückgängig",
    confirmTitle: "Markierung als bezahlt rückgängig machen? Die Miete ist dann wieder offen, wie vorher.",
    confirmButton: "Ja, rückgängig machen",
    undone: "Die Markierung als bezahlt wurde rückgängig gemacht. Die Miete ist wieder offen.",
    already: "Diese Markierung als bezahlt wurde bereits rückgängig gemacht.",
    bankMatched: "Diese Zahlung wurde inzwischen einer Banktransaktion zugeordnet und kann hier nicht mehr rückgängig gemacht werden. Korrigieren Sie sie in Rentular.",
    changed: "Diese Zahlung wurde geändert, nachdem sie als bezahlt markiert wurde, und kann hier nicht mehr rückgängig gemacht werden. Korrigieren Sie sie in Rentular.",
  },
};

function undoText(lang: string, key: UndoKey): string {
  return (UNDO_MESSAGES[lang] || UNDO_MESSAGES.en!)[key];
}

function actionButton(href: string, label: string): string {
  return `<a href="${esc(href)}" style="display:inline-block;margin:.25rem;background:#fff;color:#111;border:1px solid #ccc;padding:.6rem 1.1rem;border-radius:8px;text-decoration:none">${esc(label)}</a>`;
}

function renderKey(c: Context, lang: string, key: MsgKey) {
  const table = MESSAGES[lang] || MESSAGES.en!;
  const msg = table[key] || MESSAGES.en![key];
  return renderHtml(c, lang, `<p>${esc(msg)}</p>`);
}

interface ReminderContext {
  tenantName: string;
  tenantEmail: string;
  tenantPhone: string | null;
  tenantLanguage: SupportedLanguage;
  propertyName: string;
  amount: number;
  /** What the whole contract owes; null when not computed. */
  owed: number | null;
  dueDate: string;
  daysPastDue: number;
  ownerId: string;
  ownerName: string;
  ownerEmail: string | null;
  cc: string; // landlord recipients to copy
  /**
   * The tenant's copy addresses (tenants.cc_email) as a standalone recipient
   * set, for a reminder the tenant receives on a phone channel. Null when the
   * lease has none.
   */
  copy: { to: string; cc: string | undefined } | null;
  /** The owner's plan allows an SMS right now (BILL-03). Read once, with the rest. */
  smsAllowed: boolean;
}

/** Gather everything needed to send a reminder for a payment. */
async function loadReminderContext(
  db: ReturnType<typeof getDb>,
  paymentId: string,
  leaseId: string,
  ownerId: string,
): Promise<ReminderContext | null> {
  const p = await db
    .select({ amount: payments.amount, dueDate: payments.dueDate })
    .from(payments)
    .where(eq(payments.id, paymentId))
    .limit(1);
  const lease = await db
    .select({
      id: leases.id,
      propertyId: leases.propertyId,
      monthlyRent: leases.monthlyRent,
      monthlyCharges: leases.monthlyCharges,
      paymentDay: leases.paymentDay,
      startDate: leases.startDate,
      endDate: leases.endDate,
    })
    .from(leases)
    .where(eq(leases.id, leaseId))
    .limit(1);
  // Primary tenant addressed; co-tenants are copied alongside the landlord people.
  const tenantRec = await getLeaseEmailRecipients(leaseId);
  const tenant = tenantRec.primary;
  if (!p[0] || !lease[0] || !tenant || !tenantRec.to) return null;

  const prop = await db
    .select({ name: properties.name })
    .from(properties)
    .where(eq(properties.id, lease[0].propertyId))
    .limit(1);
  const owner = await db
    .select({ name: users.name, email: users.email })
    .from(users)
    .where(eq(users.id, ownerId))
    .limit(1);

  const dueMs = new Date(p[0].dueDate).getTime();
  const daysPastDue = Math.max(0, Math.floor((Date.now() - dueMs) / 86_400_000));

  // Ask what the month still misses, never more than the whole contract owes.
  const due = String(p[0].dueDate).slice(0, 10);
  let amount = Number(p[0].amount);
  let owed: number | null = null;
  if (Number(lease[0].monthlyRent || 0) > 0) {
    const status = await loadMonthStatus(db, lease[0], due.slice(0, 7));
    if (status.received > 0.01 && status.shortfall > 0) amount = status.shortfall;
    const today = wallClock(new Date(), getScheduleTimezone()).ymd;
    const balance = await loadContractBalance(db, lease[0], due > today ? due : today);
    if (balance) {
      const capped = reminderAmountFor(balance, due.slice(0, 7), amount);
      // A month before the tracking window counts as nothing owed.
      owed = capped == null ? 0 : balance.owed;
      amount = capped ?? 0;
    }
  }

  // CC the landlord people (managers + owner) on the reminder.
  const rec = await getLandlordNotificationRecipients(lease[0].propertyId, owner[0]?.email);
  const cc = mergeCc(rec.to, rec.cc, tenantRec.cc) ?? "";

  // Asked here so the page builder stays synchronous and the SMS button is
  // simply absent when the owner's plan cannot pay for one (T-12-27).
  const smsAllowed = (await getSmsAllowance(ownerId)).allowed;

  return {
    tenantName: `${tenant.firstName} ${tenant.lastName}`.trim(),
    tenantEmail: tenantRec.to,
    tenantPhone: tenant.phone,
    tenantLanguage: (tenant.language || "nl") as SupportedLanguage,
    propertyName: prop[0]?.name || "",
    amount,
    owed,
    dueDate: p[0].dueDate,
    daysPastDue,
    ownerId,
    ownerName: owner[0]?.name || owner[0]?.email || "Your landlord",
    ownerEmail: owner[0]?.email || null,
    cc,
    copy: tenantRec.copyOnly,
    smsAllowed,
  };
}

function isTestPhase(): boolean {
  const v = (process.env.PAYMENT_EMAIL_TEST_PHASE || "").toLowerCase();
  return v === "true" || v === "1" || v === "yes";
}

/** Build the detailed confirmation page for an email reminder. */
function remindDetailHtml(lang: string, ctx: ReminderContext, token: string, testPhase: boolean): string {
  const base = (process.env.WEB_URL || "https://www.rentular.com").replace(/\/$/, "");
  const amount = `EUR ${ctx.amount.toFixed(2)}`;
  const due = fmtDate(ctx.dueDate);
  const L: Record<string, Record<string, string>> = {
    en: {
      titleReal: "A friendly reminder was emailed to the tenant.",
      titleTest: "Test mode is on: the reminder was sent to you, not the tenant.",
      tenant: "Tenant", property: "Property", amount: "Amount", due: "Due date",
      copy: "A copy was sent to", testNote: "with \"TEST PHASE MAIL\" in the subject so you can preview it. It was not sent to the tenant. Turn off the test phase to send real reminders.",
      sms: "Send an SMS too",
      whatsapp: "Send a WhatsApp too",
    },
    nl: {
      titleReal: "Er is een vriendelijke herinnering naar de huurder gemaild.",
      titleTest: "Testmodus staat aan: de herinnering is naar jou gestuurd, niet naar de huurder.",
      tenant: "Huurder", property: "Pand", amount: "Bedrag", due: "Vervaldag",
      copy: "Een kopie is gestuurd naar", testNote: "met \"TEST PHASE MAIL\" in het onderwerp zodat je ze kan nakijken. Ze is niet naar de huurder gestuurd. Schakel de testfase uit om echte herinneringen te sturen.",
      sms: "Stuur ook een SMS",
      whatsapp: "Stuur ook een WhatsApp",
    },
    fr: {
      titleReal: "Un rappel amical a été envoyé par e-mail au locataire.",
      titleTest: "Mode test activé : le rappel vous a été envoyé, pas au locataire.",
      tenant: "Locataire", property: "Bien", amount: "Montant", due: "Échéance",
      copy: "Une copie a été envoyée à", testNote: "avec \"TEST PHASE MAIL\" dans l'objet pour que vous puissiez le vérifier. Il n'a pas été envoyé au locataire. Désactivez la phase de test pour envoyer de vrais rappels.",
      sms: "Envoyer aussi un SMS",
      whatsapp: "Envoyer aussi un WhatsApp",
    },
    de: {
      titleReal: "Eine freundliche Erinnerung wurde an den Mieter gemailt.",
      titleTest: "Testmodus ist an: die Erinnerung ging an Sie, nicht an den Mieter.",
      tenant: "Mieter", property: "Immobilie", amount: "Betrag", due: "Fälligkeit",
      copy: "Eine Kopie ging an", testNote: "mit \"TEST PHASE MAIL\" im Betreff, damit Sie sie prüfen können. Sie wurde nicht an den Mieter gesendet. Schalten Sie die Testphase aus, um echte Erinnerungen zu senden.",
      sms: "Auch eine SMS senden",
      whatsapp: "Auch eine WhatsApp senden",
    },
  };
  const t = L[lang] || L.en!;
  const detail = `<div class="detail"><b>${esc(t.tenant)}:</b> ${esc(ctx.tenantName)} (${esc(ctx.tenantEmail)})<br><b>${esc(t.property)}:</b> ${esc(ctx.propertyName)}<br><b>${esc(t.amount)}:</b> ${esc(amount)}<br><b>${esc(t.due)}:</b> ${esc(due)}</div>`;

  let html: string;
  if (testPhase) {
    html = `<p>${esc(t.titleTest)}</p>${detail}<p class="muted">${esc(ctx.ownerEmail || "")} ${esc(t.testNote)}</p>`;
  } else {
    const copyLine = ctx.cc ? `<p class="muted">${esc(t.copy)} ${esc(ctx.cc)}.</p>` : "";
    html = `<p>${esc(t.titleReal)}</p>${detail}${copyLine}`;
  }

  // SMS / WhatsApp options: only when configured, the tenant has a phone, and we
  // are not in test phase.
  if (!testPhase && ctx.tenantPhone) {
    const buttons: string[] = [];
    if (isSmsConfigured() && ctx.smsAllowed !== false) {
      buttons.push(
        `<a href="${base}/api/v1/landlord-action/${token}?channel=sms" style="display:inline-block;margin:.25rem;background:#111;color:#fff;padding:.6rem 1.1rem;border-radius:8px;text-decoration:none">${esc(t.sms)}</a>`,
      );
    }
    if (isWhatsAppConfigured()) {
      buttons.push(
        `<a href="${base}/api/v1/landlord-action/${token}?channel=whatsapp" style="display:inline-block;margin:.25rem;background:#25D366;color:#fff;padding:.6rem 1.1rem;border-radius:8px;text-decoration:none">${esc(t.whatsapp)}</a>`,
      );
    }
    if (buttons.length) html += `<p style="margin-top:1rem">${buttons.join("")}</p>`;
  }
  return html;
}

/**
 * What the SMS button did. The two fallback results mean the SMS itself was
 * refused (free plan, or the monthly fair-use ceiling reached) and the reminder
 * went out on another channel instead, which the landlord is told about rather
 * than left guessing (BILL-03, D-17, T-12-26).
 */
type SmsReminderResult =
  | "sent"
  | "nophone"
  | "notconfigured"
  | "fallback_whatsapp"
  | "fallback_email";

function smsResultHtml(lang: string, result: SmsReminderResult, phone?: string): string {
  const L: Record<string, Record<SmsReminderResult, string>> = {
    en: {
      sent: `An SMS reminder was sent to the tenant (${phone}).`,
      nophone: "The tenant has no phone number, so no SMS was sent.",
      notconfigured: "SMS is not set up yet. Configure an SMS provider first.",
      fallback_whatsapp:
        "SMS is not included in your plan or the monthly limit of 50 is reached. The reminder was sent by WhatsApp instead.",
      fallback_email:
        "SMS is not included in your plan or the monthly limit of 50 is reached. The reminder was sent by email instead.",
    },
    nl: {
      sent: `Er is een SMS-herinnering naar de huurder gestuurd (${phone}).`,
      nophone: "De huurder heeft geen telefoonnummer, dus er is geen SMS verstuurd.",
      notconfigured: "SMS is nog niet ingesteld. Configureer eerst een SMS-provider.",
      fallback_whatsapp:
        "Sms zit niet in uw plan of de maandlimiet van 50 is bereikt. De herinnering is via WhatsApp verstuurd.",
      fallback_email:
        "Sms zit niet in uw plan of de maandlimiet van 50 is bereikt. De herinnering is per e-mail verstuurd.",
    },
    fr: {
      sent: `Un rappel SMS a été envoyé au locataire (${phone}).`,
      nophone: "Le locataire n'a pas de numéro de téléphone, aucun SMS envoyé.",
      notconfigured: "Le SMS n'est pas encore configuré.",
      fallback_whatsapp:
        "Le SMS n'est pas inclus dans votre formule ou la limite mensuelle de 50 est atteinte. Le rappel a été envoyé par WhatsApp.",
      fallback_email:
        "Le SMS n'est pas inclus dans votre formule ou la limite mensuelle de 50 est atteinte. Le rappel a été envoyé par e-mail.",
    },
    de: {
      sent: `Eine SMS-Erinnerung wurde an den Mieter gesendet (${phone}).`,
      nophone: "Der Mieter hat keine Telefonnummer, es wurde keine SMS gesendet.",
      notconfigured: "SMS ist noch nicht eingerichtet.",
      fallback_whatsapp:
        "SMS ist in Ihrem Tarif nicht enthalten oder das Monatslimit von 50 ist erreicht. Die Erinnerung wurde per WhatsApp gesendet.",
      fallback_email:
        "SMS ist in Ihrem Tarif nicht enthalten oder das Monatslimit von 50 ist erreicht. Die Erinnerung wurde per E-Mail gesendet.",
    },
  };
  const t = L[lang] || L.en!;
  return `<p>${esc(t[result])}</p>`;
}

/** Log fields for a reminder the landlord sent from the email link. */
function magicLinkLog(ctx: ReminderContext, leaseId: string, paymentId: string) {
  return {
    ownerId: ctx.ownerId,
    leaseId,
    type: "payment_reminder_friendly" as const,
    recipientName: ctx.tenantName,
    metadata: { trigger: "magic_link", paymentId, level: "friendly", amount: ctx.amount },
  };
}

async function sendWhatsAppReminder(
  ctx: ReminderContext,
  leaseId: string,
  paymentId: string,
): Promise<"sent" | "nophone" | "notconfigured"> {
  if (!isWhatsAppConfigured()) return "notconfigured";
  if (!ctx.tenantPhone) return "nophone";
  const lang = ctx.tenantLanguage || "nl";
  const tpl = (DEFAULT_SMS_TEMPLATES[lang] || DEFAULT_SMS_TEMPLATES.en)!.friendly;
  const body = renderTemplate(tpl, {
    tenantName: ctx.tenantName,
    amount: `€${ctx.amount.toFixed(2)}`,
    dueDate: fmtDate(ctx.dueDate),
    propertyName: ctx.propertyName,
    daysPastDue: String(ctx.daysPastDue),
    ownerName: ctx.ownerName,
  });
  // Past the "notconfigured" and "nophone" returns a send is attempted, so the
  // administrator is owed the written reminder whether or not it gets through.
  try {
    await sendWhatsAppLogged(
      { to: normalizePhoneNumber(ctx.tenantPhone), body },
      magicLinkLog(ctx, leaseId, paymentId),
    );
  } catch (err) {
    await copyPhoneReminder(ctx, leaseId, paymentId, "whatsapp");
    throw err;
  }
  await copyPhoneReminder(ctx, leaseId, paymentId, "whatsapp");
  return "sent";
}

function waResultHtml(lang: string, result: "sent" | "nophone" | "notconfigured", phone?: string): string {
  const L: Record<string, Record<string, string>> = {
    en: { sent: `A WhatsApp reminder was sent to the tenant (${phone}).`, nophone: "The tenant has no phone number, so no WhatsApp was sent.", notconfigured: "WhatsApp is not set up yet." },
    nl: { sent: `Er is een WhatsApp-herinnering naar de huurder gestuurd (${phone}).`, nophone: "De huurder heeft geen telefoonnummer, dus er is geen WhatsApp gestuurd.", notconfigured: "WhatsApp is nog niet ingesteld." },
    fr: { sent: `Un rappel WhatsApp a été envoyé au locataire (${phone}).`, nophone: "Le locataire n'a pas de numéro, aucun WhatsApp envoyé.", notconfigured: "WhatsApp n'est pas encore configuré." },
    de: { sent: `Eine WhatsApp-Erinnerung wurde an den Mieter gesendet (${phone}).`, nophone: "Der Mieter hat keine Telefonnummer, es wurde kein WhatsApp gesendet.", notconfigured: "WhatsApp ist noch nicht eingerichtet." },
  };
  const t = L[lang] || L.en!;
  return `<p>${esc(t[result])}</p>`;
}

/**
 * Email the friendly reminder, the same send the default branch of the remind
 * action does. Extracted so a refused SMS has a real last resort rather than a
 * page that says nothing happened. Returns whether the test phase redirected it
 * to the landlord.
 */
async function sendEmailReminder(
  ctx: ReminderContext,
  leaseId: string,
  paymentId: string,
  /**
   * Copy mode: address the reminder to the tenant's copy addresses instead of
   * the tenant, for a reminder the tenant already got on a phone channel. The
   * landlord people are not copied on it.
   */
  copyOf?: "sms" | "whatsapp",
): Promise<boolean> {
  const testPhase = isTestPhase();
  await sendReminder(
    {
      paymentId,
      leaseId,
      amount: ctx.amount,
      dueDate: ctx.dueDate,
      daysPastDue: ctx.daysPastDue,
      tenantName: ctx.tenantName,
      tenantEmail: ctx.tenantEmail,
      tenantPhone: ctx.tenantPhone,
      tenantLanguage: ctx.tenantLanguage,
      propertyName: ctx.propertyName,
      ownerName: ctx.ownerName,
      isIgnored: false,
      remindersSent: [],
      latePaymentFeeEnabled: false,
      latePaymentFeeAmount: 15,
      latePaymentFeeEnforcement: "soft",
    },
    "friendly",
    DEFAULT_SETTINGS,
    ctx.ownerId,
    ctx.ownerEmail || undefined,
    copyOf || testPhase ? undefined : (ctx.cc || undefined),
    { trigger: "magic_link" },
    copyOf && ctx.copy ? { copyTo: ctx.copy, copyOf } : undefined,
  );
  return testPhase;
}

/**
 * Write the administrator the reminder the tenant received on a phone channel.
 * The landlord clicked send, so this is never held back by an earlier copy.
 * Logged and swallowed: it must not change the page shown or the error raised.
 */
async function copyPhoneReminder(
  ctx: ReminderContext,
  leaseId: string,
  paymentId: string,
  copyOf: "sms" | "whatsapp",
): Promise<void> {
  if (!ctx.copy) return;
  try {
    await sendEmailReminder(ctx, leaseId, paymentId, copyOf);
  } catch (err) {
    console.error(
      `[LandlordActions] Could not copy the ${copyOf} reminder to the copy address on lease ${leaseId}:`,
      err,
    );
  }
}

/**
 * The SMS was refused: WhatsApp first, email second, so the tenant is reminded
 * either way (D-17). A bridge that is configured but broken still ends in an
 * email rather than in nothing.
 */
async function smsFallbackReminder(
  ctx: ReminderContext,
  leaseId: string,
  paymentId: string,
): Promise<"fallback_whatsapp" | "fallback_email"> {
  try {
    if ((await sendWhatsAppReminder(ctx, leaseId, paymentId)) === "sent") {
      return "fallback_whatsapp";
    }
  } catch (err) {
    console.error(
      `[LandlordActions] WhatsApp fallback failed for owner ${ctx.ownerId}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  await sendEmailReminder(ctx, leaseId, paymentId);
  return "fallback_email";
}

async function sendSmsReminder(
  ctx: ReminderContext,
  leaseId: string,
  paymentId: string,
): Promise<SmsReminderResult> {
  if (!isSmsConfigured()) return "notconfigured";
  if (!ctx.tenantPhone) return "nophone";
  const lang = ctx.tenantLanguage || "nl";
  const tpl = (DEFAULT_SMS_TEMPLATES[lang] || DEFAULT_SMS_TEMPLATES.en)!.friendly;
  const body = renderTemplate(tpl, {
    tenantName: ctx.tenantName,
    amount: `€${ctx.amount.toFixed(2)}`,
    dueDate: fmtDate(ctx.dueDate),
    propertyName: ctx.propertyName,
    daysPastDue: String(ctx.daysPastDue),
    ownerName: ctx.ownerName,
  });

  // Re-checked here and not only when the button was drawn: the link lives for
  // weeks and the plan or the monthly count can have moved since (T-12-27).
  const allowance = await getSmsAllowance(ctx.ownerId);
  if (!allowance.allowed) {
    console.log(
      `[LandlordActions] SMS not allowed (${allowance.reason}) for owner ${ctx.ownerId}, ${allowance.used}/${allowance.limit} used; falling back`,
    );
    return smsFallbackReminder(ctx, leaseId, paymentId);
  }

  try {
    await queueSms(
      { to: normalizePhoneNumber(ctx.tenantPhone), body },
      undefined,
      magicLinkLog(ctx, leaseId, paymentId),
    );
  } catch (err) {
    if (!(err instanceof SmsNotAllowedError)) {
      // A real send failure: the tenant may still get the SMS on a retry, and
      // the administrator is owed the written reminder either way.
      await copyPhoneReminder(ctx, leaseId, paymentId, "sms");
      throw err;
    }
    console.log(
      `[LandlordActions] SMS not allowed (${err.reason}) for owner ${ctx.ownerId} at queue time, ${err.used}/${err.limit} used; falling back`,
    );
    return smsFallbackReminder(ctx, leaseId, paymentId);
  }
  await copyPhoneReminder(ctx, leaseId, paymentId, "sms");
  return "sent";
}

const SNOOZE_MESSAGES: Record<
  SnoozeLang,
  { until: (date: string) => string; yearly: (date: string) => string; invalid: string; notfound: string }
> = {
  en: {
    until: (date) => `Okay, we'll remind you again on ${date}.`,
    yearly: (date) => `Okay, we'll remind you again at the next yearly indexation, around ${date}.`,
    invalid: "This link is invalid or has expired.",
    notfound: "This lease could not be found.",
  },
  nl: {
    until: (date) => `Oké, we herinneren je er opnieuw aan op ${date}.`,
    yearly: (date) =>
      `Oké, we herinneren je er opnieuw aan bij de volgende jaarlijkse indexering, rond ${date}.`,
    invalid: "Deze link is ongeldig of verlopen.",
    notfound: "Dit huurcontract kon niet worden gevonden.",
  },
  fr: {
    until: (date) => `D'accord, nous vous le rappellerons le ${date}.`,
    yearly: (date) =>
      `D'accord, nous vous le rappellerons à la prochaine indexation annuelle, vers le ${date}.`,
    invalid: "Ce lien est invalide ou a expiré.",
    notfound: "Ce bail est introuvable.",
  },
  de: {
    until: (date) => `In Ordnung, wir erinnern Sie am ${date} erneut.`,
    yearly: (date) =>
      `In Ordnung, wir erinnern Sie bei der nächsten jährlichen Indexierung erneut, etwa am ${date}.`,
    invalid: "Dieser Link ist ungültig oder abgelaufen.",
    notfound: "Dieser Mietvertrag wurde nicht gefunden.",
  },
};

// Snooze button from the indexation digest. Registered before the payment
// route below so the two link families never get mixed up; keep it there.
// The lease comes only from the signed token. Clicking the same link twice
// stamps the same date again, which is harmless.
landlordActionsRouter.get("/indexation/:token", async (c) => {
  let payload: Awaited<ReturnType<typeof verifyIndexationSnoozeToken>>;
  try {
    payload = await verifyIndexationSnoozeToken(c.req.param("token"));
  } catch {
    return renderHtml(c, "en", `<p>${esc(SNOOZE_MESSAGES.en.invalid)}</p>`);
  }
  const lang = payload.lang;
  const copy = SNOOZE_MESSAGES[lang];

  try {
    const db = getDb();
    const rows = await db
      .select({ id: leases.id, startDate: leases.startDate })
      .from(leases)
      .where(eq(leases.id, payload.leaseId))
      .limit(1);
    const lease = rows[0];
    if (!lease) return renderHtml(c, lang, `<p>${esc(copy.notfound)}</p>`);

    const todayYmd = localYmd(new Date());
    const until = snoozeUntil(todayYmd, payload.snooze);
    await db
      .update(leases)
      .set({ indexationSnoozedUntil: until, updatedAt: new Date() })
      .where(eq(leases.id, lease.id));

    const message = until
      ? copy.until(formatLongDate(until, lang))
      : copy.yearly(formatLongDate(nextAnniversaryAfter(lease.startDate, todayYmd), lang));
    return renderHtml(c, lang, `<p>${esc(message)}</p>`);
  } catch (err) {
    console.error("[LandlordActions] snooze failed:", err);
    return renderHtml(c, lang, `<p>${esc(copy.invalid)}</p>`);
  }
});

landlordActionsRouter.get("/:token", async (c) => {
  const token = c.req.param("token");
  const channel = c.req.query("channel");
  let action: string;
  let paymentId: string;
  let markId: string | null;
  let exp: number | null;
  try {
    const decoded = await verifyLandlordActionToken(token);
    action = decoded.action;
    paymentId = decoded.paymentId;
    markId = decoded.markId;
    exp = decoded.exp;
  } catch {
    return renderKey(c, "en", "invalid");
  }

  const db = getDb();
  const rows = await db
    .select({
      leaseId: payments.leaseId,
      ownerId: leases.ownerId,
      ownerLocale: users.locale,
    })
    .from(payments)
    .innerJoin(leases, eq(leases.id, payments.leaseId))
    .innerJoin(users, eq(users.id, leases.ownerId))
    .where(eq(payments.id, paymentId))
    .limit(1);

  if (!rows[0]) return renderKey(c, "en", "notfound");
  const lang = (rows[0].ownerLocale || "en").slice(0, 2);

  try {
    if (action === "paid") {
      // Recorded as a manual mark by the landlord the email went to, so it
      // can be undone, also from this page.
      const lease = await loadLeaseForMark(db, rows[0].leaseId);
      if (!lease) return renderKey(c, lang, "notfound");
      const marked = await markPaymentPaid(drizzleMarkStore(db), {
        lease,
        paymentId,
        paidDate: todayInZone(),
        actor: rows[0].ownerId,
        source: "magic_link",
      });
      let undoMarkId = marked?.markId ?? null;
      if (!undoMarkId) {
        // Clicked again: offer to undo the mark this row already has.
        const views = await loadMarkViews(db, { paymentIds: [paymentId] });
        undoMarkId = views.find((v) => v.undoable)?.id ?? null;
      }
      const table = MESSAGES[lang] || MESSAGES.en!;
      let html = `<p>${esc(table.paid)}</p>`;
      if (undoMarkId) {
        const base = (process.env.WEB_URL || "https://www.rentular.com").replace(/\/$/, "");
        const until = exp ?? Math.floor(Date.now() / 1000) + 21 * 86_400;
        const undoToken = await signLandlordUndoToken(paymentId, undoMarkId, until);
        html += `<p class="muted" style="margin-top:1rem">${esc(undoText(lang, "prompt"))}</p><p>${actionButton(`${base}/api/v1/landlord-action/${undoToken}`, undoText(lang, "button"))}</p>`;
      }
      return renderHtml(c, lang, html);
    } else if (action === "unpaid") {
      // Two steps, so a link checker opening the page never undoes anything.
      if (c.req.query("confirm") !== "1") {
        const base = (process.env.WEB_URL || "https://www.rentular.com").replace(/\/$/, "");
        return renderHtml(
          c,
          lang,
          `<p>${esc(undoText(lang, "confirmTitle"))}</p><p>${actionButton(`${base}/api/v1/landlord-action/${token}?confirm=1`, undoText(lang, "confirmButton"))}</p>`,
        );
      }
      const lease = await loadLeaseForMark(db, rows[0].leaseId);
      const store = drizzleMarkStore(db);
      const mark = markId ? await store.getMark(markId) : null;
      if (!lease || !mark || mark.paymentId !== paymentId) return renderKey(c, lang, "notfound");
      const result = await undoMonthPaid(store, { lease, markId: mark.id, actor: rows[0].ownerId });
      const key: UndoKey = result.ok
        ? result.already
          ? "already"
          : "undone"
        : result.code === "bank_matched"
          ? "bankMatched"
          : "changed";
      return renderHtml(c, lang, `<p>${esc(undoText(lang, key))}</p>`);
    } else if (action === "off") {
      await db
        .update(leases)
        .set({ landlordLateNotify: false, updatedAt: new Date() })
        .where(eq(leases.id, rows[0].leaseId));
    } else if (action === "hold") {
      // Idempotent: a second click just re-stamps the hold.
      await db
        .update(payments)
        .set({ finalReminderHeldAt: new Date(), updatedAt: new Date() })
        .where(eq(payments.id, paymentId));
    } else if (action === "remind") {
      const ctx = await loadReminderContext(db, paymentId, rows[0].leaseId, rows[0].ownerId);
      if (!ctx) return renderKey(c, lang, "notfound");
      if (ctx.owed != null && !(ctx.owed > 0)) return renderKey(c, lang, "nothingOwed");

      // Recorded like any other reminder, so the automatic ladder counts it
      // and the tenant does not get a second friendly reminder for the month.
      const recordReminder = async (used: "email" | "sms" | "whatsapp") => {
        try {
          await db.insert(paymentReminders).values({
            id: crypto.randomUUID(),
            paymentId,
            type: "friendly",
            channel: used,
            sentAt: new Date(),
            notes: "sent from the landlord email link",
          });
        } catch (err) {
          console.error("[LandlordActions] could not record the reminder:", err);
        }
      };

      if (channel === "sms") {
        const result = await sendSmsReminder(ctx, rows[0].leaseId, paymentId);
        // Recorded as the channel it really went out on, never as an SMS that
        // was refused (T-12-26).
        if (result === "sent") await recordReminder("sms");
        else if (result === "fallback_whatsapp") await recordReminder("whatsapp");
        else if (result === "fallback_email") await recordReminder("email");
        return renderHtml(c, lang, smsResultHtml(lang, result, ctx.tenantPhone || undefined));
      }

      if (channel === "whatsapp") {
        const result = await sendWhatsAppReminder(ctx, rows[0].leaseId, paymentId);
        if (result === "sent") await recordReminder("whatsapp");
        return renderHtml(c, lang, waResultHtml(lang, result, ctx.tenantPhone || undefined));
      }

      const testPhase = await sendEmailReminder(ctx, rows[0].leaseId, paymentId);
      await recordReminder("email");
      return renderHtml(c, lang, remindDetailHtml(lang, ctx, token, testPhase));
    }
    // "wait" is a no-op acknowledgment.
  } catch (err) {
    console.error("[LandlordActions] action failed:", err);
  }

  return renderKey(c, lang, action as MsgKey);
});
