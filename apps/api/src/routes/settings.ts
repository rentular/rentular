import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { getDb, users, paymentFollowUpSettings, smtpSettings } from "@rentular/db";
import { getRequiredUserId } from "../lib/routeAuth";
import { DEFAULT_EMAIL_TEMPLATES, DEFAULT_SMS_TEMPLATES, REMINDER_DEFAULTS, DEFAULT_INTEREST_RATE, DEFAULT_LANDLORD_REPORT_DAYS } from "@rentular/shared";
import type { SupportedLanguage } from "@rentular/shared";
import {
  readTemplateDoc,
  isLegacyCustomTemplate,
  type EmailTemplateDoc,
  type SmsTemplateDoc,
  type ReminderLevel,
} from "../services/paymentFollowUp";
import { encrypt } from "../lib/encryption";
import { createTransport } from "nodemailer";
import { clearTransportCache } from "../lib/email";
import { toE164 } from "../lib/sms";

const db = getDb();

export const settingsRouter = new Hono();

// Update user locale preference (saved to user profile)
settingsRouter.put(
  "/locale",
  zValidator(
    "json",
    z.object({
      locale: z.enum(["nl", "fr", "en", "de"]),
    })
  ),
  async (c) => {
    const { locale } = c.req.valid("json");
    const ownerId = getRequiredUserId(c);
    await db.update(users).set({ locale }).where(eq(users.id, ownerId));
    return c.json({ locale, message: "Language preference saved" });
  }
);

// Landlord profile: type (individual/company) selects the Ponto application,
// VAT is optional (companies). Also settable during onboarding.
settingsRouter.put(
  "/profile",
  zValidator(
    "json",
    z.object({
      landlordType: z.enum(["individual", "company"]),
      vatNumber: z.string().max(32).optional(),
      whatsappNumber: z.string().max(40).optional(),
      indexationAlertsEnabled: z.boolean().optional(),
      // Postal address, the sender block of letters. The bounds are the column
      // widths, so an oversized value is a 400 and never a truncated row.
      street: z.string().max(255).optional(),
      streetNumber: z.string().max(20).optional(),
      box: z.string().max(20).optional(),
      postalCode: z.string().max(10).optional(),
      city: z.string().max(255).optional(),
      country: z.string().length(2).optional(),
    })
  ),
  async (c) => {
    const body = c.req.valid("json");
    const { landlordType, vatNumber, whatsappNumber, indexationAlertsEnabled } = body;
    const ownerId = getRequiredUserId(c);

    const set: {
      landlordType: "individual" | "company";
      vatNumber: string | null;
      whatsappNumber?: string | null;
      indexationAlertsEnabled?: boolean;
      street?: string | null;
      streetNumber?: string | null;
      box?: string | null;
      postalCode?: string | null;
      city?: string | null;
      country?: string | null;
    } = { landlordType, vatNumber: vatNumber?.trim() || null };

    if (whatsappNumber !== undefined) {
      if (!whatsappNumber.trim()) {
        set.whatsappNumber = null;
      } else {
        const normalized = toE164(whatsappNumber);
        if (!normalized) return c.json({ error: "invalid_phone" }, 400);
        set.whatsappNumber = normalized;
      }
    }
    if (indexationAlertsEnabled !== undefined) {
      set.indexationAlertsEnabled = indexationAlertsEnabled;
    }

    // Field by field, never a spread of the request body, so a stray key in the
    // body cannot reach a column it was not meant to.
    const ADDRESS_FIELDS = [
      "street",
      "streetNumber",
      "box",
      "postalCode",
      "city",
      "country",
    ] as const;
    for (const field of ADDRESS_FIELDS) {
      const value = body[field];
      if (value === undefined) continue;
      const trimmed = value.trim();
      set[field] = trimmed ? (field === "country" ? trimmed.toUpperCase() : trimmed) : null;
    }

    await db.update(users).set(set).where(eq(users.id, ownerId));
    return c.json({
      landlordType,
      vatNumber: vatNumber ?? null,
      whatsappNumber: set.whatsappNumber ?? null,
      indexationAlertsEnabled: set.indexationAlertsEnabled ?? true,
      street: set.street ?? null,
      streetNumber: set.streetNumber ?? null,
      box: set.box ?? null,
      postalCode: set.postalCode ?? null,
      city: set.city ?? null,
      country: set.country ?? null,
    });
  }
);

