/**
 * Quick task 261222-iad: the one-off smoke alarm reminder script.
 *
 * What is pinned here, in order of how much damage the absence would do: a run
 * without --apply sends nothing and writes nothing; --apply without a landlord
 * scope reads nothing at all; the four languages carry the copy that was
 * checked against the legal split, so the mail never tells a tenant to replace
 * a sealed unit; a tenant on two leases gets one mail naming both addresses; a
 * tenant already mailed under this campaign is not mailed twice; and the
 * printed output carries counts, owner ids and language codes only, because
 * the operator pastes it out of a shared box.
 *
 * Fixture ids, names and addresses are invented. The privacy assertions below
 * search every log line for those fixtures, so they only mean something while
 * the fixtures stay distinctive.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

/** One recorded db.select(...) chain. */
interface SelectCall {
  /** The column map handed to select(). undefined means a bare select(). */
  columns: unknown;
  table: string;
  joins: Array<{ table: string; on: unknown }>;
  where: unknown;
}

const selects: SelectCall[] = [];
const writes: Array<{ kind: "insert" | "update" | "delete"; table: string }> = [];
/** Read results, oldest first. Each await of a select chain shifts one. */
let resultQueue: unknown[][] = [];

function nextRead(): unknown[] {
  return resultQueue.length ? (resultQueue.shift() as unknown[]) : [];
}

function tableOf(t: unknown): string {
  return (t as { _table?: string } | null)?._table ?? "unknown";
}

