/**
 * BILL-03 / D-17: the manual "send reminder" path must not fail when the
 * landlord's plan does not cover SMS.
 *
 * Plan 12-06 made queueSms throw SmsNotAllowedError. The nightly worker loop
 * catches per payment, but sendManualReminder (POST /payments/.../remind) had
 * nothing between it and the caller, so a free-plan landlord pressing the
 * button on an SMS tenant got an error instead of a reminder. This exercises
 * the real reminderChannel with manualReminder on top of it, so the fallback is
 * proven through the call path the route actually uses rather than through a
 * mock of the dispatcher.
 *
 * No queue, no Redis, no provider: bullmq-backed modules and both providers are
 * mocked, the communications log runs against the fake database.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const queueEmail = vi.fn(async () => "email-job-1");
const queueSms = vi.fn(async () => "sms-job-1");
vi.mock("../../jobs/emailQueueWorker", () => ({ queueEmail }));
vi.mock("../../jobs/smsQueueWorker", () => ({ queueSms }));

const isSmsConfigured = vi.fn(() => true);
const normalizePhoneNumber = vi.fn((p: string) => (p.startsWith("0") ? `+32${p.slice(1)}` : p));
vi.mock("../../lib/sms", () => ({ isSmsConfigured, normalizePhoneNumber }));

const isWhatsAppConfigured = vi.fn(() => false);
const sendWhatsApp = vi.fn(async () => ({ id: "wa-1" }));
vi.mock("../../lib/whatsapp", () => ({ isWhatsAppConfigured, sendWhatsApp }));

/** Minimal stand-in for lib/billing, so the real one and its db import stay out. */
class SmsNotAllowedError extends Error {
  readonly reason: "plan" | "limit";
  readonly used: number;
  readonly limit: number;
  constructor(reason: "plan" | "limit", used = 0, limit = 50) {
    super(`SMS not allowed: ${reason}`);
    this.name = "SmsNotAllowedError";
    this.reason = reason;
    this.used = used;
    this.limit = limit;
  }
}
type Allowance = { allowed: boolean; reason: "plan" | "limit" | null; used: number; limit: number | null };
const ALLOWED: Allowance = { allowed: true, reason: null, used: 0, limit: null };
const PLAN_BLOCKED: Allowance = { allowed: false, reason: "plan", used: 0, limit: 50 };
const getSmsAllowance = vi.fn(async (_ownerId: string): Promise<Allowance> => ALLOWED);
vi.mock("../../lib/billing", () => ({
  getSmsAllowance,
  SmsNotAllowedError,
  smsBlockedMessage: (reason: string) => `SMS not allowed: ${reason}`,
}));

// Built on importOriginal so a new export of leaseRecipients can never turn up
// undefined inside this test.
const getLeaseEmailRecipients = vi.fn();
vi.mock("../../lib/leaseRecipients", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, getLeaseEmailRecipients };
});

let reads: unknown[][] = [];
const inserted: Array<Record<string, unknown>> = [];
const updated: Array<Record<string, unknown>> = [];

function selectChain(): any {
  const target: any = function () {};
  return new Proxy(target, {
    get(_t, prop: string) {
      if (prop === "then") {
        const r = Promise.resolve(reads.length ? reads.shift() : []);
        return r.then.bind(r);
      }
      if (prop === "catch" || prop === "finally") {
        const r = Promise.resolve(reads.length ? reads.shift() : []);
        return (r as any)[prop].bind(r);
      }
      if (prop === "set") {
        return (v: Record<string, unknown>) => {
          updated.push(v);
          return selectChain();
        };
      }
      return () => selectChain();
    },
  });
}

vi.mock("@rentular/db", () => ({
  getDb: vi.fn(() => ({
    select: () => selectChain(),
    update: () => selectChain(),
    insert: () => ({
      values: (v: Record<string, unknown>) => {
        inserted.push(v);
        return Promise.resolve([{ insertId: 1 }]);
      },
    }),
  })),
  leases: {}, properties: {}, users: {}, tenants: {}, leaseTenants: {},
  payments: {}, paymentFollowUpSettings: {}, paymentReminders: {}, communications: {},
  paymentAllocations: {}, indexationRecords: {}, rentDeductions: {}, rentFreePeriods: {},
}));

vi.mock("drizzle-orm", () => ({
  eq: vi.fn((...a: unknown[]) => ({ eq: a })),
  and: vi.fn((...a: unknown[]) => ({ and: a })),
  like: vi.fn((...a: unknown[]) => ({ like: a })),
  desc: vi.fn((c: unknown) => c),
  inArray: vi.fn((...a: unknown[]) => ({ inArray: a })),
  gte: vi.fn((...a: unknown[]) => ({ gte: a })),
}));

