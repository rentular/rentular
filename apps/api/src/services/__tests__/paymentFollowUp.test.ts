import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  SOFT_ENFORCEMENT_GRACE_DAYS,
  DEFAULT_EMAIL_TEMPLATES,
  DEFAULT_SMS_TEMPLATES,
  type SupportedLanguage,
} from "@rentular/shared";

// Hoisted so the mock factories can see them: vi.mock runs before the module
// body, and sendReminder is imported statically below.
const { queueEmail, queueSms } = vi.hoisted(() => ({
  queueEmail: vi.fn(async () => "email-job-1"),
  queueSms: vi.fn(async () => "sms-job-1"),
}));
vi.mock("../../jobs/emailQueueWorker", () => ({ queueEmail }));
vi.mock("../../jobs/smsQueueWorker", () => ({ queueSms }));

// BILL-03: the extra SMS leg now asks whether the landlord may send one, and
// degrades to WhatsApp when it may not. Both are mocked so no provider, queue
// or database is touched.
const { getSmsAllowance, SmsNotAllowedError, ALLOWED, isWhatsAppConfigured, sendWhatsAppLogged } =
  vi.hoisted(() => {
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
    const ALLOWED = { allowed: true, reason: null, used: 0, limit: null };
    return {
      SmsNotAllowedError,
      ALLOWED,
      getSmsAllowance: vi.fn(async (_ownerId: string) => ALLOWED as unknown),
      isWhatsAppConfigured: vi.fn(() => false),
      sendWhatsAppLogged: vi.fn(async () => ({ id: "wa-1" })),
    };
  });
vi.mock("../../lib/billing", () => ({
  getSmsAllowance,
  SmsNotAllowedError,
  smsBlockedMessage: (reason: string) => `SMS not allowed: ${reason}`,
}));
vi.mock("../../lib/whatsapp", () => ({ isWhatsAppConfigured, sendWhatsApp: vi.fn() }));
vi.mock("../../lib/communicationLog", () => ({ sendWhatsAppLogged }));

import {
  determineReminderLevel,
  shouldWaiveFee,
  calculateInterest,
  DEFAULT_SETTINGS,
  decideFinalReminder,
  FINAL_REMINDER_HOLD_DAYS,
  buildLatePaymentOverviewDocument,
  buildFinalReminderAttachment,
  generateLatePaymentPdf,
  readTemplateDoc,
  resolveEmailTemplate,
  resolveSmsTemplate,
  isLegacyCustomTemplate,
  sendReminder,
  FALLBACK_TENANT_LANGUAGE,
  type EmailTemplateDoc,
  type FollowUpSettings,
  type OverduePayment,
  type ReminderLevel,
} from "../paymentFollowUp";
import { formatEur, formatShortDate } from "../../lib/belgianFormat";
import type { LetterDocument } from "../../lib/letterDocument";

// Minimal OverduePayment factory
function makePayment(overrides: Record<string, unknown> = {}) {
  return {
    paymentId: "pay-1",
    leaseId: "lease-1",
    amount: 850,
    dueDate: "2026-03-01",
    daysPastDue: 5,
    tenantName: "Jan Janssens",
    tenantEmail: "jan@example.com",
    tenantPhone: "+32471000000",
    tenantLanguage: "nl" as const,
    propertyName: "Apartment 2B",
    ownerName: "Pieter Peeters",
    isIgnored: false,
    remindersSent: [] as ReminderLevel[],
    latePaymentFeeEnabled: false,
    latePaymentFeeAmount: 15,
    latePaymentFeeEnforcement: "soft" as const,
    ...overrides,
  };
}

describe("determineReminderLevel (NTF-01/02/03)", () => {
  it("should return 'friendly' when daysPastDue >= friendlyReminderDays and not yet sent", () => {
    const payment = makePayment({ daysPastDue: 0 });
    expect(determineReminderLevel(payment, DEFAULT_SETTINGS)).toBe("friendly");
  });

  it("should return 'formal' when daysPastDue >= formalReminderDays and formal not yet sent", () => {
    const payment = makePayment({ daysPastDue: 3, remindersSent: ["friendly"] });
    expect(determineReminderLevel(payment, DEFAULT_SETTINGS)).toBe("formal");
  });

  it("should return 'final' when daysPastDue >= finalReminderDays and final not yet sent", () => {
    const payment = makePayment({ daysPastDue: 6, remindersSent: ["friendly", "formal"] });
    expect(determineReminderLevel(payment, DEFAULT_SETTINGS)).toBe("final");
  });

  it("should return null when all reminders already sent", () => {
    const payment = makePayment({
      daysPastDue: 10,
      remindersSent: ["friendly", "formal", "final"],
    });
    expect(determineReminderLevel(payment, DEFAULT_SETTINGS)).toBeNull();
  });

  it("should return null when payment is ignored", () => {
    const payment = makePayment({ daysPastDue: 10, isIgnored: true });
    expect(determineReminderLevel(payment, DEFAULT_SETTINGS)).toBeNull();
  });

  it("should skip to final if only final threshold is reached and lower levels already sent", () => {
    const payment = makePayment({
      daysPastDue: 6,
      remindersSent: ["friendly", "formal"],
    });
    expect(determineReminderLevel(payment, DEFAULT_SETTINGS)).toBe("final");
  });

  it("should escalate to highest unsent level when multiple thresholds crossed", () => {
    // daysPastDue=6 crosses all thresholds, but only friendly was sent
    const payment = makePayment({
      daysPastDue: 6,
      remindersSent: ["friendly"],
    });
    // Should return final (highest first)
    expect(determineReminderLevel(payment, DEFAULT_SETTINGS)).toBe("final");
  });
});

