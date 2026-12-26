import { describe, expect, it } from "vitest";
import { formatEur, type LetterLanguage } from "../../lib/belgianFormat";
import type { LetterBlock, LetterDocument } from "../../lib/letterDocument";
import {
  LEASE_REGIONS,
  type DocumentBuildResult,
  type LeaseDocumentParams,
  type LeaseMoney,
  type LeaseParty,
  type LeasePremises,
  type LeaseRegion,
} from "../leaseDocumentTypes";
import { buildCommercialLease } from "../commercialLeaseText";

const LANGUAGES: LetterLanguage[] = ["nl", "fr", "de", "en"];

/** A notice period of three months is exactly what the text may not assert. */
const NOTICE_PERIODS = [
  "drie maanden",
  "trois mois",
  "drei Monate",
  "three months",
];

/** The registration deadline for a lease that is not purely residential. */
const FOUR_MONTHS: Record<LetterLanguage, string> = {
  nl: "vier maanden",
  fr: "quatre mois",
  de: "vier Monaten",
  en: "four months",
};

const REGISTRATION_RATE: Record<LetterLanguage, string> = {
  nl: "0,2 %",
  fr: "0,2 %",
  de: "0,2 %",
  en: "0.2 %",
};

/** The sentence that says the lease regulates neither question. */
const SILENT_ON_TERMINATION: Record<LetterLanguage, string> = {
  nl: "legt geen opzeggingstermijn vast",
  fr: "ne fixe pas de délai de préavis",
  de: "legt keine Kündigungsfrist fest",
  en: "sets no notice period",
};

const BANNED_WORDS = /qualified|gekwalificeerd|qualifi[ée]e?|qualifiziert/i;
const EM_OR_EN_DASH = /[\u2014\u2013]/;

const PERMITTED_ACTIVITY =
  "Detailhandel in fietsen en fietsonderdelen, met een werkplaats voor herstellingen";

function landlordParty(overrides: Partial<LeaseParty> = {}): LeaseParty {
  return {
    role: "landlord",
    signerKey: "landlord",
    firstName: "Jan",
    lastName: "Janssens",
    secondGivenName: "Marie",
    email: "jan@example.com",
    addressLines: ["Kerkstraat 1", "3000 Leuven"],
    domicile: "Kerkstraat 1, 3000 Leuven",
    nationalRegister: "85.07.30-123.45",
    birthDate: "1985-07-30",
    birthPlace: "Leuven",
    companyName: null,
    enterpriseNumber: null,
    ...overrides,
  };
}

function tenantCompany(overrides: Partial<LeaseParty> = {}): LeaseParty {
  return {
    role: "tenant",
    signerKey: "tenant-0",
    firstName: "Sofie",
    lastName: "Peeters",
    secondGivenName: "",
    email: "sofie@example.com",
    addressLines: ["Bondgenotenlaan 12", "3000 Leuven"],
    domicile: "Bondgenotenlaan 12, 3000 Leuven",
    nationalRegister: null,
    birthDate: null,
    birthPlace: null,
    companyName: "Velo Peeters BV",
    enterpriseNumber: "0123.456.789",
    ...overrides,
  };
}

function premises(overrides: Partial<LeasePremises> = {}): LeasePremises {
  return {
    addressLines: ["Diestsestraat 88", "3000 Leuven"],
    description:
      "Handelsruimte op het gelijkvloers met etalage, bergruimte en sanitair",
    permittedActivity: PERMITTED_ACTIVITY,
    epcCertificateDate: null,
    epcIndex: null,
    metersKind: null,
    meters: null,
    ...overrides,
  };
}

function money(overrides: Partial<LeaseMoney> = {}): LeaseMoney {
  return {
    monthlyRent: 1800,
    monthlyCharges: 150,
    // Plan 04 never asks the billing method on a commercial lease and plan 07
    // never reads the unused leases.charges_type column, so it is always null.
    chargesType: null,
    chargesBreakdown: null,
    chargesAllocation: null,
    chargesCommon: null,
    chargesPrivate: null,
    quotities: null,
    deposit: 10800,
    depositAccount: "BE68539007547034",
    paymentDay: 1,
    referenceRent: null,
    ...overrides,
  };
}

