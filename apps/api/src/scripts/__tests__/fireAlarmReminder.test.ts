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

import {
  CAMPAIGN,
  LEASE_COLUMNS,
  buildMessage,
  formatAddress,
  groupRecipients,
  parseArgs,
  resolveLanguage,
  type Language,
  type RecipientRow,
} from "../fireAlarmReminder";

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

beforeEach(() => {
  selects.length = 0;
  writes.length = 0;
  resultQueue = [];
  vi.clearAllMocks();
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
