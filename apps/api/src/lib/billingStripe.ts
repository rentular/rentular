// Everything in Rentular that changes money state at Stripe goes through this
// file. Routes and bank-connection hooks call these functions; nothing else
// builds a Stripe request.
//
// Three rules hold everywhere below:
//
// 1. Prices come from the environment and the customer comes from
//    billing_accounts. A request body never supplies a price, an email or a
//    customer id, so a caller cannot buy a cheaper plan or attach a
//    subscription to somebody else's account.
// 2. The bank tracking quantity is written as an absolute count. Two concurrent
//    connect callbacks both push the current database count, so they converge
//    instead of drifting the way increments would.
// 3. The database row is only ever written from a Stripe object. Every mutation
//    is followed by a re-retrieve plus applySubscriptionToAccount, so the row
//    is current without waiting for the webhook, and the webhook writing the
//    same state again is harmless.
//
// The Stripe client is imported lazily through getStripeClient(), so an install
// with no STRIPE_SECRET_KEY still boots: importing this module performs no
// Stripe work.

import type Stripe from "stripe";
import { eq } from "drizzle-orm";
import { billingAccounts, getDb, users } from "@rentular/db";
import { countMonitoredAccounts, getBillingState, isBillingEnabled } from "./billing";
import { getStripeClient } from "./stripe";

/** A billing operation that cannot proceed because account state is missing. */
export class BillingStripeError extends Error {
  readonly code: "NO_CUSTOMER" | "NO_SUBSCRIPTION" | "DISABLED";

  constructor(code: "NO_CUSTOMER" | "NO_SUBSCRIPTION" | "DISABLED") {
    super(`Billing operation not possible: ${code}`);
    this.name = "BillingStripeError";
    this.code = code;
  }
}

export type CheckoutIntent = "onbeperkt" | "bank_tracking";

const onbeperktPrice = (): string => process.env.STRIPE_PRICE_ONBEPERKT || "";
const bankTrackingPrice = (): string => process.env.STRIPE_PRICE_BANK_TRACKING || "";
const webUrl = (): string => process.env.WEB_URL || "http://localhost:3000";

/** The 21% Belgian rate, as a one-element array, or undefined when unset. */
const defaultTaxRates = (): string[] | undefined => {
  const id = process.env.STRIPE_TAX_RATE_ID;
  return id ? [id] : undefined;
};

/**
 * Only the message. A Stripe error object carries
 * err.response.request.options.headers, which holds the bearer token, so it
 * must never be logged whole.
 */
const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The four shipped languages pass through; anything else lets Stripe decide. */
type StripeLocale = "en" | "nl" | "fr" | "de" | "auto";
function stripeLocale(locale: string | null | undefined): StripeLocale {
  switch ((locale || "").slice(0, 2).toLowerCase()) {
    case "en":
      return "en";
    case "nl":
      return "nl";
    case "fr":
      return "fr";
    case "de":
      return "de";
    default:
      return "auto";
  }
}

/**
 * The account's Stripe customer id, created on first use. The email and name
 * come from the users table, never from the request, and metadata.userId is
 * what lets the webhook map an unknown customer back to an account.
 */
export async function ensureStripeCustomer(userId: string): Promise<string> {
  const db = getDb();

  const existing = await db
    .select({ stripeCustomerId: billingAccounts.stripeCustomerId })
    .from(billingAccounts)
    .where(eq(billingAccounts.userId, userId))
    .limit(1);

  const stored = existing[0]?.stripeCustomerId;
  if (stored) return stored;

  const userRows = await db
    .select({ email: users.email, name: users.name })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  const user = userRows[0];
  if (!user?.email) throw new BillingStripeError("NO_CUSTOMER");

  const customer = await getStripeClient().customers.create(
    { email: user.email, name: user.name ?? undefined, metadata: { userId } },
    { idempotencyKey: `customer-${userId}` }
  );

  await db
    .insert(billingAccounts)
    .values({ userId, stripeCustomerId: customer.id })
    .onDuplicateKeyUpdate({ set: { stripeCustomerId: customer.id, updatedAt: new Date() } });

  return customer.id;
}