settingsRouter.get("/profile", async (c) => {
  const ownerId = getRequiredUserId(c);
  const rows = await db
    .select({
      landlordType: users.landlordType,
      vatNumber: users.vatNumber,
      whatsappNumber: users.whatsappNumber,
      indexationAlertsEnabled: users.indexationAlertsEnabled,
      street: users.street,
      streetNumber: users.streetNumber,
      box: users.box,
      postalCode: users.postalCode,
      city: users.city,
      country: users.country,
    })
    .from(users)
    .where(eq(users.id, ownerId))
    .limit(1);
  return c.json({
    landlordType: rows[0]?.landlordType ?? "individual",
    vatNumber: rows[0]?.vatNumber ?? "",
    whatsappNumber: rows[0]?.whatsappNumber ?? "",
    indexationAlertsEnabled: rows[0]?.indexationAlertsEnabled ?? true,
    street: rows[0]?.street ?? "",
    streetNumber: rows[0]?.streetNumber ?? "",
    box: rows[0]?.box ?? "",
    postalCode: rows[0]?.postalCode ?? "",
    city: rows[0]?.city ?? "",
    country: rows[0]?.country ?? "BE",
  });
});

// === Payment follow-up settings (NTF-05, D-12 to D-16, D-32) ===
//
// Reminder schedule, late-payment interest and the landlord's own template
// text. Templates live in two JSON documents keyed language then level and
// hold overrides only: an absent or blank field means "use the built-in
// default" (D-13), which is also exactly what "reset to default" leaves
// behind (D-16). Days and interest are written whether or not the request
// carries any template, so a reminder interval never depends on template
// text (D-14). The nine flat template columns stay as a read path for text
// written before the documents existed (R1-4).

const TEMPLATE_LANGUAGES = ["nl", "fr", "de", "en"] as const;
const REMINDER_LEVELS: readonly ReminderLevel[] = ["friendly", "formal", "final"];
const TEMPLATE_FIELDS = ["subject", "body"] as const;

type EmailLevels = NonNullable<EmailTemplateDoc["nl"]>;
type SmsLevels = NonNullable<SmsTemplateDoc["nl"]>;

const emailLevelSchema = z
  .object({
    // 500 is the friendly_subject column width, so an oversized subject is a
    // 400 and never a truncated row (T-11.1-30). No min(1) anywhere: a blank
    // field is a cleared override, not a validation error (D-13).
    subject: z.string().max(500).optional(),
    body: z.string().optional(),
  })
  .optional();

const emailLanguageSchema = z
  .object({
    friendly: emailLevelSchema,
    formal: emailLevelSchema,
    final: emailLevelSchema,
  })
  .optional();

const smsLevelSchema = z.string().max(1600).optional();

const smsLanguageSchema = z
  .object({
    friendly: smsLevelSchema,
    formal: smsLevelSchema,
    final: smsLevelSchema,
  })
  .optional();

/** templates: { [lang]?: { [level]?: { subject?, body? } } } */
const emailTemplatesSchema = z.object({
  nl: emailLanguageSchema,
  fr: emailLanguageSchema,
  de: emailLanguageSchema,
  en: emailLanguageSchema,
});

/** smsTemplates: { [lang]?: { [level]?: string } } */
const smsTemplatesSchema = z.object({
  nl: smsLanguageSchema,
  fr: smsLanguageSchema,
  de: smsLanguageSchema,
  en: smsLanguageSchema,
});

type EmailTemplatesInput = z.infer<typeof emailTemplatesSchema>;
type SmsTemplatesInput = z.infer<typeof smsTemplatesSchema>;
type FollowUpRow = typeof paymentFollowUpSettings.$inferSelect;
type FollowUpWrite = Partial<typeof paymentFollowUpSettings.$inferInsert>;
type TemplateDocuments = { email: EmailTemplateDoc; sms: SmsTemplateDoc };

/**
 * What is worth storing out of an e-mail document the page sent: trimmed text
 * that is neither blank nor a copy of the built-in default for that language
 * and level. Empty levels and empty languages are dropped, so a cleared field
 * and a never-set field end up as the same stored state.
 */
