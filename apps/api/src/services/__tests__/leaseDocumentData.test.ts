/**
 * The lease to document parameters loader.
 *
 * `buildRecipients` and the mapping are asserted purely; the loader runs
 * against a faked database the way gocardlessConnections.test.ts fakes one.
 *
 * The last block is the regression this file mostly exists for: the loader
 * must never carry `leases.charges_type` into a document. The column is NOT
 * NULL with a default of "fixed" and nothing has ever written it, so its value
 * is a default and not a landlord's choice. The test loads a lease that says
 * "fixed" and one that says "provision", and in both cases `listParticulars`
 * has to go on asking for the billing method.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

type Select = { columns: Record<string, unknown>; rows: unknown[] };

const selects: Select[] = [];
let results: unknown[][] = [];

function nextRows(columns: Record<string, unknown>): unknown[] {
  const rows = results.length > 0 ? (results.shift() as unknown[]) : [];
  selects.push({ columns, rows });
  return rows;
}

const fakeDb = {
  select(columns: Record<string, unknown>) {
    const tail = {
      where() {
        return {
          limit() {
            return Promise.resolve(nextRows(columns));
          },
          then(resolve: (rows: unknown[]) => unknown) {
            return Promise.resolve(nextRows(columns)).then(resolve);
          },
        };
      },
    };
    const chain = {
      innerJoin() {
        return chain;
      },
      ...tail,
    };
    return { from: () => chain };
  },
};

vi.mock("@rentular/db", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, getDb: () => fakeDb };
});

import { listParticulars } from "../leaseParticulars";
import type { LeaseParty } from "../leaseDocumentTypes";
import {
  buildRecipients,
  loadLeaseDocumentContext,
  type LeaseDocumentContext,
} from "../leaseDocumentData";

function party(over: Partial<LeaseParty> = {}): LeaseParty {
  return {
    role: "tenant",
    signerKey: "tenant-0",
    firstName: "Tine",
    lastName: "Peeters",
    secondGivenName: null,
    email: "tine@example.com",
    addressLines: [],
    domicile: null,
    nationalRegister: null,
    birthDate: null,
    birthPlace: null,
    companyName: null,
    enterpriseNumber: null,
    ...over,
  };
}

const leaseRow = {
  id: "lease-1",
  ownerId: "owner-1",
  propertyId: "prop-1",
  type: "residential_long" as const,
  region: "flanders" as const,
  signingDate: "2026-01-15",
  startDate: "2026-02-01",
  endDate: null as string | null,
  monthlyRent: "950.00",
  monthlyCharges: "100.00",
  deposit: "2850.00",
  depositAccount: "BE68539007547034",
  paymentDay: 1,
  chargesType: "fixed",
};

const propertyRow = {
  street: "Kerkstraat",
  streetNumber: "12",
  box: "3",
  postalCode: "2000",
  city: "Antwerpen",
  country: "BE",
  epcScore: "185",
  epcLabel: "C",
  epcCertificateNumber: "20240101-0001234567-RES-1",
  epcExpiryDate: "2034-01-01",
};

const ownerRow = {
  name: "Jan Janssens",
  email: "jan@example.com",
  street: "Lange Laan",
  streetNumber: "5",
  box: null as string | null,
  postalCode: "9000",
  city: "Gent",
  country: "BE",
  landlordType: "individual" as string | null,
  vatNumber: null as string | null,
};

function tenantRow(over: Record<string, unknown> = {}) {
  return {
    tenantId: "tenant-a",
    firstName: "Tine",
    lastName: "Peeters",
    email: "tine@example.com",
    language: "nl",
    isPrimary: true,
    nationalRegister: null,
    correspondenceStreet: null,
    correspondenceStreetNumber: null,
    correspondenceBox: null,
    correspondencePostalCode: null,
    correspondenceCity: null,
    correspondenceCountry: null,
    ...over,
  };
}

function load(over: {
  lease?: Record<string, unknown> | null;
  property?: Record<string, unknown> | null;
  owner?: Record<string, unknown> | null;
  tenants?: Array<Record<string, unknown>>;
} = {}) {
  results = [
    over.lease === undefined ? [leaseRow] : over.lease === null ? [] : [over.lease],
    over.property === null ? [] : [{ ...propertyRow, ...(over.property ?? {}) }],
    over.owner === null ? [] : [{ ...ownerRow, ...(over.owner ?? {}) }],
    over.tenants ?? [tenantRow()],
  ];
  return loadLeaseDocumentContext("lease-1");
}

beforeEach(() => {
  selects.length = 0;
  results = [];
  vi.restoreAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("buildRecipients", () => {
  const ctx = {
    landlord: party({ role: "landlord", signerKey: "landlord", firstName: "Jan", lastName: "Janssens", email: "jan@example.com" }),
    tenants: [
      party({ signerKey: "tenant-0", firstName: "Tine", lastName: "Peeters" }),
      party({ signerKey: "tenant-1", firstName: "Ann", lastName: "De Smet", email: "ann@example.com" }),
    ],
    tenantIds: { "tenant-0": "tenant-a", "tenant-1": "tenant-b" },
  };

  it("lists the tenants first and the landlord last, with 0-based contiguous unique orders", () => {
    const out = buildRecipients(ctx);
    expect(out.map((r) => r.role)).toEqual(["tenant", "tenant", "landlord"]);
    expect(out.map((r) => r.order)).toEqual([0, 1, 2]);
    expect(new Set(out.map((r) => r.order)).size).toBe(out.length);
    expect(out[2]?.tenantId).toBeNull();
    expect(out[0]?.tenantId).toBe("tenant-a");
  });

  it("uses the signer keys tenant-0, tenant-1 and landlord in that order", () => {
    expect(buildRecipients(ctx).map((r) => r.signerKey)).toEqual([
      "tenant-0",
      "tenant-1",
      "landlord",
    ]);
  });

  it("still lists a party with no email, with a null address", () => {
    const out = buildRecipients({
      ...ctx,
      tenants: [party({ signerKey: "tenant-0", email: null })],
    });
    expect(out).toHaveLength(2);
    expect(out[0]?.email).toBeNull();
  });
});

describe("loadLeaseDocumentContext", () => {
  it("returns null when the lease does not exist", async () => {
    expect(await load({ lease: null })).toBeNull();
    expect(selects).toHaveLength(1);
  });

  it("puts the primary tenant first and sorts the rest by last name then first name", async () => {
    const ctx = await load({
      tenants: [
        tenantRow({ tenantId: "t-z", firstName: "Bea", lastName: "Willems", isPrimary: false, email: "bea@example.com" }),
        tenantRow({ tenantId: "t-p", firstName: "Tine", lastName: "Peeters", isPrimary: true }),
        tenantRow({ tenantId: "t-a2", firstName: "Bo", lastName: "Aerts", isPrimary: false, email: "bo@example.com" }),
        tenantRow({ tenantId: "t-a1", firstName: "Ann", lastName: "Aerts", isPrimary: false, email: "ann@example.com" }),
      ],
    });
    expect(ctx?.tenants.map((t) => t.lastName)).toEqual([
      "Peeters",
      "Aerts",
      "Aerts",
      "Willems",
    ]);
    expect(ctx?.tenants.map((t) => t.firstName)).toEqual(["Tine", "Ann", "Bo", "Bea"]);
    expect(ctx?.tenants.map((t) => t.signerKey)).toEqual([
      "tenant-0",
      "tenant-1",
      "tenant-2",
      "tenant-3",
    ]);
    expect(ctx?.tenantIds).toEqual({
      "tenant-0": "t-p",
      "tenant-1": "t-a1",
      "tenant-2": "t-a2",
      "tenant-3": "t-z",
    });
  });

  it("takes the document language from the primary tenant, falling back per region", async () => {
    const withLanguage = async (language: unknown, region: string) =>
      (
        await load({
          lease: { ...leaseRow, region },
          tenants: [tenantRow({ language, isPrimary: true })],
        })
      )?.language;

    expect(await withLanguage("fr", "flanders")).toBe("fr");
    expect(await withLanguage(null, "flanders")).toBe("nl");
    expect(await withLanguage(null, "wallonia")).toBe("fr");
    expect(await withLanguage(null, "brussels")).toBe("fr");
  });

  it("parses the money as numbers and reads a missing charges amount as zero", async () => {
    const ctx = await load();
    expect(ctx?.money).toMatchObject({
      monthlyRent: 950,
      monthlyCharges: 100,
      deposit: 2850,
      depositAccount: "BE68539007547034",
      paymentDay: 1,
    });
    const none = await load({ lease: { ...leaseRow, monthlyCharges: null } });
    expect(none?.money.monthlyCharges).toBe(0);
  });

  it("returns null for every particular the schema does not hold", async () => {
    const ctx = await load();
    const tenant = ctx!.tenants[0]!;
    expect(tenant.domicile).toBeNull();
    expect(tenant.birthDate).toBeNull();
    expect(tenant.birthPlace).toBeNull();
    expect(tenant.secondGivenName).toBeNull();
    expect(ctx!.landlord.domicile).toBeNull();
    expect(ctx!.premises).toMatchObject({
      description: null,
      permittedActivity: null,
      epcCertificateDate: null,
      epcIndex: null,
      metersKind: null,
      meters: null,
    });
    expect(ctx!.money).toMatchObject({
      chargesBreakdown: null,
      chargesAllocation: null,
      chargesCommon: null,
      chargesPrivate: null,
      quotities: null,
      referenceRent: null,
    });
  });

  it("maps the national register number, which the tenants table does hold", async () => {
    const ctx = await load({ tenants: [tenantRow({ nationalRegister: "90.01.01-123.45" })] });
    expect(ctx?.tenants[0]?.nationalRegister).toBe("90.01.01-123.45");
  });

  it("maps a correspondence address into addressLines and never into domicile", async () => {
    const ctx = await load({
      tenants: [
        tenantRow({
          correspondenceStreet: "Veldstraat",
          correspondenceStreetNumber: "8",
          correspondenceBox: "A",
          correspondencePostalCode: "9000",
          correspondenceCity: "Gent",
          correspondenceCountry: "BE",
        }),
      ],
    });
    expect(ctx?.tenants[0]?.addressLines).toEqual(["Veldstraat 8 bus A", "9000 Gent"]);
    expect(ctx?.tenants[0]?.domicile).toBeNull();
  });

  it("leaves addressLines empty when the correspondence address is half filled", async () => {
    const ctx = await load({
      tenants: [tenantRow({ correspondenceStreet: "Veldstraat", correspondenceStreetNumber: "8" })],
    });
    expect(ctx?.tenants[0]?.addressLines).toEqual([]);
  });

  it("designates the premises by the property address", async () => {
    const ctx = await load();
    expect(ctx?.premises.addressLines).toEqual(["Kerkstraat 12 bus 3", "2000 Antwerpen"]);
    expect(ctx?.propertyId).toBe("prop-1");
  });

  it("carries a company landlord as a company party", async () => {
    const ctx = await load({
      owner: { name: "Janssens Vastgoed BV", landlordType: "company", vatNumber: "BE0123456789" },
    });
    expect(ctx?.landlord.companyName).toBe("Janssens Vastgoed BV");
    expect(ctx?.landlord.enterpriseNumber).toBe("BE0123456789");
  });

  it("never selects the charges type column", async () => {
    await load();
    for (const select of selects) {
      expect(Object.keys(select.columns)).not.toContain("chargesType");
    }
  });
});

describe("the charges billing method is never taken from the lease row", () => {
  it("comes back null whatever the column holds", async () => {
    for (const chargesType of ["fixed", "provision"]) {
      const ctx = await load({ lease: { ...leaseRow, chargesType } });
      expect(ctx?.money.chargesType).toBeNull();
    }
  });

  it("is still asked for, in every region and for both column values", async () => {
    for (const region of ["flanders", "wallonia", "brussels"] as const) {
      for (const chargesType of ["fixed", "provision"]) {
        const ctx = (await load({
          lease: { ...leaseRow, region, chargesType },
        })) as LeaseDocumentContext;
        expect(ctx.money.chargesType).toBeNull();

        const particulars = listParticulars({
          region: ctx.region,
          leaseType: ctx.leaseType,
          landlord: ctx.landlord,
          tenants: ctx.tenants,
          premises: ctx.premises,
          money: ctx.money,
          selectedClauseIds: [],
          clauseInputs: {},
        });
        const asked = particulars.find((p) => p.key === "money.chargesType");
        expect(asked, `${region} with charges_type ${chargesType}`).toBeDefined();
        expect(asked?.required).toBe(true);
        expect(asked?.suggestion).toBeNull();
        expect(asked?.options).toEqual(["fixed", "provision"]);
      }
    }
  });
});
