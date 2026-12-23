/**
 * Route tests for the session-only /billing router (BILL-01, BILL-06).
 *
 * Four things must hold, and each is pinned here:
 *
 * 1. Plan state is read, never granted. Every handler derives the account from
 *    c.get("userId") and nothing else, so a property manager acting on a
 *    landlord's property cannot bill or read the landlord's account
 *    (the cross-landlord IDOR class this codebase already shipped once).
 * 2. A Personal Access Token cannot start a purchase: the four POST routes are
 *    browser-session only and touch no Stripe function when tokenId is set.
 * 3. A self-hosted install (billing not configured) reports enabled false with
 *    no limits and refuses the write routes, instead of calling a Stripe client
 *    that cannot be built.
 * 4. A Stripe failure never reaches the browser: the response is a generic 502
 *    and the provider message stays in the server log.
 *
 * The plan helper, the Stripe-facing layer and the database are all mocked, so
 * no test here makes a network call or needs a schema.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Hono } from "hono";

const h = vi.hoisted(() => {
  class BillingStripeError extends Error {
    readonly code: "NO_CUSTOMER" | "NO_SUBSCRIPTION" | "DISABLED";
    constructor(code: "NO_CUSTOMER" | "NO_SUBSCRIPTION" | "DISABLED") {
      super(`Billing operation not possible: ${code}`);
      this.name = "BillingStripeError";
      this.code = code;
    }
  }

  return {
    BillingStripeError,
    enabled: true,
    state: {} as Record<string, unknown>,
    property: { allowed: true, count: 0, limit: null } as {
      allowed: boolean;
      count: number;
      limit: number | null;
    },
    sms: { allowed: true, reason: null, used: 0, limit: null } as {
      allowed: boolean;
      reason: "plan" | "limit" | null;
      used: number;
      limit: number | null;
    },
    // FIFO of select() results, used for the users.locale lookup.
    results: [] as unknown[][],
    getBillingState: vi.fn(),
    canAddProperty: vi.fn(),
    getSmsAllowance: vi.fn(),
    createCheckoutSession: vi.fn(),
    addOnbeperktItem: vi.fn(),
    createPortalSession: vi.fn(),
    setCancelAtPeriodEnd: vi.fn(),
  };
});

vi.mock("../../lib/billing", () => ({
  isBillingEnabled: () => h.enabled,
  getBillingState: h.getBillingState,
  canAddProperty: h.canAddProperty,
  getSmsAllowance: h.getSmsAllowance,
  isUnlimited: (s: Record<string, unknown>) =>
    !s.enabled || !!s.exempt || s.plan === "onbeperkt",
}));

vi.mock("../../lib/billingStripe", () => ({
  BillingStripeError: h.BillingStripeError,
  createCheckoutSession: h.createCheckoutSession,
  addOnbeperktItem: h.addOnbeperktItem,
  createPortalSession: h.createPortalSession,
  setCancelAtPeriodEnd: h.setCancelAtPeriodEnd,
}));

vi.mock("@rentular/db", () => {
  const makeSelect = () => {
    const b: Record<string, unknown> = {};
    for (const m of ["from", "where", "limit", "leftJoin", "innerJoin"]) {
      b[m] = () => b;
    }
    b.then = (resolve: (v: unknown) => unknown, reject?: (r: unknown) => unknown) =>
      Promise.resolve(h.results.shift() ?? []).then(resolve, reject);
    return b;
  };
  return {
    getDb: vi.fn(() => ({ select: () => makeSelect() })),
    users: { id: "id", locale: "locale", __table: "users" },
  };
});

vi.mock("drizzle-orm", () => ({
  eq: vi.fn((...args: unknown[]) => ({ op: "eq", args })),
  and: vi.fn((...args: unknown[]) => ({ op: "and", args })),
}));

// Loaded through a non-literal specifier so tsc stays green before the file
// exists (this test is written RED, ahead of the router).
const routerSpec: string = "../billing";

function makeState(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    enabled: true,
    exempt: false,
    plan: "free",
    status: null,
    stripeCustomerId: "cus_test",
    stripeSubscriptionId: null,
    onbeperktItemId: null,
    bankTrackingItemId: null,
    bankTrackingQuantity: 0,
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    hasLiveSubscription: false,
    ...over,
  };
}

async function buildApp(userId: string | null, tokenId: string | null = null) {
  const mod: Record<string, unknown> = await import(routerSpec);
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("userId", userId);
    c.set("tokenId", tokenId);
    await next();
  });
  app.route("/billing", mod.billingRouter as Hono);
  return app;
}

function post(app: Hono, path: string, body?: Record<string, unknown>) {
  return app.request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
}

/** Every Stripe-facing function this router may call. */
function stripeFns() {
  return [
    h.createCheckoutSession,
    h.addOnbeperktItem,
    h.createPortalSession,
    h.setCancelAtPeriodEnd,
  ];
}