describe("shouldWaiveFee", () => {
  it("should never waive under strict enforcement", () => {
    expect(shouldWaiveFee("strict", "2026-03-01", "2026-03-02")).toBe(false);
  });

  it("should waive under soft enforcement if paid within grace period", () => {
    expect(shouldWaiveFee("soft", "2026-03-01", "2026-03-05")).toBe(true);
  });

  it("should not waive under soft enforcement if paid after grace period", () => {
    expect(shouldWaiveFee("soft", "2026-03-01", "2026-03-15")).toBe(false);
  });

  it("should not waive if not paid yet", () => {
    expect(shouldWaiveFee("soft", "2026-03-01", null)).toBe(false);
  });
});

describe("calculateInterest", () => {
  it("should calculate daily interest correctly", () => {
    // 850 EUR, 30 days, 3.75% annual
    const interest = calculateInterest(850, 30, 3.75);
    const expected = Math.round(850 * (3.75 / 100 / 365) * 30 * 100) / 100;
    expect(interest).toBe(expected);
  });

  it("should return 0 for 0 days past due", () => {
    expect(calculateInterest(850, 0, 3.75)).toBe(0);
  });

  it("should return 0 for 0% rate", () => {
    expect(calculateInterest(850, 30, 0)).toBe(0);
  });
});

describe("decideFinalReminder", () => {
  const notified = new Date("2026-10-12T19:15:00Z");

  it("asks to notify the landlord when nothing happened yet", () => {
    expect(
      decideFinalReminder({ landlordFinalNotifiedAt: null, finalReminderHeldAt: null, now: notified }),
    ).toBe("notify_landlord");
  });

  it("is held once the landlord clicked hold, regardless of elapsed time", () => {
    expect(
      decideFinalReminder({
        landlordFinalNotifiedAt: new Date("2026-10-02T19:15:00Z"),
        finalReminderHeldAt: new Date("2026-10-03T08:00:00Z"),
        now: notified,
      }),
    ).toBe("held");
  });

  it("waits one calendar day after the landlord email", () => {
    expect(
      decideFinalReminder({
        landlordFinalNotifiedAt: notified,
        finalReminderHeldAt: null,
        now: new Date("2026-10-13T19:15:00Z"),
      }),
    ).toBe("wait");
  });

  it("sends two calendar days later even if slightly under 48 hours", () => {
    expect(
      decideFinalReminder({
        landlordFinalNotifiedAt: notified,
        finalReminderHeldAt: null,
        now: new Date("2026-10-14T19:14:00Z"),
      }),
    ).toBe("send");
  });

  it("sends when more than two calendar days have passed", () => {
    expect(
      decideFinalReminder({
        landlordFinalNotifiedAt: notified,
        finalReminderHeldAt: null,
        now: new Date("2026-10-15T08:00:00Z"),
      }),
    ).toBe("send");
  });

  it("sends the same day when holdDays is 0", () => {
    expect(
      decideFinalReminder({
        landlordFinalNotifiedAt: new Date("2026-10-12T08:00:00Z"),
        finalReminderHeldAt: null,
        now: notified,
        holdDays: 0,
      }),
    ).toBe("send");
  });

  it("defaults to a 2 day hold", () => {
    expect(FINAL_REMINDER_HOLD_DAYS).toBe(2);
  });
});

// The overview attachment on the final reminder (D-05, D-29). makePayment is
// deliberately untyped above, so one cast puts it back on the real shape.
function latePayment(overrides: Partial<OverduePayment> = {}): OverduePayment {
  return { ...(makePayment() as unknown as OverduePayment), ...overrides };
}

function withSettings(overrides: Partial<FollowUpSettings> = {}): FollowUpSettings {
  return { ...DEFAULT_SETTINGS, ...overrides };
}

function amountRows(document: LetterDocument): Array<{ label: string; value: string; bold?: boolean }> {
  const block = document.blocks.find((b) => b.kind === "amounts");
  if (block?.kind !== "amounts") throw new Error("the overview has no amounts block");
  return block.rows;
}