/**
 * A Drizzle-shaped read chain: select().from().innerJoin().where() resolves
 * from the queue, and records what it was given on the way.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function readChain(call: SelectCall): any {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const target: any = function () {};
  return new Proxy(target, {
    get(_t, prop: string) {
      if (prop === "then" || prop === "catch" || prop === "finally") {
        const r = Promise.resolve(nextRead());
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return (r as any)[prop].bind(r);
      }
      if (prop === "from") {
        return (t: unknown) => {
          call.table = tableOf(t);
          return readChain(call);
        };
      }
      if (prop === "innerJoin" || prop === "leftJoin") {
        return (t: unknown, on: unknown) => {
          call.joins.push({ table: tableOf(t), on });
          return readChain(call);
        };
      }
      if (prop === "where") {
        return (c: unknown) => {
          call.where = c;
          return readChain(call);
        };
      }
      return () => readChain(call);
    },
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function writeChain(): any {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const target: any = function () {};
  return new Proxy(target, {
    get(_t, prop: string) {
      if (prop === "then" || prop === "catch" || prop === "finally") {
        const r = Promise.resolve([{ affectedRows: 1 }]);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return (r as any)[prop].bind(r);
      }
      return () => writeChain();
    },
  });
}

const fakeDb = {
  select: (columns?: unknown) => {
    const call: SelectCall = {
      columns,
      table: "unknown",
      joins: [],
      where: undefined,
    };
    selects.push(call);
    return readChain(call);
  },
  insert: (t: unknown) => {
    writes.push({ kind: "insert", table: tableOf(t) });
    return writeChain();
  },
  update: (t: unknown) => {
    writes.push({ kind: "update", table: tableOf(t) });
    return writeChain();
  },
  delete: (t: unknown) => {
    writes.push({ kind: "delete", table: tableOf(t) });
    return writeChain();
  },
};

vi.mock("@rentular/db", () => ({
  getDb: vi.fn(() => fakeDb),
  tenants: {
    _table: "tenants",
    id: "tenants.id",
    ownerId: "tenants.owner_id",
    firstName: "tenants.first_name",
    lastName: "tenants.last_name",
    email: "tenants.email",
    language: "tenants.language",
    isArchived: "tenants.is_archived",
  },
  leases: {
    _table: "leases",
    id: "leases.id",
    ownerId: "leases.owner_id",
    propertyId: "leases.property_id",
    status: "leases.status",
    // Present on purpose: the negative assertion on LEASE_COLUMNS only means
    // something while this stand-in exists to be wrongly picked up.
    sepaLeadDays: "leases.sepa_lead_days",
  },
  leaseTenants: {
    _table: "lease_tenants",
    leaseId: "lease_tenants.lease_id",
    tenantId: "lease_tenants.tenant_id",
  },
  properties: {
    _table: "properties",
    id: "properties.id",
    ownerId: "properties.owner_id",
    street: "properties.street",
    streetNumber: "properties.street_number",
    box: "properties.box",
    postalCode: "properties.postal_code",
    city: "properties.city",
  },
  communications: {
    _table: "communications",
    ownerId: "communications.owner_id",
    channel: "communications.channel",
    type: "communications.type",
    status: "communications.status",
    metadata: "communications.metadata",
  },
  smtpSettings: {
    _table: "smtp_settings",
    ownerId: "smtp_settings.owner_id",
  },
  users: {
    _table: "users",
    id: "users.id",
    email: "users.email",
  },
}));

vi.mock("drizzle-orm", () => ({
  eq: (col: unknown, val: unknown) => ({ op: "eq", col, val }),
  and: (...conds: unknown[]) => ({ op: "and", conds }),
  inArray: (col: unknown, val: unknown) => ({ op: "inArray", col, val }),
  sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({
    op: "sql",
    strings: [...strings],
    values,
  }),
}));

// Mocked so the real email, whatsapp and encryption modules never load: the
// email module builds a nodemailer transport at import time.
vi.mock("../../lib/communicationLog", () => ({
  sendEmailLogged: vi.fn(),
}));

import { sendEmailLogged } from "../../lib/communicationLog";
import {
  CAMPAIGN,
  LEASE_COLUMNS,
  buildMessage,
  formatAddress,
  groupRecipients,
  main,
  parseArgs,
  resolveLanguage,
  run,
  type Language,
  type RecipientRow,
} from "../fireAlarmReminder";

const sendMock = vi.mocked(sendEmailLogged);

// Built from code points on purpose: writing the characters themselves would
// put them in this file, which the project rule and the plan's own grep forbid.
const EN_DASH = String.fromCharCode(0x2013);
const EM_DASH = String.fromCharCode(0x2014);

/** One joined row as the recipient read returns it. */
function row(over: Partial<RecipientRow> = {}): RecipientRow {
  return {
    tenantId: "tenant-1",
    ownerId: "owner-1",
    ownerEmail: "landlord-1@example.test",
    firstName: "Mieke",
    lastName: "Vanderplancke",
    email: "mieke@example.test",
    language: "nl",
    leaseId: "lease-1",
    propertyId: "property-1",
    street: "Kerkstraat",
    streetNumber: "12",
    box: null,
    postalCode: "9000",
    city: "Gent",
    ...over,
  };
}

/** Queue the three reads run() makes, in the order it makes them. */
function setReads(
  recipientRows: unknown[],
  alreadySent: unknown[] = [],
  smtpOwners: unknown[] = [],
): void {
  resultQueue = [recipientRows, alreadySent, smtpOwners];
}

/** A log sink plus the lines it collected. */
function sink(): { log: (line: string) => void; lines: string[] } {
  const lines: string[] = [];
  return { log: (line: string) => void lines.push(line), lines };
}

/**
 * The whole point of the output rules: nothing a tenant could be identified
 * by, and no address, may reach a shared box or a pasted chat message.
 */
function expectNoPrivateData(lines: string[], rows: RecipientRow[]): void {
  const text = lines.join("\n");
  for (const r of rows) {
    for (const value of [
      r.firstName,
      r.lastName,
      (r.email ?? "").trim(),
      (r.ownerEmail ?? "").trim(),
      r.leaseId,
      r.street,
      r.city,
    ]) {
      if (value) expect(text).not.toContain(value);
    }
  }
}