function normaliseEmailDoc(input: EmailTemplatesInput): EmailTemplateDoc {
  const doc: EmailTemplateDoc = {};
  for (const lang of TEMPLATE_LANGUAGES) {
    const langInput = input[lang];
    if (!langInput) continue;
    const levels: EmailLevels = {};
    for (const level of REMINDER_LEVELS) {
      const slot = langInput[level];
      if (!slot) continue;
      const kept: { subject?: string; body?: string } = {};
      for (const field of TEMPLATE_FIELDS) {
        const text = (slot[field] ?? "").trim();
        if (!text) continue;
        if (text === DEFAULT_EMAIL_TEMPLATES[lang][level][field].trim()) continue;
        kept[field] = text;
      }
      if (Object.keys(kept).length > 0) levels[level] = kept;
    }
    if (Object.keys(levels).length > 0) doc[lang] = levels;
  }
  return doc;
}

/** The same for the short SMS and WhatsApp text (D-15). */
function normaliseSmsDoc(input: SmsTemplatesInput): SmsTemplateDoc {
  const doc: SmsTemplateDoc = {};
  for (const lang of TEMPLATE_LANGUAGES) {
    const langInput = input[lang];
    if (!langInput) continue;
    const levels: SmsLevels = {};
    for (const level of REMINDER_LEVELS) {
      const text = (langInput[level] ?? "").trim();
      if (!text) continue;
      if (text === DEFAULT_SMS_TEMPLATES[lang][level].trim()) continue;
      levels[level] = text;
    }
    if (Object.keys(levels).length > 0) doc[lang] = levels;
  }
  return doc;
}

/** The language the landlord edits in: users.locale, else Dutch (D-31). */
function ownerLanguage(locale: string | null | undefined): SupportedLanguage {
  const code = (locale ?? "").slice(0, 2).toLowerCase();
  return (TEMPLATE_LANGUAGES as readonly string[]).includes(code)
    ? (code as SupportedLanguage)
    : "nl";
}

/** The two flat e-mail columns of one level. */
function flatEmailSlot(row: FollowUpRow, level: ReminderLevel) {
  if (level === "friendly") return { subject: row.friendlySubject, body: row.friendlyBody };
  if (level === "formal") return { subject: row.formalSubject, body: row.formalBody };
  return { subject: row.finalSubject, body: row.finalBody };
}

/** The flat SMS column of one level. */
function flatSmsValue(row: FollowUpRow, level: ReminderLevel): string | null {
  if (level === "friendly") return row.smsFriendlyMessage;
  if (level === "formal") return row.smsFormalMessage;
  return row.smsFinalMessage;
}

/**
 * The landlord's older single-slot text, read out of the flat columns and
 * shown under their own language until the first save moves it into the
 * document (R1-4). isLegacyCustomTemplate is what keeps an untouched row's
 * English column defaults from being mistaken for a customisation.
 */
function legacyEmailDoc(row: FollowUpRow, lang: SupportedLanguage): EmailTemplateDoc {
  const levels: EmailLevels = {};
  for (const level of REMINDER_LEVELS) {
    const flat = flatEmailSlot(row, level);
    const kept: { subject?: string; body?: string } = {};
    for (const field of TEMPLATE_FIELDS) {
      const value = flat[field];
      if (isLegacyCustomTemplate(value, level, field)) kept[field] = (value as string).trim();
    }
    if (Object.keys(kept).length > 0) levels[level] = kept;
  }
  return Object.keys(levels).length > 0 ? { [lang]: levels } : {};
}

function legacySmsDoc(row: FollowUpRow, lang: SupportedLanguage): SmsTemplateDoc {
  const levels: SmsLevels = {};
  for (const level of REMINDER_LEVELS) {
    const value = flatSmsValue(row, level);
    if (isLegacyCustomTemplate(value, level, "sms")) levels[level] = (value as string).trim();
  }
  return Object.keys(levels).length > 0 ? { [lang]: levels } : {};
}

function hasLegacyEmail(row: FollowUpRow): boolean {
  return REMINDER_LEVELS.some((level) => {
    const flat = flatEmailSlot(row, level);
    return TEMPLATE_FIELDS.some((field) => isLegacyCustomTemplate(flat[field], level, field));
  });
}

