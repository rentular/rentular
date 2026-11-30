/**
 * Plan 16 Task 1 (D-04, T-11.1-62): the landlord notice that a SEPA mandate
 * needs attention is stamped on the payment row BEFORE the e-mail is queued.
 *
 * The order is the whole point. bankReauthWarnings.ts:66-73 stamps first and
 * says why in a comment; paymentCheckWorker.ts:960-976 stamps after, so a send
 * that throws there re-fires the same notice every morning. This file pins the
 * first shape and refuses the second.
 *
 * Expected RED until sepaMandateNotice.ts exists. The module is loaded through
 * a non-literal specifier so tsc stays green before the file is written, the
 * device used by apiTokens.test.ts and sepaCollection.test.ts.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// Harness: a chainable db proxy whose awaited value comes from a settable
// queue, with every UPDATE's .set() and .where() recorded, and a single
// ordered log of "what happened when" so the stamp/queue order is assertable.
// ---------------------------------------------------------------------------

type QueuedEmail = { to: string; cc?: string; subject: string; body: string };
type QueuedMeta = {
  ownerId: string;
  type: string;
  recipientName: string;
  metadata: Record<string, unknown>;
};

const queueEmail = vi.fn(
  async (_options: QueuedEmail, _opts?: unknown, _meta?: QueuedMeta) => "job-1",
);
vi.mock("../../jobs/emailQueueWorker", () => ({ queueEmail }));

const getLandlordNotificationRecipients = vi.fn(async () => ({
  to: "manager@example.org",
  cc: "owner@example.org",
}) as { to: string; cc?: string });
vi.mock("../../lib/notificationRecipients", () => ({ getLandlordNotificationRecipients }));

vi.mock("drizzle-orm", () => ({
  eq: (col: unknown, val: unknown) => ({ op: "eq", col, val }),
  and: (...conds: unknown[]) => ({ op: "and", conds }),
  or: (...conds: unknown[]) => ({ op: "or", conds }),
  isNull: (col: unknown) => ({ op: "isNull", col }),
  lt: (col: unknown, val: unknown) => ({ op: "lt", col, val }),
  sql: (strings: unknown, ...values: unknown[]) => ({ op: "sql", strings, values }),
}));

type UpdateCall = { set: Record<string, unknown>; where?: unknown };

let selectResults: unknown[][] = [];
let updateResults: unknown[][] = [];
const updates: UpdateCall[] = [];
const order: string[] = [];
let pendingUpdate: UpdateCall | null = null;

function chainable(kind: "select" | "update"): any {
  const target: any = function () {};
  return new Proxy(target, {
    get(_t, prop: string) {
      if (prop === "then") {
        const queue = kind === "update" ? updateResults : selectResults;
        const r = Promise.resolve(queue.length ? (queue.shift() as unknown[]) : []);
        return r.then.bind(r);
      }
      if (prop === "catch" || prop === "finally") {
        const r = Promise.resolve([]);
        return (r as any)[prop].bind(r);
      }
      if (prop === "set") {
        return (v: Record<string, unknown>) => {
          pendingUpdate = { set: v };
          updates.push(pendingUpdate);
          order.push("update");
          return chainable(kind);
        };
      }
      if (prop === "where") {
        return (w: unknown) => {
          if (kind === "update" && pendingUpdate) {
            pendingUpdate.where = w;
            pendingUpdate = null;
          }
          return chainable(kind);
        };
      }
      return () => chainable(kind);
    },
  });
}

const fakeDb = {
  select: () => chainable("select"),
  update: () => chainable("update"),
  insert: () => chainable("update"),
};

vi.mock("@rentular/db", () => ({
  getDb: () => fakeDb,
  payments: {
    id: "id",
    landlordMandateNotifiedAt: "landlord_mandate_notified_at",
    updatedAt: "updated_at",
  },
  users: { id: "id", email: "email", name: "name", locale: "locale" },
  properties: { id: "id", name: "name" },
  tenants: { id: "id", firstName: "first_name", lastName: "last_name" },
  leaseTenants: { leaseId: "lease_id", tenantId: "tenant_id" },
}));

// A literal dynamic import, not a static one: the module under test reads the
// mocked modules above, whose factories close over the harness consts defined
// in this file, so it must be loaded after them. The literal specifier still
// gives tsc the real signatures of both exports.
const { sendMandateNotice, buildMandateNoticeEmail } = await import("../sepaMandateNotice");

/** The harness db, cast at the one boundary: it implements only what is used. */
const db = fakeDb as unknown as Parameters<typeof sendMandateNotice>[0];