function expectNoStripeCalls() {
  for (const fn of stripeFns()) expect(fn).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.resetModules();
  h.enabled = true;
  h.results = [[{ locale: "nl" }]];
  h.state = makeState();
  h.property = { allowed: true, count: 0, limit: null };
  h.sms = { allowed: true, reason: null, used: 0, limit: null };
  for (const fn of stripeFns()) fn.mockReset();
  h.getBillingState.mockReset();
  h.canAddProperty.mockReset();
  h.getSmsAllowance.mockReset();
  h.getBillingState.mockImplementation(async () => h.state);
  h.canAddProperty.mockImplementation(async () => h.property);
  h.getSmsAllowance.mockImplementation(async () => h.sms);
  h.createCheckoutSession.mockResolvedValue({ url: "https://checkout.stripe.com/c/pay/cs_1" });
  h.createPortalSession.mockResolvedValue({ url: "https://billing.stripe.com/p/session/bps_1" });
  h.addOnbeperktItem.mockResolvedValue(undefined);
  h.setCancelAtPeriodEnd.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("GET /billing/status (BILL-06)", () => {
  it("reports disabled with no limits when billing is not configured", async () => {
    h.enabled = false;
    h.state = makeState({ enabled: false, stripeCustomerId: null });
    h.property = { allowed: true, count: 0, limit: null };
    h.sms = { allowed: true, reason: null, used: 0, limit: null };

    const app = await buildApp("user-A");
    const res = await app.request("/billing/status");
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.data.enabled).toBe(false);
    expect(body.data.unlimited).toBe(true);
    expect(body.data.propertyLimit).toBeNull();
    expect(body.data.smsAllowed).toBe(true);
    expect(body.data.smsLimit).toBeNull();
    expect(body.data.hasCustomer).toBe(false);
    expectNoStripeCalls();
  });

  it("reports the free plan usage and the SMS plan block", async () => {
    h.property = { allowed: true, count: 2, limit: 3 };
    h.sms = { allowed: false, reason: "plan", used: 0, limit: 50 };

    const app = await buildApp("user-A");
    const res = await app.request("/billing/status");
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.plan).toBe("free");
    expect(body.data.unlimited).toBe(false);
    expect(body.data.propertyCount).toBe(2);
    expect(body.data.propertyLimit).toBe(3);
    expect(body.data.smsAllowed).toBe(false);
    expect(body.data.smsReason).toBe("plan");
    expect(body.data.smsLimit).toBe(50);
    expect(body.data.currentPeriodEnd).toBeNull();
    expect(body.data.prices).toEqual({ onbeperktEur: 19, bankTrackingEur: 5, vatPercent: 21 });
  });

  it("serialises the period end as an ISO string on Onbeperkt", async () => {
    h.state = makeState({
      plan: "onbeperkt",
      status: "active",
      hasLiveSubscription: true,
      stripeSubscriptionId: "sub_1",
      onbeperktItemId: "si_onbeperkt",
      bankTrackingQuantity: 2,
      cancelAtPeriodEnd: true,
      currentPeriodEnd: new Date("2027-03-01T00:00:00.000Z"),
    });
    h.sms = { allowed: true, reason: null, used: 7, limit: 50 };

    const app = await buildApp("user-A");
    const body = await (await app.request("/billing/status")).json();

    expect(body.data.plan).toBe("onbeperkt");
    expect(body.data.unlimited).toBe(true);
    expect(body.data.status).toBe("active");
    expect(body.data.hasLiveSubscription).toBe(true);
    expect(body.data.cancelAtPeriodEnd).toBe(true);
    expect(body.data.currentPeriodEnd).toBe("2027-03-01T00:00:00.000Z");
    expect(body.data.bankTrackingQuantity).toBe(2);
    expect(body.data.smsUsed).toBe(7);
  });

  it("returns 401 when unauthenticated", async () => {
    const app = await buildApp(null);
    const res = await app.request("/billing/status");
    expect(res.status).toBe(401);
    expect(h.getBillingState).not.toHaveBeenCalled();
  });
});