function labels(document: LetterDocument): string[] {
  return amountRows(document).map((row) => row.label);
}

function paragraphs(document: LetterDocument): string[] {
  return document.blocks
    .filter((b) => b.kind === "paragraph")
    .map((b) => (b.kind === "paragraph" ? b.text : ""));
}

describe("generateLatePaymentPdf (D-05)", () => {
  it("returns real PDF bytes", async () => {
    const pdf = await generateLatePaymentPdf(latePayment(), withSettings());
    expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(pdf.length).toBeGreaterThan(5000);
  });
});

describe("buildFinalReminderAttachment (D-29)", () => {
  it("carries the PDF as a base64 string nodemailer understands", async () => {
    const attachment = await buildFinalReminderAttachment(latePayment(), withSettings());
    expect(attachment.filename).toBe("late-payment-overview.pdf");
    expect(attachment.contentType).toBe("application/pdf");
    expect(attachment.encoding).toBe("base64");
    expect(typeof attachment.content).toBe("string");
  });

  it("survives the JSON round trip the BullMQ queue puts it through", async () => {
    const attachment = await buildFinalReminderAttachment(latePayment(), withSettings());
    const revived = JSON.parse(JSON.stringify([attachment])) as Array<{
      content: unknown;
      encoding: unknown;
    }>;
    expect(typeof revived[0]!.content).toBe("string");
    expect(revived[0]!.encoding).toBe("base64");
    const bytes = Buffer.from(revived[0]!.content as string, "base64");
    expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  });
});

describe("buildLatePaymentOverviewDocument", () => {
  it("states the rent, the due date and the days overdue", () => {
    const rows = amountRows(buildLatePaymentOverviewDocument(latePayment(), withSettings()));
    expect(rows[0]).toEqual({ label: "Verschuldigde huur", value: formatEur(850) });
    expect(rows[1]).toEqual({ label: "Vervaldag", value: formatShortDate("2026-03-01") });
    expect(rows[2]).toEqual({ label: "Dagen te laat", value: "5" });
  });

  it("names the tenant and the property", () => {
    const document = buildLatePaymentOverviewDocument(latePayment(), withSettings());
    expect(document.senderLines).toEqual(["Pieter Peeters"]);
    expect(document.addresseeLines).toEqual(["Jan Janssens"]);
    expect(paragraphs(document)[0]).toBe("Huurder: Jan Janssens\nPand: Apartment 2B");
  });

  it("leaves the place and date line out", () => {
    expect(buildLatePaymentOverviewDocument(latePayment(), withSettings()).placeAndDate).toBe("");
  });

  it("has no interest row when interest is off", () => {
    const document = buildLatePaymentOverviewDocument(
      latePayment(),
      withSettings({ interestEnabled: false }),
    );
    expect(labels(document).some((label) => label.startsWith("Verwijlintresten"))).toBe(false);
  });

  it("has an interest row with the rate when interest is on", () => {
    const document = buildLatePaymentOverviewDocument(
      latePayment(),
      withSettings({ interestEnabled: true, annualInterestRate: 3.75 }),
    );
    const interest = amountRows(document).find((row) => row.label.startsWith("Verwijlintresten"));
    expect(interest?.label).toBe("Verwijlintresten (3,75 % per jaar)");
    expect(interest?.value).toBe(formatEur(calculateInterest(850, 5, 3.75)));
  });

  it("has no fee row when the lease charges no fee", () => {
    const document = buildLatePaymentOverviewDocument(
      latePayment({ latePaymentFeeEnabled: false }),
      withSettings(),
    );
    expect(labels(document)).not.toContain("Vergoeding voor laattijdige betaling");
  });

  it("has a fee row when the lease charges one", () => {
    const document = buildLatePaymentOverviewDocument(
      latePayment({ latePaymentFeeEnabled: true, latePaymentFeeAmount: 15 }),
      withSettings(),
    );
    const fee = amountRows(document).find(
      (row) => row.label === "Vergoeding voor laattijdige betaling",
    );
    expect(fee?.value).toBe(formatEur(15));
  });

  it("totals rent plus interest plus fee, in bold", () => {
    const settings = withSettings({ interestEnabled: true, annualInterestRate: 3.75 });
    const payment = latePayment({ latePaymentFeeEnabled: true, latePaymentFeeAmount: 15 });
    const rows = amountRows(buildLatePaymentOverviewDocument(payment, settings));
    const total = rows[rows.length - 1]!;
    const expected = 850 + calculateInterest(850, 5, 3.75) + 15;
    expect(total.label).toBe("Totaal verschuldigd");
    expect(total.bold).toBe(true);
    expect(total.value).toBe(formatEur(Math.round(expected * 100) / 100));
    expect(rows.filter((row) => row.bold).length).toBe(1);
  });

  it("promises the waiver only under soft enforcement", () => {
    const soft = buildLatePaymentOverviewDocument(
      latePayment({ latePaymentFeeEnabled: true, latePaymentFeeEnforcement: "soft" }),
      withSettings(),
    );
    expect(paragraphs(soft)).toContain(
      `Deze vergoeding vervalt als u binnen ${SOFT_ENFORCEMENT_GRACE_DAYS} dagen betaalt.`,
    );

    const strict = buildLatePaymentOverviewDocument(
      latePayment({ latePaymentFeeEnabled: true, latePaymentFeeEnforcement: "strict" }),
      withSettings(),
    );
    expect(strict.blocks.some((b) => b.kind === "paragraph" && b.text.includes("vervalt"))).toBe(false);

    const noFee = buildLatePaymentOverviewDocument(
      latePayment({ latePaymentFeeEnabled: false, latePaymentFeeEnforcement: "soft" }),
      withSettings(),
    );
    expect(noFee.blocks.some((b) => b.kind === "paragraph" && b.text.includes("vervalt"))).toBe(false);
  });

  it("closes by asking the tenant to pay or get in touch", () => {
    const texts = paragraphs(buildLatePaymentOverviewDocument(latePayment(), withSettings()));
    expect(texts[texts.length - 1]).toBe(
      "Hebt u al betaald of klopt er iets niet, neem dan contact op met uw verhuurder. Anders vragen wij u dit bedrag zo snel mogelijk te betalen.",
    );
  });

  it.each([
    ["nl", "Overzicht laattijdige betaling"],
    ["fr", "Aperçu du paiement en retard"],
    ["de", "Übersicht der verspäteten Zahlung"],
    ["en", "Late payment overview"],
  ] as const)("titles the %s overview", (language, title) => {
    const document = buildLatePaymentOverviewDocument(
      latePayment({ tenantLanguage: language }),
      withSettings(),
    );
    expect(document.language).toBe(language);
    expect(document.title).toBe(title);
    expect(document.subject).toBe(title);
  });
});

