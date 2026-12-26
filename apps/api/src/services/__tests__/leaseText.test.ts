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

/** Every paragraph of every article, as separate entries. */
function articleParagraphs(document: LetterDocument): string[] {
  const out: string[] = [];
  for (const block of document.blocks) {
    if (block.kind === "article") out.push(...block.paragraphs);
  }
  return out;
}

/** The paragraphs of a region's own articles, without the shared closing. */
function regionParagraphs(params: LeaseDocumentParams): string[] {
  const all = articleParagraphs(built(params));
  // The dispatcher appends one closing article of two paragraphs that every
  // region shares by design, so a cross-region comparison leaves it out.
  return all.slice(0, all.length - 2);
}

/** The fixture value of the Walloon common and private charges items. */
const COMMON_CHARGES =
  "onderhoud van de gemeenschappelijke delen en de lift, 60,00 euro per maand";
const PRIVATE_CHARGES = "water en verwarming, 40,00 euro per maand";

/**
 * Per language, the words a text would use if it claimed the explanatory annex
 * were inside this file. Rentular does not hold the government annex, so a
 * lease that said any of these would have the tenant sign an untruth.
 */
const ATTACHMENT_CLAIMS: Record<LetterLanguage, string[]> = {
  nl: [
    "is bij deze overeenkomst gevoegd",
    "wordt bij deze overeenkomst gevoegd",
    "maakt deel uit van deze overeenkomst",
    "is aan deze overeenkomst gehecht",
    "als bijlage bij deze overeenkomst",
  ],
  fr: [
    "est annexée au présent",
    "est jointe au présent",
    "fait partie du présent",
    "fait partie intégrante du présent",
    "ci-annexée",
  ],
  de: [
    "ist diesem Vertrag beigefügt",
    "wird diesem Vertrag beigefügt",
    "ist Bestandteil dieses Vertrags",
    "als Anlage beigefügt",
  ],
  en: [
    "is annexed to this agreement",
    "is attached to this agreement",
    "forms part of this agreement",
    "is part of this agreement",
  ],
};

/** The word each language uses for the government explanatory annex. */
const ANNEX_KEYWORD: Record<LetterLanguage, string> = {
  nl: "toelichtende bijlage",
  fr: "annexe explicative",
  de: "erläuternde Anlage",
  en: "explanatory annex",
};

