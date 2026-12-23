/**
 * Tests for POST /stripe/webhook, the only writer of plan state.
 *
 * The signature is verified with the real Stripe verifier over the raw request
 * body, so these payloads are signed with the SDK's own
 * generateTestHeaderString rather than faked. What is pinned here:
 *
 * 1. No signature, a wrong secret or a tampered body is 400 and stores nothing.
 * 2. State is never taken from the event payload. Every handled event resolves
 *    a subscription id and re-fetches the subscription from Stripe, so a forged
 *    but validly signed body cannot grant a plan it does not pay for.
 * 3. The same event id twice is acknowledged once. The second delivery is a
 *    200 with duplicate true and does not reach Stripe or the mirror.
 * 4. A failure marks the row failed and answers 500, so Stripe retries.
 *
 * The database and the billing mirror are mocked; the only real Stripe code in
 * play is the signature verifier.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Hono } from "hono";
import Stripe from "stripe";

const SECRET = "whsec_test_secret_value";
const ONBEPERKT_PRICE = "price_onbeperkt";

const h = vi.hoisted(() => ({
  client: null as unknown as Record<string, unknown>,
  // Rows the insert actually accepted, keyed by event id for the dedupe check.
  inserted: [] as Record<string, unknown>[],
  attempted: [] as Record<string, unknown>[],
  updated: [] as Record<string, unknown>[],
  seen: new Set<string>(),
  applySubscriptionToAccount: vi.fn(),
  syncBankTrackingQuantity: vi.fn(),
  retrieve: vi.fn(),
}));

vi.mock("../../lib/stripe", () => ({
  getStripeClient: () => h.client,
  isStripeConfigured: () => true,
}));

vi.mock("../../lib/billingStripe", () => ({
  applySubscriptionToAccount: h.applySubscriptionToAccount,
  syncBankTrackingQuantity: h.syncBankTrackingQuantity,
}));

vi.mock("@rentular/db", () => {
  const makeInsert = () => {
    const b: Record<string, unknown> = {};
    let row: Record<string, unknown> = {};
    b.values = (v: Record<string, unknown>) => {
      row = v;
      h.attempted.push(v);
      return b;
    };
    b.then = (resolve: (v: unknown) => unknown, reject?: (r: unknown) => unknown) => {
      const eventId = String(row.eventId ?? "");
      if (h.seen.has(eventId)) {
        // What MySQL raises on the webhook_events.event_id unique key.
        const err = Object.assign(new Error("Duplicate entry for key 'event_id'"), {
          code: "ER_DUP_ENTRY",
          errno: 1062,
          sqlState: "23000",
        });
        return Promise.reject(err).then(resolve, reject);
      }
      h.seen.add(eventId);
      h.inserted.push(row);
      return Promise.resolve([]).then(resolve, reject);
    };
    return b;
  };

  const makeUpdate = () => {
    const b: Record<string, unknown> = {};
    b.set = (v: Record<string, unknown>) => {
      h.updated.push(v);
      return b;
    };
    b.where = () => b;
    b.then = (resolve: (v: unknown) => unknown, reject?: (r: unknown) => unknown) =>
      Promise.resolve([]).then(resolve, reject);
    return b;
  };

  return {
    getDb: vi.fn(() => ({ insert: () => makeInsert(), update: () => makeUpdate() })),
    webhookEvents: { id: "id", eventId: "event_id", __table: "webhook_events" },
  };
});

vi.mock("drizzle-orm", () => ({
  eq: vi.fn((...args: unknown[]) => ({ op: "eq", args })),
}));

const routerSpec: string = "../stripe";

// The real verifier and the real test-header signer. Constructing a client with
// a fake key performs no request.
const realStripe = new Stripe("sk_test_webhookverifieronly");

function makeEvent(
  type: string,
  object: Record<string, unknown>,
  id = "evt_test_1"
): Record<string, unknown> {
  return {
    id,
    object: "event",
    api_version: "2025-03-31.basil",
    created: 1800000000,
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type,
    data: { object },
  };
}

function subscriptionObject(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "sub_test",
    object: "subscription",
    customer: "cus_test",
    status: "active",
    cancel_at_period_end: false,
    items: {
      object: "list",
      data: [
        {
          id: "si_onbeperkt",
          object: "subscription_item",
          price: { id: ONBEPERKT_PRICE, object: "price" },
          quantity: 1,
          current_period_end: 1800600000,
        },
      ],
    },
    metadata: {},
    ...over,
  };
}

async function buildApp() {
  const mod: Record<string, unknown> = await import(routerSpec);
  const app = new Hono();
  app.route("/stripe", mod.stripeRouter as Hono);
  return app;
}

/** Deliver a signed event, exactly as Stripe would. */
async function deliver(
  app: Hono,
  event: Record<string, unknown>,
  opts: { secret?: string; payload?: string; header?: string | null; path?: string } = {}
) {
  const payload = opts.payload ?? JSON.stringify(event);
  const header =
    opts.header === null
      ? null
      : (opts.header ??
        realStripe.webhooks.generateTestHeaderString({
          payload,
          secret: opts.secret ?? SECRET,
        }));

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (header) headers["stripe-signature"] = header;

  return app.request(opts.path ?? "/stripe/webhook", {
    method: "POST",
    headers,
    body: payload,
  });
}