function hasLegacySms(row: FollowUpRow): boolean {
  return REMINDER_LEVELS.some((level) =>
    isLegacyCustomTemplate(flatSmsValue(row, level), level, "sms"),
  );
}

/**
 * The override documents of one row. readTemplateDoc is plan 09's guard: a
 * MariaDB JSON column is a LONGTEXT, so mysql2 hands it back as a string
 * (D-32), and anything that is not an object document reads as "no
 * overrides". The landlord's locale is only read when a legacy flat value
 * actually needs a language to sit under.
 */
async function storedTemplates(row: FollowUpRow | null, ownerId: string): Promise<TemplateDocuments> {
  const email = readTemplateDoc<EmailTemplateDoc>(row?.emailTemplates);
  const sms = readTemplateDoc<SmsTemplateDoc>(row?.smsTemplates);
  if (!row) return { email, sms };
  const needEmail = Object.keys(email).length === 0 && hasLegacyEmail(row);
  const needSms = Object.keys(sms).length === 0 && hasLegacySms(row);
  if (!needEmail && !needSms) return { email, sms };
  const ownerRow = (
    await db.select({ locale: users.locale }).from(users).where(eq(users.id, ownerId)).limit(1)
  )[0];
  const lang = ownerLanguage(ownerRow?.locale);
  return {
    email: needEmail ? legacyEmailDoc(row, lang) : email,
    sms: needSms ? legacySmsDoc(row, lang) : sms,
  };
}

/**
 * The one response shape, used by the GET and by the PUT echo: the stored
 * scalars, the override documents, and the real built-in defaults for all
 * four languages so the editor keeps no copy of them (D-14).
 */
function followUpResponse(row: FollowUpRow | null, templates: TemplateDocuments) {
  return {
    enabled: row?.enabled ?? true,
    friendlyReminderDays: row?.friendlyReminderDays ?? REMINDER_DEFAULTS.friendly,
    formalReminderDays: row?.formalReminderDays ?? REMINDER_DEFAULTS.formal,
    finalReminderDays: row?.finalReminderDays ?? REMINDER_DEFAULTS.final,
    interestEnabled: row?.interestEnabled ?? false,
    // The column is a decimal, which the driver returns as a string.
    annualInterestRate: Number(row?.annualInterestRate ?? DEFAULT_INTEREST_RATE),
    smsEnabled: row?.smsEnabled ?? false,
    smsDueReminderEnabled: row?.smsDueReminderEnabled ?? false,
    templates: templates.email,
    smsTemplates: templates.sms,
    defaults: { email: DEFAULT_EMAIL_TEMPLATES, sms: DEFAULT_SMS_TEMPLATES },
  };
}

// Get payment follow-up settings for the current owner
settingsRouter.get("/payment-follow-up", async (c) => {
  // The owner is resolved before anything is read, and every read below is
  // filtered on it; owner_id is unique on the table.
  const ownerId = getRequiredUserId(c);
  try {
    const rows = await db
      .select()
      .from(paymentFollowUpSettings)
      .where(eq(paymentFollowUpSettings.ownerId, ownerId))
      .limit(1);
    const row = rows[0] ?? null;
    return c.json({ data: followUpResponse(row, await storedTemplates(row, ownerId)) });
  } catch (err) {
    console.error("[Settings] Follow-up read failed:", err);
    return c.json({ error: "Could not read the payment follow-up settings" }, 500);
  }
});

