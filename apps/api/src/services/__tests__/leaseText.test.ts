/**
 * The residential lease builder, region by region.
 *
 * Every assertion here reads the built blocks, not the implementation: a
 * region's wording is checked by what the document says, and a refusal is
 * checked by the code the builder hands back. The three regions share one
 * fixture builder and one flattener; each region adds its own statutory
 * assertions.
 */

import { describe, expect, it } from "vitest";
import {
  formatEur,
  formatLongDate,
  type LetterLanguage,
} from "../../lib/belgianFormat";
import type { LetterBlock, LetterDocument } from "../../lib/letterDocument";
import { buildResidentialLease } from "../leaseText";
import { CLAUSE_IDS, listClauses, type ClauseId } from "../leaseClauses";
import {
  signerKeyFor,
  type DocumentBuildResult,
  type LeaseDocumentParams,
  type LeaseMoney,
  type LeaseParty,
  type LeasePremises,
  type LeaseRegion,
  type LeaseType,
} from "../leaseDocumentTypes";

const LANGUAGES: LetterLanguage[] = ["nl", "fr", "de", "en"];

const RESIDENTIAL_TYPES: LeaseType[] = [
  "residential_short",
  "residential_long",
  "residential_lifetime",
];

/** Built from escapes so this file itself carries neither character. */
const DASHES = /[\u2014\u2013]/;

/** The signature level Holosign does not produce, in four languages. */
const BANNED_WORDING =
  /qualified|gekwalificeerd|qualifi[ée]e?|qualifizierte[sr]?|qualifiziert|\bQES\b/i;

/** An override that may touch one field of `premises` or `money`. */
type ParamsOverride = Partial<
  Omit<LeaseDocumentParams, "premises" | "money">
> & {
  premises?: Partial<LeasePremises>;
  money?: Partial<LeaseMoney>;
};

function tenantParty(
  index: number,
  over: Partial<LeaseParty> = {},
): LeaseParty {
  return {
    role: "tenant",
    signerKey: signerKeyFor("tenant", index),
    firstName: "Jan",
    lastName: "Peeters",
    secondGivenName: "Maria",
    email: "jan.peeters@example.com",
    addressLines: ["Kerkstraat 1", "3000 Leuven"],
    domicile: "Kerkstraat 1, 3000 Leuven",
    nationalRegister: "85.01.01-123.45",
    birthDate: "1985-01-01",
    birthPlace: "Leuven",
    companyName: null,
    enterpriseNumber: null,
    ...over,
  };
}

function landlordParty(over: Partial<LeaseParty> = {}): LeaseParty {
  return {
    role: "landlord",
    signerKey: signerKeyFor("landlord", 0),
    firstName: "Els",
    lastName: "Janssens",
    // The landlord confirmed there is no second given name.
    secondGivenName: "",
    email: "els.janssens@example.com",
    addressLines: ["Hoogstraat 12", "3000 Leuven"],
    domicile: "Hoogstraat 12, 3000 Leuven",
    nationalRegister: "70.03.12-234.56",
    birthDate: "1970-03-12",
    birthPlace: "Hasselt",
    companyName: null,
    enterpriseNumber: null,
    ...over,
  };
}

/**
 * A params object with every particular of every region answered, so that a
 * test which removes one value is testing that one value.
 */
export function completeParams(
  region: LeaseRegion,
  over: ParamsOverride = {},
): LeaseDocumentParams {
  const { premises, money, ...rest } = over;
  return {
    region,
    leaseType: "residential_long",
    language: "nl",
    landlord: landlordParty(),
    tenants: [tenantParty(0)],
    premises: {
      addressLines: ["Hoogstraat 12", "3000 Leuven"],
      description:
        "een appartement op de tweede verdieping met twee slaapkamers, een badkamer, een keuken, een woonkamer en een kelderberging",
      permittedActivity: null,
      epcCertificateDate: "2023-05-14",
      epcIndex: "168 kWh/m2",
      metersKind: "individual",
      meters:
        "elektriciteit 541234567 met EAN 541448800000012345, aardgas 598765432 met EAN 541448800000054321",
      ...premises,
    },
    money: {
      monthlyRent: 1150,
      monthlyCharges: 100,
      chargesType: "fixed",
      chargesBreakdown:
        "onderhoud van de gemeenschappelijke delen, lift, gemeenschappelijke verlichting en water",
      chargesAllocation:
        "volgens de aandelen van het goed in de gemeenschappelijke delen",
      chargesCommon:
        "onderhoud van de gemeenschappelijke delen en de lift, 60,00 euro per maand",
      chargesPrivate: "water en verwarming, 40,00 euro per maand",
      quotities: "85/1000",
      deposit: 2300,
      depositAccount: "BE68 5390 0754 7034",
      paymentDay: 5,
      referenceRent: "1.040,00 euro tot 1.260,00 euro",
      ...money,
    },
    signingDate: "2026-12-01",
    startDate: "2027-01-01",
    endDate: "2035-12-31",
    documentDate: "2026-12-01",
    selectedClauseIds: [],
    clauseInputs: {},
    ...rest,
  };
}

