/**
 * The Stripe webhook, and nothing else.
 *
 * This is the only place plan state is written from the outside world, and the
 * only thing that makes the request trustworthy is the signature. So:
 *
 * 1. The body is read raw with c.req.text() before anything parses it, because
 *    the signature is computed over those exact bytes. Do not move, wrap or
 *    re-order that read, and do not put a JSON body parser in front of it.
 * 2. Nothing is believed from the payload. Every handled event yields a
 *    subscription id, and the subscription is then re-fetched from Stripe, so
 *    even a validly signed replay of an old body writes current state.
 * 3. Every delivery is recorded in webhook_events first. The unique event_id
 *    turns a repeat delivery into a duplicate-key error, which is acknowledged
 *    with 200 and processed no further.
 * 4. A plan is never granted from a success_url or any query parameter. The web
 *    app only polls GET /billing/status.
 *
 * Checkout, the portal and cancellation live in /billing. The old three-plan
 * routes are gone; src/__tests__/noLegacyPlans.test.ts fails if they return.
 */

import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import type Stripe from "stripe";
import { eq } from "drizzle-orm";
import { getDb, webhookEvents } from "@rentular/db";
import { applySubscriptionToAccount, syncBankTrackingQuantity } from "../lib/billingStripe";
import { getStripeClient } from "../lib/stripe";

export const stripeRouter = new Hono();

/**
 * Only the message. A Stripe error object carries the bearer token in
 * err.response.request.options.headers, so it must never be logged whole.
 */
const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * A unique-key collision on webhook_events.event_id. Branch on the driver's
 * code, never on the message text, which is localised and version dependent.
 */
function isDuplicateKey(err: unknown): boolean {
  const e = err as { code?: unknown; errno?: unknown };
  return e?.code === "ER_DUP_ENTRY" || e?.code === "ER_DUP_KEY" || e?.errno === 1062;
}

/** The id of an expandable field, whether Stripe sent the id or the object. */
function idOf(value: string | { id?: string } | null | undefined): string | null {
  if (typeof value === "string") return value;
  return value?.id ?? null;
}

/**
 * The subscription this event is about, or null for an event type that carries
 * no subscription (which is then stored and skipped).
 */
export function subscriptionIdFromEvent(event: Stripe.Event): string | null {
  const object = event.data.object as unknown as Record<string, unknown>;

  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
      return idOf((object as unknown as Stripe.Checkout.Session).subscription);

    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
    case "customer.subscription.paused":
    case "customer.subscription.resumed":
      return typeof object.id === "string" ? object.id : null;

    case "invoice.paid":
    case "invoice.payment_succeeded":
    case "invoice.payment_failed":
      return idOf(
        (object as unknown as Stripe.Invoice).parent?.subscription_details?.subscription
      );

    default:
      return null;
  }
}

stripeRouter.post("/webhook", async (c) => {
  const sig = c.req.header("stripe-signature");
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

  if (!sig || !webhookSecret) {
    return c.json({ error: "Missing signature or webhook secret" }, 400);
  }

  // Raw bytes, before any parse. The signature is computed over exactly this.
  const body = await c.req.text();

  const stripe = (() => {
    try {
      return getStripeClient();
    } catch (err) {
      console.error(`[Stripe] webhook received with no Stripe key: ${message(err)}`);
      return null;
    }
  })();
  if (!stripe) return c.json({ error: "Invalid signature" }, 400);

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(body, sig, webhookSecret);
  } catch (err) {
    console.error(`[Stripe] webhook signature verification failed: ${message(err)}`);
    return c.json({ error: "Invalid signature" }, 400);
  }

  const db = getDb();
  const rowId = randomUUID();

  // Record first: the unique event_id is what makes a repeat delivery a no-op,
  // and inserting before processing leaves no window for a concurrent retry.
  try {
    await db.insert(webhookEvents).values({
      id: rowId,
      eventId: event.id,
      resourceType: "stripe",
      action: event.type,
      resourceId: null,
      payload: event as unknown as Record<string, unknown>,
      status: "processing",
      receivedAt: new Date(),
    });
  } catch (err) {
    if (isDuplicateKey(err)) {
      console.log(`[Stripe] webhook ${event.id} (${event.type}) already seen; acknowledged`);
      return c.json({ received: true, duplicate: true });
    }
    console.error(`[Stripe] webhook ${event.type} could not be recorded: ${message(err)}`);
    return c.json({ error: "Webhook storage failed" }, 500);
  }

  /** Marking the row must never be what breaks the handler. */
  const mark = async (set: Record<string, unknown>): Promise<void> => {
    try {
      await db.update(webhookEvents).set(set).where(eq(webhookEvents.id, rowId));
    } catch (err) {
      console.error(`[Stripe] webhook ${event.id} status update failed: ${message(err)}`);
    }
  };

  const subscriptionId = subscriptionIdFromEvent(event);
  if (!subscriptionId) {
    await mark({ status: "skipped", processedAt: new Date() });
    console.log(`[Stripe] webhook ${event.type} carries no subscription; skipped`);
    return c.json({ received: true });
  }

  try {
    const subscription = await stripe.subscriptions.retrieve(subscriptionId);
    const userId = await applySubscriptionToAccount(subscription);
    await mark({ status: "processed", resourceId: subscriptionId, processedAt: new Date() });

    // The subscription is gone but the bank consents may not be. Re-creating
    // bank-only billing is what keeps a cancelled Onbeperkt from silently
    // turning paid bank tracking free (D-16).
    if (event.type === "customer.subscription.deleted" && userId) {
      await syncBankTrackingQuantity(userId).catch((err: unknown) => {
        console.error(`[Stripe] bank tracking sync after cancellation failed: ${message(err)}`);
      });
    }

    console.log(`[Stripe] webhook ${event.type} applied to ${subscriptionId}`);
    return c.json({ received: true });
  } catch (err) {
    // Stripe retries a 500, and the row says why the last attempt failed.
    await mark({ status: "failed", errorMessage: message(err) });
    console.error(`[Stripe] webhook ${event.type} failed: ${message(err)}`);
    return c.json({ error: "Webhook processing failed" }, 500);
  }
});