const LEASE = {
  id: "lease-1",
  propertyId: "prop-1",
  ownerId: "owner-A",
  paymentDay: 1,
  monthlyRent: "850.00",
  monthlyCharges: "0",
  paymentMethod: "bank_transfer",
  latePaymentFeeEnabled: false,
  latePaymentFeeAmount: "15.00",
  latePaymentFeeEnforcement: "soft",
};
const TENANT = {
  tenantId: "t-1",
  isPrimary: true,
  firstName: "Jan",
  lastName: "Janssens",
  email: "jan@example.com",
  phone: "0471000000",
  language: "nl",
  preferredChannel: "sms",
};
const PROPERTY = { name: "Apartment 2B" };
const OWNER = { name: "Owner A", email: "owner@example.com" };
const PAYMENT = { id: "pay-1", amount: "850.00", dueDate: "2026-03-01", isIgnored: false };

/** lease, property, owner, the month's payments, month status rows, settings. */
function fullReads() {
  return [[LEASE], [PROPERTY], [OWNER], [PAYMENT], [], [], [], [], []];
}

async function run() {
  const { sendManualReminder }: any = await import("../manualReminder");
  return sendManualReminder({
    leaseId: "lease-1",
    periodMonth: "2026-03",
    level: "friendly",
    ownerId: "manager-B",
    trigger: { trigger: "manual", triggeredBy: "manager-B" },
  });
}

function reminderRow(): Record<string, unknown> | undefined {
  return inserted.find((r) => "channel" in r && "type" in r && "paymentId" in r);
}

beforeEach(() => {
  vi.resetModules();
  getLeaseEmailRecipients.mockReset().mockResolvedValue({
    primary: TENANT,
    to: TENANT.email,
    ccEmails: [],
    cc: undefined,
  });
  queueEmail.mockClear();
  queueSms.mockClear().mockResolvedValue("sms-job-1");
  getSmsAllowance.mockClear().mockResolvedValue(ALLOWED);
  isSmsConfigured.mockClear().mockReturnValue(true);
  isWhatsAppConfigured.mockClear().mockReturnValue(false);
  sendWhatsApp.mockClear().mockResolvedValue({ id: "wa-1" });
  inserted.length = 0;
  updated.length = 0;
  reads = [];
  delete process.env.PAYMENT_EMAIL_TEST_PHASE;
});

describe("sendManualReminder when SMS is not allowed (BILL-03, D-17)", () => {
  it("free plan + whatsapp bridge -> succeeds over WhatsApp, recorded as whatsapp", async () => {
    getSmsAllowance.mockResolvedValue(PLAN_BLOCKED);
    isWhatsAppConfigured.mockReturnValue(true);
    reads = fullReads();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const result = await run();
      expect(result.ok).toBe(true);
      expect(result.channel).toBe("whatsapp");
      expect(sendWhatsApp).toHaveBeenCalledTimes(1);
      expect(queueSms).not.toHaveBeenCalled();
      expect(reminderRow()?.channel).toBe("whatsapp");
      // Logged honestly as the channel it went out on, not as a failed SMS.
      const logRow = inserted.find((r) => r.channel === "whatsapp" && "body" in r);
      expect(logRow).toBeTruthy();
      expect(logRow?.status).toBe("queued");
      expect(updated.some((u) => u.status === "sent")).toBe(true);
    } finally {
      log.mockRestore();
    }
  });

  it("free plan + no bridge -> succeeds over email, recorded as email", async () => {
    getSmsAllowance.mockResolvedValue(PLAN_BLOCKED);
    isWhatsAppConfigured.mockReturnValue(false);
    reads = fullReads();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const result = await run();
      expect(result.ok).toBe(true);
      expect(result.channel).toBe("email");
      expect(result.sentTo).toBe("jan@example.com");
      expect(queueEmail).toHaveBeenCalledTimes(1);
      expect(queueSms).not.toHaveBeenCalled();
      expect(sendWhatsApp).not.toHaveBeenCalled();
      expect(reminderRow()?.channel).toBe("email");
    } finally {
      log.mockRestore();
    }
  });

  it("a refusal raised at the queue does not escape to the caller either", async () => {
    queueSms.mockRejectedValueOnce(new SmsNotAllowedError("limit", 50, 50) as never);
    isWhatsAppConfigured.mockReturnValue(false);
    reads = fullReads();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const result = await run();
      expect(result.ok).toBe(true);
      expect(result.channel).toBe("email");
      expect(queueEmail).toHaveBeenCalledTimes(1);
    } finally {
      log.mockRestore();
    }
  });

  it("checks the lease owner's plan, not the manager who pressed the button (T-12-28)", async () => {
    reads = fullReads();
    await run();
    expect(getSmsAllowance).toHaveBeenCalledWith("owner-A");
    expect(getSmsAllowance).not.toHaveBeenCalledWith("manager-B");
  });

  it("an allowed account still goes out by SMS", async () => {
    reads = fullReads();
    const result = await run();
    expect(result.channel).toBe("sms");
    expect(queueSms).toHaveBeenCalledTimes(1);
    expect(reminderRow()?.channel).toBe("sms");
  });
});
