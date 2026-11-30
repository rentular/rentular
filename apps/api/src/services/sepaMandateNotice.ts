/**
 * The landlord notice that a SEPA mandate needs attention (D-04), and the
 * notice that a submitted debit was never confirmed.
 *
 * Both exist because the daily collection job refuses to debit in these
 * situations, and a refusal nobody is told about is rent that is never chased.
 * The payment row itself is never touched beyond the dedupe stamp: whoever
 * called decides the row's status, and for the mandate reasons it stays
 * pending or failed so the ordinary reminder ladder keeps running (D-04).
 *
 * The third caller is the webhook's unreadable-cancellation branch (D-41),
 * whose row is left cancelled and is NOT chased. That is the one case where
 * this e-mail is the only thing standing between the landlord and rent that
 * quietly stops existing, so its copy says exactly that.
 *
 * The one mechanism in this file is the order of two writes. The stamp on the
 * payment row is written BEFORE the e-mail is queued, so a queue failure costs
 * one notice rather than re-sending the same notice every morning for the rest
 * of the period. Copied from sendReauthWarning (bankReauthWarnings.ts:66-73),
 * deliberately NOT from paymentCheckWorker.ts:960-976, which stamps after.
 */

import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { getDb, leaseTenants, payments, properties, tenants, users } from "@rentular/db";
import { queueEmail } from "../jobs/emailQueueWorker";
import { getLandlordNotificationRecipients } from "../lib/notificationRecipients";
import { formatShortDate } from "../lib/belgianFormat";
import { formatReminderAmount } from "./reminderText";

type Db = ReturnType<typeof getDb>;

const LOG = "[SepaMandateNotice]";

/**
 * Why the landlord is being written to.
 *
 * "missing" and "dead" read the same to a landlord (there is no mandate that
 * can be debited, and a new one is needed), so they share the copy; the reason
 * is still carried into the communication metadata so the two can be told
 * apart afterwards. "unconfirmed" is a different situation entirely: a debit
 * was submitted, GoCardless never confirmed it, and Rentular has stopped
 * resubmitting, so only the landlord can find out whether money moved.
 *
 * "cancel_unclear" is the only reason whose row is not chased afterwards
 * (D-41). GoCardless cancelled the debit without a cause Rentular can read,
 * the row is therefore left cancelled rather than resumed, and nothing
 * collects it or reminds anyone about it. Its copy has to say so, which is why
 * it cannot share the mandate paragraphs: those end on the promise that the
 * rent stays open and the usual reminders apply.
 */
export type MandateNoticeReason = "missing" | "dead" | "unconfirmed" | "cancel_unclear";

export type MandateNoticeVars = {
  name: string | null;
  tenant: string;
  property: string;
  amount: string;
  date: string;
  url: string;
  reason?: MandateNoticeReason;
};

function webBase(): string {
  return (process.env.WEB_URL || "https://www.rentular.com").replace(/\/$/, "");
}

// ---------------------------------------------------------------------------
// Copy
// ---------------------------------------------------------------------------

type ReasonCopy = {
  subject: (property: string) => string;
  /** Paragraphs between the greeting and the signature, blank line separated. */
  paragraphs: (v: MandateNoticeVars) => string[];
};

type NoticeCopy = {
  greeting: (name: string | null) => string;
  mandate: ReasonCopy;
  unconfirmed: ReasonCopy;
  cancelUnclear: ReasonCopy;
};