// Per-language template resolution (NTF-05, D-12, D-13, D-31, D-32).

/** A settings object whose nine legacy flat template columns are all empty. */
function withoutFlatTemplates(overrides: Partial<FollowUpSettings> = {}): FollowUpSettings {
  return withSettings({
    friendlySubject: null,
    friendlyBody: null,
    formalSubject: null,
    formalBody: null,
    finalSubject: null,
    finalBody: null,
    smsFriendlyMessage: null,
    smsFormalMessage: null,
    smsFinalMessage: null,
    ...overrides,
  });
}

const FR_FORMAL_DOC: EmailTemplateDoc = {
  fr: {
    formal: {
      subject: "Loyer impaye {{propertyName}}",
      body: "Bonjour {{tenantName}}, {{amount}}",
    },
  },
};
const NO_FLAT_EMAIL = { subject: null, body: null };

describe("FALLBACK_TENANT_LANGUAGE (D-31)", () => {
  it("is Dutch, the first value of the tenants.language enum", () => {
    expect(FALLBACK_TENANT_LANGUAGE).toBe("nl");
  });
});

describe("readTemplateDoc (D-32, MariaDB JSON arrives as a string)", () => {
  it("returns the object the driver already parsed", () => {
    expect(readTemplateDoc<EmailTemplateDoc>(FR_FORMAL_DOC)).toEqual(FR_FORMAL_DOC);
  });

  it("parses the same document when the driver hands back LONGTEXT", () => {
    expect(readTemplateDoc<EmailTemplateDoc>(JSON.stringify(FR_FORMAL_DOC))).toEqual(FR_FORMAL_DOC);
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["an empty string", ""],
    ["invalid JSON", "not json"],
    ["a JSON array", "[]"],
    ["a live array", [1, 2]],
    ["a number", 42],
    ["JSON null", "null"],
  ])("returns an empty document for %s without throwing", (_label, raw) => {
    expect(readTemplateDoc<EmailTemplateDoc>(raw)).toEqual({});
  });
});

