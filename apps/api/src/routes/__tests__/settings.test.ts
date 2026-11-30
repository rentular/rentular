import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { Hono } from "hono";
import {
  DEFAULT_EMAIL_TEMPLATES,
  DEFAULT_SMS_TEMPLATES,
  REMINDER_DEFAULTS,
  DEFAULT_INTEREST_RATE,
} from "@rentular/shared";

/** Rows the next db.select() resolves to. */
const selectQueue: unknown[][] = [];
/** Every object handed to db.update(...).set(...). */
const updateSets: Record<string, unknown>[] = [];
/** Every object handed to db.insert(...).values(...). */
const insertValues: Record<string, unknown>[] = [];

function chain(kind: "select" | "update" | "insert" | "delete"): unknown {
  const target = function () {};
  return new Proxy(target, {
    get(_t, prop: string) {
      if (prop === "then") {
        const rows = kind === "select" ? selectQueue.shift() ?? [] : [];
        const r = Promise.resolve(rows);
        return r.then.bind(r);
      }
      return (...args: unknown[]) => {
        if (kind === "update" && prop === "set") {
          updateSets.push(args[0] as Record<string, unknown>);
        }
        if (kind === "insert" && prop === "values") {
          insertValues.push(args[0] as Record<string, unknown>);
        }
        return chain(kind);
      };
    },
  });
}

vi.mock("@rentular/db", () => ({
  getDb: vi.fn(() => ({
    select: () => chain("select"),
    update: () => chain("update"),
    insert: () => chain("insert"),
    delete: () => chain("delete"),
  })),
  users: {},
  smtpSettings: {},
  paymentFollowUpSettings: {},
  communications: {},
  eq: vi.fn(),
}));

vi.mock("drizzle-orm", () => {
  const f = vi.fn((...a: unknown[]) => ({ a }));
  return { eq: f, and: f, desc: f, lt: f, gte: f, lte: f, inArray: f, like: f, sql: f, isNotNull: f, isNull: f };
});

vi.mock("bullmq", () => {
  class MockQueue {
    add = vi.fn().mockResolvedValue({ id: "j" });
    constructor() {}
  }
  class MockWorker {
    on = vi.fn();
    constructor(..._args: unknown[]) {}
  }
  return { Queue: MockQueue, Worker: MockWorker };
});

vi.mock("../../lib/email", () => ({
  sendEmail: vi.fn(),
  renderTemplate: vi.fn((t: string) => t),
  getTransportForOwner: vi.fn(),
  clearTransportCache: vi.fn(),
}));

vi.mock("../../lib/sms", () => ({
  sendSms: vi.fn(),
  normalizePhoneNumber: vi.fn((p: string) => p),
  toE164: vi.fn((p: string) => p),
}));

beforeAll(() => {
  process.env.AUTH_SECRET = "test-secret-please-change-0123456789";
});

beforeEach(() => {
  selectQueue.length = 0;
  updateSets.length = 0;
  insertValues.length = 0;
});

async function settingsApp() {
  const { settingsRouter } = await import("../settings");
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("userId", "user-A");
    c.set("tokenScope", null);
    await next();
  });
  app.route("/settings", settingsRouter);
  return app;
}

