/**
 * Unit tests for the plan-check helper (lib/billing.ts).
 *
 * Covers the single enablement switch (no Stripe environment means no limits
 * anywhere), the per-user exemption flag, the property and SMS gates, and the
 * calendar month boundary in the account's timezone.
 *
 * The database is mocked: a FIFO queue of result rows feeds a chainable fake
 * query builder, so each test states exactly what the select calls return.
 * Mirrors the mocking style of routes/__tests__/bankConnections.test.ts.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({
  results: [] as unknown[][],
}));

vi.mock("@rentular/db", () => {
  const makeBuilder = () => {
    const b: Record<string, unknown> = {};
    for (const m of ["from", "leftJoin", "innerJoin", "where", "limit", "orderBy", "groupBy"]) {
      b[m] = () => b;
    }
    b.then = (
      resolve: (value: unknown) => unknown,
      reject?: (reason: unknown) => unknown
    ) => Promise.resolve(h.results.shift() ?? []).then(resolve, reject);
    return b;
  };

  return {
    getDb: vi.fn(() => ({ select: () => makeBuilder() })),
    users: { id: "id", billingExempt: "billing_exempt", __table: "users" },
    billingAccounts: {
      userId: "user_id",
      stripeCustomerId: "stripe_customer_id",
      stripeSubscriptionId: "stripe_subscription_id",
      subscriptionStatus: "subscription_status",
      onbeperktItemId: "onbeperkt_item_id",
      bankTrackingItemId: "bank_tracking_item_id",
      bankTrackingQuantity: "bank_tracking_quantity",
      currentPeriodEnd: "current_period_end",
      cancelAtPeriodEnd: "cancel_at_period_end",
      __table: "billing_accounts",
    },
    properties: { ownerId: "owner_id", isArchived: "is_archived", __table: "properties" },
    communications: {
      ownerId: "owner_id",
      channel: "channel",
      status: "status",
      sentAt: "sent_at",
      queuedAt: "queued_at",
      __table: "communications",
    },
    bankConnections: { ownerId: "owner_id", status: "status", __table: "bank_connections" },
  };
});

vi.mock("drizzle-orm", () => ({
  eq: vi.fn((...args: unknown[]) => ({ op: "eq", args })),
  and: vi.fn((...args: unknown[]) => ({ op: "and", args })),
  or: vi.fn((...args: unknown[]) => ({ op: "or", args })),
  inArray: vi.fn((...args: unknown[]) => ({ op: "inArray", args })),
  gte: vi.fn((...args: unknown[]) => ({ op: "gte", args })),
  sql: vi.fn((strings: TemplateStringsArray) => ({ op: "sql", text: strings.join("?") })),
}));

import {
  LIVE_SUBSCRIPTION_STATUSES,
  SmsNotAllowedError,
  canAddProperty,
  countActiveOwnedProperties,
  countMonitoredAccounts,
  countSmsThisMonth,
  getBillingState,
  getSmsAllowance,
  isBillingEnabled,
  isUnlimited,
  logBillingBootState,
  monthStartInTz,
} from "../billing";

// Rows the join in getBillingState returns, with the billing columns null when
// the account has no billing_accounts row yet.
const userRow = (over: Record<string, unknown> = {}) => ({
  billingExempt: false,
  stripeCustomerId: null,
  stripeSubscriptionId: null,
  subscriptionStatus: null,
  onbeperktItemId: null,
  bankTrackingItemId: null,
  bankTrackingQuantity: null,
  currentPeriodEnd: null,
  cancelAtPeriodEnd: null,
  ...over,
});

const onbeperktRow = (status = "active") =>
  userRow({
    subscriptionStatus: status,
    onbeperktItemId: "si_onbeperkt",
    stripeCustomerId: "cus_1",
    stripeSubscriptionId: "sub_1",
    bankTrackingQuantity: 2,
  });

const queue = (...rows: unknown[][]) => {
  for (const r of rows) h.results.push(r);
};

const ENABLED = {
  STRIPE_SECRET_KEY: "sk_test_x",
  STRIPE_PRICE_ONBEPERKT: "price_onbeperkt",
  STRIPE_PRICE_BANK_TRACKING: "price_bank",
};

const originalEnv = { ...process.env };

function setEnv(values: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

beforeEach(() => {
  h.results.length = 0;
  setEnv({
    STRIPE_SECRET_KEY: undefined,
    STRIPE_PRICE_ONBEPERKT: undefined,
    STRIPE_PRICE_BANK_TRACKING: undefined,
  });
});

afterEach(() => {
  process.env = { ...originalEnv };
  vi.restoreAllMocks();
});

describe("isBillingEnabled", () => {
  it("is false with no Stripe secret key (self-hosted install)", () => {
    expect(isBillingEnabled()).toBe(false);
  });

  it("is false when the key is set but a price id is missing", () => {
    setEnv({ STRIPE_SECRET_KEY: "sk_test_x" });
    expect(isBillingEnabled()).toBe(false);

    setEnv({ STRIPE_PRICE_ONBEPERKT: "price_onbeperkt" });
    expect(isBillingEnabled()).toBe(false);

    setEnv({ STRIPE_PRICE_ONBEPERKT: undefined, STRIPE_PRICE_BANK_TRACKING: "price_bank" });
    expect(isBillingEnabled()).toBe(false);
  });

  it("is true only when the key and both price ids are set", () => {
    setEnv(ENABLED);
    expect(isBillingEnabled()).toBe(true);
  });
});

describe("logBillingBootState", () => {
  it("warns about a half-configured environment without printing the key", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    setEnv({ STRIPE_SECRET_KEY: "sk_test_secret_value" });

    logBillingBootState();

    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0]?.[0]);
    expect(message).toContain("[Billing]");
    expect(message).not.toContain("sk_test_secret_value");
  });

  it("logs disabled when nothing is configured", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    logBillingBootState();

    expect(warn).not.toHaveBeenCalled();
    expect(String(log.mock.calls[0]?.[0])).toContain("disabled");
  });
});

describe("getBillingState", () => {
  it("is the free plan when the account has no billing row", async () => {
    setEnv(ENABLED);
    queue([userRow()]);

    const state = await getBillingState("u1");

    expect(state).toMatchObject({
      enabled: true,
      exempt: false,
      plan: "free",
      status: null,
      hasLiveSubscription: false,
      bankTrackingQuantity: 0,
    });
  });

  it("reads the exemption flag from the user row", async () => {
    setEnv(ENABLED);
    queue([userRow({ billingExempt: true })]);

    expect(await getBillingState("u1")).toMatchObject({ exempt: true, plan: "free" });
  });

  it("is onbeperkt on an active subscription carrying the Onbeperkt item", async () => {
    setEnv(ENABLED);
    queue([onbeperktRow("active")]);

    expect(await getBillingState("u1")).toMatchObject({
      plan: "onbeperkt",
      status: "active",
      hasLiveSubscription: true,
      onbeperktItemId: "si_onbeperkt",
      bankTrackingQuantity: 2,
    });
  });

  it("keeps onbeperkt while Stripe retries a past_due subscription", async () => {
    setEnv(ENABLED);
    queue([onbeperktRow("past_due")]);

    expect(await getBillingState("u1")).toMatchObject({ plan: "onbeperkt", hasLiveSubscription: true });
    expect(LIVE_SUBSCRIPTION_STATUSES.has("past_due")).toBe(true);
  });

  it("drops to free once the subscription is canceled", async () => {
    setEnv(ENABLED);
    queue([onbeperktRow("canceled")]);

    expect(await getBillingState("u1")).toMatchObject({
      plan: "free",
      status: "canceled",
      hasLiveSubscription: false,
    });
  });

  it("is free for an unknown user id", async () => {
    setEnv(ENABLED);
    queue([]);

    expect(await getBillingState("nope")).toMatchObject({ plan: "free", exempt: false });
  });
});

describe("isUnlimited", () => {
  const base = {
    enabled: true,
    exempt: false,
    plan: "free" as const,
    status: null,
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    onbeperktItemId: null,
    bankTrackingItemId: null,
    bankTrackingQuantity: 0,
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    hasLiveSubscription: false,
  };

  it("is true when billing is off, when exempt, or on onbeperkt", () => {
    expect(isUnlimited({ ...base, enabled: false })).toBe(true);
    expect(isUnlimited({ ...base, exempt: true })).toBe(true);
    expect(isUnlimited({ ...base, plan: "onbeperkt" })).toBe(true);
    expect(isUnlimited(base)).toBe(false);
  });
});

describe("canAddProperty", () => {
  it("allows anything when billing is not configured", async () => {
    queue([userRow()]);

    expect(await canAddProperty("u1")).toEqual({ allowed: true, count: 0, limit: null });
    // No count query was needed.
    expect(h.results.length).toBe(0);
  });

  it("allows anything for an exempt account", async () => {
    setEnv(ENABLED);
    queue([userRow({ billingExempt: true })]);

    expect(await canAddProperty("u1")).toEqual({ allowed: true, count: 0, limit: null });
  });

  it("allows the third property on the free plan", async () => {
    setEnv(ENABLED);
    queue([userRow()], [{ n: 2 }]);

    expect(await canAddProperty("u1")).toEqual({ allowed: true, count: 2, limit: 3 });
  });

  it("refuses the fourth property on the free plan", async () => {
    setEnv(ENABLED);
    queue([userRow()], [{ n: 3 }]);

    expect(await canAddProperty("u1")).toEqual({ allowed: false, count: 3, limit: 3 });
  });

  it("refuses a bulk add that would cross the limit", async () => {
    setEnv(ENABLED);
    queue([userRow()], [{ n: 2 }]);

    expect(await canAddProperty("u1", 2)).toMatchObject({ allowed: false, count: 2 });
  });

  it("allows unlimited properties on onbeperkt", async () => {
    setEnv(ENABLED);
    queue([onbeperktRow()]);

    expect(await canAddProperty("u1")).toEqual({ allowed: true, count: 0, limit: null });
  });
});

describe("countActiveOwnedProperties", () => {
  it("filters archived rows out of the count", async () => {
    const { eq, and } = await import("drizzle-orm");
    queue([{ n: "4" }]);

    expect(await countActiveOwnedProperties("u1")).toBe(4);
    expect(and).toHaveBeenCalled();
    expect(vi.mocked(eq).mock.calls.some(([, value]) => value === false)).toBe(true);
  });

  it("is 0 when the count query returns nothing", async () => {
    queue([]);
    expect(await countActiveOwnedProperties("u1")).toBe(0);
  });
});

describe("getSmsAllowance", () => {
  it("allows SMS with no limit when billing is not configured", async () => {
    queue([userRow()]);

    expect(await getSmsAllowance("u1")).toEqual({ allowed: true, reason: null, used: 0, limit: null });
  });

  it("allows SMS with no limit for an exempt account", async () => {
    setEnv(ENABLED);
    queue([userRow({ billingExempt: true })]);

    expect(await getSmsAllowance("u1")).toEqual({ allowed: true, reason: null, used: 0, limit: null });
  });

  it("refuses SMS on the free plan with reason plan", async () => {
    setEnv(ENABLED);
    queue([userRow()]);

    expect(await getSmsAllowance("u1")).toEqual({
      allowed: false,
      reason: "plan",
      used: 0,
      limit: 50,
    });
  });

  it("allows the fiftieth SMS of the month on onbeperkt", async () => {
    setEnv(ENABLED);
    queue([onbeperktRow()], [{ n: 49 }]);

    expect(await getSmsAllowance("u1")).toEqual({
      allowed: true,
      reason: null,
      used: 49,
      limit: 50,
    });
  });

  it("refuses the fifty-first with reason limit", async () => {
    setEnv(ENABLED);
    queue([onbeperktRow()], [{ n: 50 }]);

    expect(await getSmsAllowance("u1")).toEqual({
      allowed: false,
      reason: "limit",
      used: 50,
      limit: 50,
    });
  });

  it("counts from local midnight on the first of the month", async () => {
    const { gte } = await import("drizzle-orm");
    setEnv(ENABLED);
    queue([onbeperktRow()], [{ n: 1 }]);

    await getSmsAllowance("u1", { now: new Date("2026-11-15T12:00:00Z") });

    const sinceValues = vi.mocked(gte).mock.calls.map(([, value]) => value);
    expect(sinceValues).toContainEqual(new Date("2026-10-31T23:00:00.000Z"));
  });
});

describe("countSmsThisMonth", () => {
  it("counts sent and queued rows by default", async () => {
    const { or } = await import("drizzle-orm");
    queue([{ n: 7 }]);

    expect(await countSmsThisMonth("u1", new Date("2026-11-01T00:00:00Z"), { sentOnly: false })).toBe(7);
    expect(or).toHaveBeenCalled();
  });

  it("excludes queued rows when sentOnly is set", async () => {
    const { or } = await import("drizzle-orm");
    vi.mocked(or).mockClear();
    queue([{ n: 3 }]);

    expect(await countSmsThisMonth("u1", new Date("2026-11-01T00:00:00Z"), { sentOnly: true })).toBe(3);
    expect(or).not.toHaveBeenCalled();
  });
});

describe("monthStartInTz", () => {
  it("returns the UTC instant of local midnight on the first, in winter", () => {
    expect(monthStartInTz(new Date("2026-11-15T12:00:00Z"), "Europe/Brussels").toISOString()).toBe(
      "2026-10-31T23:00:00.000Z"
    );
  });

  it("returns the UTC instant of local midnight on the first, in summer", () => {
    expect(monthStartInTz(new Date("2026-07-15T12:00:00Z"), "Europe/Brussels").toISOString()).toBe(
      "2026-06-30T22:00:00.000Z"
    );
  });

  it("is midnight on the first for UTC", () => {
    expect(monthStartInTz(new Date("2026-07-15T12:00:00Z"), "UTC").toISOString()).toBe(
      "2026-07-01T00:00:00.000Z"
    );
  });

  it("does not depend on the process timezone", () => {
    // An instant that is still the previous month in UTC but already the new
    // one in Brussels: the month start must follow the given zone, not TZ.
    expect(monthStartInTz(new Date("2026-10-31T23:30:00Z"), "Europe/Brussels").toISOString()).toBe(
      "2026-10-31T23:00:00.000Z"
    );
    expect(monthStartInTz(new Date("2026-10-31T23:30:00Z"), "UTC").toISOString()).toBe(
      "2026-10-01T00:00:00.000Z"
    );
  });
});

describe("SmsNotAllowedError", () => {
  it("carries the reason, the count and the limit", () => {
    const err = new SmsNotAllowedError("limit", 50, 50);

    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("SmsNotAllowedError");
    expect(err.reason).toBe("limit");
    expect(err.used).toBe(50);
    expect(err.limit).toBe(50);
    expect(err.message).toBe("SMS not allowed: limit");
    expect(new SmsNotAllowedError("plan").message).toBe("SMS not allowed: plan");
  });
});

describe("countMonitoredAccounts", () => {
  it("counts active and error connections, since an error keeps the consent live", async () => {
    const { inArray } = await import("drizzle-orm");
    queue([{ n: 2 }]);

    expect(await countMonitoredAccounts("u1")).toBe(2);
    expect(vi.mocked(inArray).mock.calls.some(([, values]) =>
      Array.isArray(values) && values.includes("active") && values.includes("error")
    )).toBe(true);
  });
});
