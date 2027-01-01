/**
 * Wave 0 RED test (MCP-03, T-11-22) for preferred-channel reminder dispatch.
 *
 * Pins the contract for apps/api/src/services/reminderChannel.ts (extracted
 * from paymentCheckWorker in Plan 03): sendReminderViaPreferredChannel routes a
 * reminder to the tenant's preferred channel and returns the channel actually
 * used. WhatsApp and SMS use the short template in the tenant's language;
 * email is always the fallback when a channel is unconfigured, the phone is
 * missing, or the test phase is active.
 *
 * Expected RED until Plan 03 adds ../reminderChannel. Loaded via a non-literal
 * specifier so tsc stays green before the module exists.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const isWhatsAppConfigured = vi.fn(() => false);
const sendWhatsApp = vi.fn(async () => ({ id: "wa-1" }));
vi.mock("../../lib/whatsapp", () => ({ isWhatsAppConfigured, sendWhatsApp }));

const isSmsConfigured = vi.fn(() => false);
const normalizePhoneNumber = vi.fn((p: string) => (p.startsWith("0") ? `+32${p.slice(1)}` : p));
vi.mock("../../lib/sms", () => ({ isSmsConfigured, normalizePhoneNumber }));

const queueSms = vi.fn(async () => "job-1");
vi.mock("../../jobs/smsQueueWorker", () => ({ queueSms }));

/**
 * Minimal stand-in for lib/billing's own error class. Re-implemented here so
 * the mock factory never loads the real module (which imports @rentular/db).
 * instanceof still works because the module under test imports this class.
 */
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
const getSmsAllowance = vi.fn(async (_ownerId: string): Promise<Allowance> => ALLOWED);
vi.mock("../../lib/billing", () => ({
  getSmsAllowance,
  SmsNotAllowedError,
  smsBlockedMessage: (reason: string) => `SMS not allowed: ${reason}`,
}));

const sendReminder = vi.fn(async () => {});
vi.mock("../paymentFollowUp", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, sendReminder };
});

// The once-only guard on the administrator's copy. Mocked to "no copy yet"
// unless a case says otherwise; the real module is spread in so a new export
// can never turn up undefined here.
const copyAlreadyQueued = vi.fn(async () => false);
vi.mock("../tenantCopyEmail", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, copyAlreadyQueued };
});

const reminderChannelSpec: string = "../reminderChannel";

function makePayment(overrides: Record<string, unknown> = {}) {
  return {
    paymentId: "pay-1",
    leaseId: "lease-1",
    amount: 850,
    dueDate: "2026-03-01",
    daysPastDue: 5,
    tenantName: "Jan Janssens",
    tenantEmail: "jan@example.com",
    tenantPhone: "0471000000",
    tenantLanguage: "nl" as const,
    propertyName: "Apartment 2B",
    ownerName: "Owner A",
    isIgnored: false,
    remindersSent: [] as string[],
    latePaymentFeeEnabled: false,
    latePaymentFeeAmount: 15,
    latePaymentFeeEnforcement: "soft" as const,
    ...overrides,
  };
}

async function dispatch(input: {
  payment?: Record<string, unknown>;
  level?: "friendly" | "formal" | "final";
  preferredChannel: "email" | "sms" | "whatsapp" | null | undefined;
  cc?: string;
  settings?: Record<string, unknown>;
  copy?: { to: string; cc?: string } | null;
  trigger?: { trigger: string; triggeredBy?: string };
}) {
  const mod: any = await import(reminderChannelSpec);
  const { DEFAULT_SETTINGS }: any = await import("../paymentFollowUp");
  return mod.sendReminderViaPreferredChannel({
    payment: input.payment ?? makePayment(),
    level: input.level ?? "friendly",
    settings: input.settings ?? DEFAULT_SETTINGS,
    ownerId: "owner-A",
    ownerEmail: "owner@example.com",
    preferredChannel: input.preferredChannel,
    cc: input.cc,
    copy: input.copy,
    ...(input.trigger ? { trigger: input.trigger } : {}),
  });
}

