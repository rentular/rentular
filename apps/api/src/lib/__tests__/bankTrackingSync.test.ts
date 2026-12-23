/**
 * Unit tests for the Stripe-facing billing layer (lib/billingStripe.ts).
 *
 * The two things that must not go wrong are covered first: the bank tracking
 * quantity is pushed as an absolute count (never incremented), and the DB row
 * is only ever written from a Stripe object, never from request data.
 *
 * Stripe is faked with the shared helper, the plan helper (lib/billing.ts) is
 * mocked so each test states the account state it wants, and the database is a
 * FIFO queue of select results plus recorders for insert and update.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({
  client: null as unknown as import("../../__tests__/helpers/stripeMock").StripeMock,
  results: [] as unknown[][],
  inserted: [] as Record<string, unknown>[],
  upserted: [] as Record<string, unknown>[],
  updated: [] as Record<string, unknown>[],
  billing: {
    enabled: true,
    state: {} as Record<string, unknown>,
    count: 0,
  },
}));

vi.mock("../stripe", () => ({
  getStripeClient: () => h.client,
  isStripeConfigured: () => true,
}));

vi.mock("../billing", () => ({
  isBillingEnabled: () => h.billing.enabled,
  getBillingState: async () => h.billing.state,
  countMonitoredAccounts: async () => h.billing.count,
  LIVE_SUBSCRIPTION_STATUSES: new Set(["active", "trialing", "past_due"]),
}));

vi.mock("@rentular/db", () => {
  const makeSelect = () => {
    const b: Record<string, unknown> = {};
    for (const m of ["from", "leftJoin", "innerJoin", "where", "limit", "orderBy", "groupBy"]) {
      b[m] = () => b;
    }
    b.then = (resolve: (v: unknown) => unknown, reject?: (r: unknown) => unknown) =>
      Promise.resolve(h.results.shift() ?? []).then(resolve, reject);
    return b;
  };

  const makeInsert = () => {
    const b: Record<string, unknown> = {};
    b.values = (v: Record<string, unknown>) => {
      h.inserted.push(v);
      return b;
    };
    b.onDuplicateKeyUpdate = (arg: { set: Record<string, unknown> }) => {
      h.upserted.push(arg.set);
      return b;
    };
    b.then = (resolve: (v: unknown) => unknown, reject?: (r: unknown) => unknown) =>
      Promise.resolve([]).then(resolve, reject);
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
    getDb: vi.fn(() => ({
      select: () => makeSelect(),
      insert: () => makeInsert(),
      update: () => makeUpdate(),
    })),
    users: { id: "id", email: "email", name: "name", __table: "users" },
    billingAccounts: {
      userId: "user_id",
      stripeCustomerId: "stripe_customer_id",
      __table: "billing_accounts",
    },
  };
});

vi.mock("drizzle-orm", () => ({
  eq: vi.fn((...args: unknown[]) => ({ op: "eq", args })),
  and: vi.fn((...args: unknown[]) => ({ op: "and", args })),
  sql: vi.fn((strings: TemplateStringsArray) => ({ op: "sql", text: strings.join("?") })),
}));

import { installStripeMock, mockItem, mockSubscription } from "../../__tests__/helpers/stripeMock";
import {
  BillingStripeError,
  applySubscriptionToAccount,
  createCheckoutSession,
  createPortalSession,
  ensureStripeCustomer,
  setCancelAtPeriodEnd,
  syncBankTrackingQuantity,
} from "../billingStripe";

const ONBEPERKT = "price_onbeperkt";
const BANK = "price_bank";

/** The plan state getBillingState would return, with live-subscription defaults. */
const state = (over: Record<string, unknown> = {}) => ({
  enabled: true,
  exempt: false,
  plan: "free",
  status: "active",
  stripeCustomerId: "cus_test",
  stripeSubscriptionId: "sub_test",
  onbeperktItemId: null,
  bankTrackingItemId: null,
  bankTrackingQuantity: 0,
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
  hasLiveSubscription: true,
  ...over,
});

let warnSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;
let logSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  h.results = [];
  h.inserted = [];
  h.upserted = [];
  h.updated = [];
  h.billing = { enabled: true, state: state(), count: 0 };
  installStripeMock(h);

  process.env.STRIPE_PRICE_ONBEPERKT = ONBEPERKT;
  process.env.STRIPE_PRICE_BANK_TRACKING = BANK;
  process.env.STRIPE_TAX_RATE_ID = "txr_be21";
  process.env.WEB_URL = "https://app.example.com";

  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  warnSpy.mockRestore();
  errorSpy.mockRestore();
  logSpy.mockRestore();
});

/** Every Stripe call the fake client recorded, flattened. */
const allCalls = () =>
  [
    h.client.customers.create,
    h.client.checkout.sessions.create,
    h.client.billingPortal.sessions.create,
    h.client.subscriptions.retrieve,
    h.client.subscriptions.update,
    h.client.subscriptions.cancel,
    h.client.subscriptions.create,
    h.client.subscriptionItems.create,
    h.client.subscriptionItems.update,
    h.client.subscriptionItems.del,
  ].reduce((n, fn) => n + fn.mock.calls.length, 0);

describe("syncBankTrackingQuantity: the switch and the exemption", () => {
  it("makes no Stripe call when billing is disabled", async () => {
    h.billing.enabled = false;
    h.billing.count = 3;

    await syncBankTrackingQuantity("u1");

    expect(allCalls()).toBe(0);
  });

  it("makes no Stripe call for an exempt account", async () => {
    h.billing.state = state({ exempt: true });
    h.billing.count = 3;

    await syncBankTrackingQuantity("u1");

    expect(allCalls()).toBe(0);
  });
});

describe("syncBankTrackingQuantity: absolute quantity on a live subscription", () => {
  it("updates the existing bank item to the absolute count and mirrors it to the DB", async () => {
    h.billing.state = state({ bankTrackingItemId: "si_bank", onbeperktItemId: "si_onb" });
    h.billing.count = 2;
    h.client.subscriptions.retrieve = vi.fn(async () =>
      mockSubscription({
        items: { data: [mockItem("si_onb", ONBEPERKT, 1), mockItem("si_bank", BANK, 2)] },
      })
    );
    h.results.push([{ userId: "u1" }]);

    await syncBankTrackingQuantity("u1");

    expect(h.client.subscriptionItems.update).toHaveBeenCalledTimes(1);
    const [itemId, params, options] = h.client.subscriptionItems.update.mock.calls[0];
    expect(itemId).toBe("si_bank");
    expect(params).toMatchObject({ quantity: 2, proration_behavior: "create_prorations" });
    // Serialised idempotency keys have bitten this codebase before: assert it is
    // a string, not an object that would reach Stripe as [object Object].
    expect(typeof options.idempotencyKey).toBe("string");

    expect(h.upserted[0]).toMatchObject({ bankTrackingQuantity: 2, bankTrackingItemId: "si_bank" });
  });

  it("creates the bank item when the subscription has none yet", async () => {
    h.billing.state = state({ onbeperktItemId: "si_onb" });
    h.billing.count = 1;
    h.results.push([{ userId: "u1" }]);

    await syncBankTrackingQuantity("u1");

    expect(h.client.subscriptionItems.create).toHaveBeenCalledTimes(1);
    const [params] = h.client.subscriptionItems.create.mock.calls[0];
    expect(params).toMatchObject({
      subscription: "sub_test",
      price: BANK,
      quantity: 1,
      proration_behavior: "create_prorations",
    });
    expect(h.client.subscriptionItems.update).not.toHaveBeenCalled();
  });

  it("removes the bank item at zero when Onbeperkt is also on the subscription", async () => {
    h.billing.state = state({ bankTrackingItemId: "si_bank", onbeperktItemId: "si_onb" });
    h.billing.count = 0;
    h.results.push([{ userId: "u1" }]);

    await syncBankTrackingQuantity("u1");

    expect(h.client.subscriptionItems.del).toHaveBeenCalledTimes(1);
    const [itemId, params] = h.client.subscriptionItems.del.mock.calls[0];
    expect(itemId).toBe("si_bank");
    expect(params).toMatchObject({ proration_behavior: "create_prorations" });
    expect(h.client.subscriptions.cancel).not.toHaveBeenCalled();
  });

  it("cancels the subscription at zero when the bank item is the only item", async () => {
    h.billing.state = state({ bankTrackingItemId: "si_bank", onbeperktItemId: null });
    h.billing.count = 0;
    h.results.push([{ userId: "u1" }]);

    await syncBankTrackingQuantity("u1");

    expect(h.client.subscriptions.cancel).toHaveBeenCalledWith("sub_test");
    expect(h.client.subscriptionItems.del).not.toHaveBeenCalled();
  });

  it("does not cancel a subscription younger than the grace window", async () => {
    h.billing.state = state({ bankTrackingItemId: "si_bank", onbeperktItemId: null });
    h.billing.count = 0;
    h.client.subscriptions.retrieve = vi.fn(async () =>
      mockSubscription({
        created: Math.floor(Date.now() / 1000) - 3600,
        items: { data: [mockItem("si_bank", BANK, 1)] },
      })
    );

    await syncBankTrackingQuantity("u1", { graceHours: 24 });

    expect(h.client.subscriptions.cancel).not.toHaveBeenCalled();
    expect(h.client.subscriptionItems.del).not.toHaveBeenCalled();
  });

  it("cancels a subscription older than the grace window", async () => {
    h.billing.state = state({ bankTrackingItemId: "si_bank", onbeperktItemId: null });
    h.billing.count = 0;
    h.results.push([{ userId: "u1" }]);

    await syncBankTrackingQuantity("u1", { graceHours: 24 });

    expect(h.client.subscriptions.cancel).toHaveBeenCalledWith("sub_test");
  });

  it("is a no-op at zero when there is no bank item to remove", async () => {
    h.billing.state = state({ bankTrackingItemId: null, onbeperktItemId: "si_onb" });
    h.billing.count = 0;

    await syncBankTrackingQuantity("u1");

    expect(allCalls()).toBe(0);
  });
});

