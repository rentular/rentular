/**
 * The landlord's own billing: read the plan, start Checkout, open the Stripe
 * portal, cancel at the end of the paid period and resume.
 *
 * Every handler derives the account from c.get("userId") and nothing else. The
 * request body supplies an intent and nothing more: no price, no customer, no
 * account id. A property manager calling these routes therefore buys and reads
 * their own subscription, never the landlord's, which is the cross-landlord
 * IDOR class this codebase has already shipped once.
 *
 * The four POST routes are browser-session only. A Personal Access Token
 * carries a valid userId but must not be able to start a purchase or cancel a
 * plan (T-12-16), so a leaked token cannot cost the landlord money.
 *
 * Plan state is never written here. The signed Stripe webhook is the only
 * writer; cancel and resume answer with a freshly read status so the browser
 * does not have to guess.
 */

import { Hono } from "hono";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { getDb, users } from "@rentular/db";
import {
  BANK_TRACKING_PRICE_EUR,
  BILLING_VAT_RATE_PERCENT,
  ONBEPERKT_PRICE_EUR,
} from "@rentular/shared";
import {
  canAddProperty,
  getBillingState,
  getSmsAllowance,
  isBillingEnabled,
  isUnlimited,
} from "../lib/billing";
import {
  BillingStripeError,
  addOnbeperktItem,
  createCheckoutSession,
  createPortalSession,
  setCancelAtPeriodEnd,
} from "../lib/billingStripe";
import { getRequiredUserId } from "../lib/routeAuth";

export const billingRouter = new Hono();

/** The shape apps/web/lib/useBillingStatus.ts parses. */
export interface BillingStatusData {
  enabled: boolean;
  exempt: boolean;
  unlimited: boolean;
  plan: "free" | "onbeperkt";
  status: string | null;
  hasLiveSubscription: boolean;
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd: string | null;
  propertyCount: number;
  propertyLimit: number | null;
  smsAllowed: boolean;
  smsReason: "plan" | "limit" | null;
  smsUsed: number;
  smsLimit: number | null;
  bankTrackingQuantity: number;
  hasCustomer: boolean;
  prices: { onbeperktEur: number; bankTrackingEur: number; vatPercent: number };
}

// Authenticated callers only. index.ts already applies requireAuth to the
// /billing prefix; this repeats it so mounting the router anywhere else cannot
// expose plan state by accident.
billingRouter.use("*", async (c, next) => {
  if (!c.get("userId")) {
    return c.json({ error: "Authentication required" }, 401);
  }
  await next();
});

// A PAT (tokenId present) may read the status but may not spend money.
const requireBrowserSession = createMiddleware(async (c, next) => {
  if (c.get("tokenId")) {
    return c.json(
      { error: "Billing changes require a browser session", code: "SESSION_REQUIRED" },
      403
    );
  }
  await next();
});

// Nothing can be bought on an install with no Stripe configuration, and
// getStripeClient() throws without a key, so refuse before calling it.
const requireBillingEnabled = createMiddleware(async (c, next) => {
  if (!isBillingEnabled()) {
    return c.json({ error: "Billing is not configured", code: "BILLING_DISABLED" }, 503);
  }
  await next();
});

/** The account's interface language, for the hosted Stripe pages. */
async function accountLocale(userId: string): Promise<string> {
  const rows = await getDb()
    .select({ locale: users.locale })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return rows[0]?.locale || "en";
}

/**
 * The whole plan picture in one read: the mirrored Stripe state, the property
 * allowance and the SMS allowance. `canAddProperty(userId, 0)` asks "where does
 * the account stand right now" without reserving a slot.
 */
async function buildStatus(userId: string): Promise<BillingStatusData> {
  const state = await getBillingState(userId);
  const property = await canAddProperty(userId, 0);
  const sms = await getSmsAllowance(userId);

  return {
    enabled: state.enabled,
    exempt: state.exempt,
    unlimited: isUnlimited(state),
    plan: state.plan,
    status: state.status,
    hasLiveSubscription: state.hasLiveSubscription,
    cancelAtPeriodEnd: state.cancelAtPeriodEnd,
    currentPeriodEnd: state.currentPeriodEnd ? state.currentPeriodEnd.toISOString() : null,
    propertyCount: property.count,
    propertyLimit: property.limit,
    smsAllowed: sms.allowed,
    smsReason: sms.reason,
    smsUsed: sms.used,
    smsLimit: sms.limit,
    bankTrackingQuantity: state.bankTrackingQuantity,
    hasCustomer: !!state.stripeCustomerId,
    prices: {
      onbeperktEur: ONBEPERKT_PRICE_EUR,
      bankTrackingEur: BANK_TRACKING_PRICE_EUR,
      vatPercent: BILLING_VAT_RATE_PERCENT,
    },
  };
}