describe("isLegacyCustomTemplate (the English column defaults)", () => {
  it.each([
    ["Friendly reminder: rent payment due", "friendly", "subject"],
    ["Payment overdue - action required", "formal", "subject"],
    ["Third reminder: rent payment", "final", "subject"],
  ] as const)("rejects the %s column default", (value, level, field) => {
    expect(isLegacyCustomTemplate(value, level, field)).toBe(false);
  });

  it("rejects a built-in default in any of the four languages", () => {
    for (const lang of ["en", "nl", "fr", "de"] as SupportedLanguage[]) {
      expect(
        isLegacyCustomTemplate(DEFAULT_EMAIL_TEMPLATES[lang].formal.subject, "formal", "subject"),
      ).toBe(false);
      expect(
        isLegacyCustomTemplate(DEFAULT_EMAIL_TEMPLATES[lang].formal.body, "formal", "body"),
      ).toBe(false);
      expect(isLegacyCustomTemplate(DEFAULT_SMS_TEMPLATES[lang].formal, "formal", "sms")).toBe(false);
    }
  });

  it("rejects blank, null and undefined", () => {
    expect(isLegacyCustomTemplate("   ", "friendly", "body")).toBe(false);
    expect(isLegacyCustomTemplate(null, "friendly", "body")).toBe(false);
    expect(isLegacyCustomTemplate(undefined, "friendly", "body")).toBe(false);
  });

  it("accepts text the landlord actually wrote", () => {
    expect(isLegacyCustomTemplate("Mijn eigen tekst", "friendly", "body")).toBe(true);
    expect(isLegacyCustomTemplate("Herinnering huur", "friendly", "subject")).toBe(true);
  });
});

describe("resolveEmailTemplate (D-12, D-13)", () => {
  it("uses the stored override for that language and level", () => {
    const resolved = resolveEmailTemplate(FR_FORMAL_DOC, NO_FLAT_EMAIL, "fr", "formal");
    expect(resolved.subject).toBe("Loyer impaye {{propertyName}}");
    expect(resolved.body).toBe("Bonjour {{tenantName}}, {{amount}}");
  });

  it("resolves a JSON string exactly like the equivalent object (R1-1)", () => {
    const fromObject = resolveEmailTemplate(FR_FORMAL_DOC, NO_FLAT_EMAIL, "fr", "formal");
    const fromString = resolveEmailTemplate(
      JSON.stringify(FR_FORMAL_DOC),
      NO_FLAT_EMAIL,
      "fr",
      "formal",
    );
    expect(fromString).toEqual(fromObject);
  });

  it("falls back to the built-in default for a level the document does not override", () => {
    const resolved = resolveEmailTemplate(FR_FORMAL_DOC, NO_FLAT_EMAIL, "fr", "friendly");
    expect(resolved.subject).toBe(DEFAULT_EMAIL_TEMPLATES.fr.friendly.subject);
    expect(resolved.body).toBe(DEFAULT_EMAIL_TEMPLATES.fr.friendly.body);
  });

  it("falls back per field: a blank stored subject, a used stored body", () => {
    const resolved = resolveEmailTemplate(
      { nl: { formal: { subject: "   ", body: "Mijn eigen tekst" } } },
      NO_FLAT_EMAIL,
      "nl",
      "formal",
    );
    expect(resolved.subject).toBe(DEFAULT_EMAIL_TEMPLATES.nl.formal.subject);
    expect(resolved.body).toBe("Mijn eigen tekst");
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["invalid JSON", "not json"],
    ["a JSON array", "[]"],
    ["a number", 42],
  ])("resolves the default for %s without throwing", (_label, stored) => {
    const resolved = resolveEmailTemplate(stored, NO_FLAT_EMAIL, "de", "final");
    expect(resolved.subject).toBe(DEFAULT_EMAIL_TEMPLATES.de.final.subject);
    expect(resolved.body).toBe(DEFAULT_EMAIL_TEMPLATES.de.final.body);
  });

  it("ignores the English friendly_subject column default for a French tenant", () => {
    const resolved = resolveEmailTemplate(
      null,
      { subject: "Friendly reminder: rent payment due", body: null },
      "fr",
      "friendly",
    );
    expect(resolved.subject).toBe(DEFAULT_EMAIL_TEMPLATES.fr.friendly.subject);
    expect(resolved.subject).not.toBe("Friendly reminder: rent payment due");
  });

  it("still honours a genuinely customised legacy flat column", () => {
    const resolved = resolveEmailTemplate(
      null,
      { subject: null, body: "Mijn eigen tekst" },
      "nl",
      "friendly",
    );
    expect(resolved.body).toBe("Mijn eigen tekst");
  });

  it("lets a stored override win over the legacy flat column", () => {
    const resolved = resolveEmailTemplate(
      { nl: { friendly: { body: "Nieuwe tekst" } } },
      { subject: null, body: "Mijn eigen tekst" },
      "nl",
      "friendly",
    );
    expect(resolved.body).toBe("Nieuwe tekst");
  });

  it("falls back to Dutch for a language code outside the four (D-31)", () => {
    const resolved = resolveEmailTemplate(null, NO_FLAT_EMAIL, "it" as SupportedLanguage, "formal");
    expect(resolved.subject).toBe(DEFAULT_EMAIL_TEMPLATES.nl.formal.subject);
    expect(resolved.body).toBe(DEFAULT_EMAIL_TEMPLATES.nl.formal.body);
  });
});