const COPY: Record<"en" | "nl" | "fr" | "de", NoticeCopy> = {
  en: {
    greeting: (n) => (n ? `Hello ${n},` : "Hello,"),
    mandate: {
      subject: (p) => `SEPA mandate needs attention: ${p}`,
      paragraphs: (v) => [
        `The rent of ${v.amount} due on ${v.date} for ${v.tenant} at ${v.property} was not collected by direct debit, because the contract has no active SEPA mandate.`,
        "Set up a new mandate for this contract here:",
        v.url,
        "Until then this rent stays open and the usual payment reminders apply.",
      ],
    },
    unconfirmed: {
      subject: (p) => `Direct debit not confirmed, please check: ${p}`,
      paragraphs: (v) => [
        `Rentular submitted a direct debit of ${v.amount} due on ${v.date} for ${v.tenant} at ${v.property}, but GoCardless never confirmed it. Rentular has stopped trying, so that the tenant cannot be debited twice.`,
        "Look up this payment in your GoCardless account. If it exists, mark the payment as paid in Rentular once the money arrives. If it does not exist, cancel the payment in Rentular and record the rent again:",
        v.url,
      ],
    },
    cancelUnclear: {
      subject: (p) => `Direct debit cancelled, please check: ${p}`,
      paragraphs: (v) => [
        `The direct debit of ${v.amount} due on ${v.date} for ${v.tenant} at ${v.property} was cancelled at GoCardless, and Rentular could not tell why.`,
        "The payment is now marked as cancelled. It will not be collected and no reminders are sent for it.",
        "If this rent is still owed, record it again in the payments list:",
        v.url,
      ],
    },
  },
  nl: {
    greeting: (n) => (n ? `Dag ${n},` : "Dag,"),
    mandate: {
      subject: (p) => `SEPA-mandaat vraagt aandacht: ${p}`,
      paragraphs: (v) => [
        `De huur van ${v.amount} met vervaldag ${v.date} voor ${v.tenant} in ${v.property} is niet geïnd via domiciliëring, omdat het contract geen actief SEPA-mandaat heeft.`,
        "Maak hier een nieuw mandaat aan voor dit contract:",
        v.url,
        "Tot dan blijft deze huur openstaan en gelden de gewone betalingsherinneringen.",
      ],
    },
    unconfirmed: {
      subject: (p) => `Domiciliëring niet bevestigd, graag nakijken: ${p}`,
      paragraphs: (v) => [
        `Rentular heeft een domiciliëring van ${v.amount} met vervaldag ${v.date} voor ${v.tenant} in ${v.property} ingediend, maar GoCardless heeft ze nooit bevestigd. Rentular probeert het niet opnieuw, zodat de huurder niet twee keer gedebiteerd kan worden.`,
        "Zoek deze betaling op in je GoCardless-account. Bestaat ze, markeer de betaling dan als betaald in Rentular zodra het geld binnen is. Bestaat ze niet, annuleer de betaling dan in Rentular en registreer de huur opnieuw:",
        v.url,
      ],
    },
    cancelUnclear: {
      subject: (p) => `Domiciliëring geannuleerd, graag nakijken: ${p}`,
      paragraphs: (v) => [
        `De domiciliëring van ${v.amount} met vervaldag ${v.date} voor ${v.tenant} in ${v.property} is bij GoCardless geannuleerd, en Rentular kon niet vaststellen waarom.`,
        "De betaling staat nu als geannuleerd. Ze wordt niet geïnd en er worden geen herinneringen voor verstuurd.",
        "Is deze huur nog verschuldigd, registreer ze dan opnieuw in de betalingslijst:",
        v.url,
      ],
    },
  },
  fr: {
    greeting: (n) => (n ? `Bonjour ${n},` : "Bonjour,"),
    mandate: {
      subject: (p) => `Mandat SEPA à vérifier : ${p}`,
      paragraphs: (v) => [
        `Le loyer de ${v.amount} à échéance du ${v.date} pour ${v.tenant} à ${v.property} n'a pas été encaissé par domiciliation, car le contrat n'a pas de mandat SEPA actif.`,
        "Créez un nouveau mandat pour ce contrat ici :",
        v.url,
        "En attendant, ce loyer reste ouvert et les rappels de paiement habituels s'appliquent.",
      ],
    },
    unconfirmed: {
      subject: (p) => `Domiciliation non confirmée, à vérifier : ${p}`,
      paragraphs: (v) => [
        `Rentular a envoyé une domiciliation de ${v.amount} à échéance du ${v.date} pour ${v.tenant} à ${v.property}, mais GoCardless ne l'a jamais confirmée. Rentular n'essaie plus, afin que le locataire ne puisse pas être débité deux fois.`,
        "Recherchez ce paiement dans votre compte GoCardless. S'il existe, marquez le paiement comme payé dans Rentular dès réception. S'il n'existe pas, annulez le paiement dans Rentular et enregistrez à nouveau le loyer :",
        v.url,
      ],
    },
    cancelUnclear: {
      subject: (p) => `Domiciliation annulée, à vérifier : ${p}`,
      paragraphs: (v) => [
        `La domiciliation de ${v.amount} à échéance du ${v.date} pour ${v.tenant} à ${v.property} a été annulée chez GoCardless, et Rentular n'a pas pu en déterminer la raison.`,
        "Le paiement est maintenant marqué comme annulé. Il ne sera pas encaissé et aucun rappel n'est envoyé.",
        "Si ce loyer est toujours dû, enregistrez-le à nouveau dans la liste des paiements :",
        v.url,
      ],
    },
  },
  de: {
    greeting: (n) => (n ? `Guten Tag ${n},` : "Guten Tag,"),
    mandate: {
      subject: (p) => `SEPA-Mandat prüfen: ${p}`,
      paragraphs: (v) => [
        `Die Miete von ${v.amount} mit Fälligkeit am ${v.date} für ${v.tenant} in ${v.property} wurde nicht per Lastschrift eingezogen, weil der Vertrag kein aktives SEPA-Mandat hat.`,
        "Richten Sie hier ein neues Mandat für diesen Vertrag ein:",
        v.url,
        "Bis dahin bleibt diese Miete offen und es gelten die üblichen Zahlungserinnerungen.",
      ],
    },
    unconfirmed: {
      subject: (p) => `Lastschrift nicht bestätigt, bitte prüfen: ${p}`,
      paragraphs: (v) => [
        `Rentular hat eine Lastschrift über ${v.amount} mit Fälligkeit am ${v.date} für ${v.tenant} in ${v.property} eingereicht, aber GoCardless hat sie nie bestätigt. Rentular versucht es nicht erneut, damit der Mieter nicht doppelt belastet werden kann.`,
        "Suchen Sie diese Zahlung in Ihrem GoCardless-Konto. Wenn sie existiert, markieren Sie die Zahlung in Rentular als bezahlt, sobald das Geld eingegangen ist. Wenn nicht, stornieren Sie die Zahlung in Rentular und erfassen Sie die Miete erneut:",
        v.url,
      ],
    },
    cancelUnclear: {
      subject: (p) => `Lastschrift storniert, bitte prüfen: ${p}`,
      paragraphs: (v) => [
        `Die Lastschrift über ${v.amount} mit Fälligkeit am ${v.date} für ${v.tenant} in ${v.property} wurde bei GoCardless storniert, und Rentular konnte den Grund nicht feststellen.`,
        "Die Zahlung ist jetzt als storniert markiert. Sie wird nicht eingezogen und es werden keine Erinnerungen dafür versendet.",
        "Falls diese Miete noch geschuldet ist, erfassen Sie sie erneut in der Zahlungsliste:",
        v.url,
      ],
    },
  },
};