function put(app: Hono, path: string, body: unknown) {
  return app.request(path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("PUT /settings/profile postal address (ARR, D-12)", () => {
  it("saves the six address fields and stores an empty box as null", async () => {
    const res = await put(await settingsApp(), "/settings/profile", {
      landlordType: "individual",
      street: "Lindestraat",
      streetNumber: "97",
      box: "",
      postalCode: "3000",
      city: "Leuven",
      country: "be",
    });

    expect(res.status).toBe(200);
    expect(updateSets).toHaveLength(1);
    expect(updateSets[0]).toMatchObject({
      street: "Lindestraat",
      streetNumber: "97",
      box: null,
      postalCode: "3000",
      city: "Leuven",
      country: "BE",
    });
    expect(await res.json()).toMatchObject({
      street: "Lindestraat",
      streetNumber: "97",
      box: null,
      postalCode: "3000",
      city: "Leuven",
      country: "BE",
    });
  });

  it("leaves the address columns alone when the body carries no address key", async () => {
    const res = await put(await settingsApp(), "/settings/profile", {
      landlordType: "company",
      vatNumber: "BE0123456789",
    });

    expect(res.status).toBe(200);
    expect(updateSets).toHaveLength(1);
    for (const key of ["street", "streetNumber", "box", "postalCode", "city", "country"]) {
      expect(updateSets[0]).not.toHaveProperty(key);
    }
  });

  it("rejects values wider than the columns", async () => {
    const app = await settingsApp();
    const base = { landlordType: "individual" as const };

    const longStreet = await put(app, "/settings/profile", { ...base, street: "x".repeat(256) });
    expect(longStreet.status).toBe(400);

    const longPostalCode = await put(app, "/settings/profile", { ...base, postalCode: "1".repeat(11) });
    expect(longPostalCode.status).toBe(400);

    const longCountry = await put(app, "/settings/profile", { ...base, country: "BEL" });
    expect(longCountry.status).toBe(400);

    expect(updateSets).toHaveLength(0);
  });
});

describe("GET /settings/profile postal address (ARR, D-12)", () => {
  it("returns the stored address", async () => {
    selectQueue.push([
      {
        landlordType: "individual",
        vatNumber: null,
        whatsappNumber: null,
        indexationAlertsEnabled: true,
        street: "Lindestraat",
        streetNumber: "97",
        box: "3",
        postalCode: "3000",
        city: "Leuven",
        country: "BE",
      },
    ]);

    const res = await (await settingsApp()).request("/settings/profile");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      street: "Lindestraat",
      streetNumber: "97",
      box: "3",
      postalCode: "3000",
      city: "Leuven",
      country: "BE",
    });
  });

  it("returns empty strings for an address that was never filled in, with BE as the country", async () => {
    selectQueue.push([
      {
        landlordType: null,
        vatNumber: null,
        whatsappNumber: null,
        indexationAlertsEnabled: true,
        street: null,
        streetNumber: null,
        box: null,
        postalCode: null,
        city: null,
        country: null,
      },
    ]);

    const res = await (await settingsApp()).request("/settings/profile");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      street: "",
      streetNumber: "",
      box: "",
      postalCode: "",
      city: "",
      country: "BE",
    });
  });
});

describe("SMS template fields in follow-up settings (NTF-05)", () => {
  it("should have SMS template fields in DEFAULT_SETTINGS", async () => {
    const { DEFAULT_SETTINGS } = await import("../../services/paymentFollowUp");

    expect(DEFAULT_SETTINGS).toHaveProperty("smsEnabled");
    expect(DEFAULT_SETTINGS).toHaveProperty("smsFriendlyMessage");
    expect(DEFAULT_SETTINGS).toHaveProperty("smsFormalMessage");
    expect(DEFAULT_SETTINGS).toHaveProperty("smsFinalMessage");
  });

  it("should have non-empty default SMS templates", async () => {
    const { DEFAULT_SETTINGS } = await import("../../services/paymentFollowUp");

    expect(DEFAULT_SETTINGS.smsFriendlyMessage.length).toBeGreaterThan(0);
    expect(DEFAULT_SETTINGS.smsFormalMessage.length).toBeGreaterThan(0);
    expect(DEFAULT_SETTINGS.smsFinalMessage.length).toBeGreaterThan(0);
  });

  it("should have SMS templates containing payment-related placeholders", async () => {
    const { DEFAULT_SETTINGS } = await import("../../services/paymentFollowUp");

    // All SMS templates should contain amount and property placeholders
    expect(DEFAULT_SETTINGS.smsFriendlyMessage).toContain("{{amount}}");
    expect(DEFAULT_SETTINGS.smsFormalMessage).toContain("{{amount}}");
    expect(DEFAULT_SETTINGS.smsFinalMessage).toContain("{{amount}}");
    expect(DEFAULT_SETTINGS.smsFriendlyMessage).toContain("{{propertyName}}");
  });

  it("should have all three email reminder levels", async () => {
    const { DEFAULT_SETTINGS } = await import("../../services/paymentFollowUp");

    expect(DEFAULT_SETTINGS.friendlySubject).toBeDefined();
    expect(DEFAULT_SETTINGS.friendlyBody).toBeDefined();
    expect(DEFAULT_SETTINGS.formalSubject).toBeDefined();
    expect(DEFAULT_SETTINGS.formalBody).toBeDefined();
    expect(DEFAULT_SETTINGS.finalSubject).toBeDefined();
    expect(DEFAULT_SETTINGS.finalBody).toBeDefined();
  });
});