describe("resolveSmsTemplate (D-15)", () => {
  const doc = { fr: { formal: "Bonjour {{tenantName}}" } };

  it("uses the stored override for that language and level", () => {
    expect(resolveSmsTemplate(doc, null, "fr", "formal")).toBe("Bonjour {{tenantName}}");
  });

  it("resolves a JSON string exactly like the equivalent object (R1-1)", () => {
    expect(resolveSmsTemplate(JSON.stringify(doc), null, "fr", "formal")).toBe(
      resolveSmsTemplate(doc, null, "fr", "formal"),
    );
  });

  it("falls back to the built-in default for a level the document does not override", () => {
    expect(resolveSmsTemplate(doc, null, "fr", "friendly")).toBe(DEFAULT_SMS_TEMPLATES.fr.friendly);
  });

  it("treats a blank override as no override", () => {
    expect(resolveSmsTemplate({ nl: { final: "   " } }, null, "nl", "final")).toBe(
      DEFAULT_SMS_TEMPLATES.nl.final,
    );
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["invalid JSON", "not json"],
    ["a JSON array", "[]"],
    ["a number", 42],
  ])("resolves the default for %s without throwing", (_label, stored) => {
    expect(resolveSmsTemplate(stored, null, "de", "formal")).toBe(DEFAULT_SMS_TEMPLATES.de.formal);
  });

  it("ignores a legacy flat value that is only a built-in default", () => {
    expect(resolveSmsTemplate(null, DEFAULT_SMS_TEMPLATES.en.friendly, "fr", "friendly")).toBe(
      DEFAULT_SMS_TEMPLATES.fr.friendly,
    );
  });

  it("still honours a genuinely customised legacy flat value, and lets an override beat it", () => {
    expect(resolveSmsTemplate(null, "Kort eigen bericht", "nl", "friendly")).toBe(
      "Kort eigen bericht",
    );
    expect(
      resolveSmsTemplate({ nl: { friendly: "Nieuw bericht" } }, "Kort eigen bericht", "nl", "friendly"),
    ).toBe("Nieuw bericht");
  });

  it("falls back to Dutch for a language code outside the four (D-31)", () => {
    expect(resolveSmsTemplate(null, null, "it" as SupportedLanguage, "final")).toBe(
      DEFAULT_SMS_TEMPLATES.nl.final,
    );
  });
});

describe("sendReminder template resolution (NTF-05)", () => {
  beforeEach(() => {
    queueEmail.mockClear();
    queueSms.mockClear();
    delete process.env.PAYMENT_EMAIL_TEST_PHASE;
  });

  function sentEmail(): { subject: string; body: string; to: string } {
    expect(queueEmail).toHaveBeenCalledTimes(1);
    return (queueEmail.mock.calls[0] as unknown[])[0] as {
      subject: string;
      body: string;
      to: string;
    };
  }

  it("renders the Dutch template for a tenant with no recorded language (D-31)", async () => {
    await sendReminder(
      latePayment({ tenantLanguage: undefined as unknown as SupportedLanguage }),
      "formal",
      withoutFlatTemplates(),
      "owner-1",
    );
    expect(sentEmail().subject).toBe(DEFAULT_EMAIL_TEMPLATES.nl.formal.subject);
  });

  it("sends the stored French override to a French tenant, with placeholders filled", async () => {
    await sendReminder(
      latePayment({ tenantLanguage: "fr" }),
      "formal",
      withoutFlatTemplates({ emailTemplates: FR_FORMAL_DOC }),
      "owner-1",
    );
    const mail = sentEmail();
    expect(mail.subject).toBe("Loyer impaye Apartment 2B");
    expect(mail.body).toContain("Bonjour Jan Janssens");
    expect(mail.body).not.toContain("{{amount}}");
  });

  it("resolves the stored override when the JSON column arrives as a string (R1-1)", async () => {
    await sendReminder(
      latePayment({ tenantLanguage: "fr" }),
      "formal",
      withoutFlatTemplates({ emailTemplates: JSON.stringify(FR_FORMAL_DOC) }),
      "owner-1",
    );
    expect(sentEmail().subject).toBe("Loyer impaye Apartment 2B");
  });

  it("does not put the English column default in a French tenant's subject", async () => {
    await sendReminder(
      latePayment({ tenantLanguage: "fr" }),
      "friendly",
      withoutFlatTemplates({ friendlySubject: "Friendly reminder: rent payment due" }),
      "owner-1",
    );
    expect(sentEmail().subject).toBe(DEFAULT_EMAIL_TEMPLATES.fr.friendly.subject);
  });

  it("sends the stored SMS override on the e-mail path's SMS leg", async () => {
    await sendReminder(
      latePayment({ tenantLanguage: "fr" }),
      "formal",
      withoutFlatTemplates({
        smsEnabled: true,
        smsTemplates: { fr: { formal: "SMS pour {{tenantName}}" } },
      }),
      "owner-1",
    );
    expect(queueSms).toHaveBeenCalledTimes(1);
    const sms = (queueSms.mock.calls[0] as unknown[])[0] as { body: string };
    expect(sms.body).toBe("SMS pour Jan Janssens");
  });
});