describe("POST /billing/checkout", () => {
  it("returns the Checkout url for a free account and passes the caller's locale", async () => {
    const app = await buildApp("user-A");
    const res = await post(app, "/billing/checkout", { intent: "onbeperkt" });

    expect(res.status).toBe(200);
    expect((await res.json()).data.url).toBe("https://checkout.stripe.com/c/pay/cs_1");
    expect(h.createCheckoutSession).toHaveBeenCalledWith("user-A", "onbeperkt", "nl");
  });

  it("falls back to en when the account has no locale", async () => {
    h.results = [[]];
    const app = await buildApp("user-A");
    await post(app, "/billing/checkout", { intent: "bank_tracking" });
    expect(h.createCheckoutSession).toHaveBeenCalledWith("user-A", "bank_tracking", "en");
  });

  it("returns 503 BILLING_DISABLED without touching Stripe when billing is off", async () => {
    h.enabled = false;
    h.state = makeState({ enabled: false });

    const app = await buildApp("user-A");
    const res = await post(app, "/billing/checkout", { intent: "onbeperkt" });

    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("BILLING_DISABLED");
    expectNoStripeCalls();
  });

  it("returns 400 BILLING_EXEMPT for an exempt account without touching Stripe", async () => {
    h.state = makeState({ exempt: true });

    const app = await buildApp("user-A");
    const res = await post(app, "/billing/checkout", { intent: "onbeperkt" });

    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("BILLING_EXEMPT");
    expectNoStripeCalls();
  });

  it("adds the Onbeperkt item to an existing bank-only subscription", async () => {
    h.state = makeState({
      status: "active",
      hasLiveSubscription: true,
      stripeSubscriptionId: "sub_1",
      bankTrackingItemId: "si_bank",
      bankTrackingQuantity: 1,
    });

    const app = await buildApp("user-A");
    const res = await post(app, "/billing/checkout", { intent: "onbeperkt" });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(h.addOnbeperktItem).toHaveBeenCalledWith("user-A");
    expect(h.createCheckoutSession).not.toHaveBeenCalled();
    expect(body.data.upgraded).toBe(true);
    expect(body.data.status.plan).toBe("free");
  });

  it("returns 409 ALREADY_ONBEPERKT when the plan is already paid for", async () => {
    h.state = makeState({
      plan: "onbeperkt",
      status: "active",
      hasLiveSubscription: true,
      stripeSubscriptionId: "sub_1",
      onbeperktItemId: "si_onbeperkt",
    });

    const app = await buildApp("user-A");
    const res = await post(app, "/billing/checkout", { intent: "onbeperkt" });

    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("ALREADY_ONBEPERKT");
    expectNoStripeCalls();
  });

  it("rejects an unknown intent with 400 and calls no Stripe function", async () => {
    const app = await buildApp("user-A");
    const res = await post(app, "/billing/checkout", { intent: "professional" });
    expect(res.status).toBe(400);
    expectNoStripeCalls();
  });

  it("ignores a price or a customer supplied in the body", async () => {
    const app = await buildApp("user-A");
    const res = await post(app, "/billing/checkout", {
      intent: "onbeperkt",
      price: "price_free",
      customer: "cus_victim",
      customer_email: "victim@example.com",
    });

    expect(res.status).toBe(200);
    expect(h.createCheckoutSession).toHaveBeenCalledWith("user-A", "onbeperkt", "nl");
    expect(h.createCheckoutSession).toHaveBeenCalledTimes(1);
  });
});

describe("POST /billing/* is browser-session only (T-12-16)", () => {
  it.each(["checkout", "portal", "cancel", "resume"])(
    "refuses a Personal Access Token on /%s with 403 and calls no Stripe function",
    async (route) => {
      const app = await buildApp("user-A", "tok-1");
      const res = await post(
        app,
        `/billing/${route}`,
        route === "checkout" ? { intent: "onbeperkt" } : undefined,
      );

      expect(res.status).toBe(403);
      expectNoStripeCalls();
    },
  );

  it("still lets a token read the status", async () => {
    const app = await buildApp("user-A", "tok-1");
    const res = await app.request("/billing/status");
    expect(res.status).toBe(200);
  });
});

describe("POST /billing/portal", () => {
  it("returns the portal url", async () => {
    const app = await buildApp("user-A");
    const res = await post(app, "/billing/portal");

    expect(res.status).toBe(200);
    expect((await res.json()).data.url).toBe("https://billing.stripe.com/p/session/bps_1");
    expect(h.createPortalSession).toHaveBeenCalledWith("user-A", "nl");
  });

  it("returns 404 NO_CUSTOMER when the account never reached Stripe", async () => {
    h.createPortalSession.mockRejectedValue(new h.BillingStripeError("NO_CUSTOMER"));

    const app = await buildApp("user-A");
    const res = await post(app, "/billing/portal");

    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("NO_CUSTOMER");
  });
});