beforeEach(() => {
  selects.length = 0;
  writes.length = 0;
  resultQueue = [];
  vi.clearAllMocks();
  sendMock.mockReset();
  sendMock.mockResolvedValue(undefined);
});

describe("parseArgs", () => {
  it("Test 1: defaults to a dry run over every owner when given nothing", () => {
    const parsed = parseArgs([]);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.options.apply).toBe(false);
    expect(parsed.options.ownerId).toBeUndefined();
    expect(parsed.options.allOwners).toBe(false);
  });

  it("Test 2: refuses --apply without a landlord scope and says why", () => {
    const parsed = parseArgs(["--apply"]);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error).toContain("--owner");
    expect(parsed.error).toContain("--all-owners");
    // The reason, not just the rule: these mails go to third parties.
    expect(parsed.error.toLowerCase()).toContain("tenant");
    expect(parsed.error.toLowerCase()).toContain("behalf");
  });

  it("Test 3: accepts --apply with either scope flag", () => {
    const one = parseArgs(["--apply", "--owner", "u1"]);
    expect(one.ok).toBe(true);
    if (one.ok) {
      expect(one.options.apply).toBe(true);
      expect(one.options.ownerId).toBe("u1");
      expect(one.options.allOwners).toBe(false);
    }

    const all = parseArgs(["--apply", "--all-owners"]);
    expect(all.ok).toBe(true);
    if (all.ok) {
      expect(all.options.apply).toBe(true);
      expect(all.options.allOwners).toBe(true);
      expect(all.options.ownerId).toBeUndefined();
    }
  });

  it("Test 4: rejects a valueless --owner, both scopes together, and unknown arguments", () => {
    expect(parseArgs(["--owner"]).ok).toBe(false);
    expect(parseArgs(["--owner", "--apply"]).ok).toBe(false);
    expect(parseArgs(["--owner", "u1", "--all-owners"]).ok).toBe(false);
    expect(parseArgs(["--all-owners", "--owner", "u1"]).ok).toBe(false);
    expect(parseArgs(["--dry-run"]).ok).toBe(false);
    expect(parseArgs(["u1"]).ok).toBe(false);
  });

  it("Test 5: allows a dry run with no scope, which is how owner ids are found", () => {
    const parsed = parseArgs(["--all-owners"]);
    expect(parsed.ok).toBe(true);
    expect(parseArgs([]).ok).toBe(true);
  });
});

describe("resolveLanguage", () => {
  it("Test 6: keeps the four supported codes and falls back to nl", () => {
    for (const code of ["nl", "fr", "de", "en"] as Language[]) {
      expect(resolveLanguage(code)).toBe(code);
    }
    expect(resolveLanguage(null)).toBe("nl");
    expect(resolveLanguage(undefined)).toBe("nl");
    expect(resolveLanguage("")).toBe("nl");
    expect(resolveLanguage("es")).toBe("nl");
  });
});

describe("formatAddress", () => {
  it("Test 7: leaves the box out when it is empty", () => {
    expect(
      formatAddress("nl", {
        street: "Kerkstraat",
        streetNumber: "12",
        box: null,
        postalCode: "9000",
        city: "Gent",
      }),
    ).toBe("Kerkstraat 12, 9000 Gent");
  });

  it("Test 8: uses the language's own word for the box", () => {
    const p = {
      street: "Kerkstraat",
      streetNumber: "12",
      box: "3",
      postalCode: "9000",
      city: "Gent",
    };
    expect(formatAddress("nl", p)).toBe("Kerkstraat 12 bus 3, 9000 Gent");
    expect(formatAddress("fr", p)).toBe("Kerkstraat 12 bte 3, 9000 Gent");
    expect(formatAddress("de", p)).toBe("Kerkstraat 12 Bfk. 3, 9000 Gent");
    expect(formatAddress("en", p)).toBe("Kerkstraat 12 box 3, 9000 Gent");
  });
});