function commercialParams(
  region: LeaseRegion,
  overrides: Partial<LeaseDocumentParams> = {},
): LeaseDocumentParams {
  return {
    region,
    leaseType: "commercial",
    language: "nl",
    landlord: landlordParty(),
    tenants: [tenantCompany()],
    premises: premises(),
    money: money(),
    signingDate: "2026-12-01",
    startDate: "2027-01-01",
    endDate: "2029-12-31",
    documentDate: "2026-12-01",
    selectedClauseIds: [],
    clauseInputs: {},
    ...overrides,
  };
}

function blockText(block: LetterBlock): string {
  switch (block.kind) {
    case "paragraph":
      return block.text;
    case "table":
      return [block.columns.map((c) => c.header), ...block.rows]
        .map((row) => row.join(", "))
        .join("\n");
    case "amounts":
      return block.rows.map((row) => `${row.label}: ${row.value}`).join("\n");
    case "signature":
      return `${block.closing}\n${block.name}`;
    case "heading":
      return block.text;
    case "article":
      return [`${block.number} ${block.title}`, ...block.paragraphs].join("\n");
    case "signatureFields":
      return [
        block.intro ?? "",
        ...block.signers.map((s) => `${s.roleLabel}: ${s.name}`),
      ].join("\n");
  }
}

function document(result: DocumentBuildResult): LetterDocument {
  if (!result.ok) throw new Error(`expected a document, got ${result.code}`);
  return result.document;
}

function flatten(doc: LetterDocument): string {
  return doc.blocks.map(blockText).join("\n");
}

function text(params: LeaseDocumentParams): string {
  return flatten(document(buildCommercialLease(params)));
}

function refusal(
  result: DocumentBuildResult,
): Exclude<DocumentBuildResult, { ok: true }> {
  if (result.ok) throw new Error("expected a refusal, got a document");
  return result;
}

function missingKeys(params: LeaseDocumentParams): string[] {
  const r = refusal(buildCommercialLease(params));
  if (r.code !== "MISSING_PARTICULARS") {
    throw new Error(`expected MISSING_PARTICULARS, got ${r.code}`);
  }
  return r.missing;
}

function articleBlocks(
  params: LeaseDocumentParams,
): Array<Extract<LetterBlock, { kind: "article" }>> {
  return document(buildCommercialLease(params)).blocks.filter(
    (b): b is Extract<LetterBlock, { kind: "article" }> => b.kind === "article",
  );
}