// BILL-03 / D-17: the extra follow-up SMS that rides along with the reminder
// email degrades to WhatsApp when the landlord's plan does not include SMS, and
// is skipped with a logged reason when there is no bridge. The email has
// already gone out at that point, so the tenant is never left unreminded.
describe("sendReminder extra SMS when SMS is not allowed (BILL-03, D-17)", () => {
  const PLAN_BLOCKED = { allowed: false, reason: "plan" as const, used: 0, limit: 50 };
  const LIMIT_BLOCKED = { allowed: false, reason: "limit" as const, used: 50, limit: 50 };

  beforeEach(() => {
    queueEmail.mockClear();
    queueSms.mockClear().mockResolvedValue("sms-job-1");
    getSmsAllowance.mockClear().mockResolvedValue(ALLOWED);
    isWhatsAppConfigured.mockClear().mockReturnValue(false);
    sendWhatsAppLogged.mockClear().mockResolvedValue({ id: "wa-1" });
    delete process.env.PAYMENT_EMAIL_TEST_PHASE;
  });

  function smsOn(extra: Partial<FollowUpSettings> = {}): FollowUpSettings {
    return withoutFlatTemplates({
      smsEnabled: true,
      smsTemplates: { fr: { formal: "SMS pour {{tenantName}}" } },
      ...extra,
    });
  }

  it("free plan + whatsapp configured -> WhatsApp carries the rendered SMS text", async () => {
    getSmsAllowance.mockResolvedValue(PLAN_BLOCKED);
    isWhatsAppConfigured.mockReturnValue(true);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await sendReminder(latePayment({ tenantLanguage: "fr" }), "formal", smsOn(), "owner-1");
      expect(queueEmail).toHaveBeenCalledTimes(1);
      expect(queueSms).not.toHaveBeenCalled();
      expect(sendWhatsAppLogged).toHaveBeenCalledTimes(1);
      const [opts, meta] = sendWhatsAppLogged.mock.calls[0] as unknown as [
        { to: string; body: string },
        { ownerId: string; type: string },
      ];
      expect(opts.body).toBe("SMS pour Jan Janssens");
      expect(meta.ownerId).toBe("owner-1");
      expect(
        log.mock.calls.map((c) => String(c[0])).some((l) => l.includes("SMS not allowed (plan")),
      ).toBe(true);
    } finally {
      log.mockRestore();
    }
  });

  it("limit reached + no bridge -> nothing else is sent and the skip is logged", async () => {
    getSmsAllowance.mockResolvedValue(LIMIT_BLOCKED);
    isWhatsAppConfigured.mockReturnValue(false);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await sendReminder(latePayment({ tenantLanguage: "fr" }), "formal", smsOn(), "owner-1");
      expect(queueEmail).toHaveBeenCalledTimes(1);
      expect(queueSms).not.toHaveBeenCalled();
      expect(sendWhatsAppLogged).not.toHaveBeenCalled();
      expect(
        log.mock.calls.map((c) => String(c[0])).some((l) => l.includes("SMS skipped (limit")),
      ).toBe(true);
    } finally {
      log.mockRestore();
    }
  });

  it("queueSms refusing at the limit (race) degrades instead of throwing", async () => {
    isWhatsAppConfigured.mockReturnValue(true);
    queueSms.mockRejectedValueOnce(new SmsNotAllowedError("limit", 50, 50) as never);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await expect(
        sendReminder(latePayment({ tenantLanguage: "fr" }), "formal", smsOn(), "owner-1"),
      ).resolves.toBeUndefined();
      expect(sendWhatsAppLogged).toHaveBeenCalledTimes(1);
    } finally {
      log.mockRestore();
    }
  });

  it("an SMS failure that is not a plan refusal still surfaces", async () => {
    queueSms.mockRejectedValueOnce(new Error("redis is down") as never);
    await expect(
      sendReminder(latePayment({ tenantLanguage: "fr" }), "formal", smsOn(), "owner-1"),
    ).rejects.toThrow("redis is down");
  });

  it("asks about the lease owner's plan only when an SMS would actually go out", async () => {
    await sendReminder(latePayment(), "formal", withoutFlatTemplates({ smsEnabled: false }), "owner-1");
    expect(getSmsAllowance).not.toHaveBeenCalled();
    await sendReminder(latePayment({ tenantLanguage: "fr" }), "formal", smsOn(), "owner-1");
    expect(getSmsAllowance).toHaveBeenCalledWith("owner-1");
  });
});