beforeEach(() => {
  vi.resetModules();
  isWhatsAppConfigured.mockClear().mockReturnValue(false);
  isSmsConfigured.mockClear().mockReturnValue(false);
  sendWhatsApp.mockClear();
  queueSms.mockClear();
  normalizePhoneNumber.mockClear();
  sendReminder.mockClear().mockImplementation(async () => {});
  copyAlreadyQueued.mockClear().mockResolvedValue(false);
  getSmsAllowance.mockClear().mockResolvedValue(ALLOWED);
  delete process.env.PAYMENT_EMAIL_TEST_PHASE;
});

describe("sendReminderViaPreferredChannel (MCP-03, T-11-22)", () => {
  it("whatsapp + configured -> sends WhatsApp, returns 'whatsapp'", async () => {
    isWhatsAppConfigured.mockReturnValue(true);
    const channel = await dispatch({ preferredChannel: "whatsapp" });
    expect(sendWhatsApp).toHaveBeenCalledTimes(1);
    const arg = (sendWhatsApp.mock.calls[0] as any[])[0] as { to: string; body: string };
    expect(arg.to).toBe("+32471000000");
    expect(arg.body.length).toBeGreaterThan(0);
    expect(sendReminder).not.toHaveBeenCalled();
    expect(queueSms).not.toHaveBeenCalled();
    expect(channel).toBe("whatsapp");
  });

  it("sms + configured -> queues SMS with meta, returns 'sms'", async () => {
    isSmsConfigured.mockReturnValue(true);
    const channel = await dispatch({ preferredChannel: "sms" });
    expect(queueSms).toHaveBeenCalledTimes(1);
    const [opts, , meta] = (queueSms.mock.calls[0] as any[]) as [
      { to: string; body: string },
      unknown,
      { ownerId: string; leaseId: string; type: string; recipientName: string },
    ];
    expect(opts.to).toBe("+32471000000");
    expect(opts.body.length).toBeGreaterThan(0);
    expect(meta.ownerId).toBe("owner-A");
    expect(meta.leaseId).toBe("lease-1");
    expect(meta.type).toBe("payment_reminder_friendly");
    expect(meta.recipientName).toBeTruthy();
    expect(channel).toBe("sms");
  });

  it("sms + not configured -> falls back to email", async () => {
    isSmsConfigured.mockReturnValue(false);
    const channel = await dispatch({ preferredChannel: "sms" });
    expect(sendReminder).toHaveBeenCalledTimes(1);
    expect(sendReminder).toHaveBeenCalledWith(
      expect.anything(),
      "friendly",
      expect.anything(),
      "owner-A",
      "owner@example.com",
      undefined,
      { trigger: "schedule" },
    );
    expect(queueSms).not.toHaveBeenCalled();
    expect(channel).toBe("email");
  });

  it("email -> forwards the co-tenant cc to sendReminder", async () => {
    const channel = await dispatch({ preferredChannel: "email", cc: "r@law.be" });
    expect(sendReminder).toHaveBeenCalledWith(
      expect.anything(),
      "friendly",
      expect.anything(),
      "owner-A",
      "owner@example.com",
      "r@law.be",
      { trigger: "schedule" },
    );
    expect(channel).toBe("email");
  });

  it("sms + configured -> never passes the cc to the SMS", async () => {
    isSmsConfigured.mockReturnValue(true);
    await dispatch({ preferredChannel: "sms", cc: "r@law.be" });
    expect(sendReminder).not.toHaveBeenCalled();
    expect(JSON.stringify(queueSms.mock.calls)).not.toContain("r@law.be");
  });

  it("whatsapp + not configured -> falls back to email", async () => {
    isWhatsAppConfigured.mockReturnValue(false);
    const channel = await dispatch({ preferredChannel: "whatsapp" });
    expect(sendReminder).toHaveBeenCalledTimes(1);
    expect(channel).toBe("email");
  });

  it("whatsapp + configured but no tenant phone -> falls back to email", async () => {
    isWhatsAppConfigured.mockReturnValue(true);
    const channel = await dispatch({
      preferredChannel: "whatsapp",
      payment: makePayment({ tenantPhone: null }),
    });
    expect(sendReminder).toHaveBeenCalledTimes(1);
    expect(sendWhatsApp).not.toHaveBeenCalled();
    expect(channel).toBe("email");
  });

  it("sms + configured but test phase active -> falls back to email", async () => {
    isSmsConfigured.mockReturnValue(true);
    process.env.PAYMENT_EMAIL_TEST_PHASE = "true";
    const channel = await dispatch({ preferredChannel: "sms" });
    expect(sendReminder).toHaveBeenCalledTimes(1);
    expect(queueSms).not.toHaveBeenCalled();
    expect(channel).toBe("email");
  });

  it("email / null / undefined preferred channel -> email", async () => {
    expect(await dispatch({ preferredChannel: "email" })).toBe("email");
    expect(await dispatch({ preferredChannel: null })).toBe("email");
    expect(await dispatch({ preferredChannel: undefined })).toBe("email");
    expect(sendReminder).toHaveBeenCalledTimes(3);
  });

  it("the short body carries the amount and dd/mm/yyyy due date", async () => {
    isSmsConfigured.mockReturnValue(true);
    const mod: any = await import(reminderChannelSpec);
    expect(mod.fmtDueDate("2026-03-01")).toBe("01/03/2026");
    await dispatch({ preferredChannel: "sms", level: "formal" });
    const opts = (queueSms.mock.calls[0] as any[])[0] as { body: string };
    expect(opts.body).toContain("€ 850,00");
    expect(opts.body).toContain("01/03/2026");
  });
});