describe("POST /billing/cancel and /billing/resume (D-16)", () => {
  it("cancels at period end and answers with the refreshed status", async () => {
    h.state = makeState({
      plan: "onbeperkt",
      status: "active",
      hasLiveSubscription: true,
      stripeSubscriptionId: "sub_1",
      onbeperktItemId: "si_onbeperkt",
      cancelAtPeriodEnd: true,
      currentPeriodEnd: new Date("2027-03-01T00:00:00.000Z"),
    });

    const app = await buildApp("user-A");
    const res = await post(app, "/billing/cancel");
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(h.setCancelAtPeriodEnd).toHaveBeenCalledWith("user-A", true);
    expect(body.data.cancelAtPeriodEnd).toBe(true);
    expect(body.data.currentPeriodEnd).toBe("2027-03-01T00:00:00.000Z");
  });

  it("resumes a scheduled cancellation", async () => {
    const app = await buildApp("user-A");
    const res = await post(app, "/billing/resume");

    expect(res.status).toBe(200);
    expect(h.setCancelAtPeriodEnd).toHaveBeenCalledWith("user-A", false);
  });

  it("returns 404 NO_SUBSCRIPTION when there is nothing to cancel", async () => {
    h.setCancelAtPeriodEnd.mockRejectedValue(new h.BillingStripeError("NO_SUBSCRIPTION"));

    const app = await buildApp("user-A");
    const res = await post(app, "/billing/cancel");

    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("NO_SUBSCRIPTION");
  });
});

describe("a Stripe failure never reaches the browser (T-12-18)", () => {
  it("answers 502 with a generic message and keeps the provider text in the log", async () => {
    const logged: unknown[][] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(args);
    });
    h.createCheckoutSession.mockRejectedValue(
      new Error("No such price: 'price_live_abc123' for customer cus_secret"),
    );

    const app = await buildApp("user-A");
    const res = await post(app, "/billing/checkout", { intent: "onbeperkt" });
    const text = await res.text();

    expect(res.status).toBe(502);
    expect(text).not.toContain("price_live_abc123");
    expect(text).not.toContain("cus_secret");
    expect(JSON.parse(text).error).toBe("Billing provider error");
    expect(logged.length).toBeGreaterThan(0);
    // One string argument only: a Stripe error object carries the bearer token
    // in err.response.request.options.headers.
    expect(logged[0]).toHaveLength(1);
    expect(String(logged[0][0])).toContain("[Billing]");
    expect(String(logged[0][0])).toContain("price_live_abc123");
  });
});

describe("a property manager cannot bill or read the landlord's account (T-12-16, IDOR)", () => {
  it("bills the acting manager, never an owner id taken from the body", async () => {
    // manager-B administers owner-1's properties. The request tries to pass the
    // landlord's id in every shape a handler might be tempted to read.
    const app = await buildApp("manager-B");
    const res = await post(app, "/billing/checkout", {
      intent: "onbeperkt",
      userId: "owner-1",
      ownerId: "owner-1",
      accountId: "owner-1",
    });

    expect(res.status).toBe(200);
    expect(h.createCheckoutSession).toHaveBeenCalledTimes(1);
    expect(h.createCheckoutSession).toHaveBeenCalledWith("manager-B", "onbeperkt", "nl");
    const billedIds = h.createCheckoutSession.mock.calls.map((call) => call[0]);
    expect(billedIds).not.toContain("owner-1");
  });

  it("reads the acting manager's plan, never the landlord's, even with ?userId=", async () => {
    const app = await buildApp("manager-B");
    const res = await app.request("/billing/status?userId=owner-1&ownerId=owner-1");

    expect(res.status).toBe(200);
    for (const fn of [h.getBillingState, h.canAddProperty, h.getSmsAllowance]) {
      expect(fn).toHaveBeenCalled();
      for (const call of fn.mock.calls) {
        expect(call[0]).toBe("manager-B");
      }
    }
  });

  it.each(["portal", "cancel", "resume"])(
    "acts on the manager's own subscription on /%s",
    async (route) => {
      const app = await buildApp("manager-B");
      const res = await post(app, `/billing/${route}`, { userId: "owner-1" });

      expect(res.status).toBe(200);
      const fn = route === "portal" ? h.createPortalSession : h.setCancelAtPeriodEnd;
      expect(fn).toHaveBeenCalledTimes(1);
      expect(fn.mock.calls[0][0]).toBe("manager-B");
    },
  );
});