describe("syncBankTrackingQuantity: no live subscription", () => {
  it("creates a bank-only subscription when the customer has a saved payment method", async () => {
    h.billing.state = state({ hasLiveSubscription: false, status: "canceled", stripeSubscriptionId: null });
    h.billing.count = 1;
    h.client.customers.retrieve = vi.fn(async () => ({
      id: "cus_test",
      object: "customer",
      invoice_settings: { default_payment_method: "pm_123" },
    }));
    h.client.subscriptions.create = vi.fn(async () =>
      mockSubscription({ items: { data: [mockItem("si_bank", BANK, 1)] } })
    );
    h.results.push([{ userId: "u1" }]);

    await syncBankTrackingQuantity("u1");

    expect(h.client.subscriptions.create).toHaveBeenCalledTimes(1);
    const [params] = h.client.subscriptions.create.mock.calls[0];
    expect(params).toMatchObject({
      customer: "cus_test",
      items: [{ price: BANK, quantity: 1 }],
      default_tax_rates: ["txr_be21"],
      metadata: { userId: "u1" },
      payment_behavior: "error_if_incomplete",
    });
  });

  it("warns and does nothing when the customer has no saved payment method", async () => {
    h.billing.state = state({ hasLiveSubscription: false, status: null, stripeSubscriptionId: null });
    h.billing.count = 1;

    await syncBankTrackingQuantity("u1");

    expect(h.client.subscriptions.create).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(String(warnSpy.mock.calls[0][0])).toContain("[Billing]");
  });
});

describe("syncBankTrackingQuantity: failures never break the bank flow", () => {
  it("catches a Stripe error, logs only its message, and resolves", async () => {
    h.billing.state = state({ bankTrackingItemId: "si_bank", onbeperktItemId: "si_onb" });
    h.billing.count = 2;
    const stripeError = Object.assign(new Error("No such subscription item"), {
      response: { request: { options: { headers: { Authorization: "Bearer sk_test_secret" } } } },
    });
    h.client.subscriptionItems.update = vi.fn(async () => {
      throw stripeError;
    });

    await expect(syncBankTrackingQuantity("u1")).resolves.toBeUndefined();

    expect(errorSpy).toHaveBeenCalledTimes(1);
    const logged = String(errorSpy.mock.calls[0][0]);
    expect(logged).toContain("[Billing]");
    expect(logged).toContain("No such subscription item");
    expect(logged).not.toContain("sk_test_secret");
    expect(errorSpy.mock.calls[0]).toHaveLength(1);
  });
});

