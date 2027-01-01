/**
 * BILL-03 / D-17: the SMS button in the late-payment landlord email must not
 * break when the landlord's plan does not cover SMS.
 *
 * Plan 12-06 made queueSms throw SmsNotAllowedError. In this handler the throw
 * was swallowed by the outer catch, so the landlord got the generic
 * acknowledgement page and the tenant got nothing at all, which is precisely
 * the silent failure D-17 forbids. These tests pin the fallback: WhatsApp when
 * the bridge is there, email otherwise, said in the landlord's language, and
 * recorded as the channel that really carried it.
 *
 * Tokens are signed and verified for real. No queue, no Redis, no provider.
 */

import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { Hono } from "hono";

const reads: unknown[][] = [];
const inserted: Array<Record<string, unknown>> = [];
const updates: Array<Record<string, unknown>> = [];

/** Thenable proxy: any drizzle chain resolves the next queued read. */
function chain(): any {
  const target: any = function () {};
  return new Proxy(target, {
    get(_t, prop: string) {
      if (prop === "then" || prop === "catch" || prop === "finally") {
        const r = Promise.resolve(reads.length ? reads.shift() : []);
        return (r as any)[prop].bind(r);
      }
      if (prop === "set") {
        return (v: Record<string, unknown>) => {
          updates.push(v);
          return chain();
        };
      }
      return () => chain();
    },
  });
}

vi.mock("@rentular/db", () => {
  const table = (name: string) => new Proxy({ __table: name }, { get: (t, k) => (k in t ? (t as any)[k] : `${name}.${String(k)}`) });
  return {
    getDb: vi.fn(() => ({
      select: () => chain(),
      update: () => chain(),
      insert: () => ({
        values: (v: Record<string, unknown>) => {
          inserted.push(v);
          return Promise.resolve([{ insertId: 1 }]);
        },
      }),
    })),
    payments: table("payments"),
    paymentReminders: table("payment_reminders"),
    leases: table("leases"),
    properties: table("properties"),
    users: table("users"),
    communications: table("communications"),
    tenants: table("tenants"),
    leaseTenants: table("lease_tenants"),
    propertyManagers: table("property_managers"),
    healthIndexValues: table("health_index_values"),
    smtpSettings: table("smtp_settings"),
    paymentAllocations: table("payment_allocations"),
    indexationRecords: table("indexation_records"),
    rentDeductions: table("rent_deductions"),
    rentFreePeriods: table("rent_free_periods"),
    paymentFollowUpSettings: table("payment_follow_up_settings"),
    manualPaymentMarks: table("manual_payment_marks"),
    bankStatements: table("bank_statements"),
    bankConnections: table("bank_connections"),
    bankAccounts: table("bank_accounts"),
  };
});

vi.mock("drizzle-orm", () => {
  const pass = (...args: unknown[]) => ({ args });
  const names = [
    "eq", "ne", "and", "or", "not", "isNull", "isNotNull", "inArray", "notInArray",
    "like", "notLike", "gt", "gte", "lt", "lte", "between", "desc", "asc", "count",
    "sum", "max", "min", "exists", "getTableColumns", "relations",
  ];
  const mod: Record<string, unknown> = {};
  for (const n of names) mod[n] = vi.fn(pass);
  mod.sql = Object.assign((..._a: unknown[]) => ({ sql: true }), { raw: () => ({ sql: true }) });
  return mod;
});

vi.mock("bullmq", () => {
  class MockQueue {
    add = vi.fn().mockResolvedValue({ id: "j" });
  }
  class MockWorker {
    on = vi.fn();
  }
  class UnrecoverableError extends Error {}
  return { Queue: MockQueue, Worker: MockWorker, UnrecoverableError };
});

const sendReminder = vi.fn(async () => {});
vi.mock("../../services/paymentFollowUp", () => ({ sendReminder, DEFAULT_SETTINGS: {} }));