describe("buildMessage", () => {
  const addresses = ["Kerkstraat 12, 9000 Gent"];

  it("Test 9: carries the checked copy for each of the four languages", () => {
    const nl = buildMessage("nl", "Mieke", addresses);
    expect(nl.subject).toBe("Test even uw rookmelders");
    expect(nl.body).toContain("Beste Mieke,");
    expect(nl.body).toContain("Wilt u op elke rookmelder de testknop indrukken?");
    expect(nl.body).toContain("is het aan u als huurder om die te vervangen");
    expect(nl.body).toContain("De melder zelf vervangen is de taak van de verhuurder.");

    const fr = buildMessage("fr", "Luc", addresses);
    expect(fr.subject).toBe("Pensez à tester vos détecteurs de fumée");
    expect(fr.body).toContain("Bonjour Luc,");
    expect(fr.body).toContain("c'est à vous, en tant que locataire, de la remplacer");
    expect(fr.body).toContain("incombe au bailleur");

    const de = buildMessage("de", "Hans", addresses);
    expect(de.subject).toBe("Bitte testen Sie Ihre Rauchmelder");
    expect(de.body).toContain("Guten Tag Hans,");
    expect(de.body).toContain("ist der Austausch Ihre Aufgabe als Mieter");
    expect(de.body).toContain("Aufgabe des Vermieters");

    const en = buildMessage("en", "Sam", addresses);
    expect(en.subject).toBe("Please test your smoke alarms");
    expect(en.body).toContain("Hello Sam,");
    expect(en.body).toContain("replacing it is your job as the tenant");
    expect(en.body).toContain("Replacing the alarm itself is the landlord's job.");
  });

  it("Test 10: never tells a tenant to replace a sealed unit", () => {
    for (const language of ["nl", "fr", "de", "en"] as Language[]) {
      const { body } = buildMessage(language, "Mieke", addresses);
      // Each language says the sealed units only need testing.
      const sealedOnlyTested = [
        "Die hoeft u alleen te testen.",
        "Il suffit de les tester.",
        "Diese müssen Sie nur testen.",
        "Those only need testing.",
      ];
      expect(sealedOnlyTested.some((s) => body.includes(s))).toBe(true);
    }
  });

  it("Test 11: keeps the subject calm and free of dashes", () => {
    for (const language of ["nl", "fr", "de", "en"] as Language[]) {
      const { subject, body } = buildMessage(language, "Mieke", addresses);
      expect(subject).not.toContain("!");
      expect(subject).not.toContain(EN_DASH);
      expect(subject).not.toContain(EM_DASH);
      expect(body).not.toContain(EN_DASH);
      expect(body).not.toContain(EM_DASH);
    }
  });

  it("Test 12: lists every address on its own line, sorted", () => {
    const { body } = buildMessage("nl", "Mieke", [
      "Zuidstraat 4, 8000 Brugge",
      "Kerkstraat 12, 9000 Gent",
    ]);
    expect(body).toContain("Kerkstraat 12, 9000 Gent\nZuidstraat 4, 8000 Brugge");
  });
});