// Update payment follow-up settings
settingsRouter.put(
  "/payment-follow-up",
  zValidator(
    "json",
    z
      .object({
        enabled: z.boolean(),
        friendlyReminderDays: z.number().int().min(0).max(90),
        formalReminderDays: z.number().int().min(0).max(90),
        finalReminderDays: z.number().int().min(0).max(90),
        interestEnabled: z.boolean(),
        annualInterestRate: z.number().min(0).max(100),
        smsDueReminderEnabled: z.boolean().optional(),
        // Absent means "leave the stored document alone"; present means it is
        // the whole truth for that channel.
        templates: emailTemplatesSchema.optional(),
        smsTemplates: smsTemplatesSchema.optional(),
      })
      .refine(
        (data) =>
          data.friendlyReminderDays <= data.formalReminderDays &&
          data.formalReminderDays <= data.finalReminderDays,
        {
          message: "Reminder days must be in ascending order (friendly <= formal <= final)",
        }
      )
  ),
  async (c) => {
    const data = c.req.valid("json");
    const ownerId = getRequiredUserId(c);

    // Field by field, never a spread of the request body, so a stray key in
    // the body cannot reach a column it was not meant to (T-11.1-29).
    const set: FollowUpWrite = {
      enabled: data.enabled,
      friendlyReminderDays: data.friendlyReminderDays,
      formalReminderDays: data.formalReminderDays,
      finalReminderDays: data.finalReminderDays,
      interestEnabled: data.interestEnabled,
      annualInterestRate: String(data.annualInterestRate),
    };
    if (data.smsDueReminderEnabled !== undefined) {
      set.smsDueReminderEnabled = data.smsDueReminderEnabled;
    }
    if (data.templates !== undefined) {
      const doc = normaliseEmailDoc(data.templates);
      // Drizzle gets a plain object; the driver does the encoding.
      set.emailTemplates = Object.keys(doc).length > 0 ? doc : null;
      // The document just sent is now the whole truth for e-mail, so a
      // leftover flat value cannot defeat "reset to default" (D-16).
      set.friendlySubject = null;
      set.friendlyBody = null;
      set.formalSubject = null;
      set.formalBody = null;
      set.finalSubject = null;
      set.finalBody = null;
    }
    if (data.smsTemplates !== undefined) {
      const doc = normaliseSmsDoc(data.smsTemplates);
      set.smsTemplates = Object.keys(doc).length > 0 ? doc : null;
      set.smsFriendlyMessage = null;
      set.smsFormalMessage = null;
      set.smsFinalMessage = null;
    }

    try {
      const existing =
        (
          await db
            .select()
            .from(paymentFollowUpSettings)
            .where(eq(paymentFollowUpSettings.ownerId, ownerId))
            .limit(1)
        )[0] ?? null;
      if (existing) {
        await db
          .update(paymentFollowUpSettings)
          .set(set)
          .where(eq(paymentFollowUpSettings.ownerId, ownerId));
      } else {
        // `set` was built field by field above; id and ownerId are the only
        // keys added here, and ownerId comes from the session, not the body.
        await db.insert(paymentFollowUpSettings).values({
          id: crypto.randomUUID(),
          ownerId,
          ...set,
        });
      }

      // A channel the request did not carry keeps whatever is stored, which is
      // what the page needs back to leave the other tab's editor intact.
      const current =
        data.templates === undefined || data.smsTemplates === undefined
          ? await storedTemplates(existing, ownerId)
          : { email: {}, sms: {} };
      const templates: TemplateDocuments = {
        email:
          data.templates !== undefined
            ? ((set.emailTemplates as EmailTemplateDoc | null) ?? {})
            : current.email,
        sms:
          data.smsTemplates !== undefined
            ? ((set.smsTemplates as SmsTemplateDoc | null) ?? {})
            : current.sms,
      };
      const saved = { ...(existing ?? {}), ...set } as FollowUpRow;
      return c.json({
        data: followUpResponse(saved, templates),
        message: "Payment follow-up settings updated",
      });
    } catch (err) {
      console.error("[Settings] Follow-up save failed:", err);
      return c.json({ error: "Could not save the payment follow-up settings" }, 500);
    }
  }
);


// Lightweight SMS settings: provider status + the due-date reminder toggle.
settingsRouter.get("/sms", async (c) => {
  const ownerId = getRequiredUserId(c);
  const row = (
    await db
      .select({ due: paymentFollowUpSettings.smsDueReminderEnabled })
      .from(paymentFollowUpSettings)
      .where(eq(paymentFollowUpSettings.ownerId, ownerId))
      .limit(1)
  )[0];
  const provider = (process.env.SMS_PROVIDER || "console").toLowerCase();
  return c.json({
    data: {
      configured: provider !== "" && provider !== "console",
      provider,
      dueReminderEnabled: row?.due ?? false,
    },
  });
});