const getLandlordNotificationRecipients = vi.fn(async () => ({ to: "owner@example.com", cc: "" }));
vi.mock("../../lib/notificationRecipients", () => ({ getLandlordNotificationRecipients }));

// Built on importOriginal (real mergeCc) so a new export of leaseRecipients can
// never turn up undefined inside this test.
const getLeaseEmailRecipients = vi.fn();
vi.mock("../../lib/leaseRecipients", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, getLeaseEmailRecipients };
});

const isSmsConfigured = vi.fn(() => true);
vi.mock("../../lib/sms", () => ({
  isSmsConfigured,
  normalizePhoneNumber: (s: string) => (s.startsWith("0") ? `+32${s.slice(1)}` : s),
}));

const isWhatsAppConfigured = vi.fn(() => false);
const sendWhatsApp = vi.fn(async () => ({ id: "wa-1" }));
vi.mock("../../lib/whatsapp", () => ({ isWhatsAppConfigured, sendWhatsApp }));

const queueSms = vi.fn(async () => "sms-job-1");
vi.mock("../../jobs/smsQueueWorker", () => ({ queueSms }));
vi.mock("../../jobs/emailQueueWorker", () => ({ queueEmail: vi.fn(async () => "email-job-1") }));

vi.mock("../../lib/email", () => ({
  renderTemplate: (t: string, vars: Record<string, string>) =>
    t.replace(/\{\{(\w+)\}\}/g, (_m, k: string) => vars[k] ?? ""),
  sendEmail: vi.fn(),
}));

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
const LIMIT_BLOCKED: Allowance = { allowed: false, reason: "limit", used: 50, limit: 50 };
const getSmsAllowance = vi.fn(async (_ownerId: string): Promise<Allowance> => ALLOWED);
vi.mock("../../lib/billing", () => ({
  getSmsAllowance,
  SmsNotAllowedError,
  smsBlockedMessage: (reason: string) => `SMS not allowed: ${reason}`,
}));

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

/**
 * The route's own join, then loadReminderContext: payment, lease, property,
 * owner. monthlyRent is 0 so the contract-balance branch is skipped, which
 * keeps the read sequence short and deterministic.
 */
function queueReads(locale = "nl") {
  reads.push([{ leaseId: "lease-1", ownerId: "owner-A", ownerLocale: locale }]);
  reads.push([{ amount: "850.00", dueDate: "2026-03-01" }]);
  reads.push([{ id: "lease-1", propertyId: "prop-1", monthlyRent: "0", monthlyCharges: "0", paymentDay: 1, startDate: "2024-01-01", endDate: null }]);
  reads.push([{ name: "Apartment 2B" }]);
  reads.push([{ name: "Owner A", email: "owner@example.com" }]);
}

async function setup() {
  const { landlordActionsRouter } = await import("../landlordActions");
  const { signLandlordActionToken } = await import("../../lib/landlordActionToken");
  const app = new Hono();
  app.route("/landlord-action", landlordActionsRouter);
  return {
    signLandlordActionToken,
    remind: async (opts: { channel?: string; locale?: string } = {}) => {
      const token = await signLandlordActionToken("remind", "pay-1");
      queueReads(opts.locale ?? "nl");
      const q = opts.channel ? `?channel=${opts.channel}` : "";
      return app.request(`/landlord-action/${token}${q}`);
    },
  };
}

function reminderRow(): Record<string, unknown> | undefined {
  return inserted.find((r) => "channel" in r && "type" in r && "paymentId" in r);
}

beforeAll(() => {
  process.env.AUTH_SECRET = "test-secret-please-change-0123456789";
});

beforeEach(() => {
  vi.resetModules();
  reads.length = 0;
  inserted.length = 0;
  updates.length = 0;
  sendReminder.mockClear();
  queueSms.mockClear().mockResolvedValue("sms-job-1");
  sendWhatsApp.mockClear().mockResolvedValue({ id: "wa-1" });
  isSmsConfigured.mockClear().mockReturnValue(true);
  isWhatsAppConfigured.mockClear().mockReturnValue(false);
  getSmsAllowance.mockClear().mockResolvedValue(ALLOWED);
  getLeaseEmailRecipients.mockReset().mockResolvedValue({
    primary: TENANT,
    to: TENANT.email,
    ccEmails: [],
    cc: undefined,
    copyEmails: [],
    copyOnly: null,
    toIsCopy: false,
  });
  delete process.env.PAYMENT_EMAIL_TEST_PHASE;
});