// The landlord's own short text reaches the tenant on SMS and WhatsApp (D-15).

/** Settings carrying only what the SMS resolver reads. */
function smsSettings(smsTemplates: unknown, flat: Record<string, string | null> = {}) {
  return {
    smsTemplates,
    smsFriendlyMessage: null,
    smsFormalMessage: null,
    smsFinalMessage: null,
    ...flat,
  };
}

const FR_SMS_DOC = { fr: { formal: "Bonjour {{tenantName}}" } };
const SHORT_VARS = { tenantName: "Jan Janssens", amount: "€ 850,00", propertyName: "Apartment 2B" };

describe("shortReminderBody (D-15)", () => {
  it("renders the landlord's stored text for that language and level", async () => {
    const mod: any = await import(reminderChannelSpec);
    expect(mod.shortReminderBody("fr", "formal", SHORT_VARS, smsSettings(FR_SMS_DOC))).toBe(
      "Bonjour Jan Janssens",
    );
  });

  it("renders the built-in default when the settings have no override for that slot", async () => {
    const mod: any = await import(reminderChannelSpec);
    const { DEFAULT_SMS_TEMPLATES }: any = await import("@rentular/shared");
    const body = mod.shortReminderBody("fr", "formal", SHORT_VARS, smsSettings(undefined));
    expect(body).toBe(
      mod.shortReminderBody("fr", "formal", SHORT_VARS, smsSettings({ nl: { formal: "x" } })),
    );
    expect(DEFAULT_SMS_TEMPLATES.fr.formal).toContain("{{amount}}");
    expect(body).toContain("€ 850,00");
  });

  it("behaves the same when the JSON column arrives as a string (D-32)", async () => {
    const mod: any = await import(reminderChannelSpec);
    expect(
      mod.shortReminderBody("fr", "formal", SHORT_VARS, smsSettings(JSON.stringify(FR_SMS_DOC))),
    ).toBe(mod.shortReminderBody("fr", "formal", SHORT_VARS, smsSettings(FR_SMS_DOC)));
  });

  it("falls back to Dutch for a tenant with no recorded language (D-31)", async () => {
    const mod: any = await import(reminderChannelSpec);
    const { DEFAULT_SMS_TEMPLATES }: any = await import("@rentular/shared");
    const body = mod.shortReminderBody(undefined, "final", SHORT_VARS, smsSettings(undefined));
    expect(body).toBe(
      mod.shortReminderBody("nl", "final", SHORT_VARS, smsSettings(undefined)),
    );
    expect(DEFAULT_SMS_TEMPLATES.nl.final).toContain("{{amount}}");
    expect(body).not.toBe(mod.shortReminderBody("en", "final", SHORT_VARS, smsSettings(undefined)));
  });
});