settingsRouter.put(
  "/sms",
  zValidator("json", z.object({ dueReminderEnabled: z.boolean() })),
  async (c) => {
    const ownerId = getRequiredUserId(c);
    const { dueReminderEnabled } = c.req.valid("json");
    const existing = await db
      .select({ id: paymentFollowUpSettings.id })
      .from(paymentFollowUpSettings)
      .where(eq(paymentFollowUpSettings.ownerId, ownerId))
      .limit(1);
    if (existing[0]) {
      await db
        .update(paymentFollowUpSettings)
        .set({ smsDueReminderEnabled: dueReminderEnabled })
        .where(eq(paymentFollowUpSettings.ownerId, ownerId));
    } else {
      await db.insert(paymentFollowUpSettings).values({
        id: crypto.randomUUID(),
        ownerId,
        smsDueReminderEnabled: dueReminderEnabled,
      });
    }
    return c.json({ data: { dueReminderEnabled } });
  },
);

// Reset payment follow-up settings to defaults
settingsRouter.post("/payment-follow-up/reset", async (c) => {
  const ownerId = getRequiredUserId(c);
  await db.delete(paymentFollowUpSettings).where(eq(paymentFollowUpSettings.ownerId, ownerId));
  return c.json({ message: "Settings reset to defaults" });
});

// Preview an email template with sample data
settingsRouter.post(
  "/payment-follow-up/preview",
  zValidator(
    "json",
    z.object({
      subject: z.string(),
      body: z.string(),
    })
  ),
  async (c) => {
    const { subject, body } = c.req.valid("json");
    // Replace placeholders with sample data for preview
    const sampleVars: Record<string, string> = {
      tenantName: "Jan Janssens",
      amount: "EUR850.00",
      dueDate: "2026-03-01",
      propertyName: "Apartment 2B, Koningstraat 15",
      daysPastDue: "5",
      interestAmount: "EUR1.23",
      totalOwed: "EUR851.23",
      ownerName: "Property Owner",
    };

    const renderedSubject = subject.replace(
      /\{\{(\w+)\}\}/g,
      (_, key) => sampleVars[key] ?? ""
    );
    const renderedBody = body.replace(
      /\{\{(\w+)\}\}/g,
      (_, key) => sampleVars[key] ?? ""
    );

    return c.json({ subject: renderedSubject, body: renderedBody });
  }
);

// --- Landlord report settings ---

// Get landlord report settings
settingsRouter.get("/landlord-report", async (c) => {
  const ownerId = getRequiredUserId(c);
  const result = await db.select().from(paymentFollowUpSettings)
    .where(eq(paymentFollowUpSettings.ownerId, ownerId));
  if (result[0]) {
    const reportDays = result[0].landlordReportDays
      ? result[0].landlordReportDays.split(",").map(Number)
      : [...DEFAULT_LANDLORD_REPORT_DAYS];
    return c.json({
      data: {
        enabled: result[0].landlordReportEnabled,
        reportDays,
        skipIfAllPaid: result[0].landlordReportSkipIfAllPaid,
      },
    });
  }
  // Return defaults if no settings exist
  return c.json({
    data: {
      enabled: true,
      reportDays: [...DEFAULT_LANDLORD_REPORT_DAYS],
      skipIfAllPaid: false,
    },
  });
});

// Update landlord report settings
settingsRouter.put(
  "/landlord-report",
  zValidator(
    "json",
    z.object({
      enabled: z.boolean(),
      reportDays: z
        .array(z.number().int().min(1).max(28))
        .min(1)
        .max(28)
        .refine(
          (days) => new Set(days).size === days.length,
          { message: "Report days must be unique" }
        ),
      skipIfAllPaid: z.boolean(),
    })
  ),
  async (c) => {
    const data = c.req.valid("json");
    const ownerId = getRequiredUserId(c);
    const landlordReportDays = data.reportDays.join(",");
    const existing = await db.select().from(paymentFollowUpSettings)
      .where(eq(paymentFollowUpSettings.ownerId, ownerId));
    if (existing[0]) {
      await db.update(paymentFollowUpSettings).set({
        landlordReportEnabled: data.enabled,
        landlordReportDays,
        landlordReportSkipIfAllPaid: data.skipIfAllPaid,
      }).where(eq(paymentFollowUpSettings.ownerId, ownerId));
    } else {
      await db.insert(paymentFollowUpSettings).values({
        id: crypto.randomUUID(),
        ownerId,
        landlordReportEnabled: data.enabled,
        landlordReportDays,
        landlordReportSkipIfAllPaid: data.skipIfAllPaid,
      });
    }
    return c.json({ data, message: "Landlord report settings updated" });
  }
);