/** Every leaf condition of a (possibly nested) mocked and()/or() tree. */
function leaves(node: unknown): Array<Record<string, unknown>> {
  if (!node || typeof node !== "object") return [];
  const n = node as Record<string, unknown>;
  if (n.op === "and" || n.op === "or") {
    return (n.conds as unknown[]).flatMap(leaves);
  }
  return [n];
}

function input(over: Record<string, unknown> = {}) {
  return {
    paymentId: "pay-1",
    leaseId: "lease-1",
    propertyId: "prop-1",
    ownerId: "owner-1",
    amount: "1045.00",
    dueDate: "2026-12-01",
    reason: "missing" as const,
    ...over,
  };
}

/** owner, property, tenant: the three reads sendMandateNotice makes, in order. */
function standardReads(locale = "nl") {
  return [
    [{ email: "owner@example.org", name: "Jos", locale }],
    [{ name: "Kerkstraat 12" }],
    [{ firstName: "An", lastName: "Peeters" }],
  ];
}

beforeEach(() => {
  selectResults = [];
  updateResults = [];
  updates.length = 0;
  order.length = 0;
  pendingUpdate = null;
  queueEmail.mockClear();
  queueEmail.mockImplementation(async () => {
    order.push("queueEmail");
    return "job-1";
  });
  getLandlordNotificationRecipients.mockClear();
  getLandlordNotificationRecipients.mockImplementation(async () => ({
    to: "manager@example.org",
    cc: "owner@example.org",
  }));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

// ---------------------------------------------------------------------------
// buildMandateNoticeEmail: four languages, every placeholder filled
// ---------------------------------------------------------------------------

const vars = {
  name: "Jos",
  tenant: "An Peeters",
  property: "Kerkstraat 12",
  amount: "€ 1.045,00",
  date: "01/12/2026",
  url: "https://www.rentular.com/mandates",
};

describe("buildMandateNoticeEmail", () => {
  it("returns the Dutch copy for a missing mandate", () => {
    const { subject, body } = buildMandateNoticeEmail("nl", vars);
    expect(subject).toBe("SEPA-mandaat vraagt aandacht: Kerkstraat 12");
    expect(body).toContain("Dag Jos,");
    expect(body).toContain("geïnd via domiciliëring");
    expect(body).toContain("€ 1.045,00");
    expect(body).toContain("01/12/2026");
    expect(body).toContain("An Peeters");
    expect(body).toContain("https://www.rentular.com/mandates");
    expect(body).toContain("Rentular");
  });

  it("returns the French copy with real accents", () => {
    const { subject, body } = buildMandateNoticeEmail("fr", vars);
    expect(subject).toBe("Mandat SEPA à vérifier : Kerkstraat 12");
    expect(body).toContain("encaissé par domiciliation");
    expect(body).toContain("Bonjour Jos,");
  });

  it("returns the German copy", () => {
    const { subject, body } = buildMandateNoticeEmail("de", vars);
    expect(subject).toBe("SEPA-Mandat prüfen: Kerkstraat 12");
    expect(body).toContain("per Lastschrift eingezogen");
    expect(body).toContain("Guten Tag Jos,");
  });

  it("falls back to English for an unknown or missing locale", () => {
    const en = buildMandateNoticeEmail("en-GB", vars);
    expect(en.subject).toBe("SEPA mandate needs attention: Kerkstraat 12");
    expect(en.body).toContain("was not collected by direct debit");
    expect(buildMandateNoticeEmail(null, vars).subject).toBe(en.subject);
    expect(buildMandateNoticeEmail("zz", vars).body).toBe(en.body);
  });

  it("leaves no placeholder unfilled in any language", () => {
    for (const locale of ["en", "nl", "fr", "de"]) {
      for (const reason of ["missing", "dead", "unconfirmed", "cancel_unclear"] as const) {
        const { subject, body } = buildMandateNoticeEmail(locale, { ...vars, reason });
        expect(subject).not.toContain("{");
        expect(body).not.toContain("{");
      }
    }
  });

  it("greets without a dangling comma when the landlord has no name", () => {
    const { body } = buildMandateNoticeEmail("nl", { ...vars, name: null });
    expect(body.startsWith("Dag,")).toBe(true);
    expect(body).not.toContain("Dag ,");
  });

  it("uses the mandate copy for reason dead as well as missing", () => {
    const missing = buildMandateNoticeEmail("en", { ...vars, reason: "missing" });
    const dead = buildMandateNoticeEmail("en", { ...vars, reason: "dead" });
    expect(dead).toEqual(missing);
  });

  it("returns the unconfirmed copy in four languages", () => {
    expect(buildMandateNoticeEmail("en", { ...vars, reason: "unconfirmed" })).toMatchObject({
      subject: "Direct debit not confirmed, please check: Kerkstraat 12",
    });
    expect(
      buildMandateNoticeEmail("en", { ...vars, reason: "unconfirmed" }).body,
    ).toContain("but GoCardless never confirmed it");
    expect(buildMandateNoticeEmail("nl", { ...vars, reason: "unconfirmed" }).subject).toBe(
      "Domiciliëring niet bevestigd, graag nakijken: Kerkstraat 12",
    );
    expect(buildMandateNoticeEmail("fr", { ...vars, reason: "unconfirmed" }).subject).toBe(
      "Domiciliation non confirmée, à vérifier : Kerkstraat 12",
    );
    expect(buildMandateNoticeEmail("de", { ...vars, reason: "unconfirmed" }).subject).toBe(
      "Lastschrift nicht bestätigt, bitte prüfen: Kerkstraat 12",
    );
  });

  // -------------------------------------------------------------------------
  // cancel_unclear (plan 21, D-41): the one reason whose row is NOT chased
  // -------------------------------------------------------------------------

  const unclear = (locale: string) =>
    buildMandateNoticeEmail(locale, { ...vars, reason: "cancel_unclear", url: "https://www.rentular.com/payments" });

  it("returns the cancel_unclear copy in four languages", () => {
    expect(unclear("en").subject).toBe("Direct debit cancelled, please check: Kerkstraat 12");
    expect(unclear("en").body).toContain("was cancelled at GoCardless, and Rentular could not tell why");
    expect(unclear("en").body).toContain("It will not be collected and no reminders are sent for it");
    expect(unclear("en").body).toContain("If this rent is still owed, record it again in the payments list");

    expect(unclear("nl").subject).toBe("Domiciliëring geannuleerd, graag nakijken: Kerkstraat 12");
    expect(unclear("nl").body).toContain("is bij GoCardless geannuleerd, en Rentular kon niet vaststellen waarom");
    expect(unclear("nl").body).toContain("Ze wordt niet geïnd en er worden geen herinneringen voor verstuurd");

    expect(unclear("fr").subject).toBe("Domiciliation annulée, à vérifier : Kerkstraat 12");
    expect(unclear("fr").body).toContain("a été annulée chez GoCardless, et Rentular n'a pas pu en déterminer la raison");
    expect(unclear("fr").body).toContain("Il ne sera pas encaissé et aucun rappel n'est envoyé");

    expect(unclear("de").subject).toBe("Lastschrift storniert, bitte prüfen: Kerkstraat 12");
    expect(unclear("de").body).toContain("wurde bei GoCardless storniert, und Rentular konnte den Grund nicht feststellen");
    expect(unclear("de").body).toContain("Sie wird nicht eingezogen und es werden keine Erinnerungen dafür versendet");
  });

  it("fills every placeholder of the cancel_unclear copy in every language", () => {
    for (const locale of ["en", "nl", "fr", "de"]) {
      const { subject, body } = unclear(locale);
      for (const value of ["€ 1.045,00", "01/12/2026", "An Peeters", "Kerkstraat 12", "https://www.rentular.com/payments"]) {
        expect(body, `${locale}: ${value}`).toContain(value);
      }
      expect(subject).toContain("Kerkstraat 12");
      expect(body).toContain("Rentular");
    }
  });

  it("never promises that the rent stays open, in any language", () => {
    // The row this notice is about is left cancelled on purpose (D-41), so the
    // mandate copy's closing sentence would be a lie: nothing collects it and
    // no reminder is ever sent for it. Plan 16 flagged exactly this.
    const staysOpen: Record<string, string> = {
      en: "stays open and the usual payment reminders apply",
      nl: "blijft deze huur openstaan en gelden de gewone betalingsherinneringen",
      fr: "reste ouvert et les rappels de paiement habituels s'appliquent",
      de: "bleibt diese Miete offen und es gelten die üblichen Zahlungserinnerungen",
    };
    for (const [locale, sentence] of Object.entries(staysOpen)) {
      // The sentence really is in the mandate copy of that language, so this
      // test fails if the lookup ever stops matching.
      expect(buildMandateNoticeEmail(locale, { ...vars, reason: "missing" }).body).toContain(sentence);
      expect(unclear(locale).body).not.toContain(sentence);
    }
  });

  it("is its own copy, not the mandate or the unconfirmed one", () => {
    const en = { ...vars, reason: "cancel_unclear" as const };
    expect(buildMandateNoticeEmail("en", en).body).not.toBe(
      buildMandateNoticeEmail("en", { ...vars, reason: "missing" }).body,
    );
    expect(buildMandateNoticeEmail("en", en).body).not.toBe(
      buildMandateNoticeEmail("en", { ...vars, reason: "unconfirmed" }).body,
    );
  });

  it("uses no dash characters that the project forbids", () => {
    for (const locale of ["en", "nl", "fr", "de"]) {
      const { subject, body } = unclear(locale);
      expect(subject + body).not.toMatch(/[–—]/);
    }
  });
});

// ---------------------------------------------------------------------------
// sendMandateNotice: stamp first, queue second
// ---------------------------------------------------------------------------

describe("sendMandateNotice: the stamp is written before the e-mail is queued", () => {
  it("issues the stamp UPDATE before calling queueEmail", async () => {
    updateResults = [[{ affectedRows: 1 }]];
    selectResults = standardReads();

    const sent = await sendMandateNotice(db, input());

    expect(sent).toBe(true);
    expect(order[0]).toBe("update");
    expect(order.indexOf("update")).toBeLessThan(order.indexOf("queueEmail"));
    expect(updates).toHaveLength(1);
  });

  it("guards the stamp on landlordMandateNotifiedAt IS NULL", async () => {
    updateResults = [[{ affectedRows: 1 }]];
    selectResults = standardReads();

    await sendMandateNotice(db, input());

    const conds = leaves(updates[0]!.where);
    expect(conds).toEqual(
      expect.arrayContaining([
        { op: "eq", col: "id", val: "pay-1" },
        { op: "isNull", col: "landlord_mandate_notified_at" },
      ]),
    );
    expect(updates[0]!.set.landlordMandateNotifiedAt).toBeInstanceOf(Date);
  });

  it("queues nothing and resolves false when the stamp reports affectedRows 0", async () => {
    updateResults = [[{ affectedRows: 0 }]];
    selectResults = standardReads();

    const sent = await sendMandateNotice(db, input());

    expect(sent).toBe(false);
    expect(queueEmail).not.toHaveBeenCalled();
  });

  it("treats an unreadable affectedRows as a stamp that did not happen", async () => {
    for (const result of [[], [{}], [{ affectedRows: undefined }]] as unknown[][]) {
      updateResults = [result];
      selectResults = standardReads();
      queueEmail.mockClear();
      expect(await sendMandateNotice(db, input())).toBe(false);
      expect(queueEmail).not.toHaveBeenCalled();
    }
  });

  it("resolves false and never clears the stamp when queueEmail throws", async () => {
    updateResults = [[{ affectedRows: 1 }]];
    selectResults = standardReads();
    queueEmail.mockImplementation(async () => {
      throw new Error("redis down");
    });

    const sent = await sendMandateNotice(db, input());

    expect(sent).toBe(false);
    // One UPDATE only: the stamp. Nothing undoes it, so the notice does not
    // re-fire every morning after a failed send.
    expect(updates).toHaveLength(1);
    expect(console.error).toHaveBeenCalled();
  });

  it("queues nothing when no recipient address can be resolved", async () => {
    updateResults = [[{ affectedRows: 1 }]];
    selectResults = standardReads();
    getLandlordNotificationRecipients.mockImplementation(async () => ({ to: "" }));

    const sent = await sendMandateNotice(db, input());

    expect(sent).toBe(false);
    expect(queueEmail).not.toHaveBeenCalled();
    // The stamp stays: a lease with nobody to tell is not retried daily either.
    expect(updates).toHaveLength(1);
  });

  it("never changes the payment status", async () => {
    updateResults = [[{ affectedRows: 1 }]];
    selectResults = standardReads();

    await sendMandateNotice(db, input());

    for (const u of updates) expect(u.set).not.toHaveProperty("status");
  });
});

describe("sendMandateNotice: what gets queued", () => {
  it("sends a landlord_notification with the sepa_mandate_missing metadata", async () => {
    updateResults = [[{ affectedRows: 1 }]];
    selectResults = standardReads();

    await sendMandateNotice(db, input());

    expect(queueEmail).toHaveBeenCalledTimes(1);
    const [options, opts, meta] = queueEmail.mock.calls[0] as unknown as [
      Record<string, unknown>,
      unknown,
      { ownerId: string; type: string; recipientName: string; metadata: Record<string, unknown> },
    ];
    expect(opts).toBeUndefined();
    expect(options.to).toBe("manager@example.org");
    expect(options.cc).toBe("owner@example.org");
    expect(meta.type).toBe("landlord_notification");
    expect(meta.ownerId).toBe("owner-1");
    expect(meta.metadata).toMatchObject({
      kind: "sepa_mandate_missing",
      trigger: "schedule",
      leaseId: "lease-1",
      paymentId: "pay-1",
      reason: "missing",
    });
  });

  it("uses the sepa_debit_unconfirmed kind for an unconfirmed debit", async () => {
    updateResults = [[{ affectedRows: 1 }]];
    selectResults = standardReads();

    await sendMandateNotice(db, input({ reason: "unconfirmed" }));

    const meta = queueEmail.mock.calls[0]![2] as unknown as {
      metadata: Record<string, unknown>;
    };
    expect(meta.metadata).toMatchObject({
      kind: "sepa_debit_unconfirmed",
      reason: "unconfirmed",
    });
  });

  it("uses the sepa_debit_cancelled_unclear kind for an unreadable cancellation", async () => {
    updateResults = [[{ affectedRows: 1 }]];
    selectResults = standardReads();

    await sendMandateNotice(db, input({ reason: "cancel_unclear" }));

    const meta = queueEmail.mock.calls[0]![2] as unknown as {
      metadata: Record<string, unknown>;
    };
    expect(meta.metadata).toMatchObject({
      kind: "sepa_debit_cancelled_unclear",
      trigger: "schedule",
      leaseId: "lease-1",
      paymentId: "pay-1",
      reason: "cancel_unclear",
    });
  });

  it("stamps a cancel_unclear notice before it queues it, like every other reason", async () => {
    updateResults = [[{ affectedRows: 1 }]];
    selectResults = standardReads();

    const sent = await sendMandateNotice(db, input({ reason: "cancel_unclear" }));

    expect(sent).toBe(true);
    expect(order[0]).toBe("update");
    expect(order.indexOf("update")).toBeLessThan(order.indexOf("queueEmail"));
    expect(updates).toHaveLength(1);
    const conds = leaves(updates[0]!.where);
    expect(conds).toEqual(
      expect.arrayContaining([
        { op: "eq", col: "id", val: "pay-1" },
        { op: "isNull", col: "landlord_mandate_notified_at" },
      ]),
    );
    // The notice never touches the row's status: the webhook has already left
    // it cancelled, and this function only ever writes the stamp.
    for (const u of updates) expect(u.set).not.toHaveProperty("status");
  });

  it("sends a cancel_unclear notice to the payments page, where the row can be recorded again", async () => {
    updateResults = [[{ affectedRows: 1 }]];
    selectResults = standardReads("en");

    await sendMandateNotice(db, input({ reason: "cancel_unclear" }));

    const body = (queueEmail.mock.calls[0]![0] as unknown as { body: string }).body;
    expect(body).toContain("/payments");
    expect(body).not.toContain("/mandates");
  });

  it("carries strings only: no attachment and no Buffer", async () => {
    updateResults = [[{ affectedRows: 1 }]];
    selectResults = standardReads();

    await sendMandateNotice(db, input());

    const options = queueEmail.mock.calls[0]![0] as unknown as Record<string, unknown>;
    expect(options).not.toHaveProperty("attachments");
    for (const value of Object.values(options)) {
      expect(typeof value).toBe("string");
      expect(Buffer.isBuffer(value)).toBe(false);
    }
  });

  it("formats the amount and the date the way a Belgian landlord reads them", async () => {
    updateResults = [[{ affectedRows: 1 }]];
    selectResults = standardReads("nl");

    await sendMandateNotice(db, input());

    const options = queueEmail.mock.calls[0]![0] as unknown as { body: string; subject: string };
    expect(options.body).toContain("€ 1.045,00");
    expect(options.body).toContain("01/12/2026");
    expect(options.body).toContain("An Peeters");
    expect(options.subject).toContain("Kerkstraat 12");
  });

  it("writes the body in the landlord's own locale", async () => {
    updateResults = [[{ affectedRows: 1 }]];
    selectResults = standardReads("fr");

    await sendMandateNotice(db, input());

    const options = queueEmail.mock.calls[0]![0] as unknown as { body: string };
    expect(options.body).toContain("encaissé par domiciliation");
  });

  it("points an unconfirmed notice at the payments page and a mandate notice at the mandates page", async () => {
    updateResults = [[{ affectedRows: 1 }]];
    selectResults = standardReads("en");
    await sendMandateNotice(db, input());
    let body = (queueEmail.mock.calls[0]![0] as unknown as { body: string }).body;
    expect(body).toContain("/mandates");

    queueEmail.mockClear();
    updateResults = [[{ affectedRows: 1 }]];
    selectResults = standardReads("en");
    await sendMandateNotice(db, input({ reason: "unconfirmed" }));
    body = (queueEmail.mock.calls[0]![0] as unknown as { body: string }).body;
    expect(body).toContain("/payments");
  });
});

describe("sendMandateNotice: the since_last_change guard", () => {
  it("compares the stamp with the row's own updatedAt", async () => {
    updateResults = [[{ affectedRows: 1 }]];
    selectResults = standardReads();

    const sent = await sendMandateNotice(db, input(), { guard: "since_last_change" });

    expect(sent).toBe(true);
    const conds = leaves(updates[0]!.where);
    expect(conds).toEqual(
      expect.arrayContaining([
        { op: "eq", col: "id", val: "pay-1" },
        { op: "isNull", col: "landlord_mandate_notified_at" },
        { op: "lt", col: "landlord_mandate_notified_at", val: "updated_at" },
      ]),
    );
  });

  it("does not move updatedAt, so stamping is not itself a change to the row", async () => {
    updateResults = [[{ affectedRows: 1 }]];
    selectResults = standardReads();

    await sendMandateNotice(db, input(), { guard: "since_last_change" });

    const set = updates[0]!.set;
    expect(set.landlordMandateNotifiedAt).toBeInstanceOf(Date);
    // updatedAt is pinned to the column's own value, never to a new Date.
    expect(set.updatedAt).not.toBeInstanceOf(Date);
    expect(set.updatedAt).toMatchObject({ op: "sql" });
  });

  it("sends nothing on an immediate repeat, because the condition is now false", async () => {
    updateResults = [[{ affectedRows: 1 }], [{ affectedRows: 0 }]];
    selectResults = [...standardReads(), ...standardReads()];

    const first = await sendMandateNotice(db, input(), { guard: "since_last_change" });
    const second = await sendMandateNotice(db, input(), { guard: "since_last_change" });

    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(queueEmail).toHaveBeenCalledTimes(1);
  });

  it("defaults to the once guard, which has no updatedAt comparison", async () => {
    updateResults = [[{ affectedRows: 1 }]];
    selectResults = standardReads();

    await sendMandateNotice(db, input());

    const conds = leaves(updates[0]!.where);
    expect(conds).toEqual(
      expect.arrayContaining([{ op: "isNull", col: "landlord_mandate_notified_at" }]),
    );
    expect(conds.some((c) => c.op === "lt")).toBe(false);
  });
});
