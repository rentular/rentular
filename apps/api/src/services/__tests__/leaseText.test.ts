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
  LEASE_REGIONS,
  type DocumentBuildResult,
  type LeaseDocumentParams,
  type LeaseParty,
  type LeaseRegion,
  type LeaseType,
} from "../leaseDocumentTypes";
import {
  CHARGES_ALLOCATION,
  CHARGES_BREAKDOWN,
  COMMON_CHARGES,
  completeParams,
  landlordParty,
  METER_CODES,
  PRIVATE_CHARGES,
  tenantParty,
  type ParamsOverride,
} from "./fixtures/residentialLease";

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

/** The signature level Holosign does not reach, in all four languages. */
const ADVANCED_WORDING = /geavanceerd|avanc[ée]e|fortgeschritten|\badvanced\b/i;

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
function flatten(document: LetterDocument): string {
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

function built(params: LeaseDocumentParams): LetterDocument {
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

  it("states the number of electronic originals and claims no signature level", () => {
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
      expect(closing).not.toContain("910/2014");
      expect(
        ADVANCED_WORDING.test(closing),
        `${language} closing claims a signature level Holosign does not reach`,
      ).toBe(false);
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
    expect(text).toContain("Artikel 3, par. 2");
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

describe("buildResidentialLease, Brussels leases", () => {
  it("builds all three residential types in all four languages", () => {
    for (const leaseType of RESIDENTIAL_TYPES) {
      for (const language of LANGUAGES) {
        const document = built(
          completeParams("brussels", { leaseType, language }),
        );
        expect(document.layout).toBe("contract");
        expect(
          document.blocks.filter((b) => b.kind === "article").length,
        ).toBeGreaterThan(8);
      }
    }
  });

  it("states the rent excluding private and common charges", () => {
    const text = flatten(built(completeParams("brussels")));
    expect(text).toContain(formatEur(1150));
    expect(text).toContain("zonder de privatieve en de gemeenschappelijke kosten");
  });

  it("states the reference rent and where it is published", () => {
    const text = flatten(built(completeParams("brussels")));
    expect(text).toContain("1.040,00 euro tot 1.260,00 euro");
    expect(text).toContain("loyers.brussels");
  });

  it("states the charges list, its basis and, for provisions, the method", () => {
    const fixed = flatten(built(completeParams("brussels")));
    expect(fixed).toContain(CHARGES_BREAKDOWN);
    expect(fixed).toContain("Berekeningsbasis");
    expect(fixed).not.toContain(CHARGES_ALLOCATION);

    const provision = flatten(
      built(
        completeParams("brussels", { money: { chargesType: "provision" } }),
      ),
    );
    expect(provision).toContain(CHARGES_ALLOCATION);
  });

  it("states the quotities, or that there is no co-ownership", () => {
    expect(flatten(built(completeParams("brussels")))).toContain("85/1000");
    const none = flatten(
      built(completeParams("brussels", { money: { quotities: "" } })),
    );
    expect(none).toContain("geen deel uit van een mede-eigendom");
  });

  it("refuses an unanswered quotities answer, with charges and without", () => {
    for (const monthlyCharges of [120, 0]) {
      const money =
        monthlyCharges === 0
          ? { monthlyCharges: 0, chargesType: null, quotities: null }
          : { monthlyCharges, quotities: null };
      expect(missingKeys(completeParams("brussels", { money }))).toContain(
        "money.quotities",
      );
    }
  });

  it("lists the meter numbers and EAN codes where individual meters exist", () => {
    const text = flatten(built(completeParams("brussels")));
    expect(text).toContain(METER_CODES);
  });

  it("says there are no individual meters on a collective building", () => {
    const text = flatten(
      built(
        completeParams("brussels", {
          premises: { metersKind: "collective", meters: null },
        }),
      ),
    );
    expect(text).toContain("niet over individuele meters");
  });

  it("names both registries", () => {
    for (const language of LANGUAGES) {
      const text = flatten(built(completeParams("brussels", { language })));
      expect(text).toContain("MyRent");
      expect(text).toContain("IRISrent");
    }
  });

  it("states the two month deposit for the regime from 1 November 2024", () => {
    const text = flatten(
      built(completeParams("brussels", { signingDate: "2024-11-01" })),
    );
    expect(text).toContain("twee maanden huur");
    const old = flatten(
      built(completeParams("brussels", { signingDate: "2024-10-31" })),
    );
    expect(old).not.toEqual(text);
  });

  it("claims no attachment for the explanatory annex, in every language", () => {
    for (const language of LANGUAGES) {
      expectNoAttachmentClaim(
        completeParams("brussels", { language }),
        language,
      );
    }
  });

  it("names the statutory annex article", () => {
    expect(flatten(built(completeParams("brussels")))).toContain("218, par. 5");
  });

  it("refuses charges with no list and no billing method", () => {
    expect(
      missingKeys(
        completeParams("brussels", {
          money: { monthlyCharges: 120, chargesBreakdown: null },
        }),
      ),
    ).toContain("money.chargesBreakdown");
    expect(
      missingKeys(
        completeParams("brussels", {
          money: { monthlyCharges: 120, chargesType: null },
        }),
      ),
    ).toContain("money.chargesType");
  });

  it("refuses individual meters with no meter numbers", () => {
    expect(
      missingKeys(
        completeParams("brussels", {
          premises: { metersKind: "individual", meters: null },
        }),
      ),
    ).toContain("premises.meters");
  });

  it("refuses a Brussels lease with no reference rent", () => {
    expect(
      missingKeys(
        completeParams("brussels", { money: { referenceRent: null } }),
      ),
    ).toContain("money.referenceRent");
  });

  it("prints a domicile when supplied and builds without one", () => {
    expect(flatten(built(completeParams("brussels")))).toContain(
      "Kerkstraat 1, 3000 Leuven",
    );
    const without = built(withTenantField("brussels", { domicile: null }));
    expect(flatten(without)).not.toContain("Kerkstraat 1, 3000 Leuven");
  });

  it("refuses a blanket pet ban and prints the conditional one", () => {
    const signingDate = "2026-01-10";
    const banned = refusal(
      completeParams("brussels", {
        signingDate,
        selectedClauseIds: ["pets_banned"],
      }),
    );
    expect(banned.code).toBe("CLAUSE_VOID");

    const conditional = buildResidentialLease(
      completeParams("brussels", {
        signingDate,
        selectedClauseIds: ["pets_conditional"],
      }),
    );
    if (!conditional.ok) throw new Error(JSON.stringify(conditional));
    expect(conditional.printedClauseIds).toEqual(["pets_conditional"]);
  });

  it("shares no article paragraph with the Flemish or the Walloon module", () => {
    for (const leaseType of RESIDENTIAL_TYPES) {
      for (const language of LANGUAGES) {
        const others = new Set([
          ...regionParagraphs(completeParams("flanders", { leaseType, language })),
          ...regionParagraphs(completeParams("wallonia", { leaseType, language })),
        ]);
        for (const paragraph of regionParagraphs(
          completeParams("brussels", { leaseType, language }),
        )) {
          expect(
            others.has(paragraph),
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
          built(completeParams("brussels", { leaseType, language })),
        );
        expect(DASHES.test(text)).toBe(false);
        expect(BANNED_WORDING.test(text)).toBe(false);
      }
    }
  });
});

/** Merge overrides that may each touch `premises` or `money`. */
function mergeOverrides(...parts: ParamsOverride[]): ParamsOverride {
  const out: ParamsOverride = {};
  for (const part of parts) {
    const { premises, money, ...plain } = part;
    Object.assign(out, plain);
    if (premises) out.premises = { ...out.premises, ...premises };
    if (money) out.money = { ...out.money, ...money };
  }
  return out;
}

/**
 * One cell of the research table "Mandatory written particulars, side by
 * side", walked from both sides: with the value supplied the built text
 * carries it, and with the value removed the builder refuses by name.
 *
 * A cell with no `clear` is one the lease record always holds, such as the
 * start date or the rent, where only the first half can be asserted. The
 * charges row is walked item by item rather than as one cell, and the Flemish
 * identity cell has one entry per statutory route.
 */
interface SweepCell {
  region: LeaseRegion;
  what: string;
  contains: string;
  base?: ParamsOverride;
  clear?: ParamsOverride;
  missingKey?: string;
}

const PARTICULARS_SWEEP: SweepCell[] = [
  // Flanders, decree art. 8.
  { region: "flanders", what: "party name", contains: "Jan Maria Peeters" },
  {
    region: "flanders",
    what: "first two given names",
    contains: "Jan Maria",
    clear: { tenants: [tenantParty(0, { secondGivenName: null })] },
    missingKey: "tenant-0.secondGivenName",
  },
  {
    region: "flanders",
    what: "domicile",
    contains: "Kerkstraat 1, 3000 Leuven",
    clear: { tenants: [tenantParty(0, { domicile: null })] },
    missingKey: "tenant-0.domicile",
  },
  {
    region: "flanders",
    what: "identity by national register number",
    contains: "85.01.01-123.45",
    clear: {
      tenants: [
        tenantParty(0, {
          nationalRegister: null,
          birthDate: null,
          birthPlace: null,
        }),
      ],
    },
    missingKey: "tenant-0.nationalRegister",
  },
  {
    region: "flanders",
    what: "identity by date and place of birth",
    contains: formatLongDate("1985-01-01", "nl"),
    base: { tenants: [tenantParty(0, { nationalRegister: null })] },
    clear: {
      tenants: [
        tenantParty(0, {
          nationalRegister: null,
          birthDate: null,
          birthPlace: null,
        }),
      ],
    },
    missingKey: "tenant-0.nationalRegister",
  },
  {
    region: "flanders",
    what: "start date",
    contains: formatLongDate("2027-01-01", "nl"),
  },
  {
    region: "flanders",
    what: "duration",
    contains: formatLongDate("2035-12-31", "nl"),
  },
  {
    region: "flanders",
    what: "designation of the premises",
    contains: "twee slaapkamers",
    clear: { premises: { description: null } },
    missingKey: "premises.description",
  },
  { region: "flanders", what: "rent amount", contains: formatEur(1150) },
  {
    region: "flanders",
    what: "charges billing method",
    contains: "vast forfait",
    clear: { money: { chargesType: null } },
    missingKey: "money.chargesType",
  },

  // Wallonia, decree art. 3 par. 1.
  {
    region: "wallonia",
    what: "first two given names",
    contains: "Jan Maria",
    clear: { tenants: [tenantParty(0, { secondGivenName: null })] },
    missingKey: "tenant-0.secondGivenName",
  },
  {
    region: "wallonia",
    what: "domicile",
    contains: "Kerkstraat 1, 3000 Leuven",
    clear: { tenants: [tenantParty(0, { domicile: null })] },
    missingKey: "tenant-0.domicile",
  },
  {
    region: "wallonia",
    what: "date and place of birth",
    contains: formatLongDate("1985-01-01", "nl"),
    clear: { tenants: [tenantParty(0, { birthDate: null })] },
    missingKey: "tenant-0.birthDate",
  },
  { region: "wallonia", what: "lease type", contains: "negen jaar" },
  {
    region: "wallonia",
    what: "designation of the premises",
    contains: "twee slaapkamers",
    clear: { premises: { description: null } },
    missingKey: "premises.description",
  },
  {
    region: "wallonia",
    what: "rent excluding charges",
    contains: "zonder de kosten",
  },
  {
    region: "wallonia",
    what: "common charges item",
    contains: COMMON_CHARGES,
    clear: { money: { chargesCommon: null } },
    missingKey: "money.chargesCommon",
  },
  {
    region: "wallonia",
    what: "private charges item",
    contains: PRIVATE_CHARGES,
    clear: { money: { chargesPrivate: null } },
    missingKey: "money.chargesPrivate",
  },
  {
    region: "wallonia",
    what: "charges billing method",
    contains: "Wijze van aanrekening",
    clear: { money: { chargesType: null } },
    missingKey: "money.chargesType",
  },
  {
    region: "wallonia",
    what: "charges calculation and allocation method",
    contains: "Wijze van berekening en verdeling",
    base: { money: { chargesType: "provision" } },
    clear: { money: { chargesType: "provision", chargesAllocation: null } },
    missingKey: "money.chargesAllocation",
  },
  {
    region: "wallonia",
    what: "meter arrangement",
    contains: "individuele meters",
    clear: { premises: { metersKind: null } },
    missingKey: "premises.metersKind",
  },
  {
    region: "wallonia",
    what: "date of the last PEB certificate",
    contains: formatLongDate("2023-05-14", "nl"),
    clear: { premises: { epcCertificateDate: null } },
    missingKey: "premises.epcCertificateDate",
  },
  {
    region: "wallonia",
    what: "energy performance index",
    contains: "168 kWh/m2",
    clear: { premises: { epcIndex: null } },
    missingKey: "premises.epcIndex",
  },
  {
    region: "wallonia",
    what: "reference to the explanatory annex",
    contains: "toelichtende bijlage",
  },

  // Brussels, Housing Code art. 218.
  { region: "brussels", what: "complete identity", contains: "Jan Maria Peeters" },
  {
    region: "brussels",
    what: "domicile, offered and not demanded",
    contains: "Kerkstraat 1, 3000 Leuven",
  },
  {
    region: "brussels",
    what: "start date",
    contains: formatLongDate("2027-01-01", "nl"),
  },
  {
    region: "brussels",
    what: "designation of the premises",
    contains: "twee slaapkamers",
    clear: { premises: { description: null } },
    missingKey: "premises.description",
  },
  {
    region: "brussels",
    what: "rent excluding private and common charges",
    contains: "zonder de privatieve en de gemeenschappelijke kosten",
  },
  {
    region: "brussels",
    what: "reference rent",
    contains: "1.040,00 euro tot 1.260,00 euro",
    clear: { money: { referenceRent: null } },
    missingKey: "money.referenceRent",
  },
  {
    region: "brussels",
    what: "charges list",
    contains: CHARGES_BREAKDOWN,
    clear: { money: { chargesBreakdown: null } },
    missingKey: "money.chargesBreakdown",
  },
  {
    region: "brussels",
    what: "charges calculation basis",
    contains: "Berekeningsbasis",
    clear: { money: { chargesType: null } },
    missingKey: "money.chargesType",
  },
  {
    region: "brussels",
    what: "charges calculation method",
    contains: CHARGES_ALLOCATION,
    base: { money: { chargesType: "provision" } },
    clear: { money: { chargesType: "provision", chargesAllocation: null } },
    missingKey: "money.chargesAllocation",
  },
  {
    region: "brussels",
    what: "quotities in the co-ownership",
    contains: "85/1000",
    clear: { money: { quotities: null } },
    missingKey: "money.quotities",
  },
  {
    region: "brussels",
    what: "existence of individual meters",
    contains: "individuele meters",
    clear: { premises: { metersKind: null } },
    missingKey: "premises.metersKind",
  },
  {
    region: "brussels",
    what: "meter numbers and EAN codes",
    contains: METER_CODES,
    clear: { premises: { meters: null } },
    missingKey: "premises.meters",
  },
  {
    region: "brussels",
    what: "number of originals",
    contains: "elektronische originelen",
  },
  {
    region: "brussels",
    what: "reference to the explanatory annex",
    contains: "toelichtende bijlage",
  },
];

describe("mandatory written particulars, side by side", () => {
  it("prints every particular its region requires in writing", () => {
    for (const cell of PARTICULARS_SWEEP) {
      const params = completeParams(cell.region, cell.base ?? {});
      expect(
        flatten(built(params)),
        `${cell.region}: ${cell.what}`,
      ).toContain(cell.contains);
    }
  });

  it("refuses by name every particular that can be removed", () => {
    const checked: string[] = [];
    for (const cell of PARTICULARS_SWEEP) {
      if (!cell.clear || !cell.missingKey) continue;
      const params = completeParams(
        cell.region,
        mergeOverrides(cell.base ?? {}, cell.clear),
      );
      expect(missingKeys(params), `${cell.region}: ${cell.what}`).toContain(
        cell.missingKey,
      );
      checked.push(`${cell.region}:${cell.what}`);
    }
    // The table is walked, not sampled: every region contributes refusals.
    expect(checked.filter((k) => k.startsWith("flanders:")).length,
    ).toBeGreaterThan(3);
    expect(checked.filter((k) => k.startsWith("wallonia:")).length,
    ).toBeGreaterThan(7);
    expect(checked.filter((k) => k.startsWith("brussels:")).length,
    ).toBeGreaterThan(6);
  });
});

describe("the clause set printed is exactly the set permitted and switched on", () => {
  it("prints no clause with every clause off, in all nine configurations", () => {
    for (const region of LEASE_REGIONS) {
      for (const leaseType of RESIDENTIAL_TYPES) {
        const result = buildResidentialLease(
          completeParams(region, { leaseType }),
        );
        if (!result.ok) throw new Error(JSON.stringify(result));
        expect(result.printedClauseIds).toEqual([]);
        expect(
          result.document.blocks.filter(
            (b) => b.kind === "heading" && b.level === 2,
          ),
        ).toHaveLength(0);
      }
    }
  });

  it("prints exactly the non-void set with every permitted clause on", () => {
    for (const region of LEASE_REGIONS) {
      for (const leaseType of RESIDENTIAL_TYPES) {
        const params = completeParams(region, {
          leaseType,
          clauseInputs: { inventoryExpertName: "Expertisebureau Vermeulen" },
        });
        const permitted = permittedClauseIds(params);
        expect(permitted.length).toBeGreaterThan(0);
        const result = buildResidentialLease({
          ...params,
          selectedClauseIds: permitted,
        });
        if (!result.ok) throw new Error(JSON.stringify(result));
        expect(result.printedClauseIds, `${region} ${leaseType}`).toEqual(
          permitted,
        );
        const clauseArticles = result.document.blocks.filter(
          (b) => b.kind === "article",
        ).length;
        // Every permitted clause is one article, plus the region's own
        // articles and the one closing article.
        expect(clauseArticles).toBeGreaterThan(permitted.length);
      }
    }
  });
});