/**
 * A hosted Checkout session. Two intents:
 *
 * - "onbeperkt": the Onbeperkt subscription, plus the bank tracking item for the
 *   accounts the landlord already monitors, so one checkout covers both.
 * - "bank_tracking": bank tracking alone, for a free account connecting its
 *   first bank account (D-06). At least one unit, since the connection the
 *   landlord is paying for does not exist yet.
 *
 * Prices are read from the environment and quantities from the database. The
 * plan is granted by the webhook, never by the success_url.
 */
export async function createCheckoutSession(
  userId: string,
  intent: CheckoutIntent,
  locale: string
): Promise<{ url: string }> {
  const customer = await ensureStripeCustomer(userId);
  const monitored = await countMonitoredAccounts(userId);

  const lineItems =
    intent === "onbeperkt"
      ? [
          { price: onbeperktPrice(), quantity: 1 },
          ...(monitored > 0 ? [{ price: bankTrackingPrice(), quantity: monitored }] : []),
        ]
      : [{ price: bankTrackingPrice(), quantity: Math.max(1, monitored) }];

  const urls =
    intent === "onbeperkt"
      ? {
          success: `${webUrl()}/settings?tab=billing&checkout=success`,
          cancel: `${webUrl()}/settings?tab=billing&checkout=cancelled`,
        }
      : {
          success: `${webUrl()}/bank-connections/connect?billing=ok`,
          cancel: `${webUrl()}/bank-connections?billing=cancelled`,
        };

  // Ten minute bucket: a double click reuses the session, a genuine retry later
  // gets a new one.
  const bucket = Math.floor(Date.now() / 600000);

  const session = await getStripeClient().checkout.sessions.create(
    {
      mode: "subscription",
      customer,
      client_reference_id: userId,
      line_items: lineItems,
      subscription_data: {
        default_tax_rates: defaultTaxRates(),
        metadata: { userId, intent },
      },
      tax_id_collection: { enabled: true },
      customer_update: { address: "auto", name: "auto" },
      locale: stripeLocale(locale),
      metadata: { userId, intent },
      success_url: urls.success,
      cancel_url: urls.cancel,
    },
    { idempotencyKey: `checkout-${intent}-${userId}-${bucket}` }
  );

  if (!session.url) throw new Error("Stripe returned a checkout session without a url");
  return { url: session.url };
}

/**
 * Add Onbeperkt to a subscription that already exists, which is the upgrade
 * path for an account paying only for bank tracking. Invoiced immediately so
 * the landlord is not on Onbeperkt for free until the next period.
 */
export async function addOnbeperktItem(userId: string): Promise<void> {
  const state = await getBillingState(userId);
  if (!state.stripeSubscriptionId || !state.hasLiveSubscription) {
    throw new BillingStripeError("NO_SUBSCRIPTION");
  }
  if (state.onbeperktItemId) return;

  const stripe = getStripeClient();
  await stripe.subscriptionItems.create(
    {
      subscription: state.stripeSubscriptionId,
      price: onbeperktPrice(),
      quantity: 1,
      proration_behavior: "always_invoice",
    },
    { idempotencyKey: `onbeperkt-item-${userId}` }
  );

  const fresh = await stripe.subscriptions.retrieve(state.stripeSubscriptionId);
  await applySubscriptionToAccount(fresh);
}

/**
 * A Customer Portal session for invoices, the card on file and cancelling. The
 * configuration has subscription_update disabled, so a customer cannot edit the
 * bank tracking quantity out from under the sync.
 */