beforeEach(() => {
  vi.resetModules();
  process.env.STRIPE_WEBHOOK_SECRET = SECRET;
  h.inserted = [];
  h.attempted = [];
  h.updated = [];
  h.seen = new Set();
  h.applySubscriptionToAccount.mockReset();
  h.syncBankTrackingQuantity.mockReset();
  h.retrieve.mockReset();
  h.applySubscriptionToAccount.mockResolvedValue("user-A");
  h.syncBankTrackingQuantity.mockResolvedValue(undefined);
  h.retrieve.mockImplementation(async () => subscriptionObject());
  h.client = {
    webhooks: realStripe.webhooks,
    subscriptions: { retrieve: h.retrieve },
  };
});

afterEach(() => {
  delete process.env.STRIPE_WEBHOOK_SECRET;
  vi.restoreAllMocks();
});

describe("only a valid signature is trusted (T-12-13)", () => {
  it("returns 400 and stores nothing without a stripe-signature header", async () => {
    const app = await buildApp();
    const res = await deliver(app, makeEvent("customer.subscription.updated", subscriptionObject()), {
      header: null,
    });

    expect(res.status).toBe(400);
    expect(h.attempted).toHaveLength(0);
    expect(h.retrieve).not.toHaveBeenCalled();
  });

  it("returns 400 and stores nothing when the signature was made with another secret", async () => {
    const app = await buildApp();
    const res = await deliver(app, makeEvent("customer.subscription.updated", subscriptionObject()), {
      secret: "whsec_someone_elses_secret",
    });

    expect(res.status).toBe(400);
    expect(h.attempted).toHaveLength(0);
    expect(h.applySubscriptionToAccount).not.toHaveBeenCalled();
  });

  it("returns 400 when the body was changed after signing", async () => {
    const app = await buildApp();
    const event = makeEvent("customer.subscription.updated", subscriptionObject());
    const signed = JSON.stringify(event);
    const header = realStripe.webhooks.generateTestHeaderString({
      payload: signed,
      secret: SECRET,
    });
    const tampered = signed.replace('"status":"active"', '"status":"trialing"');

    const res = await deliver(app, event, { payload: tampered, header });
    expect(res.status).toBe(400);
    expect(h.attempted).toHaveLength(0);
  });

  it("returns 400 when no webhook secret is configured", async () => {
    delete process.env.STRIPE_WEBHOOK_SECRET;
    const app = await buildApp();
    const res = await deliver(app, makeEvent("customer.subscription.updated", subscriptionObject()), {
      secret: SECRET,
    });

    expect(res.status).toBe(400);
    expect(h.attempted).toHaveLength(0);
  });

  it("verifies over the raw body, not a re-serialised one", async () => {
    // Pretty-printed JSON: byte identical verification only passes if the
    // handler signed the exact text it received.
    const app = await buildApp();
    const event = makeEvent("customer.subscription.updated", subscriptionObject());
    const res = await deliver(app, event, { payload: JSON.stringify(event, null, 2) });

    expect(res.status).toBe(200);
    expect(h.retrieve).toHaveBeenCalledWith("sub_test");
  });
});