/** A params object with one tenant field changed. */
function withTenantField(
  region: LeaseRegion,
  field: Partial<LeaseParty>,
): LeaseDocumentParams {
  return completeParams(region, { tenants: [tenantParty(0, field)] });
}

function blockText(block: LetterBlock): string {
  switch (block.kind) {
    case "paragraph":
      return block.text;
    case "heading":
      return block.text;
    case "article":
      return [block.number, block.title, ...block.paragraphs].join("\n");
    case "signatureFields":
      return [
        block.intro ?? "",
        ...block.signers.map((s) => `${s.roleLabel} ${s.name}`),
      ].join("\n");
    case "table":
      return [...block.columns.map((c) => c.header), ...block.rows.flat()].join(
        "\n",
      );
    case "amounts":
      return block.rows.map((r) => `${r.label} ${r.value}`).join("\n");
    case "signature":
      return `${block.closing} ${block.name}`;
  }
}

/** Every drawable string of a document, as one searchable blob. */
export function flatten(document: LetterDocument): string {
  return document.blocks.map(blockText).join("\n");
}

export function built(params: LeaseDocumentParams): LetterDocument {
  const result = buildResidentialLease(params);
  if (!result.ok) {
    throw new Error(`expected a document, got ${JSON.stringify(result)}`);
  }
  return result.document;
}

function refusal(
  params: LeaseDocumentParams,
): Extract<DocumentBuildResult, { ok: false }> {
  const result = buildResidentialLease(params);
  if (result.ok) throw new Error("expected a refusal, got a document");
  return result;
}

function missingKeys(params: LeaseDocumentParams): string[] {
  const result = refusal(params);
  expect(result.code).toBe("MISSING_PARTICULARS");
  return result.code === "MISSING_PARTICULARS" ? result.missing : [];
}

/** Every clause the catalogue does not refuse here, in catalogue order. */
function permittedClauseIds(params: LeaseDocumentParams): ClauseId[] {
  const allowed = new Set(
    listClauses({
      region: params.region,
      leaseType: params.leaseType,
      signingDate: params.signingDate,
    })
      .filter((row) => row.verdict !== "void")
      .map((row) => row.clauseId),
  );
  return CLAUSE_IDS.filter((id) => allowed.has(id));
}

/** The closing article the dispatcher appends after every region's text. */
function closingArticle(document: LetterDocument): string {
  const articles = document.blocks.filter((b) => b.kind === "article");
  const last = articles[articles.length - 1];
  if (last?.kind !== "article") throw new Error("no article block");
  return last.paragraphs.join("\n");
}