// --- SMTP settings ---

// Get SMTP settings for the current owner (password masked)
settingsRouter.get("/smtp", async (c) => {
  const ownerId = getRequiredUserId(c);
  const result = await db.select().from(smtpSettings).where(eq(smtpSettings.ownerId, ownerId)).limit(1);
  if (!result[0]) {
    return c.json({ data: null });
  }
  // Return settings with password masked
  return c.json({
    data: {
      host: result[0].host,
      port: result[0].port,
      username: result[0].username,
      fromAddress: result[0].fromAddress,
      fromName: result[0].fromName,
      verified: result[0].verified,
      lastVerifiedAt: result[0].lastVerifiedAt,
      hasPassword: true, // Indicate password is set without exposing it
    },
  });
});

// Save/update SMTP settings with encrypted password
settingsRouter.put(
  "/smtp",
  zValidator("json", z.object({
    host: z.string().min(1).max(255),
    port: z.number().int().min(1).max(65535),
    username: z.string().min(1).max(255),
    password: z.string().min(1),
    fromAddress: z.string().email().max(255),
    fromName: z.string().max(255).optional(),
  })),
  async (c) => {
    const data = c.req.valid("json");
    const ownerId = getRequiredUserId(c);

    const { encrypted, iv, tag } = encrypt(data.password);

    const existing = await db.select().from(smtpSettings).where(eq(smtpSettings.ownerId, ownerId)).limit(1);

    if (existing[0]) {
      await db.update(smtpSettings).set({
        host: data.host,
        port: data.port,
        username: data.username,
        passwordEncrypted: encrypted,
        passwordIv: iv,
        passwordTag: tag,
        fromAddress: data.fromAddress,
        fromName: data.fromName || null,
        verified: false, // Reset verification on any change
        updatedAt: new Date(),
      }).where(eq(smtpSettings.ownerId, ownerId));
    } else {
      await db.insert(smtpSettings).values({
        id: crypto.randomUUID(),
        ownerId,
        host: data.host,
        port: data.port,
        username: data.username,
        passwordEncrypted: encrypted,
        passwordIv: iv,
        passwordTag: tag,
        fromAddress: data.fromAddress,
        fromName: data.fromName || null,
        verified: false,
      });
    }

    clearTransportCache(ownerId);
    return c.json({ message: "SMTP settings saved" });
  }
);

// Test SMTP connection and send a test email to the landlord
settingsRouter.post(
  "/smtp/test",
  zValidator("json", z.object({
    host: z.string().min(1),
    port: z.number().int(),
    username: z.string().min(1),
    password: z.string().min(1),
    fromAddress: z.string().email(),
  })),
  async (c) => {
    const data = c.req.valid("json");
    const ownerId = getRequiredUserId(c);

    const transport = createTransport({
      host: data.host,
      port: data.port,
      secure: data.port === 465,
      auth: { user: data.username, pass: data.password },
    });

    try {
      await transport.verify(); // Validates connection + auth
      // Send a real test email to the landlord
      const owner = await db.select().from(users).where(eq(users.id, ownerId)).limit(1);
      if (owner[0]?.email) {
        await transport.sendMail({
          from: data.fromAddress,
          to: owner[0].email,
          subject: "Rentular SMTP Test",
          text: "This is a test email from Rentular to verify your SMTP settings are working correctly.",
        });
      }
      // Mark as verified in the DB if settings exist
      await db.update(smtpSettings).set({
        verified: true,
        lastVerifiedAt: new Date(),
      }).where(eq(smtpSettings.ownerId, ownerId));
      return c.json({ success: true, message: "SMTP connection verified and test email sent" });
    } catch (err) {
      return c.json({ success: false, error: String(err) }, 400);
    } finally {
      transport.close();
    }
  }
);

// Remove SMTP settings (revert to platform default)
settingsRouter.delete("/smtp", async (c) => {
  const ownerId = getRequiredUserId(c);
  await db.delete(smtpSettings).where(eq(smtpSettings.ownerId, ownerId));
  clearTransportCache(ownerId);
  return c.json({ message: "SMTP settings removed, using platform defaults" });
});