/**
 * Only the message reaches the log, and only a generic sentence reaches the
 * browser. A Stripe error object carries the bearer token in
 * err.response.request.options.headers, and its message carries price and
 * customer ids the landlord has no business seeing.
 */
function logAndFail(route: string, err: unknown): { error: string } {
  const text = err instanceof Error ? err.message : String(err);
  console.error(`[Billing] ${route} failed: ${text}`);
  return { error: "Billing provider error" };
}

/** The structured code of a billing error, or null for anything else. */
function billingCode(err: unknown): "NO_CUSTOMER" | "NO_SUBSCRIPTION" | "DISABLED" | null {
  return err instanceof BillingStripeError ? err.code : null;
}

billingRouter.get("/status", async (c) => {
  const userId = getRequiredUserId(c);
  try {
    return c.json({ data: await buildStatus(userId) });
  } catch (err) {
    return c.json(logAndFail("status", err), 502);
  }
});

const checkoutSchema = z.object({
  intent: z.enum(["onbeperkt", "bank_tracking"]),
});

billingRouter.post(
  "/checkout",
  requireBrowserSession,
  requireBillingEnabled,
  zValidator("json", checkoutSchema),
  async (c) => {
    const userId = getRequiredUserId(c);
    const { intent } = c.req.valid("json");

    try {
      const state = await getBillingState(userId);

      if (state.exempt) {
        return c.json(
          { error: "This account is exempt from billing", code: "BILLING_EXEMPT" },
          400
        );
      }

      if (intent === "onbeperkt") {
        if (state.plan === "onbeperkt") {
          return c.json(
            { error: "This account is already on Onbeperkt", code: "ALREADY_ONBEPERKT" },
            409
          );
        }
        // A bank-only subscription already exists, so Onbeperkt is an item on
        // it rather than a new Checkout.
        if (state.hasLiveSubscription && !state.onbeperktItemId) {
          await addOnbeperktItem(userId);
          return c.json({ data: { upgraded: true, status: await buildStatus(userId) } });
        }
      }

      const locale = await accountLocale(userId);
      const { url } = await createCheckoutSession(userId, intent, locale);
      return c.json({ data: { url } });
    } catch (err) {
      const code = billingCode(err);
      if (code === "NO_SUBSCRIPTION") {
        return c.json({ error: "No subscription to upgrade", code }, 404);
      }
      if (code === "NO_CUSTOMER") {
        return c.json({ error: "No billing account", code }, 404);
      }
      return c.json(logAndFail("checkout", err), 502);
    }
  }
);

billingRouter.post("/portal", requireBrowserSession, requireBillingEnabled, async (c) => {
  const userId = getRequiredUserId(c);
  try {
    const locale = await accountLocale(userId);
    const { url } = await createPortalSession(userId, locale);
    return c.json({ data: { url } });
  } catch (err) {
    const code = billingCode(err);
    if (code === "NO_CUSTOMER") {
      return c.json({ error: "No billing account", code }, 404);
    }
    return c.json(logAndFail("portal", err), 502);
  }
});

/** Cancel and resume differ only in the flag, so they share one handler. */
function cancellationHandler(cancel: boolean) {
  return async (c: Context) => {
    const userId = getRequiredUserId(c);
    const route = cancel ? "cancel" : "resume";
    try {
      await setCancelAtPeriodEnd(userId, cancel);
      return c.json({ data: await buildStatus(userId) });
    } catch (err) {
      const code = billingCode(err);
      if (code === "NO_SUBSCRIPTION") {
        return c.json({ error: "No active subscription", code }, 404);
      }
      return c.json(logAndFail(route, err), 502);
    }
  };
}

billingRouter.post(
  "/cancel",
  requireBrowserSession,
  requireBillingEnabled,
  cancellationHandler(true)
);
billingRouter.post(
  "/resume",
  requireBrowserSession,
  requireBillingEnabled,
  cancellationHandler(false)
);