/**
 * Subject and plain-text body in the landlord's own language. An unknown or
 * missing locale falls back to English, the same rule buildReauthEmail uses.
 */
export function buildMandateNoticeEmail(
  locale: string | null | undefined,
  v: MandateNoticeVars,
): { subject: string; body: string } {
  const lang = (locale || "en").slice(0, 2) as keyof typeof COPY;
  const c = COPY[lang] || COPY.en;
  const reason = v.reason ?? "missing";
  const r =
    reason === "unconfirmed" ? c.unconfirmed
    : reason === "cancel_unclear" ? c.cancelUnclear
    : c.mandate;
  const body = `${c.greeting(v.name)}\n\n${r.paragraphs(v).join("\n\n")}\n\nRentular\n`;
  return { subject: r.subject(v.property), body };
}

/**
 * Where the landlord is sent to put it right. "cancel_unclear" goes to the
 * payments list rather than the mandates page: the mandate may be perfectly
 * fine, and what the landlord has to decide is whether this one row is still
 * owed and should be recorded again.
 */
function noticeUrl(reason: MandateNoticeReason): string {
  return reason === "unconfirmed" || reason === "cancel_unclear"
    ? `${webBase()}/payments`
    : `${webBase()}/mandates`;
}

/** Which communication kind this notice is logged under. */
function noticeKind(reason: MandateNoticeReason): string {
  switch (reason) {
    case "unconfirmed":
      return "sepa_debit_unconfirmed";
    case "cancel_unclear":
      return "sepa_debit_cancelled_unclear";
    default:
      return "sepa_mandate_missing";
  }
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

export type MandateNoticeInput = {
  paymentId: string;
  leaseId: string;
  propertyId: string;
  ownerId: string;
  amount: string | number;
  dueDate: string;
  reason: MandateNoticeReason;
};

/**
 * Tell the landlord once, and remember on the payment row that they were told.
 *
 * `guard` decides what "once" means:
 *
 * - "once" (default): only when landlord_mandate_notified_at IS NULL. The
 *   stamp lives on the period's own row, which is exactly D-04's "one notice
 *   per lease per period" without needing a second table.
 * - "since_last_change": also when the stamp is older than the row's
 *   updated_at. A notice sent earlier in this row's life for another reason
 *   then cannot suppress this one, while the same notice is still not repeated
 *   every morning, because the stamp is written without moving updated_at.
 *
 * Returns true only when an e-mail was actually queued.
 */
export async function sendMandateNotice(
  db: Db,
  input: MandateNoticeInput,
  opts?: { guard?: "once" | "since_last_change" },
): Promise<boolean> {
  const guard = opts?.guard ?? "once";
  const { paymentId, leaseId, propertyId, ownerId, reason } = input;

  // Stamp first: a failure to queue is logged, and the job does not retry the
  // same notice in a loop every morning. The conditional WHERE is also the
  // dedupe, so two runs cannot both get past it.
  //
  // updated_at is pinned to its own value rather than left out, so stamping is
  // never mistaken for a change to the payment. The since_last_change guard
  // compares against exactly that column, and the "once" stamp must not move
  // it either, or a later since_last_change notice would be suppressed by it.
  const conditions = [
    eq(payments.id, paymentId),
    guard === "since_last_change"
      ? or(
          isNull(payments.landlordMandateNotifiedAt),
          lt(payments.landlordMandateNotifiedAt, payments.updatedAt),
        )
      : isNull(payments.landlordMandateNotifiedAt),
  ];

  const result = (await db
    .update(payments)
    .set({ landlordMandateNotifiedAt: new Date(), updatedAt: sql`${payments.updatedAt}` })
    .where(and(...conditions))) as unknown as Array<{ affectedRows?: number }>;

  // An unreadable affectedRows means the stamp FAILED, as in claimPayment. A
  // "undefined means true" fallback here would send the notice without a
  // dedupe mark, which is the daily loop this file exists to prevent.
  if (!((result?.[0]?.affectedRows ?? 0) > 0)) return false;

  const owner = (
    await db
      .select({ email: users.email, name: users.name, locale: users.locale })
      .from(users)
      .where(eq(users.id, ownerId))
      .limit(1)
  )[0];

  const property = (
    await db
      .select({ name: properties.name })
      .from(properties)
      .where(eq(properties.id, propertyId))
      .limit(1)
  )[0];

  const tenantRow = (
    await db
      .select({ firstName: tenants.firstName, lastName: tenants.lastName })
      .from(leaseTenants)
      .innerJoin(tenants, eq(leaseTenants.tenantId, tenants.id))
      .where(eq(leaseTenants.leaseId, leaseId))
      .limit(1)
  )[0];

  const recipients = await getLandlordNotificationRecipients(propertyId, owner?.email);
  if (!recipients.to) {
    // Nobody to tell. The stamp stays set on purpose: a lease with no reachable
    // landlord would otherwise be retried every morning for nothing.
    console.log(`${LOG} payment ${paymentId}: no recipient, nothing queued`);
    return false;
  }

  const locale = owner?.locale || "en";
  const { subject, body } = buildMandateNoticeEmail(locale, {
    name: owner?.name ?? null,
    tenant: tenantRow
      ? `${tenantRow.firstName} ${tenantRow.lastName}`.trim() || "Tenant"
      : "Tenant",
    property: property?.name || "Unknown property",
    amount: formatReminderAmount(Number(input.amount), locale),
    date: formatShortDate(input.dueDate),
    url: noticeUrl(reason),
    reason,
  });

  try {
    // Strings only, and no file on the message. A binary payload does not
    // survive the queue's JSON round trip through Redis, and the mail worker
    // throws on what comes back out (see the warning in lib/email.ts).
    await queueEmail({ to: recipients.to, ...(recipients.cc ? { cc: recipients.cc } : {}), subject, body }, undefined, {
      ownerId,
      type: "landlord_notification",
      recipientName: owner?.name || recipients.to,
      metadata: {
        kind: noticeKind(reason),
        trigger: "schedule",
        leaseId,
        paymentId,
        reason,
      },
    });
  } catch (err) {
    // The stamp is not cleared: one lost notice is better than the same notice
    // every morning. The payment id is the trail.
    console.error(
      `${LOG} payment ${paymentId}: queueing the ${reason} notice failed:`,
      err instanceof Error ? err.message : "unknown error",
    );
    return false;
  }

  console.log(`${LOG} payment ${paymentId}: ${reason} notice queued for lease ${leaseId}`);
  return true;
}
