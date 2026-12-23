// Plan checks for the hosted product: is billing on at all, which plan is an
// account on, and may it add a property or send an SMS right now.
//
// Rentular only mirrors Stripe state and answers "allowed or not". Amounts,
// VAT, proration and invoices stay in Stripe, so nothing here talks to the
// Stripe API; it reads the environment and two database columns.
//
// Everything is gated on isBillingEnabled(). A self-hosted install leaves the
// Stripe environment empty and is unlimited, which is the whole point of the
// switch: no key means no limit anywhere.

import { and, eq, gte, inArray, or, sql } from "drizzle-orm";
import {
  bankConnections,
  billingAccounts,
  communications,
  getDb,
  properties,
  users,
} from "@rentular/db";
import { FREE_PROPERTY_LIMIT, SMS_FAIR_USE_LIMIT } from "@rentular/shared";
import { resolveTimezone } from "./timezone";

export type Plan = "free" | "onbeperkt";

export interface BillingState {
  /** Billing and every limit are configured (see isBillingEnabled). */
  enabled: boolean;
  /** Exempt from every limit and charge, from users.billing_exempt. */
  exempt: boolean;
  plan: Plan;
  /** Stripe subscription status verbatim, null when there is no subscription. */
  status: string | null;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  onbeperktItemId: string | null;
  bankTrackingItemId: string | null;
  bankTrackingQuantity: number;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  /** The subscription is one Stripe still considers running. */
  hasLiveSubscription: boolean;
}

// Statuses that count as a running subscription. past_due is in the set on
// purpose: Stripe is still retrying the payment, and cutting the landlord off
// mid-dunning would punish a declined card before Stripe has given up.
export const LIVE_SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set([
  "active",
  "trialing",
  "past_due",
]);

/**
 * Whether billing and plan limits apply at all. The secret key alone is not
 * enough: production already has a key, and switching limits on before the
 * prices exist would block free users with a checkout that cannot work.
 */
export function isBillingEnabled(): boolean {
  return (
    !!process.env.STRIPE_SECRET_KEY &&
    !!process.env.STRIPE_PRICE_ONBEPERKT &&
    !!process.env.STRIPE_PRICE_BANK_TRACKING
  );
}

/** One line at boot saying which side of the switch this install is on. */
export function logBillingBootState(): void {
  const hasKey = !!process.env.STRIPE_SECRET_KEY;
  const hasPrices =
    !!process.env.STRIPE_PRICE_ONBEPERKT && !!process.env.STRIPE_PRICE_BANK_TRACKING;

  if (hasKey && !hasPrices) {
    console.warn(
      "[Billing] STRIPE_SECRET_KEY is set but STRIPE_PRICE_ONBEPERKT or STRIPE_PRICE_BANK_TRACKING is missing; billing and limits stay off"
    );
    return;
  }

  console.log(
    hasKey && hasPrices
      ? "[Billing] enabled"
      : "[Billing] disabled (self-hosted mode, no limits)"
  );
}

/**
 * The account's plan state: one primary key lookup on billing_accounts joined
 * with the user's exemption flag. Not cached on purpose, so the plan is right
 * the moment the checkout webhook lands.
 */
export async function getBillingState(userId: string): Promise<BillingState> {
  const db = getDb();

  const rows = await db
    .select({
      billingExempt: users.billingExempt,
      stripeCustomerId: billingAccounts.stripeCustomerId,
      stripeSubscriptionId: billingAccounts.stripeSubscriptionId,
      subscriptionStatus: billingAccounts.subscriptionStatus,
      onbeperktItemId: billingAccounts.onbeperktItemId,
      bankTrackingItemId: billingAccounts.bankTrackingItemId,
      bankTrackingQuantity: billingAccounts.bankTrackingQuantity,
      currentPeriodEnd: billingAccounts.currentPeriodEnd,
      cancelAtPeriodEnd: billingAccounts.cancelAtPeriodEnd,
    })
    .from(users)
    .leftJoin(billingAccounts, eq(billingAccounts.userId, users.id))
    .where(eq(users.id, userId))
    .limit(1);

  const row = rows[0];
  const status = row?.subscriptionStatus ?? null;
  const onbeperktItemId = row?.onbeperktItemId ?? null;
  const hasLiveSubscription = !!status && LIVE_SUBSCRIPTION_STATUSES.has(status);

  return {
    enabled: isBillingEnabled(),
    exempt: !!row?.billingExempt,
    plan: hasLiveSubscription && onbeperktItemId ? "onbeperkt" : "free",
    status,
    stripeCustomerId: row?.stripeCustomerId ?? null,
    stripeSubscriptionId: row?.stripeSubscriptionId ?? null,
    onbeperktItemId,
    bankTrackingItemId: row?.bankTrackingItemId ?? null,
    bankTrackingQuantity: Number(row?.bankTrackingQuantity ?? 0),
    currentPeriodEnd: row?.currentPeriodEnd ?? null,
    cancelAtPeriodEnd: !!row?.cancelAtPeriodEnd,
    hasLiveSubscription,
  };
}

/** No limit applies: billing is off, the account is exempt, or it pays for Onbeperkt. */
export function isUnlimited(state: BillingState): boolean {
  return !state.enabled || state.exempt || state.plan === "onbeperkt";
}

/** Active properties the landlord owns. Archived rows do not take up a slot. */
export async function countActiveOwnedProperties(userId: string): Promise<number> {
  const db = getDb();

  const rows = await db
    .select({ n: sql<number>`count(*)` })
    .from(properties)
    .where(and(eq(properties.ownerId, userId), eq(properties.isArchived, false)));

  return Number(rows[0]?.n ?? 0);
}