describe("applySubscriptionToAccount", () => {
  it("mirrors status, item ids, quantity, period end and the cancel flag", async () => {
    h.results.push([{ userId: "u1" }]);
    const sub = mockSubscription({
      id: "sub_abc",
      status: "past_due",
      cancel_at_period_end: true,
      items: {
        data: [mockItem("si_onb", ONBEPERKT, 1, 1800000000), mockItem("si_bank", BANK, 3, 1800000000)],
      },
    });

    const userId = await applySubscriptionToAccount(sub as never);

    expect(userId).toBe("u1");
    expect(h.upserted[0]).toMatchObject({
      stripeSubscriptionId: "sub_abc",
      subscriptionStatus: "past_due",
      onbeperktItemId: "si_onb",
      bankTrackingItemId: "si_bank",
      bankTrackingQuantity: 3,
      cancelAtPeriodEnd: true,
    });
    expect((h.upserted[0].currentPeriodEnd as Date).getTime()).toBe(1800000000 * 1000);
  });

  it("writes quantity 0 and a null item id when there is no bank item", async () => {
    h.results.push([{ userId: "u1" }]);
    const sub = mockSubscription({ items: { data: [mockItem("si_onb", ONBEPERKT, 1)] } });

    await applySubscriptionToAccount(sub as never);

    expect(h.upserted[0]).toMatchObject({ bankTrackingQuantity: 0, bankTrackingItemId: null });
  });

  it("falls back to metadata.userId when no row carries that customer id", async () => {
    h.results.push([]);
    const sub = mockSubscription({
      customer: "cus_unknown",
      metadata: { userId: "u-meta" },
      items: { data: [mockItem("si_bank", BANK, 1)] },
    });

    const userId = await applySubscriptionToAccount(sub as never);

    expect(userId).toBe("u-meta");
    expect(h.inserted[0]).toMatchObject({ userId: "u-meta", stripeCustomerId: "cus_unknown" });
  });

  it("returns null and writes nothing when the subscription maps to no user", async () => {
    h.results.push([]);
    const sub = mockSubscription({ customer: "cus_unknown", metadata: {} });

    const userId = await applySubscriptionToAccount(sub as never);

    expect(userId).toBeNull();
    expect(h.inserted).toHaveLength(0);
    expect(h.upserted).toHaveLength(0);
  });

  it("accepts an expanded customer object and stores its id", async () => {
    h.results.push([{ userId: "u1" }]);
    const sub = mockSubscription({
      customer: { id: "cus_expanded", object: "customer" },
      items: { data: [mockItem("si_bank", BANK, 1)] },
    });

    await applySubscriptionToAccount(sub as never);

    expect(h.upserted[0]).toMatchObject({ stripeCustomerId: "cus_expanded" });
  });
});

describe("ensureStripeCustomer", () => {
  it("returns the stored customer id without calling Stripe", async () => {
    h.results.push([{ stripeCustomerId: "cus_stored" }]);

    const id = await ensureStripeCustomer("u1");

    expect(id).toBe("cus_stored");
    expect(h.client.customers.create).not.toHaveBeenCalled();
  });

  it("creates the customer once with the stored email and the user id in metadata", async () => {
    h.results.push([]);
    h.results.push([{ email: "landlord@example.com", name: "Jos" }]);
    h.client.customers.create = vi.fn(async () => ({ id: "cus_new", object: "customer" }));

    const id = await ensureStripeCustomer("u1");

    expect(id).toBe("cus_new");
    const [params, options] = h.client.customers.create.mock.calls[0];
    expect(params).toMatchObject({
      email: "landlord@example.com",
      name: "Jos",
      metadata: { userId: "u1" },
    });
    expect(options.idempotencyKey).toBe("customer-u1");
    expect(h.inserted[0]).toMatchObject({ userId: "u1", stripeCustomerId: "cus_new" });
  });
});