/** Assert the annex paragraphs exist and claim no attachment. */
function expectNoAttachmentClaim(
  params: LeaseDocumentParams,
  language: LetterLanguage,
): void {
  const keyword = ANNEX_KEYWORD[language];
  const annexParagraphs = articleParagraphs(built(params)).filter((p) =>
    p.includes(keyword),
  );
  expect(
    annexParagraphs.length,
    `${language} says nothing about the explanatory annex`,
  ).toBeGreaterThan(0);
  for (const paragraph of annexParagraphs) {
    for (const claim of ATTACHMENT_CLAIMS[language]) {
      expect(paragraph.includes(claim), `${language}: ${claim}`).toBe(false);
    }
  }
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

describe("buildResidentialLease, Walloon leases", () => {
  it("builds all three residential types in all four languages", () => {
    for (const leaseType of RESIDENTIAL_TYPES) {
      for (const language of LANGUAGES) {
        const document = built(
          completeParams("wallonia", { leaseType, language }),
        );
        expect(document.layout).toBe("contract");
        expect(document.blocks.filter((b) => b.kind === "article").length,
        ).toBeGreaterThan(8);
      }
    }
  });

  it("states the lease type, which the Walloon decree requires in writing", () => {
    const markers: Record<string, string> = {
      residential_long: "negen jaar",
      residential_short: "korte duur",
      residential_lifetime: "levenslange",
    };
    for (const leaseType of RESIDENTIAL_TYPES) {
      const text = flatten(built(completeParams("wallonia", { leaseType })));
      expect(text).toContain(markers[leaseType]);
    }
  });

  it("prints both given names, the domicile and the date and place of birth", () => {
    for (const language of LANGUAGES) {
      const text = flatten(built(completeParams("wallonia", { language })));
      expect(text).toContain("Jan Maria Peeters");
      expect(text).toContain("Kerkstraat 1, 3000 Leuven");
      expect(text).toContain(formatLongDate("1985-01-01", language));
      expect(text).toContain("Leuven");
    }
  });

  it("states the rent excluding charges", () => {
    const text = flatten(built(completeParams("wallonia")));
    expect(text).toContain(formatEur(1150));
    expect(text).toContain("zonder de kosten");
  });

  it("prints the common and the private charges as two separate entries", () => {
    for (const language of LANGUAGES) {
      const paragraphs = articleParagraphs(
        built(completeParams("wallonia", { language })),
      );
      const common = paragraphs.filter((p) => p.includes(COMMON_CHARGES));
      const privateItems = paragraphs.filter((p) =>
        p.includes(PRIVATE_CHARGES),
      );
      expect(common).toHaveLength(1);
      expect(privateItems).toHaveLength(1);
      expect(common[0]).not.toBe(privateItems[0]);
    }
  });

  it("prints a charges item the landlord confirmed as none", () => {
    for (const language of LANGUAGES) {
      const text = flatten(
        built(
          completeParams("wallonia", {
            language,
            money: { chargesCommon: "" },
          }),
        ),
      );
      expect(text).toContain(PRIVATE_CHARGES);
      expect(text).not.toContain(COMMON_CHARGES);
      // The item is stated, not silently dropped: the paragraph count holds.
      const paragraphs = articleParagraphs(
        built(
          completeParams("wallonia", {
            language,
            money: { chargesCommon: "" },
          }),
        ),
      );
      const full = articleParagraphs(
        built(completeParams("wallonia", { language })),
      );
      expect(paragraphs).toHaveLength(full.length);
    }
  });

  it("states the allocation method only for provisional charges", () => {
    const provision = flatten(
      built(
        completeParams("wallonia", { money: { chargesType: "provision" } }),
      ),
    );
    expect(provision).toContain(
      "volgens de aandelen van het goed in de gemeenschappelijke delen",
    );
    const fixed = flatten(built(completeParams("wallonia")));
    expect(fixed).not.toEqual(provision);
  });

  it("states the meter arrangement with a different sentence per kind", () => {
    for (const language of LANGUAGES) {
      const texts = (["individual", "collective", "mixed"] as const).map(
        (metersKind) =>
          flatten(
            built(completeParams("wallonia", { language, premises: { metersKind } })),
          ),
      );
      expect(new Set(texts).size).toBe(3);
    }
  });

  it("states the PEB certificate date and the performance index", () => {
    for (const language of LANGUAGES) {
      const text = flatten(built(completeParams("wallonia", { language })));
      expect(text).toContain(formatLongDate("2023-05-14", language));
      expect(text).toContain("168 kWh/m2");
      expect(text.toUpperCase()).toContain("PEB");
    }
  });

  it("states the two month deposit", () => {
    const text = flatten(built(completeParams("wallonia")));
    expect(text).toContain(formatEur(2300));
    expect(text).toContain("twee maanden huur");
  });

  it("claims no attachment for the explanatory annex, in every language", () => {
    for (const language of LANGUAGES) {
      expectNoAttachmentClaim(completeParams("wallonia", { language }), language);
    }
  });

  it("names the statutory annex article and says the landlord hands it over", () => {
    const text = flatten(built(completeParams("wallonia")));
    expect(text).toContain("artikel 3, par. 2");
    expect(text).toContain("afzonderlijk");
  });

  it("refuses a Walloon lease with no meter arrangement", () => {
    expect(
      missingKeys(completeParams("wallonia", { premises: { metersKind: null } })),
    ).toContain("premises.metersKind");
  });

  it("refuses a Walloon lease with no domicile", () => {
    expect(
      missingKeys(withTenantField("wallonia", { domicile: null })),
    ).toContain("tenant-0.domicile");
  });

  it("refuses provisional charges with no allocation method", () => {
    expect(
      missingKeys(
        completeParams("wallonia", {
          money: { chargesType: "provision", chargesAllocation: null },
        }),
      ),
    ).toContain("money.chargesAllocation");
  });

  it("refuses charges with no billing method", () => {
    expect(
      missingKeys(completeParams("wallonia", { money: { chargesType: null } })),
    ).toContain("money.chargesType");
  });

  it("refuses charges with no common or no private item", () => {
    expect(
      missingKeys(
        completeParams("wallonia", { money: { chargesCommon: null } }),
      ),
    ).toContain("money.chargesCommon");
    expect(
      missingKeys(
        completeParams("wallonia", { money: { chargesPrivate: null } }),
      ),
    ).toContain("money.chargesPrivate");
    const both = missingKeys(
      completeParams("wallonia", {
        money: { chargesCommon: "", chargesPrivate: "" },
      }),
    );
    expect(both).toContain("money.chargesCommon");
    expect(both).toContain("money.chargesPrivate");
  });

  it("refuses a Walloon lease with no PEB certificate date", () => {
    expect(
      missingKeys(
        completeParams("wallonia", { premises: { epcCertificateDate: null } }),
      ),
    ).toContain("premises.epcCertificateDate");
  });

  it("states the narrow landlord exit on a short lease", () => {
    const text = flatten(
      built(
        completeParams("wallonia", { leaseType: "residential_short" }),
      ),
    );
    expect(text).toContain("eerste jaar");
    expect(text).toContain("drie maanden");
    expect(text).toContain("één maand");
    expect(text).toContain("artikel 55, par. 6");
  });

  it("refuses a deposit over the two month Walloon cap", () => {
    const result = refusal(
      completeParams("wallonia", { money: { deposit: 2875 } }),
    );
    expect(result.code).toBe("DEPOSIT_OVER_CAP");
    if (result.code === "DEPOSIT_OVER_CAP") expect(result.capMonths).toBe(2);
  });

  it("shares no article paragraph with the Flemish module", () => {
    for (const leaseType of RESIDENTIAL_TYPES) {
      for (const language of LANGUAGES) {
        const flemish = new Set(
          regionParagraphs(completeParams("flanders", { leaseType, language })),
        );
        for (const paragraph of regionParagraphs(
          completeParams("wallonia", { leaseType, language }),
        )) {
          expect(
            flemish.has(paragraph),
            `${language} ${leaseType}: ${paragraph}`,
          ).toBe(false);
        }
      }
    }
  });

  it("carries no dash character and no banned wording", () => {
    for (const leaseType of RESIDENTIAL_TYPES) {
      for (const language of LANGUAGES) {
        const text = flatten(
          built(completeParams("wallonia", { leaseType, language })),
        );
        expect(DASHES.test(text)).toBe(false);
        expect(BANNED_WORDING.test(text)).toBe(false);
      }
    }
  });
});