describe("GET /landlord-action/:token?channel=sms when SMS is not allowed (BILL-03, D-17)", () => {
  it("free plan + bridge -> sends WhatsApp, says so in Dutch, records whatsapp", async () => {
    getSmsAllowance.mockResolvedValue(PLAN_BLOCKED);
    isWhatsAppConfigured.mockReturnValue(true);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const t = await setup();
      const res = await t.remind({ channel: "sms", locale: "nl" });
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain("De herinnering is via WhatsApp verstuurd.");
      expect(sendWhatsApp).toHaveBeenCalledTimes(1);
      expect(queueSms).not.toHaveBeenCalled();
      expect(sendReminder).not.toHaveBeenCalled();
      expect(reminderRow()?.channel).toBe("whatsapp");
      // Honestly logged as a WhatsApp message, not as a failed SMS.
      expect(inserted.some((r) => r.channel === "whatsapp" && "body" in r)).toBe(true);
    } finally {
      log.mockRestore();
    }
  });

  it("limit reached + no bridge -> emails the reminder and says so, records email", async () => {
    getSmsAllowance.mockResolvedValue(LIMIT_BLOCKED);
    isWhatsAppConfigured.mockReturnValue(false);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const t = await setup();
      const res = await t.remind({ channel: "sms", locale: "nl" });
      const html = await res.text();
      expect(html).toContain("De herinnering is per e-mail verstuurd.");
      expect(sendReminder).toHaveBeenCalledTimes(1);
      expect(queueSms).not.toHaveBeenCalled();
      expect(sendWhatsApp).not.toHaveBeenCalled();
      expect(reminderRow()?.channel).toBe("email");
    } finally {
      log.mockRestore();
    }
  });

  it("a refusal raised at the queue falls back the same way", async () => {
    queueSms.mockRejectedValueOnce(new SmsNotAllowedError("limit", 50, 50) as never);
    isWhatsAppConfigured.mockReturnValue(true);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const t = await setup();
      const res = await t.remind({ channel: "sms" });
      expect(await res.text()).toContain("De herinnering is via WhatsApp verstuurd.");
      expect(sendWhatsApp).toHaveBeenCalledTimes(1);
      expect(reminderRow()?.channel).toBe("whatsapp");
    } finally {
      log.mockRestore();
    }
  });

  it("a configured but broken bridge still ends in an email, never in nothing", async () => {
    getSmsAllowance.mockResolvedValue(PLAN_BLOCKED);
    isWhatsAppConfigured.mockReturnValue(true);
    sendWhatsApp.mockRejectedValueOnce(new Error("bridge offline") as never);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const t = await setup();
      const res = await t.remind({ channel: "sms" });
      expect(await res.text()).toContain("De herinnering is per e-mail verstuurd.");
      expect(sendReminder).toHaveBeenCalledTimes(1);
      expect(reminderRow()?.channel).toBe("email");
    } finally {
      log.mockRestore();
      err.mockRestore();
    }
  });

  it("an allowed account still gets a real SMS, checked against the lease owner", async () => {
    const t = await setup();
    const res = await t.remind({ channel: "sms" });
    expect(await res.text()).toContain("SMS-herinnering");
    expect(queueSms).toHaveBeenCalledTimes(1);
    expect(getSmsAllowance).toHaveBeenCalledWith("owner-A");
    expect(reminderRow()?.channel).toBe("sms");
  });

  it("says what happened in French and German too, accents intact", async () => {
    getSmsAllowance.mockResolvedValue(PLAN_BLOCKED);
    isWhatsAppConfigured.mockReturnValue(true);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      let t = await setup();
      const fr = await (await t.remind({ channel: "sms", locale: "fr" })).text();
      expect(fr).toContain("Le rappel a été envoyé par WhatsApp.");
      expect(fr).toContain("limite mensuelle de 50");

      t = await setup();
      const de = await (await t.remind({ channel: "sms", locale: "de" })).text();
      expect(de).toContain("Die Erinnerung wurde per WhatsApp gesendet.");
      expect(de).toContain("Monatslimit von 50");
    } finally {
      log.mockRestore();
    }
  });
});