// === Payment follow-up: the per-language template contract (NTF-05, D-12 to D-16) ===
//
// Every save returned 400 until this contract landed: the page PUTs `templates`
// and `smsTemplates` while the schema demanded six flat min(1) strings it never
// sends. These cases pin the shape the page sends (plan 11), not the shape the
// old schema wanted.

const LANGS = ["nl", "fr", "de", "en"] as const;
const LEVELS = ["friendly", "formal", "final"] as const;

/** The six scalars the Settings page's FollowUpSettings interface holds. */
function scalars(over: Record<string, unknown> = {}) {
  return {
    enabled: true,
    friendlyReminderDays: 3,
    formalReminderDays: 10,
    finalReminderDays: 21,
    interestEnabled: false,
    annualInterestRate: 3.75,
    ...over,
  };
}

/** A full custom e-mail document: four languages, three levels, both fields. */
function fullEmailDoc() {
  const doc: Record<string, Record<string, { subject: string; body: string }>> = {};
  for (const lang of LANGS) {
    doc[lang] = {};
    for (const level of LEVELS) {
      doc[lang][level] = {
        subject: `Subject ${lang} ${level}`,
        body: `Body ${lang} ${level} for {{tenantName}}`,
      };
    }
  }
  return doc;
}

function fullSmsDoc() {
  const doc: Record<string, Record<string, string>> = {};
  for (const lang of LANGS) {
    doc[lang] = {};
    for (const level of LEVELS) {
      doc[lang][level] = `Short ${lang} ${level} {{amount}}`;
    }
  }
  return doc;
}

/** The one row db.select() resolves to for the follow-up settings read. */
function settingsRow(over: Record<string, unknown> = {}) {
  return {
    id: "settings-A",
    ownerId: "user-A",
    enabled: true,
    friendlyReminderDays: 0,
    formalReminderDays: 3,
    finalReminderDays: 6,
    interestEnabled: false,
    annualInterestRate: "3.75",
    smsEnabled: false,
    smsDueReminderEnabled: false,
    smsFriendlyMessage: null,
    smsFormalMessage: null,
    smsFinalMessage: null,
    friendlySubject: null,
    friendlyBody: null,
    formalSubject: null,
    formalBody: null,
    finalSubject: null,
    finalBody: null,
    emailTemplates: null,
    smsTemplates: null,
    ...over,
  };
}

/** The single write the handler made, whichever branch it took. */
function theWrite() {
  expect(updateSets.length + insertValues.length).toBe(1);
  return (updateSets[0] ?? insertValues[0]) as Record<string, unknown>;
}