describe("sendReminderViaPreferredChannel with a stored override (D-15)", () => {
  it("sends the stored French text on the SMS leg", async () => {
    isSmsConfigured.mockReturnValue(true);
    await dispatch({
      preferredChannel: "sms",
      level: "formal",
      payment: makePayment({ tenantLanguage: "fr" }),
      settings: smsSettings(FR_SMS_DOC),
    });
    const opts = (queueSms.mock.calls[0] as any[])[0] as { body: string };
    expect(opts.body).toBe("Bonjour Jan Janssens");
  });

  it("sends the stored French text on the WhatsApp leg", async () => {
    isWhatsAppConfigured.mockReturnValue(true);
    await dispatch({
      preferredChannel: "whatsapp",
      level: "formal",
      payment: makePayment({ tenantLanguage: "fr" }),
      settings: smsSettings(FR_SMS_DOC),
    });
    const arg = (sendWhatsApp.mock.calls[0] as any[])[0] as { body: string };
    expect(arg.body).toBe("Bonjour Jan Janssens");
  });

  it("still honours a legacy flat SMS column the landlord wrote himself", async () => {
    isSmsConfigured.mockReturnValue(true);
    await dispatch({
      preferredChannel: "sms",
      level: "formal",
      settings: smsSettings(null, { smsFormalMessage: "Kort eigen bericht voor {{tenantName}}" }),
    });
    const opts = (queueSms.mock.calls[0] as any[])[0] as { body: string };
    expect(opts.body).toBe("Kort eigen bericht voor Jan Janssens");
  });
});

// BILL-03 / D-17: when the landlord's account may not send SMS (free plan, or
// the fair-use ceiling reached) the reminder goes out by WhatsApp when the
// bridge is configured, otherwise by email. It is never dropped and never
// surfaces as an error to the caller.

const PLAN_BLOCKED: Allowance = { allowed: false, reason: "plan", used: 0, limit: 50 };
const LIMIT_BLOCKED: Allowance = { allowed: false, reason: "limit", used: 50, limit: 50 };

describe("resolveReminderChannel with smsAllowed (BILL-03, D-17)", () => {
  it("sms preferred but not allowed -> whatsapp when the bridge is configured", async () => {
    isSmsConfigured.mockReturnValue(true);
    isWhatsAppConfigured.mockReturnValue(true);
    const mod: any = await import(reminderChannelSpec);
    expect(mod.resolveReminderChannel("sms", "0471000000", { smsAllowed: false })).toBe("whatsapp");
  });

  it("sms preferred but not allowed and no bridge -> email", async () => {
    isSmsConfigured.mockReturnValue(true);
    isWhatsAppConfigured.mockReturnValue(false);
    const mod: any = await import(reminderChannelSpec);
    expect(mod.resolveReminderChannel("sms", "0471000000", { smsAllowed: false })).toBe("email");
  });

  it("smsAllowed true, or the option left out, leaves the old answer alone", async () => {
    isSmsConfigured.mockReturnValue(true);
    const mod: any = await import(reminderChannelSpec);
    expect(mod.resolveReminderChannel("sms", "0471000000", { smsAllowed: true })).toBe("sms");
    expect(mod.resolveReminderChannel("sms", "0471000000", {})).toBe("sms");
    expect(mod.resolveReminderChannel("sms", "0471000000")).toBe("sms");
  });

  it("a blocked SMS tenant with no phone still gets email, not whatsapp", async () => {
    isSmsConfigured.mockReturnValue(true);
    isWhatsAppConfigured.mockReturnValue(true);
    const mod: any = await import(reminderChannelSpec);
    expect(mod.resolveReminderChannel("sms", null, { smsAllowed: false })).toBe("email");
  });
});