describe("buildCommercialLease", () => {
  it("builds in every region and language with the eight minimal articles", () => {
    for (const region of LEASE_REGIONS) {
      for (const language of LANGUAGES) {
        const params = commercialParams(region, { language });
        const result = buildCommercialLease(params);
        expect(result.ok, `${region} ${language}`).toBe(true);
        const doc = document(result);
        expect(doc.layout).toBe("contract");
        // Eight articles plus the closing one.
        expect(articleBlocks(params)).toHaveLength(9);
        const body = flatten(doc);
        expect(body, `${region} ${language}`).toContain(PERMITTED_ACTIVITY);
        expect(body).toContain(
          "Handelsruimte op het gelijkvloers met etalage, bergruimte en sanitair",
        );
        expect(body).toContain("Velo Peeters BV");
        expect(body).toContain("0123.456.789");
        expect(body).toContain(formatEur(1800));
        const fields = doc.blocks.filter((b) => b.kind === "signatureFields");
        expect(fields).toHaveLength(1);
        const block = fields[0] as Extract<
          LetterBlock,
          { kind: "signatureFields" }
        >;
        expect(block.signers.map((s) => s.signerKey)).toEqual([
          "tenant-0",
          "landlord",
        ]);
      }
    }
  });

  it("states the charges amount and never whether they are a lump sum", () => {
    for (const region of LEASE_REGIONS) {
      for (const language of LANGUAGES) {
        const withNullType = commercialParams(region, { language });
        expect(withNullType.money.chargesType).toBeNull();
        const body = text(withNullType);
        expect(body, `${region} ${language}`).toContain(formatEur(150));
      }
    }
    // The module has no branch on chargesType: an answer changes nothing.
    const base = commercialParams("flanders");
    const answered: LeaseDocumentParams = {
      ...base,
      money: { ...base.money, chargesType: "provision" },
    };
    expect(text(answered)).toEqual(text(base));
  });

  it("states the four month registration deadline, the 0.2 percent duty and the 50 euro minimum", () => {
    for (const region of LEASE_REGIONS) {
      for (const language of LANGUAGES) {
        const body = text(commercialParams(region, { language }));
        expect(body, `${region} ${language}`).toContain(FOUR_MONTHS[language]);
        expect(body).toContain(REGISTRATION_RATE[language]);
        expect(body).toContain(formatEur(50));
      }
    }
  });

  it("refuses any selected clause, because none is offered on a commercial lease", () => {
    for (const region of LEASE_REGIONS) {
      for (const clauseId of ["pets_conditional", "tenant_insurance"] as const) {
        const result = refusal(
          buildCommercialLease(
            commercialParams(region, { selectedClauseIds: [clauseId] }),
          ),
        );
        expect(result.code, `${region} ${clauseId}`).toBe("CLAUSE_VOID");
        if (result.code === "CLAUSE_VOID") {
          expect(result.clauseIds).toEqual([clauseId]);
        }
      }
    }
  });

  it("refuses a lease without the permitted activity", () => {
    for (const region of LEASE_REGIONS) {
      expect(
        missingKeys(
          commercialParams(region, {
            premises: premises({ permittedActivity: null }),
          }),
        ),
        region,
      ).toContain("premises.permittedActivity");
    }
  });

  it("states no notice period and no renewal right", () => {
    for (const region of LEASE_REGIONS) {
      for (const language of LANGUAGES) {
        const body = text(commercialParams(region, { language }));
        for (const period of NOTICE_PERIODS) {
          expect(body.includes(period), `${region} ${language}: ${period}`).toBe(
            false,
          );
        }
        expect(body, `${region} ${language}`).toContain(
          SILENT_ON_TERMINATION[language],
        );
      }
    }
  });

  it("applies no deposit cap", () => {
    for (const region of LEASE_REGIONS) {
      const result = buildCommercialLease(
        commercialParams(region, {
          money: money({ deposit: 18000, monthlyRent: 1800 }),
        }),
      );
      expect(result.ok, region).toBe(true);
    }
  });

  it("refuses a term of more than nine years", () => {
    for (const region of LEASE_REGIONS) {
      expect(
        missingKeys(
          commercialParams(region, {
            startDate: "2027-01-01",
            endDate: "2036-12-31",
          }),
        ),
        region,
      ).toContain("lease.commercialTermOverNineYears");
      // Nine years to the day still builds.
      expect(
        buildCommercialLease(
          commercialParams(region, {
            startDate: "2027-01-01",
            endDate: "2035-12-31",
          }),
        ).ok,
        region,
      ).toBe(true);
    }
  });

  it("contains no em dash, en dash or banned word, and throws for a non commercial lease", () => {
    for (const region of LEASE_REGIONS) {
      for (const language of LANGUAGES) {
        const body = text(commercialParams(region, { language }));
        expect(EM_OR_EN_DASH.test(body), `${region} ${language} dash`).toBe(
          false,
        );
        expect(BANNED_WORDS.test(body), `${region} ${language} banned`).toBe(
          false,
        );
      }
    }
    for (const leaseType of [
      "residential_short",
      "residential_long",
      "residential_lifetime",
      "student",
    ] as const) {
      expect(() =>
        buildCommercialLease(commercialParams("flanders", { leaseType })),
      ).toThrow();
    }
  });
});