// The administrator's copy of a reminder the tenant received on a phone
// channel: the same long letter, addressed to the copy address alone.
describe("sendReminder copy mode (tenant copy address)", () => {
  beforeEach(() => {
    queueEmail.mockClear();
    queueSms.mockClear().mockResolvedValue("sms-job-1");
    getSmsAllowance.mockClear().mockResolvedValue(ALLOWED);
    isWhatsAppConfigured.mockClear().mockReturnValue(false);
    sendWhatsAppLogged.mockClear().mockResolvedValue({ id: "wa-1" });
    delete process.env.PAYMENT_EMAIL_TEST_PHASE;
  });

  const copyTo = { to: "admin@law.be", cc: "second@law.be" };

  function queued(): { to: string; cc?: string; subject: string; body: string; attachments?: unknown[] } {
    expect(queueEmail).toHaveBeenCalledTimes(1);
    return (queueEmail.mock.calls[0] as unknown[])[0] as {
      to: string;
      cc?: string;
      subject: string;
      body: string;
      attachments?: unknown[];
    };
  }

  it("writes to the copy addresses and never to the tenant", async () => {
    await sendReminder(
      latePayment({ tenantEmail: "tenant@example.be", tenantLanguage: "nl" }),
      "formal",
      withoutFlatTemplates(),
      "owner-1",
      undefined,
      undefined,
      { trigger: "schedule" },
      { copyTo, copyOf: "whatsapp" },
    );
    const mail = queued();
    expect(mail.to).toBe("admin@law.be");
    expect(mail.cc).toBe("second@law.be");
    expect(mail.to).not.toContain("tenant@example.be");
    expect(mail.cc).not.toContain("tenant@example.be");
  });

  it("sends the same long template as a normal reminder", async () => {
    await sendReminder(
      latePayment({ tenantLanguage: "nl" }),
      "formal",
      withoutFlatTemplates(),
      "owner-1",
      undefined,
      undefined,
      { trigger: "schedule" },
      { copyTo, copyOf: "sms" },
    );
    expect(queued().subject).toBe(DEFAULT_EMAIL_TEMPLATES.nl.formal.subject);
  });

  it("keeps the PDF overview on the final level", async () => {
    await sendReminder(
      latePayment({ tenantLanguage: "nl" }),
      "final",
      withoutFlatTemplates(),
      "owner-1",
      undefined,
      undefined,
      { trigger: "schedule" },
      { copyTo, copyOf: "whatsapp" },
    );
    expect(queued().attachments).toHaveLength(1);
  });

  it("records which channel the copy is of", async () => {
    await sendReminder(
      latePayment({ tenantLanguage: "nl" }),
      "formal",
      withoutFlatTemplates(),
      "owner-1",
      undefined,
      undefined,
      { trigger: "schedule" },
      { copyTo, copyOf: "whatsapp" },
    );
    const meta = (queueEmail.mock.calls[0] as unknown[])[2] as { metadata: Record<string, unknown> };
    expect(meta.metadata.copyOf).toBe("whatsapp");
  });

  it("does not send the tenant a second short message", async () => {
    await sendReminder(
      latePayment({ tenantLanguage: "nl", tenantPhone: "+32470123456" }),
      "formal",
      withoutFlatTemplates({ smsEnabled: true }),
      "owner-1",
      undefined,
      undefined,
      { trigger: "schedule" },
      { copyTo, copyOf: "whatsapp" },
    );
    expect(queueSms).not.toHaveBeenCalled();
    expect(sendWhatsAppLogged).not.toHaveBeenCalled();
  });

  it("queues nothing during the reminder test phase", async () => {
    process.env.PAYMENT_EMAIL_TEST_PHASE = "true";
    await expect(
      sendReminder(
        latePayment({ tenantLanguage: "nl" }),
        "formal",
        withoutFlatTemplates(),
        "owner-1",
        "landlord@x.be",
        undefined,
        { trigger: "schedule" },
        { copyTo, copyOf: "whatsapp" },
      ),
    ).resolves.toBeUndefined();
    expect(queueEmail).not.toHaveBeenCalled();
  });

  it("refuses to queue an email with an empty recipient", async () => {
    await expect(
      sendReminder(
        latePayment({ tenantEmail: "  " }),
        "formal",
        withoutFlatTemplates(),
        "owner-1",
      ),
    ).rejects.toThrow(/\[PaymentFollowUp\]/);
    expect(queueEmail).not.toHaveBeenCalled();

    await expect(
      sendReminder(
        latePayment({ tenantEmail: "tenant@example.be" }),
        "formal",
        withoutFlatTemplates(),
        "owner-1",
        undefined,
        undefined,
        { trigger: "schedule" },
        { copyTo: { to: "   " }, copyOf: "sms" },
      ),
    ).rejects.toThrow(/\[PaymentFollowUp\]/);
    expect(queueEmail).not.toHaveBeenCalled();
  });
});