describe("sendReminderViaPreferredChannel when SMS is not allowed (BILL-03, D-17)", () => {
  it("free plan + whatsapp configured -> sends WhatsApp, logs the reason, never queues an SMS", async () => {
    isSmsConfigured.mockReturnValue(true);
    isWhatsAppConfigured.mockReturnValue(true);
    getSmsAllowance.mockResolvedValue(PLAN_BLOCKED);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const channel = await dispatch({ preferredChannel: "sms" });
      expect(channel).toBe("whatsapp");
      expect(sendWhatsApp).toHaveBeenCalledTimes(1);
      expect(queueSms).not.toHaveBeenCalled();
      expect(sendReminder).not.toHaveBeenCalled();
      const lines = log.mock.calls.map((c) => String(c[0]));
      expect(lines.some((l) => l.includes("SMS not allowed (plan"))).toBe(true);
      expect(lines.some((l) => l.includes("whatsapp"))).toBe(true);
    } finally {
      log.mockRestore();
    }
  });

  it("fair-use limit reached + no bridge -> sends the email reminder, never queues an SMS", async () => {
    isSmsConfigured.mockReturnValue(true);
    isWhatsAppConfigured.mockReturnValue(false);
    getSmsAllowance.mockResolvedValue(LIMIT_BLOCKED);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const channel = await dispatch({ preferredChannel: "sms" });
      expect(channel).toBe("email");
      expect(sendReminder).toHaveBeenCalledTimes(1);
      expect(queueSms).not.toHaveBeenCalled();
      expect(sendWhatsApp).not.toHaveBeenCalled();
      expect(log.mock.calls.map((c) => String(c[0])).some((l) => l.includes("SMS not allowed (limit"))).toBe(
        true,
      );
    } finally {
      log.mockRestore();
    }
  });

  it("asks about the lease owner's plan, not the person pressing the button (T-12-28)", async () => {
    isSmsConfigured.mockReturnValue(true);
    await dispatch({ preferredChannel: "sms" });
    expect(getSmsAllowance).toHaveBeenCalledWith("owner-A");
  });

  it("does not ask about the plan for a tenant who prefers whatsapp or email", async () => {
    isWhatsAppConfigured.mockReturnValue(true);
    await dispatch({ preferredChannel: "whatsapp" });
    await dispatch({ preferredChannel: "email" });
    expect(getSmsAllowance).not.toHaveBeenCalled();
  });

  it("queueSms refusing at the limit (race) falls back to WhatsApp instead of throwing", async () => {
    isSmsConfigured.mockReturnValue(true);
    isWhatsAppConfigured.mockReturnValue(true);
    queueSms.mockRejectedValueOnce(new SmsNotAllowedError("limit", 50, 50) as never);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const channel = await dispatch({ preferredChannel: "sms" });
      expect(channel).toBe("whatsapp");
      expect(sendWhatsApp).toHaveBeenCalledTimes(1);
    } finally {
      log.mockRestore();
    }
  });

  it("queueSms refusing with no bridge falls back to email instead of throwing", async () => {
    isSmsConfigured.mockReturnValue(true);
    isWhatsAppConfigured.mockReturnValue(false);
    queueSms.mockRejectedValueOnce(new SmsNotAllowedError("plan") as never);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const channel = await dispatch({ preferredChannel: "sms" });
      expect(channel).toBe("email");
      expect(sendReminder).toHaveBeenCalledTimes(1);
    } finally {
      log.mockRestore();
    }
  });

  it("still rethrows an SMS failure that is not a plan refusal", async () => {
    isSmsConfigured.mockReturnValue(true);
    queueSms.mockRejectedValueOnce(new Error("redis is down") as never);
    await expect(dispatch({ preferredChannel: "sms" })).rejects.toThrow("redis is down");
  });

  it("a degraded WhatsApp send that fails drops to email rather than to nothing", async () => {
    isSmsConfigured.mockReturnValue(true);
    isWhatsAppConfigured.mockReturnValue(true);
    getSmsAllowance.mockResolvedValue(PLAN_BLOCKED);
    sendWhatsApp.mockRejectedValueOnce(new Error("bridge offline") as never);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const channel = await dispatch({ preferredChannel: "sms" });
      expect(channel).toBe("email");
      expect(sendReminder).toHaveBeenCalledTimes(1);
    } finally {
      log.mockRestore();
      err.mockRestore();
    }
  });

  it("a tenant who prefers whatsapp still sees a bridge failure (not silently emailed)", async () => {
    isWhatsAppConfigured.mockReturnValue(true);
    sendWhatsApp.mockRejectedValueOnce(new Error("bridge offline") as never);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(dispatch({ preferredChannel: "whatsapp" })).rejects.toThrow("bridge offline");
      expect(sendReminder).not.toHaveBeenCalled();
    } finally {
      err.mockRestore();
    }
  });
});