describe("PUT /settings/payment-follow-up, the page's payload (NTF-05)", () => {
  it("accepts the exact body the Settings page sends, four languages and three levels", async () => {
    selectQueue.push([settingsRow()]);
    const res = await put(await settingsApp(), "/settings/payment-follow-up", {
      ...scalars(),
      templates: fullEmailDoc(),
      smsTemplates: fullSmsDoc(),
    });

    expect(res.status).toBe(200);
    const write = theWrite();
    expect(write.emailTemplates).toEqual(fullEmailDoc());
    expect(write.smsTemplates).toEqual(fullSmsDoc());
  });

  it("saves days and interest on their own, with no template key in the write (D-14)", async () => {
    selectQueue.push([settingsRow()]);
    const res = await put(await settingsApp(), "/settings/payment-follow-up", scalars({
      friendlyReminderDays: 1,
      formalReminderDays: 5,
      finalReminderDays: 9,
      interestEnabled: true,
      annualInterestRate: 8,
    }));

    expect(res.status).toBe(200);
    const write = theWrite();
    expect(write).toMatchObject({
      friendlyReminderDays: 1,
      formalReminderDays: 5,
      finalReminderDays: 9,
      interestEnabled: true,
      annualInterestRate: "8",
    });
    expect(write).not.toHaveProperty("emailTemplates");
    expect(write).not.toHaveProperty("smsTemplates");
    expect(write).not.toHaveProperty("friendlySubject");
    expect(write).not.toHaveProperty("smsFriendlyMessage");
  });

  it("saves days and interest while every template field is empty", async () => {
    selectQueue.push([settingsRow()]);
    const res = await put(await settingsApp(), "/settings/payment-follow-up", {
      ...scalars({ friendlyReminderDays: 2, formalReminderDays: 4, finalReminderDays: 8 }),
      templates: { nl: { friendly: { subject: "", body: "" } }, fr: {} },
      smsTemplates: { de: { final: "   " } },
    });

    expect(res.status).toBe(200);
    const write = theWrite();
    expect(write).toMatchObject({ friendlyReminderDays: 2, formalReminderDays: 4, finalReminderDays: 8 });
    expect(write.emailTemplates).toBeNull();
    expect(write.smsTemplates).toBeNull();
    const body = await res.json();
    expect(body.data.friendlyReminderDays).toBe(2);
    expect(body.data.templates).toEqual({});
  });

  it("still rejects reminder days out of ascending order", async () => {
    const res = await put(await settingsApp(), "/settings/payment-follow-up", scalars({
      friendlyReminderDays: 10,
      formalReminderDays: 3,
      finalReminderDays: 21,
    }));

    expect(res.status).toBe(400);
    expect(updateSets).toHaveLength(0);
    expect(insertValues).toHaveLength(0);
  });

  it("rejects a subject wider than the column and an oversized SMS", async () => {
    const app = await settingsApp();

    const longSubject = await put(app, "/settings/payment-follow-up", {
      ...scalars(),
      templates: { nl: { friendly: { subject: "x".repeat(501) } } },
    });
    expect(longSubject.status).toBe(400);

    const longSms = await put(app, "/settings/payment-follow-up", {
      ...scalars(),
      smsTemplates: { nl: { friendly: "x".repeat(1601) } },
    });
    expect(longSms.status).toBe(400);

    expect(updateSets).toHaveLength(0);
    expect(insertValues).toHaveLength(0);
  });

  it("drops a blank field and keeps its filled sibling", async () => {
    selectQueue.push([settingsRow()]);
    const res = await put(await settingsApp(), "/settings/payment-follow-up", {
      ...scalars(),
      templates: { fr: { formal: { subject: "  ", body: "Texte" } } },
    });

    expect(res.status).toBe(200);
    expect(theWrite().emailTemplates).toEqual({ fr: { formal: { body: "Texte" } } });
  });

  it("does not store a copy of a built-in default, and nulls the column when nothing is left (D-13, D-16)", async () => {
    selectQueue.push([settingsRow()]);
    const res = await put(await settingsApp(), "/settings/payment-follow-up", {
      ...scalars(),
      templates: {
        de: {
          friendly: {
            subject: DEFAULT_EMAIL_TEMPLATES.de.friendly.subject,
            body: DEFAULT_EMAIL_TEMPLATES.de.friendly.body,
          },
          formal: { subject: "Eigener Betreff" },
        },
      },
      smsTemplates: { nl: { final: DEFAULT_SMS_TEMPLATES.nl.final } },
    });

    expect(res.status).toBe(200);
    const write = theWrite();
    expect(write.emailTemplates).toEqual({ de: { formal: { subject: "Eigener Betreff" } } });
    expect(write.smsTemplates).toBeNull();
  });

  it("clears the legacy flat columns of whichever channel the request carries (D-16)", async () => {
    selectQueue.push([settingsRow()]);
    const withEmail = await put(await settingsApp(), "/settings/payment-follow-up", {
      ...scalars(),
      templates: { nl: { friendly: { body: "Nieuwe tekst" } } },
    });
    expect(withEmail.status).toBe(200);
    const emailWrite = theWrite();
    for (const col of ["friendlySubject", "friendlyBody", "formalSubject", "formalBody", "finalSubject", "finalBody"]) {
      expect(emailWrite[col]).toBeNull();
    }
    for (const col of ["smsFriendlyMessage", "smsFormalMessage", "smsFinalMessage"]) {
      expect(emailWrite).not.toHaveProperty(col);
    }

    updateSets.length = 0;
    insertValues.length = 0;
    selectQueue.push([settingsRow()]);
    const withSms = await put(await settingsApp(), "/settings/payment-follow-up", {
      ...scalars(),
      smsTemplates: { nl: { friendly: "Korte tekst" } },
    });
    expect(withSms.status).toBe(200);
    const smsWrite = theWrite();
    for (const col of ["smsFriendlyMessage", "smsFormalMessage", "smsFinalMessage"]) {
      expect(smsWrite[col]).toBeNull();
    }
    expect(smsWrite).not.toHaveProperty("friendlySubject");
  });

  it("writes no key a stray field in the body asked for (T-11.1-29)", async () => {
    selectQueue.push([]);
    const res = await put(await settingsApp(), "/settings/payment-follow-up", {
      ...scalars(),
      id: "someone-elses-row",
      ownerId: "user-B",
      createdAt: "2020-01-01",
      landlordReportEnabled: false,
    });

    expect(res.status).toBe(200);
    const write = theWrite();
    expect(write.ownerId).toBe("user-A");
    expect(write.id).not.toBe("someone-elses-row");
    expect(write).not.toHaveProperty("createdAt");
    expect(write).not.toHaveProperty("landlordReportEnabled");
  });

  it("leaves the due-date SMS toggle alone when the body does not carry it", async () => {
    selectQueue.push([settingsRow({ smsDueReminderEnabled: true })]);
    const res = await put(await settingsApp(), "/settings/payment-follow-up", scalars());

    expect(res.status).toBe(200);
    expect(theWrite()).not.toHaveProperty("smsDueReminderEnabled");
  });

  it("inserts the first row for a landlord who has no settings yet", async () => {
    selectQueue.push([]);
    const res = await put(await settingsApp(), "/settings/payment-follow-up", {
      ...scalars(),
      templates: { fr: { final: { body: "Dernier rappel" } } },
    });

    expect(res.status).toBe(200);
    expect(insertValues).toHaveLength(1);
    expect(insertValues[0]).toMatchObject({ ownerId: "user-A" });
    expect(insertValues[0].emailTemplates).toEqual({ fr: { final: { body: "Dernier rappel" } } });
  });

  it("answers with the GET shape, so the page can rehydrate from the save", async () => {
    selectQueue.push([settingsRow()]);
    const res = await put(await settingsApp(), "/settings/payment-follow-up", {
      ...scalars({ annualInterestRate: 5.5 }),
      templates: { nl: { formal: { subject: "Betaling achterstallig" } } },
      smsTemplates: {},
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.annualInterestRate).toBe(5.5);
    expect(body.data.templates).toEqual({ nl: { formal: { subject: "Betaling achterstallig" } } });
    expect(body.data.smsTemplates).toEqual({});
    expect(body.data.defaults.email.fr.formal.subject).toBe(DEFAULT_EMAIL_TEMPLATES.fr.formal.subject);
  });
});

describe("GET /settings/payment-follow-up, stored values plus the built-ins (D-14)", () => {
  it("returns the default scalars, empty override documents and the built-ins for all four languages", async () => {
    const res = await (await settingsApp()).request("/settings/payment-follow-up");

    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data).toMatchObject({
      enabled: true,
      friendlyReminderDays: REMINDER_DEFAULTS.friendly,
      formalReminderDays: REMINDER_DEFAULTS.formal,
      finalReminderDays: REMINDER_DEFAULTS.final,
      interestEnabled: false,
      annualInterestRate: DEFAULT_INTEREST_RATE,
      templates: {},
      smsTemplates: {},
    });
    for (const lang of LANGS) {
      for (const level of LEVELS) {
        expect(data.defaults.email[lang][level].subject).toBe(DEFAULT_EMAIL_TEMPLATES[lang][level].subject);
        expect(data.defaults.email[lang][level].body).toBe(DEFAULT_EMAIL_TEMPLATES[lang][level].body);
        expect(data.defaults.sms[lang][level]).toBe(DEFAULT_SMS_TEMPLATES[lang][level]);
      }
    }
    expect(data.defaults.email.fr.formal.subject).toBe(DEFAULT_EMAIL_TEMPLATES.fr.formal.subject);
    expect(data.defaults.sms.de.final).toBe(DEFAULT_SMS_TEMPLATES.de.final);
  });

  it("parses a JSON column the driver handed back as a string (D-32)", async () => {
    const doc = { fr: { formal: { subject: "Sujet", body: "Corps" } } };
    const sms = { de: { final: "Dritte Erinnerung" } };
    selectQueue.push([settingsRow({
      emailTemplates: JSON.stringify(doc),
      smsTemplates: JSON.stringify(sms),
    })]);

    const res = await (await settingsApp()).request("/settings/payment-follow-up");
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data.templates).toEqual(doc);
    expect(data.smsTemplates).toEqual(sms);
  });

  it("reads a document the driver handed back as an object identically", async () => {
    const doc = { fr: { formal: { subject: "Sujet", body: "Corps" } } };
    selectQueue.push([settingsRow({ emailTemplates: doc })]);

    const res = await (await settingsApp()).request("/settings/payment-follow-up");
    const { data } = await res.json();
    expect(data.templates).toEqual(doc);
  });

  it("treats a malformed or absent column as no overrides, which is the pre-DDL state", async () => {
    const row = settingsRow({ smsTemplates: "[]" });
    delete (row as Record<string, unknown>).emailTemplates;
    selectQueue.push([row]);

    const res = await (await settingsApp()).request("/settings/payment-follow-up");
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data.templates).toEqual({});
    expect(data.smsTemplates).toEqual({});
  });

  it("shows an older single-slot custom text under the landlord's own language (R1-4)", async () => {
    selectQueue.push([settingsRow({
      formalBody: "Mijn tekst",
      friendlySubject: "Friendly reminder: rent payment due",
      smsFinalMessage: "Mijn sms",
    })]);
    selectQueue.push([{ locale: "nl" }]);

    const res = await (await settingsApp()).request("/settings/payment-follow-up");
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data.templates).toEqual({ nl: { formal: { body: "Mijn tekst" } } });
    expect(data.smsTemplates).toEqual({ nl: { final: "Mijn sms" } });
  });

  it("falls back to Dutch for a landlord whose locale is not one of the four", async () => {
    selectQueue.push([settingsRow({ formalBody: "Mon texte" })]);
    selectQueue.push([{ locale: "es-ES" }]);

    const res = await (await settingsApp()).request("/settings/payment-follow-up");
    const { data } = await res.json();
    expect(data.templates).toEqual({ nl: { formal: { body: "Mon texte" } } });
  });

  it("ignores a legacy flat column once a stored document exists", async () => {
    selectQueue.push([settingsRow({
      emailTemplates: { fr: { friendly: { body: "Nouveau" } } },
      formalBody: "Oud en vergeten",
    })]);

    const res = await (await settingsApp()).request("/settings/payment-follow-up");
    const { data } = await res.json();
    expect(data.templates).toEqual({ fr: { friendly: { body: "Nouveau" } } });
  });

  it("returns the stored scalars with annualInterestRate as a number", async () => {
    selectQueue.push([settingsRow({
      enabled: false,
      friendlyReminderDays: 2,
      formalReminderDays: 7,
      finalReminderDays: 14,
      interestEnabled: true,
      annualInterestRate: "4.50",
    })]);

    const res = await (await settingsApp()).request("/settings/payment-follow-up");
    const { data } = await res.json();
    expect(data.enabled).toBe(false);
    expect(data.friendlyReminderDays).toBe(2);
    expect(data.formalReminderDays).toBe(7);
    expect(data.finalReminderDays).toBe(14);
    expect(data.interestEnabled).toBe(true);
    expect(data.annualInterestRate).toBe(4.5);
    expect(typeof data.annualInterestRate).toBe("number");
  });
});