describe("buildResidentialLease, Flemish leases", () => {
  it("builds all three residential types in all four languages", () => {
    for (const leaseType of RESIDENTIAL_TYPES) {
      for (const language of LANGUAGES) {
        const document = built(
          completeParams("flanders", { leaseType, language }),
        );
        expect(document.layout).toBe("contract");
        expect(document.language).toBe(language);
        expect(document.senderLines).toEqual([]);
        expect(document.addresseeLines).toEqual([]);

        const headings = document.blocks.filter(
          (b) => b.kind === "heading" && b.level === 1,
        );
        expect(headings).toHaveLength(1);

        const articles = document.blocks.filter((b) => b.kind === "article");
        expect(articles.length).toBeGreaterThan(5);
        articles.forEach((block, i) => {
          if (block.kind !== "article") throw new Error("not an article");
          expect(block.number).toBe(`${i + 1}.`);
        });

        const signatures = document.blocks.filter(
          (b) => b.kind === "signatureFields",
        );
        expect(signatures).toHaveLength(1);
      }
    }
  });

  it("signs the tenants in order and then the landlord", () => {
    const params = completeParams("flanders", {
      tenants: [tenantParty(0), tenantParty(1, { firstName: "Sofie" })],
    });
    const document = built(params);
    const block = document.blocks.find((b) => b.kind === "signatureFields");
    if (block?.kind !== "signatureFields")
      throw new Error("no signature block");
    expect(block.signers.map((s) => s.signerKey)).toEqual([
      "tenant-0",
      "tenant-1",
      "landlord",
    ]);
  });

  it("prints both given names, the domicile and the register number", () => {
    for (const language of LANGUAGES) {
      const text = flatten(built(completeParams("flanders", { language })));
      expect(text).toContain("Jan Maria Peeters");
      expect(text).toContain("Kerkstraat 1, 3000 Leuven");
      expect(text).toContain("85.01.01-123.45");
    }
  });

  it("prints a confirmed-absent second given name without a gap or a comma", () => {
    for (const language of LANGUAGES) {
      const text = flatten(built(completeParams("flanders", { language })));
      expect(text).toContain("Els Janssens");
      expect(text).not.toContain("Els  Janssens");
      expect(text).not.toContain("Els , Janssens");
      expect(text).not.toContain("Els ,Janssens");
    }
  });

  it("prints the domicile and never the correspondence address instead", () => {
    const params = withTenantField("flanders", {
      domicile: "Stationsplein 9, 3500 Hasselt",
      addressLines: ["Andere straat 44", "9000 Gent"],
    });
    const text = flatten(built(params));
    expect(text).toContain("Stationsplein 9, 3500 Hasselt");
    expect(text).not.toContain("Andere straat 44");
  });

  it("prints a company party with its office and enterprise number", () => {
    const params = completeParams("flanders", {
      landlord: landlordParty({
        companyName: "Vastgoed Janssens BV",
        enterpriseNumber: "0123.456.789",
        domicile: "Diestsestraat 100, 3000 Leuven",
      }),
    });
    const text = flatten(built(params));
    expect(text).toContain("Vastgoed Janssens BV");
    expect(text).toContain("Diestsestraat 100, 3000 Leuven");
    expect(text).toContain("0123.456.789");
  });

  it("prints the start date, the rent and the premises", () => {
    for (const language of LANGUAGES) {
      const params = completeParams("flanders", { language });
      const text = flatten(built(params));
      expect(text).toContain(formatLongDate("2027-01-01", language));
      expect(text).toContain(formatEur(1150));
      expect(text).toContain("twee slaapkamers");
      expect(text).toContain("Hoogstraat 12");
    }
  });

  it("states the exact duration with both dates", () => {
    for (const language of LANGUAGES) {
      const text = flatten(
        built(completeParams("flanders", { language, endDate: "2035-12-31" })),
      );
      expect(text).toContain(formatLongDate("2035-12-31", language));
    }
  });

  it("states a lump sum and advance payments as two different sentences", () => {
    for (const language of LANGUAGES) {
      const fixed = flatten(
        built(
          completeParams("flanders", {
            language,
            money: { chargesType: "fixed" },
          }),
        ),
      );
      const provision = flatten(
        built(
          completeParams("flanders", {
            language,
            money: { chargesType: "provision" },
          }),
        ),
      );
      expect(fixed).not.toEqual(provision);
    }
  });

  it("says no charges are due and nothing about a billing method at zero", () => {
    for (const language of LANGUAGES) {
      const text = flatten(
        built(
          completeParams("flanders", {
            language,
            money: { monthlyCharges: 0, chargesType: null },
          }),
        ),
      );
      expect(text).not.toContain(formatEur(100));
      expect(text).not.toEqual(
        flatten(built(completeParams("flanders", { language }))),
      );
    }
  });

  it("refers to the art. 10 explanatory note", () => {
    const text = flatten(built(completeParams("flanders")));
    expect(text).toContain("artikel 10");
    expect(text).toContain("toelichting");
  });

  it("states the deposit, the inventory and the registration duty", () => {
    const text = flatten(built(completeParams("flanders")));
    expect(text).toContain(formatEur(2300));
    expect(text).toContain("tegenspraak");
    expect(text).toContain("gezamenlijke rekening");
    expect(text).toContain("eerste maand");
    expect(text).toContain("MyRent");
    expect(text).toContain("twee maanden");
  });

  it("lists the landlord's three statutory grounds on a nine year lease", () => {
    const text = flatten(
      built(completeParams("flanders", { leaseType: "residential_long" })),
    );
    expect(text).toContain("artikel 17");
    expect(text).toContain("artikel 18");
    expect(text).toContain("artikel 19");
    expect(text).toContain("drie, twee of");
  });

  it("states that a short lease gives the landlord no early exit", () => {
    const text = flatten(
      built(completeParams("flanders", { leaseType: "residential_short" })),
    );
    expect(text).toContain("artikel 21");
    expect(text).toContain("niet van toepassing");
  });

  it("states that the statutory grounds do not apply to a lifetime lease", () => {
    const text = flatten(
      built(completeParams("flanders", { leaseType: "residential_lifetime" })),
    );
    expect(text).toContain("artikel 23");
    expect(text).toContain("niet van toepassing");
  });

  it("prints no clause heading and no clause article when none is selected", () => {
    const document = built(completeParams("flanders"));
    expect(document.blocks.filter((b) => b.kind === "heading")).toHaveLength(1);
  });

  it("prints exactly the permitted clauses, once each, in catalogue order", () => {
    for (const leaseType of RESIDENTIAL_TYPES) {
      const params = completeParams("flanders", {
        leaseType,
        clauseInputs: { inventoryExpertName: "Expertisebureau Vermeulen" },
      });
      const permitted = permittedClauseIds(params);
      const result = buildResidentialLease({
        ...params,
        selectedClauseIds: permitted,
      });
      if (!result.ok) throw new Error(JSON.stringify(result));
      expect(result.printedClauseIds).toEqual(permitted);
      expect(
        result.document.blocks.filter(
          (b) => b.kind === "heading" && b.level === 2,
        ),
      ).toHaveLength(1);
    }
  });

  it("refuses a void clause by code and builds nothing", () => {
    const result = refusal(
      completeParams("flanders", {
        selectedClauseIds: ["landlord_year_one_exit"],
      }),
    );
    expect(result.code).toBe("CLAUSE_VOID");
    if (result.code === "CLAUSE_VOID") {
      expect(result.clauseIds).toEqual(["landlord_year_one_exit"]);
    }
  });

  it("refuses a missing domicile whether or not an address is on file", () => {
    for (const addressLines of [["Andere straat 44"], []]) {
      const params = withTenantField("flanders", {
        domicile: null,
        addressLines,
      });
      expect(missingKeys(params)).toContain("tenant-0.domicile");
    }
  });

  it("refuses an unanswered second given name", () => {
    const params = withTenantField("flanders", { secondGivenName: null });
    expect(missingKeys(params)).toContain("tenant-0.secondGivenName");
  });

  it("refuses charges with no billing method and never assumes a lump sum", () => {
    const params = completeParams("flanders", {
      money: { monthlyCharges: 100, chargesType: null },
    });
    expect(missingKeys(params)).toContain("money.chargesType");
  });

  it("accepts either Flemish identity route and prints the one given", () => {
    const register = withTenantField("flanders", {
      birthDate: null,
      birthPlace: null,
    });
    expect(flatten(built(register))).toContain("85.01.01-123.45");

    const birth = withTenantField("flanders", { nationalRegister: null });
    const birthText = flatten(built(birth));
    expect(birthText).toContain(formatLongDate("1985-01-01", "nl"));
    expect(birthText).toContain("Leuven");

    const neither = withTenantField("flanders", {
      nationalRegister: null,
      birthDate: null,
      birthPlace: null,
    });
    expect(missingKeys(neither)).toContain("tenant-0.nationalRegister");
  });

  it("refuses a deposit over the Flemish cap", () => {
    const result = refusal(
      completeParams("flanders", { money: { deposit: 3451 } }),
    );
    expect(result.code).toBe("DEPOSIT_OVER_CAP");
    if (result.code === "DEPOSIT_OVER_CAP") expect(result.capMonths).toBe(3);
  });

  it("is deterministic", () => {
    const params = completeParams("flanders");
    expect(buildResidentialLease(params)).toEqual(buildResidentialLease(params));
  });

  it("carries no dash character and no banned wording", () => {
    for (const leaseType of RESIDENTIAL_TYPES) {
      for (const language of LANGUAGES) {
        const text = flatten(
          built(completeParams("flanders", { leaseType, language })),
        );
        expect(DASHES.test(text)).toBe(false);
        expect(BANNED_WORDING.test(text)).toBe(false);
      }
    }
  });

  it("throws for a student or a commercial lease", () => {
    for (const leaseType of ["student", "commercial"] as LeaseType[]) {
      expect(() =>
        buildResidentialLease(completeParams("flanders", { leaseType })),
      ).toThrow();
    }
  });

  it("states the number of electronic originals and the signature level", () => {
    for (const language of LANGUAGES) {
      const closing = closingArticle(
        built(
          completeParams("flanders", {
            language,
            tenants: [tenantParty(0), tenantParty(1, { firstName: "Sofie" })],
          }),
        ),
      );
      expect(closing).toContain("3");
      expect(closing).toContain("910/2014");
    }
  });
});
