/**
 * A fake Stripe client for unit tests.
 *
 * Only the subset lib/billingStripe.ts actually uses is modelled. Every method
 * is a vi.fn with a resolved default, so a test states only the responses it
 * cares about and asserts on the recorded call arguments.
 *
 * Wiring, because vi.mock factories are hoisted above imports: keep the client
 * in a holder object and let the factory read it lazily.
 *
 *   const h = vi.hoisted(() => ({ client: null as unknown as StripeMock }));
 *   vi.mock("../stripe", () => ({ getStripeClient: () => h.client }));
 *   beforeEach(() => { installStripeMock(h); });
 */

import { vi } from "vitest";

export interface StripeMock {
  customers: {
    create: ReturnType<typeof vi.fn>;
    retrieve: ReturnType<typeof vi.fn>;
  };
  checkout: {
    sessions: { create: ReturnType<typeof vi.fn> };
  };
  billingPortal: {
    sessions: { create: ReturnType<typeof vi.fn> };
  };
  subscriptions: {
    retrieve: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    cancel: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
  };
  subscriptionItems: {
    create: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    del: ReturnType<typeof vi.fn>;
  };
}

/** A subscription item as the mirror reads it: id, price id, quantity, period end. */
export function mockItem(
  id: string,
  priceId: string,
  quantity = 1,
  currentPeriodEnd = 1793000000
): Record<string, unknown> {
  return {
    id,
    object: "subscription_item",
    price: { id: priceId, object: "price" },
    quantity,
    current_period_end: currentPeriodEnd,
  };
}

/** A subscription shaped like the API version in use (period end on the items). */
export function mockSubscription(
  over: Record<string, unknown> = {}
): Record<string, unknown> {
  const items = (over.items as { data?: unknown[] })?.data ?? [];
  return {
    id: "sub_test",
    object: "subscription",
    customer: "cus_test",
    status: "active",
    cancel_at_period_end: false,
    created: Math.floor(Date.now() / 1000) - 90 * 24 * 3600,
    metadata: {},
    ...over,
    items: { object: "list", data: items },
  };
}

/**
 * Build the fake client. `overrides` replaces whole resource groups, so a test
 * can swap one method without rebuilding the rest.
 */
export function makeStripeMock(overrides: Partial<StripeMock> = {}): StripeMock {
  const base: StripeMock = {
    customers: {
      create: vi.fn(async () => ({ id: "cus_test", object: "customer" })),
      retrieve: vi.fn(async () => ({
        id: "cus_test",
        object: "customer",
        invoice_settings: { default_payment_method: null },
      })),
    },
    checkout: {
      sessions: {
        create: vi.fn(async () => ({
          id: "cs_test",
          object: "checkout.session",
          url: "https://checkout.stripe.com/c/pay/cs_test",
        })),
      },
    },
    billingPortal: {
      sessions: {
        create: vi.fn(async () => ({
          id: "bps_test",
          object: "billing_portal.session",
          url: "https://billing.stripe.com/p/session/bps_test",
        })),
      },
    },
    subscriptions: {
      retrieve: vi.fn(async () => mockSubscription()),
      update: vi.fn(async () => mockSubscription()),
      cancel: vi.fn(async () => mockSubscription({ status: "canceled" })),
      create: vi.fn(async () => mockSubscription()),
    },
    subscriptionItems: {
      create: vi.fn(async () => mockItem("si_new", "price_bank", 1)),
      update: vi.fn(async () => mockItem("si_bank", "price_bank", 1)),
      del: vi.fn(async () => ({ id: "si_bank", object: "subscription_item", deleted: true })),
    },
  };

  return { ...base, ...overrides };
}

/** Holder the vi.mock factory reads from. */
export interface StripeMockHolder {
  client: StripeMock;
}

/** Put a fresh mock in the holder and hand it back for assertions. */
export function installStripeMock(
  holder: StripeMockHolder,
  overrides: Partial<StripeMock> = {}
): StripeMock {
  holder.client = makeStripeMock(overrides);
  return holder.client;
}