describe("state is re-fetched from Stripe and mirrored", () => {
  it("records, re-fetches and mirrors a checkout.session.completed event", async () => {
    const app = await buildApp();
    const event = makeEvent("checkout.session.completed", {
      id: "cs_test",
      object: "checkout.session",
      customer: "cus_test",
      client_reference_id: "user-A",
      subscription: "sub_from_session",
      mode: "subscription",
    });

    const res = await deliver(app, event);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });

    expect(h.inserted).toHaveLength(1);
    const row = h.inserted[0];
    expect(row.eventId).toBe("evt_test_1");
    expect(row.resourceType).toBe("stripe");
    expect(row.action).toBe("checkout.session.completed");
    expect(row.status).toBe("processing");
    expect(typeof row.id).toBe("string");

    expect(h.retrieve).toHaveBeenCalledWith("sub_from_session");
    expect(h.applySubscriptionToAccount).toHaveBeenCalledTimes(1);
    // The mirror is handed the Stripe object, never the event payload.
    expect(h.applySubscriptionToAccount.mock.calls[0][0]).toMatchObject({ id: "sub_test" });

    expect(h.updated).toHaveLength(1);
    expect(h.updated[0]).toMatchObject({ status: "processed", resourceId: "sub_from_session" });
  });

  it("takes the subscription id from the object on customer.subscription.updated", async () => {
    const app = await buildApp();
    const event = makeEvent(
      "customer.subscription.updated",
      subscriptionObject({ id: "sub_updated", cancel_at_period_end: true })
    );

    const res = await deliver(app, event);
    expect(res.status).toBe(200);
    expect(h.retrieve).toHaveBeenCalledWith("sub_updated");
    expect(h.syncBankTrackingQuantity).not.toHaveBeenCalled();
  });

  it("resolves the subscription from a string invoice parent on invoice.paid", async () => {
    const app = await buildApp();
    const event = makeEvent("invoice.paid", {
      id: "in_test",
      object: "invoice",
      customer: "cus_test",
      parent: {
        type: "subscription_details",
        quote_details: null,
        subscription_details: { subscription: "sub_from_invoice", metadata: null },
      },
    });

    const res = await deliver(app, event);
    expect(res.status).toBe(200);
    expect(h.retrieve).toHaveBeenCalledWith("sub_from_invoice");
    expect(h.applySubscriptionToAccount).toHaveBeenCalledTimes(1);
  });

  it("resolves an expanded invoice parent on invoice.payment_failed", async () => {
    const app = await buildApp();
    const event = makeEvent("invoice.payment_failed", {
      id: "in_failed",
      object: "invoice",
      customer: "cus_test",
      parent: {
        type: "subscription_details",
        quote_details: null,
        subscription_details: {
          subscription: { id: "sub_expanded", object: "subscription" },
          metadata: null,
        },
      },
    });

    const res = await deliver(app, event);
    expect(res.status).toBe(200);
    expect(h.retrieve).toHaveBeenCalledWith("sub_expanded");
  });

  it("stores an unhandled event type as skipped and acknowledges it", async () => {
    const app = await buildApp();
    const event = makeEvent("customer.updated", { id: "cus_test", object: "customer" });

    const res = await deliver(app, event);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    expect(h.inserted).toHaveLength(1);
    expect(h.updated[0]).toMatchObject({ status: "skipped" });
    expect(h.retrieve).not.toHaveBeenCalled();
    expect(h.applySubscriptionToAccount).not.toHaveBeenCalled();
  });

  it("never grants anything from the query string", async () => {
    const app = await buildApp();
    const event = makeEvent("customer.updated", { id: "cus_test", object: "customer" });

    const res = await deliver(app, event, {
      path: "/stripe/webhook?plan=onbeperkt&checkout=success",
    });
    expect(res.status).toBe(200);
    expect(h.applySubscriptionToAccount).not.toHaveBeenCalled();
  });
});

