import { eq } from "drizzle-orm";
import { getDb, leaseTenants, tenants } from "@rentular/db";

export interface LeaseRecipientTenant {
  tenantId: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  language: "nl" | "fr" | "de" | "en" | null;
  preferredChannel: "email" | "sms" | "whatsapp" | null;
  isPrimary: boolean;
  /**
   * Second address that receives every written communication to this tenant,
   * for example a court-appointed administrator. Optional so fixtures that
   * predate the column stay valid.
   */
  ccEmail?: string | null;
}

export interface LeaseEmailRecipients {
  /** The tenant the email is addressed to: greeting name, language, phone. */
  primary: LeaseRecipientTenant | null;
  /**
   * The "to" address, in three steps: the primary's email, else the first
   * other tenant's email, else the first copy address when no linked tenant
   * has an email of their own.
   */
  to: string | null;
  /**
   * Every other linked tenant's address followed by the copy addresses,
   * deduped, without the "to" address.
   */
  ccEmails: string[];
  /** ccEmails comma-joined for EmailOptions.cc, undefined when empty. */
  cc: string | undefined;
  /**
   * The valid copy addresses of all linked tenants, without any address a
   * linked tenant already holds as their own.
   */
  copyEmails: string[];
  /**
   * The copy addresses as a standalone recipient set, for a message the
   * tenant receives on a phone channel: the administrator is written to and
   * the tenant and co-tenants are not. Null when there is no copy address.
   */
  copyOnly: { to: string; cc: string | undefined } | null;
  /** True when "to" is a copy address because no tenant has an email. */
  toIsCopy: boolean;
}

/**
 * One plain address and nothing that could smuggle extra recipients into a
 * header. A copy address can be written straight into the database, which
 * bypasses the route validation, and a cc value is later split on commas.
 */
function isSinglePlainAddress(value: string): boolean {
  if (!value) return false;
  if (/[,;<>"'\s]/.test(value)) return false;
  const parts = value.split("@");
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  if (!local || !domain) return false;
  const dot = domain.indexOf(".");
  return dot > 0 && dot < domain.length - 1;
}

/**
 * Decide who receives a tenant email for a lease. The primary tenant (the
 * isPrimary row, else the first row) is the addressee and the source of the
 * name and language. Every other linked tenant with an email is copied, so
 * co-tenants see the same reminders and notices, and so is every tenant's
 * copy address (tenants.cc_email). Addresses are trimmed and deduped
 * case-insensitively, in lease_tenants order.
 *
 * When no linked tenant has an email of their own, the first copy address is
 * promoted to the sole recipient and toIsCopy is true: a notice that reaches
 * nobody is worse than one that reaches only the legal representative, who
 * for a tenant under bewindvoering is the correct recipient anyway.
 */
export function pickLeaseRecipients(rows: LeaseRecipientTenant[]): LeaseEmailRecipients {
  const primary = rows.find((r) => r.isPrimary) ?? rows[0] ?? null;
  const clean = (e: string | null | undefined) => (e || "").trim();

  // Addresses the tenants hold themselves, so a copy address that repeats one
  // of them is not listed twice.
  const ownEmails = new Set<string>();
  for (const r of rows) {
    const email = clean(r.email);
    if (email) ownEmails.add(email.toLowerCase());
  }

  const copyEmails: string[] = [];
  const copySeen = new Set<string>();
  for (const r of rows) {
    const copy = clean(r.ccEmail);
    if (!copy || !isSinglePlainAddress(copy)) continue;
    const key = copy.toLowerCase();
    if (ownEmails.has(key) || copySeen.has(key)) continue;
    copySeen.add(key);
    copyEmails.push(copy);
  }

  let to: string | null = primary ? clean(primary.email) || null : null;
  if (!to) {
    const other = rows.find((r) => r !== primary && clean(r.email));
    to = other ? clean(other.email) : null;
  }
  let toIsCopy = false;
  if (!to && copyEmails.length > 0) {
    to = copyEmails[0];
    toIsCopy = true;
  }

  const seen = new Set<string>();
  if (to) seen.add(to.toLowerCase());
  const ccEmails: string[] = [];
  for (const email of [...rows.map((r) => clean(r.email)), ...copyEmails]) {
    if (!email) continue;
    const key = email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    ccEmails.push(email);
  }

  return {
    primary,
    to,
    ccEmails,
    cc: ccEmails.length ? ccEmails.join(", ") : undefined,
    copyEmails,
    copyOnly: copyEmails.length
      ? { to: copyEmails[0], cc: copyEmails.slice(1).join(", ") || undefined }
      : null,
    toIsCopy,
  };
}

/** Load the linked tenants of a lease and pick the email recipients. */
export async function getLeaseEmailRecipients(leaseId: string): Promise<LeaseEmailRecipients> {
  const db = getDb();
  const rows = await db
    .select({
      tenantId: tenants.id,
      firstName: tenants.firstName,
      lastName: tenants.lastName,
      email: tenants.email,
      ccEmail: tenants.ccEmail,
      phone: tenants.phone,
      language: tenants.language,
      preferredChannel: tenants.preferredChannel,
      isPrimary: leaseTenants.isPrimary,
    })
    .from(leaseTenants)
    .innerJoin(tenants, eq(tenants.id, leaseTenants.tenantId))
    .where(eq(leaseTenants.leaseId, leaseId));
  return pickLeaseRecipients(rows);
}

/**
 * Merge comma-separated address lists into one cc value. Keeps the first
 * spelling of each address and drops duplicates case-insensitively. Returns
 * undefined when nothing is left.
 */
export function mergeCc(...parts: Array<string | null | undefined>): string | undefined {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    if (!part) continue;
    for (const raw of part.split(",")) {
      const email = raw.trim();
      if (!email) continue;
      const key = email.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(email);
    }
  }
  return out.length ? out.join(", ") : undefined;
}