/**
 * The administrator's copy. A tenant under bewindvoering is reached on
 * WhatsApp, so the copy cannot ride along with the email leg: it is queued
 * once a phone send is attempted, whether or not that send then succeeds.
 */
describe("sendReminderViaPreferredChannel copy to the tenant's copy address", () => {
  const copy = { to: "admin@law.be", cc: undefined };

  /** The copy-mode calls sendReminder received. */
  function copyCalls(): Array<{ copyTo?: { to: string }; copyOf?: string }> {
    return (sendReminder.mock.calls as unknown[][])
      .map((args) => args[7] as { copyTo?: { to: string }; copyOf?: string } | undefined)
      .filter((o): o is { copyTo?: { to: string }; copyOf?: string } => !!o?.copyTo);
  }

  it("copies the administrator after a WhatsApp reminder", async () => {
    isWhatsAppConfigured.mockReturnValue(true);
    const channel = await dispatch({ preferredChannel: "whatsapp", copy });
    expect(channel).toBe("whatsapp");
    expect(sendWhatsApp).toHaveBeenCalledTimes(1);
    expect(sendReminder).toHaveBeenCalledTimes(1);
    expect(copyCalls()).toEqual([{ copyTo: copy, copyOf: "whatsapp" }]);
  });

  it("copies the administrator after an SMS reminder", async () => {
    isSmsConfigured.mockReturnValue(true);
    const channel = await dispatch({ preferredChannel: "sms", copy });
    expect(channel).toBe("sms");
    expect(copyCalls()).toEqual([{ copyTo: copy, copyOf: "sms" }]);
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
  ])("sends no copy when the lease has no copy address (%s)", async (_label, value) => {
    isWhatsAppConfigured.mockReturnValue(true);
    await dispatch({ preferredChannel: "whatsapp", copy: value as null | undefined });
    expect(sendReminder).not.toHaveBeenCalled();
  });

  it("leaves the email channel alone: the copy address is already in cc", async () => {
    await dispatch({ preferredChannel: "email", cc: "admin@law.be", copy });
    expect(sendReminder).toHaveBeenCalledTimes(1);
    expect((sendReminder.mock.calls[0] as unknown[])[5]).toBe("admin@law.be");
    expect(copyCalls()).toEqual([]);
  });

  it("still copies the administrator when the WhatsApp bridge is down", async () => {
    isWhatsAppConfigured.mockReturnValue(true);
    sendWhatsApp.mockRejectedValueOnce(new Error("bridge offline") as never);
    await expect(dispatch({ preferredChannel: "whatsapp", copy })).rejects.toThrow("bridge offline");
    expect(copyCalls()).toEqual([{ copyTo: copy, copyOf: "whatsapp" }]);
  });

  it("does not copy twice while the bridge stays down", async () => {
    isWhatsAppConfigured.mockReturnValue(true);
    copyAlreadyQueued.mockResolvedValue(true);
    const channel = await dispatch({ preferredChannel: "whatsapp", copy });
    expect(channel).toBe("whatsapp");
    expect(copyCalls()).toEqual([]);
  });

  it("does not copy twice on a failed retry either", async () => {
    isWhatsAppConfigured.mockReturnValue(true);
    copyAlreadyQueued.mockResolvedValue(true);
    sendWhatsApp.mockRejectedValueOnce(new Error("bridge offline") as never);
    await expect(dispatch({ preferredChannel: "whatsapp", copy })).rejects.toThrow("bridge offline");
    expect(copyCalls()).toEqual([]);
  });

  it("asks only about copies queued since the ladder's reference date", async () => {
    isWhatsAppConfigured.mockReturnValue(true);
    await dispatch({
      payment: makePayment({ dueDate: "2027-03-10" }),
      preferredChannel: "whatsapp",
      copy,
    });
    expect(copyAlreadyQueued).toHaveBeenCalledTimes(1);
    expect((copyAlreadyQueued.mock.calls[0] as unknown[])[0]).toMatchObject({
      leaseId: "lease-1",
      type: "payment_reminder_friendly",
      paymentId: "pay-1",
      since: "2027-03-10",
    });
  });

  it("never suppresses a copy a person asked for by hand", async () => {
    isWhatsAppConfigured.mockReturnValue(true);
    copyAlreadyQueued.mockResolvedValue(true);
    await dispatch({
      preferredChannel: "whatsapp",
      copy,
      trigger: { trigger: "manual", triggeredBy: "user-1" },
    });
    expect(copyAlreadyQueued).not.toHaveBeenCalled();
    expect(copyCalls()).toEqual([{ copyTo: copy, copyOf: "whatsapp" }]);
  });

  it("keeps the outcome when the copy itself cannot be sent", async () => {
    isWhatsAppConfigured.mockReturnValue(true);
    sendReminder.mockRejectedValue(new Error("mail queue down") as never);
    await expect(dispatch({ preferredChannel: "whatsapp", copy })).resolves.toBe("whatsapp");
  });

  it("keeps the WhatsApp error when the copy fails too", async () => {
    isWhatsAppConfigured.mockReturnValue(true);
    sendWhatsApp.mockRejectedValueOnce(new Error("bridge offline") as never);
    sendReminder.mockRejectedValue(new Error("mail queue down") as never);
    await expect(dispatch({ preferredChannel: "whatsapp", copy })).rejects.toThrow("bridge offline");
  });

  it("sends one copy when a refused SMS degrades to WhatsApp", async () => {
    isSmsConfigured.mockReturnValue(true);
    isWhatsAppConfigured.mockReturnValue(true);
    queueSms.mockRejectedValueOnce(new SmsNotAllowedError("limit", 50, 50) as never);
    const channel = await dispatch({ preferredChannel: "sms", copy });
    expect(channel).toBe("whatsapp");
    expect(copyCalls()).toEqual([{ copyTo: copy, copyOf: "whatsapp" }]);
  });

  it("sends no copy when a refused SMS degrades to email", async () => {
    isSmsConfigured.mockReturnValue(true);
    isWhatsAppConfigured.mockReturnValue(false);
    queueSms.mockRejectedValueOnce(new SmsNotAllowedError("plan") as never);
    const channel = await dispatch({ preferredChannel: "sms", copy });
    expect(channel).toBe("email");
    expect(copyCalls()).toEqual([]);
  });

  it("refuses to fall through to an email with no recipient", async () => {
    await expect(
      dispatch({ payment: makePayment({ tenantEmail: "  " }), preferredChannel: "email", copy }),
    ).rejects.toThrow(/\[ReminderChannel\]/);
    expect(sendReminder).not.toHaveBeenCalled();
  });
});