describe("cancellation re-creates bank-only billing (D-16)", () => {
  it("syncs the bank tracking quantity after customer.subscription.deleted", async () => {
    const app = await buildApp();
    const event = makeEvent(
      "customer.subscription.deleted",
      subscriptionObject({ id: "sub_gone", status: "canceled" })
    );

    const res = await deliver(app, event);
    expect(res.status).toBe(200);
    expect(h.retrieve).toHaveBeenCalledWith("sub_gone");
    expect(h.syncBankTrackingQuantity).toHaveBeenCalledWith("user-A");
  });

  it("does not sync when the subscription belongs to no known account", async () => {
    h.applySubscriptionToAccount.mockResolvedValue(null);
    const app = await buildApp();
    const event = makeEvent(
      "customer.subscription.deleted",
      subscriptionObject({ id: "sub_orphan", status: "canceled" })
    );

    const res = await deliver(app, event);
    expect(res.status).toBe(200);
    expect(h.syncBankTrackingQuantity).not.toHaveBeenCalled();
  });
});

describe("the same event is processed once (T-12-14)", () => {
  it("acknowledges a repeat delivery without reaching Stripe or the mirror", async () => {
    const app = await buildApp();
    const event = makeEvent("customer.subscription.updated", subscriptionObject(), "evt_repeat");

    const first = await deliver(app, event);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ received: true });
    expect(h.retrieve).toHaveBeenCalledTimes(1);

    h.retrieve.mockClear();
    h.applySubscriptionToAccount.mockClear();
    h.updated = [];

    const second = await deliver(app, event);
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ received: true, duplicate: true });
    expect(h.retrieve).not.toHaveBeenCalled();
    expect(h.applySubscriptionToAccount).not.toHaveBeenCalled();
    expect(h.updated).toHaveLength(0);
  });
});

describe("a failure is recorded and retried", () => {
  it("marks the row failed, answers 500 and logs only the message", async () => {
    const logged: unknown[][] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(args);
    });
    // A Stripe-shaped error: the bearer token hides in the nested request
    // options and must never be logged.
    const err = Object.assign(new Error("No such subscription: 'sub_missing'"), {
      response: {
        request: { options: { headers: { Authorization: "Bearer sk_test_supersecret" } } },
      },
    });
    h.applySubscriptionToAccount.mockRejectedValue(err);

    const app = await buildApp();
    const event = makeEvent("customer.subscription.updated", subscriptionObject());
    const res = await deliver(app, event);

    expect(res.status).toBe(500);
    expect(h.updated[0]).toMatchObject({ status: "failed" });
    expect(String(h.updated[0].errorMessage)).toContain("sub_missing");

    expect(logged.length).toBeGreaterThan(0);
    const failureLog = logged.find((args) => String(args[0]).includes("sub_missing"));
    expect(failureLog).toBeDefined();
    expect(failureLog).toHaveLength(1);
    expect(String(failureLog?.[0])).toContain("[Stripe]");
    expect(JSON.stringify(logged)).not.toContain("sk_test_supersecret");
  });

  it("answers 500 when the subscription cannot be re-fetched", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    h.retrieve.mockRejectedValue(new Error("connection reset"));

    const app = await buildApp();
    const res = await deliver(app, makeEvent("customer.subscription.updated", subscriptionObject()));

    expect(res.status).toBe(500);
    expect(h.applySubscriptionToAccount).not.toHaveBeenCalled();
    expect(h.updated[0]).toMatchObject({ status: "failed" });
  });
});