/**
 * Whether the landlord may create `adding` more properties. Going over the
 * limit never deletes or hides anything: the check is only on create.
 */
export async function canAddProperty(
  userId: string,
  adding = 1
): Promise<{ allowed: boolean; count: number; limit: number | null }> {
  const state = await getBillingState(userId);
  if (isUnlimited(state)) return { allowed: true, count: 0, limit: null };

  const count = await countActiveOwnedProperties(userId);
  return {
    allowed: count + adding <= FREE_PROPERTY_LIMIT,
    count,
    limit: FREE_PROPERTY_LIMIT,
  };
}

// Minutes a timezone is ahead of UTC at a given instant. Derived from the
// formatted local wall clock, so it needs no timezone database of its own.
function tzOffsetMinutes(at: Date, tz: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value])
  );

  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second)
  );

  return (asUtc - at.getTime()) / 60000;
}

/**
 * The UTC instant of local midnight on the first of the month containing
 * `now`, as seen in `tz`. A plain UTC month start is one or two hours off in
 * Brussels, which would count the wrong SMS on the first of the month.
 *
 * Brussels switches DST on the last Sunday of March and October, never at
 * midnight on the first, so correcting by the offset at the month start is
 * exact there.
 */
export function monthStartInTz(now: Date, tz: string): Date {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit" })
      .formatToParts(now)
      .map((p) => [p.type, p.value])
  );

  const guess = Date.UTC(Number(parts.year), Number(parts.month) - 1, 1);
  return new Date(guess - tzOffsetMinutes(new Date(guess), tz) * 60000);
}

/**
 * SMS the landlord has used this month. Queued rows count by default so a
 * burst of reminders in one evening run cannot all pass the gate while none is
 * sent yet; the worker re-checks with sentOnly before handing a message to the
 * provider. Failed rows never count, so the fair-use limit stays a count of
 * SMS actually sent.
 */
export async function countSmsThisMonth(
  ownerId: string,
  since: Date,
  opts: { sentOnly: boolean }
): Promise<number> {
  const db = getDb();

  const sent = and(
    inArray(communications.status, ["sent", "delivered"]),
    gte(communications.sentAt, since)
  );

  const window = opts.sentOnly
    ? sent
    : or(sent, and(eq(communications.status, "queued"), gte(communications.queuedAt, since)));

  const rows = await db
    .select({ n: sql<number>`count(*)` })
    .from(communications)
    .where(and(eq(communications.ownerId, ownerId), eq(communications.channel, "sms"), window));

  return Number(rows[0]?.n ?? 0);
}

/**
 * Whether the landlord may send an SMS now. SMS is an Onbeperkt feature, with
 * a fair-use ceiling per calendar month.
 *
 * The month runs in the account's timezone. No per-account timezone is stored
 * anywhere in the schema yet, so resolveTimezone() returns APP_TIMEZONE
 * (Europe/Brussels), which is the account timezone of every current landlord.
 * Once a landlord or bank account timezone is stored, pass it through as
 * resolveTimezone({ landlordTimezone, bankAccountTimezone }).
 */
export async function getSmsAllowance(
  ownerId: string,
  opts?: { now?: Date; sentOnly?: boolean }
): Promise<{ allowed: boolean; reason: "plan" | "limit" | null; used: number; limit: number | null }> {
  const state = await getBillingState(ownerId);

  // Note: deliberately not isUnlimited(). An Onbeperkt account is not
  // unlimited for SMS, it still has the fair-use ceiling.
  if (!state.enabled || state.exempt) {
    return { allowed: true, reason: null, used: 0, limit: null };
  }

  if (state.plan !== "onbeperkt") {
    return { allowed: false, reason: "plan", used: 0, limit: SMS_FAIR_USE_LIMIT };
  }

  const since = monthStartInTz(opts?.now ?? new Date(), resolveTimezone());
  const used = await countSmsThisMonth(ownerId, since, { sentOnly: opts?.sentOnly ?? false });
  const allowed = used < SMS_FAIR_USE_LIMIT;

  return {
    allowed,
    reason: allowed ? null : "limit",
    used,
    limit: SMS_FAIR_USE_LIMIT,
  };
}

/**
 * Why an SMS was refused, in the one wording the queue worker, the HTTP routes
 * and the communications log all use. One source, so a landlord reading the
 * log sees the same sentence the browser was given.
 *
 * It lives here rather than next to the queue because the routes need it and
 * importing the queue module opens a Redis connection.
 */
export function smsBlockedMessage(reason: "plan" | "limit"): string {
  return reason === "limit"
    ? `SMS fair-use limit reached (${SMS_FAIR_USE_LIMIT} per month)`
    : "SMS requires the Onbeperkt plan";
}

/** Thrown instead of queueing an SMS the account may not send. */
export class SmsNotAllowedError extends Error {
  readonly reason: "plan" | "limit";
  readonly used: number;
  readonly limit: number;

  constructor(reason: "plan" | "limit", used = 0, limit = SMS_FAIR_USE_LIMIT) {
    super(`SMS not allowed: ${reason}`);
    this.name = "SmsNotAllowedError";
    this.reason = reason;
    this.used = used;
    this.limit = limit;
  }
}

/**
 * Bank accounts the landlord is being billed for. An error status still counts:
 * the consent is live and Ponto keeps the account connected, only the last sync
 * failed, so the account stays billable until the consent is actually gone.
 */
export async function countMonitoredAccounts(ownerId: string): Promise<number> {
  const db = getDb();

  const rows = await db
    .select({ n: sql<number>`count(*)` })
    .from(bankConnections)
    .where(
      and(eq(bankConnections.ownerId, ownerId), inArray(bankConnections.status, ["active", "error"]))
    );

  return Number(rows[0]?.n ?? 0);
}