describe("the SMS button on the email-reminder page (T-12-27)", () => {
  it("is hidden when the owner's plan cannot pay for an SMS", async () => {
    getSmsAllowance.mockResolvedValue(PLAN_BLOCKED);
    const t = await setup();
    const html = await (await t.remind()).text();
    expect(sendReminder).toHaveBeenCalledTimes(1);
    expect(html).not.toContain("channel=sms");
  });

  it("is shown when it can", async () => {
    const t = await setup();
    const html = await (await t.remind()).text();
    expect(html).toContain("channel=sms");
  });
});

/**
 * The administrator's copy of a reminder the landlord sent from the email
 * link. These sends are a deliberate click, so nothing holds the copy back.
 */
describe("the copy to the tenant's copy address on the landlord link", () => {
  const COPY = { to: "admin@law.be", cc: undefined };

  function withCopyAddress(): void {
    getLeaseEmailRecipients.mockResolvedValue({
      primary: TENANT,
      to: TENANT.email,
      ccEmails: ["admin@law.be"],
      cc: "admin@law.be",
      copyEmails: ["admin@law.be"],
      copyOnly: COPY,
      toIsCopy: false,
    });
  }

  /** The copy-mode calls sendReminder received. */
  function copyCalls(): Array<{ copyTo?: { to: string }; copyOf?: string }> {
    return (sendReminder.mock.calls as unknown[][])
      .map((args) => args[7] as { copyTo?: { to: string }; copyOf?: string } | undefined)
      .filter((o): o is { copyTo?: { to: string }; copyOf?: string } => !!o?.copyTo);
  }

  it("copies the administrator after a WhatsApp reminder", async () => {
    withCopyAddress();
    isWhatsAppConfigured.mockReturnValue(true);
    const t = await setup();
    const res = await t.remind({ channel: "whatsapp", locale: "nl" });
    expect(res.status).toBe(200);
    expect(sendWhatsApp).toHaveBeenCalledTimes(1);
    expect(copyCalls()).toEqual([{ copyTo: COPY, copyOf: "whatsapp" }]);
  });

  it("still copies the administrator when the bridge rejects", async () => {
    withCopyAddress();
    isWhatsAppConfigured.mockReturnValue(true);
    sendWhatsApp.mockRejectedValueOnce(new Error("bridge offline") as never);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const t = await setup();
      await t.remind({ channel: "whatsapp", locale: "nl" });
      expect(copyCalls()).toEqual([{ copyTo: COPY, copyOf: "whatsapp" }]);
    } finally {
      err.mockRestore();
    }
  });

  it("sends no copy when a refused SMS falls back to email", async () => {
    withCopyAddress();
    getSmsAllowance.mockResolvedValue(PLAN_BLOCKED);
    isWhatsAppConfigured.mockReturnValue(false);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const t = await setup();
      await t.remind({ channel: "sms", locale: "nl" });
      expect(sendReminder).toHaveBeenCalledTimes(1);
      expect(copyCalls()).toEqual([]);
    } finally {
      log.mockRestore();
    }
  });

  it("sends no copy on any branch for a lease without a copy address", async () => {
    isWhatsAppConfigured.mockReturnValue(true);
    const t = await setup();
    await t.remind({ channel: "whatsapp", locale: "nl" });
    expect(sendWhatsApp).toHaveBeenCalledTimes(1);
    expect(copyCalls()).toEqual([]);
  });
});