describe("createCheckoutSession", () => {
  it("builds the Onbeperkt session from server-side prices and the stored customer", async () => {
    h.results.push([{ stripeCustomerId: "cus_test" }]);
    h.billing.count = 0;

    const { url } = await createCheckoutSession("u1", "onbeperkt", "nl");

    expect(url).toContain("checkout.stripe.com");
    const [params, options] = h.client.checkout.sessions.create.mock.calls[0];
    expect(params.mode).toBe("subscription");
    expect(params.customer).toBe("cus_test");
    expect(params.client_reference_id).toBe("u1");
    expect(params.line_items).toEqual([{ price: ONBEPERKT, quantity: 1 }]);
    expect(params.subscription_data).toMatchObject({
      default_tax_rates: ["txr_be21"],
      metadata: { userId: "u1" },
    });
    expect(params.tax_id_collection).toEqual({ enabled: true });
    expect(params.customer_update).toEqual({ address: "auto", name: "auto" });
    expect(params.locale).toBe("nl");
    expect(params.success_url).toBe("https://app.example.com/settings?tab=billing&checkout=success");
    expect(params.cancel_url).toBe("https://app.example.com/settings?tab=billing&checkout=cancelled");
    expect(typeof options.idempotencyKey).toBe("string");
    expect(Object.keys(params)).not.toContain("payment_method_types");
    expect(Object.keys(params)).not.toContain("customer_email");
  });

  it("adds the monitored accounts as a second line item", async () => {
    h.results.push([{ stripeCustomerId: "cus_test" }]);
    h.billing.count = 4;

    await createCheckoutSession("u1", "onbeperkt", "fr");

    const [params] = h.client.checkout.sessions.create.mock.calls[0];
    expect(params.line_items).toEqual([
      { price: ONBEPERKT, quantity: 1 },
      { price: BANK, quantity: 4 },
    ]);
  });

  it("builds the bank tracking session with at least one unit and the bank return urls", async () => {
    h.results.push([{ stripeCustomerId: "cus_test" }]);
    h.billing.count = 0;

    await createCheckoutSession("u1", "bank_tracking", "de");

    const [params] = h.client.checkout.sessions.create.mock.calls[0];
    expect(params.line_items).toEqual([{ price: BANK, quantity: 1 }]);
    expect(params.success_url).toBe("https://app.example.com/bank-connections/connect?billing=ok");
    expect(params.cancel_url).toBe("https://app.example.com/bank-connections?billing=cancelled");
    expect(params.metadata).toMatchObject({ intent: "bank_tracking" });
  });

  it("falls back to the automatic locale for an unsupported language", async () => {
    h.results.push([{ stripeCustomerId: "cus_test" }]);

    await createCheckoutSession("u1", "onbeperkt", "es");

    const [params] = h.client.checkout.sessions.create.mock.calls[0];
    expect(params.locale).toBe("auto");
  });
});

describe("createPortalSession and setCancelAtPeriodEnd", () => {
  it("opens the portal for the stored customer", async () => {
    process.env.STRIPE_PORTAL_CONFIGURATION_ID = "bpc_test";

    const { url } = await createPortalSession("u1", "nl");

    expect(url).toContain("billing.stripe.com");
    const [params] = h.client.billingPortal.sessions.create.mock.calls[0];
    expect(params).toMatchObject({
      customer: "cus_test",
      return_url: "https://app.example.com/settings?tab=billing",
      configuration: "bpc_test",
      locale: "nl",
    });
    delete process.env.STRIPE_PORTAL_CONFIGURATION_ID;
  });

  it("throws NO_CUSTOMER when the account has no Stripe customer", async () => {
    h.billing.state = state({ stripeCustomerId: null });

    await expect(createPortalSession("u1", "nl")).rejects.toBeInstanceOf(BillingStripeError);
    expect(h.client.billingPortal.sessions.create).not.toHaveBeenCalled();
  });

  it("sets cancel_at_period_end and mirrors the returned subscription", async () => {
    h.client.subscriptions.update = vi.fn(async () =>
      mockSubscription({
        cancel_at_period_end: true,
        items: { data: [mockItem("si_onb", ONBEPERKT, 1)] },
      })
    );
    h.results.push([{ userId: "u1" }]);

    await setCancelAtPeriodEnd("u1", true);

    const [subId, params, options] = h.client.subscriptions.update.mock.calls[0];
    expect(subId).toBe("sub_test");
    expect(params).toEqual({ cancel_at_period_end: true });
    expect(typeof options.idempotencyKey).toBe("string");
    expect(h.upserted[0]).toMatchObject({ cancelAtPeriodEnd: true });
  });

  it("throws NO_SUBSCRIPTION when there is nothing to cancel", async () => {
    h.billing.state = state({ stripeSubscriptionId: null });

    await expect(setCancelAtPeriodEnd("u1", true)).rejects.toBeInstanceOf(BillingStripeError);
  });
});