export async function createPortalSession(
  userId: string,
  locale: string
): Promise<{ url: string }> {
  const state = await getBillingState(userId);
  if (!state.stripeCustomerId) throw new BillingStripeError("NO_CUSTOMER");

  const portal = await getStripeClient().billingPortal.sessions.create({
    customer: state.stripeCustomerId,
    return_url: `${webUrl()}/settings?tab=billing`,
    configuration: process.env.STRIPE_PORTAL_CONFIGURATION_ID || undefined,
    locale: stripeLocale(locale),
  });

  return { url: portal.url };
}

/**
 * Stop (or resume) the subscription at the end of the paid period (D-16). No
 * prorated refund: the landlord keeps Onbeperkt until the period ends and then
 * drops to Gratis.
 *
 * A subscription that also carries the bank tracking item is cancelled as a
 * whole, because Stripe cancels the subscription, not one item. When the
 * landlord still monitors bank accounts after it ends,
 * syncBankTrackingQuantity re-creates a bank-only subscription on the saved
 * payment method; the customer.subscription.deleted webhook calls it.
 */
export async function setCancelAtPeriodEnd(userId: string, cancel: boolean): Promise<void> {
  const state = await getBillingState(userId);
  if (!state.stripeSubscriptionId) throw new BillingStripeError("NO_SUBSCRIPTION");

  const sub = await getStripeClient().subscriptions.update(
    state.stripeSubscriptionId,
    { cancel_at_period_end: cancel },
    {
      // The flag is part of the key, so undoing a cancellation is not swallowed
      // as a replay of the cancellation itself.
      idempotencyKey: `cancel-${userId}-${cancel}-${Math.floor(Date.now() / 60000)}`,
    }
  );

  await applySubscriptionToAccount(sub);
}

/**
 * Push the number of monitored bank accounts to Stripe as the bank tracking
 * quantity (D-08). Called after every connect, disconnect and expiry, and by
 * the daily reconcile job.
 *
 * Never throws: a Stripe hiccup must not break a bank connection flow. The
 * daily reconcile converges whatever this call could not.
 *
 * `graceHours` protects a brand new subscription from being cancelled at
 * quantity 0 while the landlord is still in the Ponto consent screen. Only the
 * reconcile job passes it; a real disconnect should take effect at once.
 */
export async function syncBankTrackingQuantity(
  ownerId: string,
  opts?: { graceHours?: number }
): Promise<void> {
  try {
    if (!isBillingEnabled()) return;

    const state = await getBillingState(ownerId);
    if (state.exempt) return;

    const monitored = await countMonitoredAccounts(ownerId);
    const stripe = getStripeClient();
    const idempotencyKey = `bank-qty-${ownerId}-${monitored}-${Math.floor(Date.now() / 60000)}`;

    if (state.hasLiveSubscription && state.stripeSubscriptionId) {
      const subscriptionId = state.stripeSubscriptionId;

      if (monitored > 0) {
        if (state.bankTrackingItemId) {
          await stripe.subscriptionItems.update(
            state.bankTrackingItemId,
            { quantity: monitored, proration_behavior: "create_prorations" },
            { idempotencyKey }
          );
        } else {
          await stripe.subscriptionItems.create(
            {
              subscription: subscriptionId,
              price: bankTrackingPrice(),
              quantity: monitored,
              proration_behavior: "create_prorations",
            },
            { idempotencyKey }
          );
        }
      } else {
        if (!state.bankTrackingItemId) return;

        if (state.onbeperktItemId) {
          await stripe.subscriptionItems.del(state.bankTrackingItemId, {
            proration_behavior: "create_prorations",
          });
        } else {
          // The bank item is the only item. Stripe refuses to delete the last
          // item of a subscription, so the subscription itself goes.
          if (opts?.graceHours) {
            const current = await stripe.subscriptions.retrieve(subscriptionId);
            const ageHours = (Date.now() / 1000 - (current.created ?? 0)) / 3600;
            if (ageHours < opts.graceHours) {
              console.log(
                `[Billing] subscription ${subscriptionId} is ${ageHours.toFixed(1)}h old, inside the ${opts.graceHours}h grace window; not cancelling`
              );
              return;
            }
          }
          await stripe.subscriptions.cancel(subscriptionId);
        }
      }

      const fresh = await stripe.subscriptions.retrieve(subscriptionId);
      await applySubscriptionToAccount(fresh);
      return;
    }

    // No live subscription. Monitored accounts with nothing to bill them on
    // means the previous subscription ended while the consents stayed live, so
    // start a bank-only one on the saved payment method. Without a saved
    // method there is nothing to charge and the landlord has to go through
    // Checkout again, which the bank-connection route handles.
    if (monitored <= 0) return;

    if (!state.stripeCustomerId) {
      console.warn(
        `[Billing] ${ownerId} monitors ${monitored} bank account(s) with no Stripe customer; skipping`
      );
      return;
    }

    const customer = await stripe.customers.retrieve(state.stripeCustomerId);
    const savedMethod =
      "deleted" in customer && customer.deleted
        ? null
        : (customer as Stripe.Customer).invoice_settings?.default_payment_method;

    if (!savedMethod) {
      console.warn(
        `[Billing] ${ownerId} monitors ${monitored} bank account(s) with no saved payment method; skipping, checkout required`
      );
      return;
    }

    const sub = await stripe.subscriptions.create(
      {
        customer: state.stripeCustomerId,
        items: [{ price: bankTrackingPrice(), quantity: monitored }],
        default_tax_rates: defaultTaxRates(),
        metadata: { userId: ownerId },
        payment_behavior: "error_if_incomplete",
      },
      { idempotencyKey }
    );

    await applySubscriptionToAccount(sub);
  } catch (err) {
    console.error(`[Billing] syncBankTrackingQuantity failed: ${message(err)}`);
  }
}