describe("groupRecipients", () => {
  it("Test 13: gives a tenant on two leases one entry with both addresses", () => {
    const { recipients, noEmail } = groupRecipients([
      row(),
      row({
        leaseId: "lease-2",
        propertyId: "property-2",
        street: "Zuidstraat",
        streetNumber: "4",
        postalCode: "8000",
        city: "Brugge",
      }),
    ]);

    expect(noEmail).toBe(0);
    expect(recipients).toHaveLength(1);
    expect(recipients[0].leaseIds).toEqual(["lease-1", "lease-2"]);
    expect(recipients[0].properties).toHaveLength(2);
    expect(recipients[0].ownerId).toBe("owner-1");
    expect(recipients[0].ownerEmail).toBe("landlord-1@example.test");
  });

  it("Test 14: lists a repeated property once", () => {
    const { recipients } = groupRecipients([row(), row({ leaseId: "lease-2" })]);
    expect(recipients).toHaveLength(1);
    expect(recipients[0].properties).toHaveLength(1);
    expect(recipients[0].leaseIds).toEqual(["lease-1", "lease-2"]);
  });

  it("Test 15: counts a tenant without a usable email as noEmail, once", () => {
    for (const email of [null, "", "   "]) {
      const { recipients, noEmail } = groupRecipients([
        row({ email }),
        row({ email, leaseId: "lease-2" }),
      ]);
      expect(recipients).toHaveLength(0);
      expect(noEmail).toBe(1);
    }
  });

  it("Test 16: trims the email and resolves the language", () => {
    const { recipients } = groupRecipients([
      row({ email: "  mieke@example.test  ", language: null }),
    ]);
    expect(recipients[0].email).toBe("mieke@example.test");
    expect(recipients[0].language).toBe("nl");
  });
});

describe("LEASE_COLUMNS", () => {
  it("Test 17: names exactly the four columns the script reads", () => {
    expect(Object.keys(LEASE_COLUMNS).sort()).toEqual([
      "id",
      "ownerId",
      "propertyId",
      "status",
    ]);
    expect(Object.values(LEASE_COLUMNS)).not.toContain("leases.sepa_lead_days");
  });
});

describe("CAMPAIGN", () => {
  it("Test 18: is the dated campaign tag the skip read looks for", () => {
    expect(CAMPAIGN).toBe("fire-alarm-2026-12");
  });
});

describe("run, dry run", () => {
  it("Test 21: sends nothing, writes nothing, waits for nothing", async () => {
    const rows = [
      row(),
      row({
        tenantId: "tenant-2",
        firstName: "Luc",
        lastName: "Dejaeghere",
        email: "luc@example.test",
        language: "fr",
        leaseId: "lease-2",
        propertyId: "property-2",
        street: "Zuidstraat",
        streetNumber: "4",
        postalCode: "8000",
        city: "Brugge",
      }),
    ];
    setReads(rows);
    const { log, lines } = sink();
    const send = vi.fn();
    const sleep = vi.fn();

    const result = await run({
      apply: false,
      allOwners: false,
      db: fakeDb as never,
      log,
      send,
      sleep,
      delayMs: 10,
    });

    expect(send).not.toHaveBeenCalled();
    expect(sendMock).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
    expect(writes).toHaveLength(0);
    expect(lines[0].startsWith("DRY RUN")).toBe(true);
    expect(result.recipients).toBe(2);
    expect(result.sent).toBe(0);
    expectNoPrivateData(lines, rows);
  });

  it("Test 22: closes with the hint that --apply needs a scope", async () => {
    setReads([row()]);
    const { log, lines } = sink();

    await run({
      apply: false,
      allOwners: false,
      db: fakeDb as never,
      log,
      send: vi.fn(),
      sleep: vi.fn(),
    });

    const text = lines.join("\n");
    expect(text).toContain("would send: 1");
    expect(text).toContain("--all-owners");
  });
});

