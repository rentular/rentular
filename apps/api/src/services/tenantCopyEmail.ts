/**
 * The copy that goes to a tenant's second address (tenants.cc_email).
 *
 * A tenant under bewindvoering has a court-appointed administrator who must
 * receive the correspondence, and service of a formal demand depends on it.
 * Those tenants are often reached on WhatsApp, so a copy that only rode along
 * with the email leg would deliver nothing. This module queues the copy for a
 * message the tenant received, or was meant to receive, on a phone channel.
 */
import { and, desc, eq } from "drizzle-orm";
import { communications, getDb } from "@rentular/db";
import { queueEmail, type CommunicationMeta } from "../jobs/emailQueueWorker";

/** The language a tenant without a recorded one is written to in. */
const FALLBACK_LANGUAGE = "nl";

const COPY_SUBJECTS: Record<string, (tenantName: string) => string> = {
  nl: (n) => `Kopie van een bericht aan ${n}`,
  en: (n) => `Copy of a message to ${n}`,
  fr: (n) => `Copie d'un message \u00e0 ${n}`,
  de: (n) => `Kopie einer Nachricht an ${n}`,
};

/**
 * Subject for a copy of a short message. The SMS and WhatsApp texts have no
 * email template of their own, so the copy carries this fixed line instead.
 */
export function copySubject(lang: string | null | undefined, tenantName: string): string {
  const build = COPY_SUBJECTS[lang || ""] ?? COPY_SUBJECTS[FALLBACK_LANGUAGE];
  return build(tenantName);
}

/**
 * On this MariaDB a JSON column is LONGTEXT and Drizzle 0.36 hands it back as
 * a JSON string, so metadata has to be parsed before it can be read. A parse
 * failure, null, or anything that is not a plain object counts as empty.
 */
function asMeta(v: unknown): Record<string, unknown> {
  if (!v) return {};
  if (typeof v === "string") {
    try {
      const parsed: unknown = JSON.parse(v);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

// While the test phase flag is on, tenant reminders do not reach the tenant,
// and test mail must not reach the administrator either.
function isReminderTestPhase(): boolean {
  const v = (process.env.PAYMENT_EMAIL_TEST_PHASE || "").toLowerCase();
  return v === "true" || v === "1" || v === "yes";
}

/** The calendar day of a timestamp, as YYYY-MM-DD. */
function dayOf(value: unknown): string | null {
  const date = value instanceof Date ? value : value ? new Date(String(value)) : null;
  if (!date || Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

/**
 * Queue one email to the copy addresses. Never throws: a copy that cannot be
 * queued is logged and reported as false, so it can never take down the send
 * it is a copy of. Returns whether an email was queued.
 */
export async function queueTenantCopy(input: {
  copy: { to: string; cc?: string } | null | undefined;
  subject: string;
  body: string;
  copyOf: "sms" | "whatsapp";
  meta: CommunicationMeta;
}): Promise<boolean> {
  const to = (input.copy?.to || "").trim();
  if (!to) return false;
  if (isReminderTestPhase()) return false;
  try {
    await queueEmail(
      { to, cc: input.copy?.cc || undefined, subject: input.subject, body: input.body },
      undefined,
      {
        ...input.meta,
        metadata: { ...(input.meta.metadata ?? {}), copyOf: input.copyOf },
      },
    );
    return true;
  } catch (err) {
    console.error(
      `[TenantCopy] Failed to queue the copy to ${to} for lease ${input.meta.leaseId ?? "unknown"}:`,
      err,
    );
    return false;
  }
}

/**
 * Whether a copy of this payment's message already went out on this lease.
 *
 * Without this check a WhatsApp bridge that is down for a week would send the
 * administrator a fresh copy every evening the reminder is retried. The match
 * on metadata happens here rather than in SQL because the column is a JSON
 * string in production.
 *
 * `since` (YYYY-MM-DD) narrows the check to rows queued on or after that day.
 * A reminder mute restarts the ladder, so the same level can legitimately go
 * out again for the same payment id, and a copy from before the mute must not
 * suppress the copy of the new one, which may be a formal demand.
 */
export async function copyAlreadyQueued(input: {
  leaseId: string;
  type: CommunicationMeta["type"];
  paymentId: string;
  since?: string | null;
}): Promise<boolean> {
  try {
    const db = getDb();
    const rows = await db
      .select({ metadata: communications.metadata, createdAt: communications.createdAt })
      .from(communications)
      .where(
        and(
          eq(communications.leaseId, input.leaseId),
          eq(communications.type, input.type),
          eq(communications.channel, "email"),
        ),
      )
      .orderBy(desc(communications.createdAt))
      .limit(200);

    const since = input.since && /^\d{4}-\d{2}-\d{2}$/.test(input.since) ? input.since : null;
    for (const row of rows) {
      const meta = asMeta(row.metadata);
      if (meta.paymentId !== input.paymentId) continue;
      if (!meta.copyOf) continue;
      if (since) {
        const day = dayOf(row.createdAt);
        if (!day || day < since) continue;
      }
      return true;
    }
    return false;
  } catch (err) {
    // A doubtful check must not block the administrator's copy: err towards
    // sending, since a duplicate is far less costly than a missed demand.
    console.error(
      `[TenantCopy] Could not check earlier copies for lease ${input.leaseId}:`,
      err,
    );
    return false;
  }
}