/**
 * Mirror a Stripe subscription into billing_accounts. This is the only writer
 * of plan state, and it reads a Stripe object exclusively, so a forged request
 * cannot grant a plan.
 *
 * The account is found by customer id, which exists before Checkout starts. A
 * subscription created outside that flow falls back to metadata.userId.
 *
 * Returns the user id the subscription was written to, or null when it belongs
 * to nobody this install knows.
 */
export async function applySubscriptionToAccount(
  sub: Stripe.Subscription
): Promise<string | null> {
  const db = getDb();

  const customerId = typeof sub.customer === "string" ? sub.customer : (sub.customer?.id ?? null);
  const items = sub.items?.data ?? [];
  const onbeperktItem = items.find((item) => item.price?.id === onbeperktPrice()) ?? null;
  const bankItem = items.find((item) => item.price?.id === bankTrackingPrice()) ?? null;

  // The API version in use carries current_period_end on the items, not on the
  // subscription. Every item of one subscription shares the period.
  const periodEnd = items[0]?.current_period_end ?? null;

  let userId: string | null = null;
  if (customerId) {
    const rows = await db
      .select({ userId: billingAccounts.userId })
      .from(billingAccounts)
      .where(eq(billingAccounts.stripeCustomerId, customerId))
      .limit(1);
    userId = rows[0]?.userId ?? null;
  }
  if (!userId) userId = sub.metadata?.userId || null;

  if (!userId) {
    console.warn(`[Billing] subscription ${sub.id} matches no account; nothing written`);
    return null;
  }

  const mirrored = {
    stripeCustomerId: customerId,
    stripeSubscriptionId: sub.id,
    subscriptionStatus: sub.status,
    onbeperktItemId: onbeperktItem?.id ?? null,
    bankTrackingItemId: bankItem?.id ?? null,
    bankTrackingQuantity: Number(bankItem?.quantity ?? 0),
    currentPeriodEnd: periodEnd ? new Date(periodEnd * 1000) : null,
    cancelAtPeriodEnd: !!sub.cancel_at_period_end,
    updatedAt: new Date(),
  };

  await db
    .insert(billingAccounts)
    .values({ userId, ...mirrored })
    .onDuplicateKeyUpdate({ set: mirrored });

  return userId;
}