describe("main", () => {
  it("Test 23: refuses --apply without a scope and reads nothing", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const code = await main(["--apply"]);
      expect(code).toBe(2);
      expect(selects).toHaveLength(0);
      expect(sendMock).not.toHaveBeenCalled();
      const text = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
      expect(text).toContain("--owner");
      expect(text).toContain("--all-owners");
    } finally {
      logSpy.mockRestore();
    }
  });

  it("Test 24: returns 1 when a send failed", async () => {
    const previous = process.env.EMAIL_RATE_LIMIT;
    // Keeps the real pacing sleep at 1ms rather than 2 seconds a message.
    process.env.EMAIL_RATE_LIMIT = "60000";
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      setReads([row(), row({ tenantId: "tenant-2", email: "luc@example.test" })]);
      sendMock.mockRejectedValueOnce(
        Object.assign(new Error("550 mieke@example.test rejected"), {
          code: "EENVELOPE",
        }),
      );

      const code = await main(["--apply", "--all-owners"]);

      expect(code).toBe(1);
      expect(sendMock).toHaveBeenCalledTimes(2);
    } finally {
      logSpy.mockRestore();
      if (previous === undefined) delete process.env.EMAIL_RATE_LIMIT;
      else process.env.EMAIL_RATE_LIMIT = previous;
    }
  });

  it("Test 25: returns 0 when every send worked", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      setReads([row()]);
      const code = await main(["--apply", "--owner", "owner-1"]);
      expect(code).toBe(0);
      expect(sendMock).toHaveBeenCalledTimes(1);
    } finally {
      logSpy.mockRestore();
    }
  });
});

describe("run, apply", () => {
  it("Test 26: mails a tenant on two leases once, naming both addresses", async () => {
    const rows = [
      row(),
      row({
        leaseId: "lease-2",
        propertyId: "property-2",
        street: "Zuidstraat",
        streetNumber: "4",
        postalCode: "8000",
        city: "Brugge",
      }),
    ];
    setReads(rows);
    const { log, lines } = sink();
    const send = vi.fn().mockResolvedValue(undefined);

    const result = await run({
      apply: true,
      ownerId: "owner-1",
      allOwners: false,
      db: fakeDb as never,
      log,
      send,
      sleep: vi.fn(),
      delayMs: 1,
    });

    expect(send).toHaveBeenCalledTimes(1);
    const [options, logInput] = send.mock.calls[0] as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];

    expect(options.to).toBe("mieke@example.test");
    expect(options.ownerId).toBe("owner-1");
    // The landlord's own address, so a reply reaches the person the copy
    // tells the tenant to contact.
    expect(options.replyTo).toBe("landlord-1@example.test");
    expect(options.html).toBeUndefined();
    expect(options.cc).toBeUndefined();
    expect(String(options.body)).toContain("Kerkstraat 12, 9000 Gent");
    expect(String(options.body)).toContain("Zuidstraat 4, 8000 Brugge");

    expect(logInput.type).toBe("other");
    expect(logInput.ownerId).toBe("owner-1");
    expect(["lease-1", "lease-2"]).toContain(logInput.leaseId);
    expect(logInput.metadata).toEqual({
      campaign: CAMPAIGN,
      tenantId: "tenant-1",
      leaseIds: ["lease-1", "lease-2"],
      trigger: "manual",
    });

    expect(result.sent).toBe(1);
    expect(result.failed).toBe(0);
    expectNoPrivateData(lines, rows);
  });

  it("Test 27: never mails a tenant without an address and counts them", async () => {
    const rows = [row({ email: null }), row({ tenantId: "tenant-2", email: "luc@example.test" })];
    setReads(rows);
    const { log, lines } = sink();
    const send = vi.fn().mockResolvedValue(undefined);

    const result = await run({
      apply: true,
      allOwners: true,
      db: fakeDb as never,
      log,
      send,
      sleep: vi.fn(),
      delayMs: 1,
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect((send.mock.calls[0][0] as { to: string }).to).toBe("luc@example.test");
    expect(result.skippedNoEmail).toBe(1);
    expect(lines.join("\n")).toContain("skipped, no email: 1");
  });

  it("Test 28: skips a tenant already mailed under this campaign", async () => {
    const rows = [row(), row({ tenantId: "tenant-2", email: "luc@example.test" })];
    setReads(rows, [{ tenantId: "tenant-1" }]);
    const { log, lines } = sink();
    const send = vi.fn().mockResolvedValue(undefined);

    const result = await run({
      apply: true,
      allOwners: true,
      db: fakeDb as never,
      log,
      send,
      sleep: vi.fn(),
      delayMs: 1,
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect((send.mock.calls[0][0] as { to: string }).to).toBe("luc@example.test");
    expect(result.skippedAlreadySent).toBe(1);
    expect(lines.join("\n")).toContain("skipped, already sent: 1");

    // Only a sent row counts: a queued or failed one is retried.
    const skipRead = selects[1];
    const where = JSON.stringify(skipRead.where);
    expect(where).toContain("sent");
    expect(where).toContain(CAMPAIGN);
  });

  it("Test 29: finishes the loop when one send fails, printing the code only", async () => {
    const rows = [
      row(),
      row({ tenantId: "tenant-2", email: "luc@example.test" }),
      row({ tenantId: "tenant-3", email: "hans@example.test" }),
    ];
    setReads(rows);
    const { log, lines } = sink();
    const rejection = Object.assign(
      new Error("550 5.1.1 <luc@example.test>: recipient rejected"),
      { code: "EENVELOPE" },
    );
    const send = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(rejection)
      .mockResolvedValueOnce(undefined);

    const result = await run({
      apply: true,
      allOwners: true,
      db: fakeDb as never,
      log,
      send,
      sleep: vi.fn(),
      delayMs: 1,
    });

    expect(send).toHaveBeenCalledTimes(3);
    expect(result.sent).toBe(2);
    expect(result.failed).toBe(1);
    expect(result.failedByCode).toEqual({ EENVELOPE: 1 });

    const text = lines.join("\n");
    expect(text).toContain("EENVELOPE");
    expect(text).not.toContain(rejection.message);
    expect(text).not.toContain("luc@example.test");
    expect(text).not.toContain("550");
    expectNoPrivateData(lines, rows);
  });

  it("Test 30: labels an error with no usable code as UNKNOWN", async () => {
    setReads([row()]);
    const { log } = sink();
    const send = vi.fn().mockRejectedValue(new Error("mieke@example.test bounced"));

    const result = await run({
      apply: true,
      allOwners: true,
      db: fakeDb as never,
      log,
      send,
      sleep: vi.fn(),
      delayMs: 1,
    });

    expect(result.failedByCode).toEqual({ UNKNOWN: 1 });
  });

  it("Test 31: paces between sends and never after the last", async () => {
    const previous = process.env.EMAIL_RATE_LIMIT;
    process.env.EMAIL_RATE_LIMIT = "30";
    try {
      setReads([
        row(),
        row({ tenantId: "tenant-2", email: "luc@example.test" }),
        row({ tenantId: "tenant-3", email: "hans@example.test" }),
      ]);
      const { log, lines } = sink();
      const sleep = vi.fn().mockResolvedValue(undefined);

      await run({
        apply: true,
        allOwners: true,
        db: fakeDb as never,
        log,
        send: vi.fn().mockResolvedValue(undefined),
        sleep,
      });

      expect(sleep).toHaveBeenCalledTimes(2);
      // Mirrors DELAY_BETWEEN_MS in jobs/emailQueueWorker.ts: 60000 / 30.
      expect(sleep.mock.calls.map((c) => c[0])).toEqual([2000, 2000]);
      const pacing = lines.find((l) => l.startsWith("pacing:"));
      expect(pacing).toBeDefined();
      expect(pacing).toContain("30 per minute");
    } finally {
      if (previous === undefined) delete process.env.EMAIL_RATE_LIMIT;
      else process.env.EMAIL_RATE_LIMIT = previous;
    }
  });
});

describe("run, scoping and reads", () => {
  it("Test 32: scopes the recipient read to one owner when asked", async () => {
    setReads([row()]);
    await run({
      apply: false,
      ownerId: "u1",
      allOwners: false,
      db: fakeDb as never,
      log: () => {},
      send: vi.fn(),
      sleep: vi.fn(),
    });

    const where = JSON.stringify(selects[0].where);
    expect(where).toContain("leases.owner_id");
    expect(where).toContain("u1");
  });

  it("Test 33: does not scope the recipient read under --all-owners", async () => {
    setReads([row()]);
    await run({
      apply: false,
      allOwners: true,
      db: fakeDb as never,
      log: () => {},
      send: vi.fn(),
      sleep: vi.fn(),
    });

    const where = JSON.stringify(selects[0].where);
    expect(where).not.toContain("leases.owner_id");
    expect(where).toContain("active");
  });

  it("Test 34: keeps a tenant and a property on their own lease's owner", async () => {
    setReads([row()]);
    await run({
      apply: false,
      allOwners: true,
      db: fakeDb as never,
      log: () => {},
      send: vi.fn(),
      sleep: vi.fn(),
    });

    const joins = JSON.stringify(selects[0].joins);
    // tenants.owner_id = leases.owner_id and properties.owner_id = leases.owner_id
    expect(joins).toContain("tenants.owner_id");
    expect(joins).toContain("properties.owner_id");
    expect(joins).toContain("leases.owner_id");
  });

  it("Test 35: never issues a bare select", async () => {
    setReads([row()]);
    await run({
      apply: false,
      allOwners: true,
      db: fakeDb as never,
      log: () => {},
      send: vi.fn(),
      sleep: vi.fn(),
    });

    expect(selects.length).toBeGreaterThan(0);
    for (const call of selects) {
      expect(call.columns).toBeDefined();
      expect(Object.keys(call.columns as Record<string, unknown>).length).toBeGreaterThan(0);
    }
  });
});

describe("run, sender report", () => {
  it("Test 36: says per owner whether the mail leaves as the landlord", async () => {
    setReads(
      [
        row(),
        row({ tenantId: "tenant-2", ownerId: "owner-2", email: "luc@example.test" }),
      ],
      [],
      [{ ownerId: "owner-1" }],
    );
    const { log, lines } = sink();

    const result = await run({
      apply: false,
      allOwners: true,
      db: fakeDb as never,
      log,
      send: vi.fn(),
      sleep: vi.fn(),
    });

    expect(result.ownersWithSmtp).toBe(1);
    expect(result.ownersWithoutSmtp).toBe(1);
    const text = lines.join("\n");
    expect(text).toContain("owner-1 yes");
    expect(text).toContain("owner-2 no");
    // The fact only. Never a host, a port or a username from smtp_settings.
    expect(selects[2].columns).toEqual({ ownerId: "smtp_settings.owner_id" });
  });

  it("Test 37: still mails a landlord with no address on file, and counts it", async () => {
    const rows = [row({ ownerEmail: null })];
    setReads(rows);
    const { log, lines } = sink();
    const send = vi.fn().mockResolvedValue(undefined);

    const result = await run({
      apply: true,
      allOwners: true,
      db: fakeDb as never,
      log,
      send,
      sleep: vi.fn(),
      delayMs: 1,
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect((send.mock.calls[0][0] as { replyTo?: string }).replyTo).toBeUndefined();
    expect(result.noReplyTo).toBe(1);
    expect(lines.join("\n")).toContain("no reply-to: 1");
  });

  it("Test 38: counts every language, zeros included, and keeps names out", async () => {
    const rows = [
      row(),
      row({ tenantId: "tenant-2", language: "fr", email: "luc@example.test" }),
    ];
    setReads(rows);
    const { log, lines } = sink();

    const result = await run({
      apply: false,
      allOwners: true,
      db: fakeDb as never,
      log,
      send: vi.fn(),
      sleep: vi.fn(),
    });

    expect(result.byLanguage).toEqual({ nl: 1, fr: 1, de: 0, en: 0 });
    expect(result.byOwner).toEqual({ "owner-1": 2 });
    const text = lines.join("\n");
    expect(text).toContain("nl 1");
    expect(text).toContain("de 0");
    expect(text).toContain("owner-1");
    expectNoPrivateData(lines, rows);
  });
});
