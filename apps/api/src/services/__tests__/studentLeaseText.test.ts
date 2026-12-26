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
import { buildStudentLease, STUDENT_LEASE } from "../studentLeaseText";

const LANGUAGES: LetterLanguage[] = ["nl", "fr", "de", "en"];

/** The word each language uses for charges, so a title can be checked for it. */
const CHARGES_WORD: Record<LetterLanguage, RegExp> = {
  nl: /kosten|lasten/i,
  fr: /charges/i,
  de: /kosten/i,
  en: /charges/i,
};

/** The word the student lease title has to carry. */
const STUDENT_WORD: Record<LetterLanguage, RegExp> = {
  nl: /student/i,
  fr: /étudiant/i,
  de: /student/i,
  en: /student/i,
};

/**
 * The phrases a module could plausibly use to claim the explanatory annex is in
 * the signed file. None of them may appear in the annex article of a Walloon or
 * a Brussels student lease: Rentular does not hold the government annex.
 */
const ANNEX_ATTACHMENT_CLAIMS: Record<LetterLanguage, string[]> = {
  nl: [
    "gevoegd bij",
    "maakt deel uit",
    "maken deel uit",
    "als bijlage toegevoegd",
    "in bijlage bij deze",
  ],
  fr: [
    "annexée au présent",
    "annexé au présent",
    "jointe au présent",
    "fait partie intégrante",
    "ci-annexée",
  ],
  de: [
    "beigefügt",
    "bestandteil dieses",
    "bestandteil dieser",
    "als anlage zu diesem",
  ],
  en: [
    "attached to this",
    "annexed to this",
    "forms part of",
    "form part of",
    "is enclosed with this",
  ],
};

const BANNED_WORDS = /qualified|gekwalificeerd|qualifi[ée]e?|qualifiziert/i;
const EM_OR_EN_DASH = /[\u2014\u2013]/;

function party(overrides: Partial<LeaseParty> = {}): LeaseParty {
  return {
    role: "tenant",
    signerKey: "tenant-0",
    firstName: "Lotte",
    lastName: "Vermeulen",
    secondGivenName: "Elise",
    email: "lotte@example.com",
    addressLines: ["Naamsestraat 60", "3000 Leuven"],
    domicile: "Naamsestraat 60, 3000 Leuven",
    nationalRegister: "04.03.12-234.56",
    birthDate: "2004-03-12",
    birthPlace: "Hasselt",
    companyName: null,
    enterpriseNumber: null,
    ...overrides,
  };
}

function landlordParty(overrides: Partial<LeaseParty> = {}): LeaseParty {
  return party({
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
    ...overrides,
  });
}

const PREMISES: Record<LeaseRegion, LeasePremises> = {
  flanders: {
    addressLines: ["Naamsestraat 60", "3000 Leuven"],
    description:
      "Studentenkamer 2.3 met eigen badkamer, een gedeelde keuken en een plaats in de fietsenstalling",
    permittedActivity: null,
    epcCertificateDate: null,
    epcIndex: null,
    metersKind: null,
    meters: null,
  },
  wallonia: {
    addressLines: ["Rue de la Loi 28", "4000 Liege"],
    description:
      "Chambre d'etudiant 14 avec salle de bains privative, cuisine commune et local a velos",
    permittedActivity: null,
    epcCertificateDate: "2024-06-01",
    epcIndex: "182 kWh par metre carre et par an",
    metersKind: "individual",
    meters: null,
  },
  brussels: {
    addressLines: ["Avenue de la Couronne 12", "1050 Ixelles"],
    description:
      "Chambre d'etudiant 3B avec salle de bains privative et cuisine commune",
    permittedActivity: null,
    epcCertificateDate: null,
    epcIndex: null,
    metersKind: "individual",
    meters:
      "Gaz 18273645, EAN 541448820000000001; electricite 99887766, EAN 541448820000000002",
  },
};

const MONEY: Record<LeaseRegion, LeaseMoney> = {
  flanders: {
    monthlyRent: 420,
    monthlyCharges: 150,
    chargesType: null,
    chargesBreakdown: null,
    chargesAllocation: null,
    chargesCommon: null,
    chargesPrivate: null,
    quotities: null,
    deposit: 840,
    depositAccount: "BE68539007547034",
    paymentDay: 5,
    referenceRent: null,
  },
  wallonia: {
    monthlyRent: 395,
    monthlyCharges: 80,
    chargesType: "fixed",
    chargesBreakdown: null,
    chargesAllocation: null,
    chargesCommon: "Entretien des communs et eau froide, 50 EUR par mois",
    chargesPrivate: "Electricite de la chambre, 30 EUR par mois",
    quotities: null,
    deposit: 790,
    depositAccount: "BE68539007547034",
    paymentDay: 5,
    referenceRent: null,
  },
  brussels: {
    monthlyRent: 480,
    monthlyCharges: 95,
    chargesType: "fixed",
    chargesBreakdown:
      "Chauffage collectif, eau froide, entretien des communs et ascenseur",
    chargesAllocation: null,
    chargesCommon: null,
    chargesPrivate: null,
    quotities: "45/1000",
    deposit: 960,
    depositAccount: "BE68539007547034",
    paymentDay: 5,
    referenceRent: "470 EUR, intervalle de 420 a 520 EUR",
  },
};

/** A complete student params object for one region. */
function studentParams(
  region: LeaseRegion,
  overrides: Partial<LeaseDocumentParams> = {},
): LeaseDocumentParams {
  return {
    region,
    leaseType: "student",
    language: "nl",
    landlord: landlordParty(),
    tenants: [party()],
    premises: { ...PREMISES[region] },
    money: { ...MONEY[region] },
    signingDate: "2026-07-01",
    startDate: "2026-09-01",
    endDate: "2027-08-31",
    documentDate: "2026-07-01",
    selectedClauseIds: [],
    clauseInputs: {},
    ...overrides,
  };
}

function withMoney(
  region: LeaseRegion,
  money: Partial<LeaseMoney>,
  overrides: Partial<LeaseDocumentParams> = {},
): LeaseDocumentParams {
  const base = studentParams(region, overrides);
  return { ...base, money: { ...base.money, ...money } };
}

function withPremises(
  region: LeaseRegion,
  premises: Partial<LeasePremises>,
  overrides: Partial<LeaseDocumentParams> = {},
): LeaseDocumentParams {
  const base = studentParams(region, overrides);
  return { ...base, premises: { ...base.premises, ...premises } };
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

function flatten(document: LetterDocument): string {
  return document.blocks.map(blockText).join("\n");
}

function document(result: DocumentBuildResult): LetterDocument {
  if (!result.ok) {
    throw new Error(`expected a document, got ${result.code}`);
  }
  return result.document;
}

function text(params: LeaseDocumentParams): string {
  return flatten(document(buildStudentLease(params)));
}

function refusal(
  result: DocumentBuildResult,
): Exclude<DocumentBuildResult, { ok: true }> {
  if (result.ok) throw new Error("expected a refusal, got a document");
  return result;
}

function missingKeys(params: LeaseDocumentParams): string[] {
  const r = refusal(buildStudentLease(params));
  if (r.code !== "MISSING_PARTICULARS") {
    throw new Error(`expected MISSING_PARTICULARS, got ${r.code}`);
  }
  return r.missing;
}

function articleTitles(
  region: LeaseRegion,
  language: LetterLanguage,
): string[] {
  return STUDENT_LEASE[region][language]
    .articles(studentParams(region, { language }))
    .map((a) => a.title);
}

function articleBlocks(
  params: LeaseDocumentParams,
): Array<Extract<LetterBlock, { kind: "article" }>> {
  return document(buildStudentLease(params)).blocks.filter(
    (b): b is Extract<LetterBlock, { kind: "article" }> => b.kind === "article",
  );
}

/** The paragraphs of the one article whose title names the charges. */
function chargesArticle(params: LeaseDocumentParams): string {
  const language = params.language;
  const found = articleBlocks(params).filter((b) =>
    CHARGES_WORD[language].test(b.title),
  );
  if (found.length !== 1) {
    throw new Error(
      `expected one charges article, found ${found.length} in ${params.region} ${language}`,
    );
  }
  return found[0]!.paragraphs.join("\n");
}

/** "artikel 64", "article 64", "art. 64": the citation, not a bare number. */
function citesArticle(body: string, article: number): boolean {
  return new RegExp(`(artikel|article|art\\.)\\s*${article}\\b`, "i").test(body);
}

describe("buildStudentLease", () => {
  it("builds a student lease in every region and language, with a signature block", () => {
    for (const region of LEASE_REGIONS) {
      for (const language of LANGUAGES) {
        const result = buildStudentLease(studentParams(region, { language }));
        expect(result.ok, `${region} ${language}`).toBe(true);
        const doc = document(result);
        expect(doc.language).toBe(language);
        expect(doc.layout).toBe("contract");
        expect(
          STUDENT_WORD[language].test(doc.title),
          `${region} ${language} title: ${doc.title}`,
        ).toBe(true);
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

  it("prints both given names and the domicile in Flanders and Wallonia, and refuses without either", () => {
    for (const region of ["flanders", "wallonia"] as LeaseRegion[]) {
      for (const language of LANGUAGES) {
        const body = text(studentParams(region, { language }));
        expect(body, `${region} ${language}`).toContain("Elise");
        expect(body).toContain("Marie");
        expect(body).toContain("Naamsestraat 60, 3000 Leuven");
        expect(body).toContain("Kerkstraat 1, 3000 Leuven");
      }

      expect(
        missingKeys(studentParams(region, { tenants: [party({ domicile: null })] })),
      ).toContain("tenant-0.domicile");
      expect(
        missingKeys(
          studentParams(region, { tenants: [party({ secondGivenName: null })] }),
        ),
      ).toContain("tenant-0.secondGivenName");

      // A party who confirmed there is no second given name is printed with one.
      const single = text(
        studentParams(region, { tenants: [party({ secondGivenName: "" })] }),
      );
      expect(single).toContain("Lotte Vermeulen");
      expect(single).not.toContain("Lotte  Vermeulen");
      expect(single).not.toContain("Lotte , Vermeulen");
    }
  });

  it("states the meter arrangement in Wallonia and Brussels and refuses without it", () => {
    for (const region of ["wallonia", "brussels"] as LeaseRegion[]) {
      for (const language of LANGUAGES) {
        const individual = text(
          withPremises(region, { metersKind: "individual" }, { language }),
        );
        const collective = text(
          withPremises(region, { metersKind: "collective" }, { language }),
        );
        const mixed = text(
          withPremises(region, { metersKind: "mixed" }, { language }),
        );
        expect(new Set([individual, collective, mixed]).size, `${region} ${language}`).toBe(3);
      }
      expect(
        missingKeys(withPremises(region, { metersKind: null })),
      ).toContain("premises.metersKind");
    }

    // Brussels names the meter numbers and the EAN codes where individual
    // meters exist (CBL art. 218).
    for (const language of LANGUAGES) {
      const body = text(studentParams("brussels", { language }));
      expect(body, language).toContain("EAN 541448820000000001");
      expect(body).toContain("18273645");
    }
  });

  it("lists the Brussels charges with their calculation basis and refuses without the breakdown", () => {
    for (const language of LANGUAGES) {
      const body = text(studentParams("brussels", { language }));
      expect(body, language).toContain(
        "Chauffage collectif, eau froide, entretien des communs et ascenseur",
      );
      expect(body).toContain(formatEur(95));
    }
    expect(
      missingKeys(withMoney("brussels", { chargesBreakdown: null })),
    ).toContain("money.chargesBreakdown");
  });

  it("asks the billing method in Wallonia and Brussels and never on a Flemish student lease", () => {
    for (const region of ["wallonia", "brussels"] as LeaseRegion[]) {
      expect(
        missingKeys(withMoney(region, { monthlyCharges: 80, chargesType: null })),
        region,
      ).toContain("money.chargesType");

      for (const language of LANGUAGES) {
        const fixed = chargesArticle(
          withMoney(
            region,
            { monthlyCharges: 80, chargesType: "fixed" },
            { language },
          ),
        );
        const provision = chargesArticle(
          withMoney(
            region,
            {
              monthlyCharges: 80,
              chargesType: "provision",
              chargesAllocation: "Selon les quotites du bien loue",
            },
            { language },
          ),
        );
        expect(fixed, `${region} ${language}`).not.toEqual(provision);
        expect(provision).toContain("Selon les quotites du bien loue");
      }
    }

    // Flemish art. 60 folds the charges into the rent, so the question is never
    // asked and a null answer never blocks.
    const flemish = buildStudentLease(
      withMoney("flanders", { monthlyCharges: 150, chargesType: null }),
    );
    expect(flemish.ok).toBe(true);
  });

  it("prints the Walloon common and private charges as two separate items", () => {
    for (const language of LANGUAGES) {
      const body = text(studentParams("wallonia", { language }));
      expect(body, language).toContain(
        "Entretien des communs et eau froide, 50 EUR par mois",
      );
      expect(body).toContain("Electricite de la chambre, 30 EUR par mois");
    }
    expect(
      missingKeys(withMoney("wallonia", { chargesCommon: null })),
    ).toContain("money.chargesCommon");
    expect(
      missingKeys(withMoney("wallonia", { chargesPrivate: null })),
    ).toContain("money.chargesPrivate");

    // Confirmed as none is an answer and is printed as a statement.
    const none = text(
      withMoney("wallonia", {
        chargesCommon: "",
        chargesPrivate: "Electricite de la chambre, 80 EUR par mois",
      }),
    );
    expect(none).toContain("Electricite de la chambre, 80 EUR par mois");
  });

  it("prints the Brussels quotities, or that there is no co-ownership, and refuses when unanswered", () => {
    for (const language of LANGUAGES) {
      expect(text(studentParams("brussels", { language })), language).toContain(
        "45/1000",
      );
    }
    const notInCoOwnership = text(withMoney("brussels", { quotities: "" }));
    expect(notInCoOwnership).not.toContain("45/1000");
    expect(missingKeys(withMoney("brussels", { quotities: null }))).toContain(
      "money.quotities",
    );
  });

  it("never claims the explanatory annex is in the Walloon or Brussels document", () => {
    for (const region of ["wallonia", "brussels"] as LeaseRegion[]) {
      for (const language of LANGUAGES) {
        const content = STUDENT_LEASE[region][language];
        const annex = articleBlocks(studentParams(region, { language })).find(
          (block) => block.title === content.annexArticleTitle,
        );
        expect(annex, `${region} ${language} annex article`).toBeDefined();
        const body = (annex?.paragraphs ?? []).join("\n").toLowerCase();
        for (const claim of ANNEX_ATTACHMENT_CLAIMS[language]) {
          expect(body, `${region} ${language}: ${claim}`).not.toContain(claim);
        }
        expect(body.length).toBeGreaterThan(0);
      }
    }
  });

  it("folds the Flemish charges into an all-in rent and rules out tacit renewal", () => {
    for (const language of LANGUAGES) {
      const params = studentParams("flanders", {
        language,
        money: { ...MONEY.flanders, monthlyCharges: 150 },
      });
      const body = text(params);
      const titles = articleBlocks(params).map((b) => b.title);
      for (const title of titles) {
        expect(
          CHARGES_WORD[language].test(title),
          `${language} article title ${title}`,
        ).toBe(false);
      }
      // The charges amount never prints as a provision of its own.
      expect(body, language).not.toContain(formatEur(150));
      expect(body).toContain(formatEur(420));
      // Art. 60 is the all-in rule, art. 63 voids a tacit renewal clause.
      expect(citesArticle(body, 60), `${language} art. 60`).toBe(true);
      expect(citesArticle(body, 63), `${language} art. 63`).toBe(true);
    }
  });

  it("states the Flemish termination regime and the two month deposit cap", () => {
    for (const language of LANGUAGES) {
      const body = text(studentParams("flanders", { language }));
      expect(citesArticle(body, 64), `${language} art. 64`).toBe(true);
      expect(citesArticle(body, 62), `${language} art. 62`).toBe(true);
      expect(body).toContain(formatEur(840));
    }
    const over = refusal(
      buildStudentLease(withMoney("flanders", { deposit: 900 })),
    );
    expect(over.code).toBe("DEPOSIT_OVER_CAP");
    if (over.code === "DEPOSIT_OVER_CAP") expect(over.capMonths).toBe(2);
  });

  it("states the Walloon term, the tenant's exit and the two month deposit", () => {
    for (const language of LANGUAGES) {
      const body = text(studentParams("wallonia", { language }));
      // Art. 80 is the one year term, art. 81 the tenant's exit and indemnity.
      expect(citesArticle(body, 80), `${language} art. 80`).toBe(true);
      expect(citesArticle(body, 81), `${language} art. 81`).toBe(true);
      expect(body).toContain("182 kWh par metre carre et par an");
      expect(body).toContain("01/06/2024");
    }
    const over = refusal(
      buildStudentLease(withMoney("wallonia", { deposit: 988 })),
    );
    expect(over.code).toBe("DEPOSIT_OVER_CAP");
    if (over.code === "DEPOSIT_OVER_CAP") expect(over.capMonths).toBe(2);
    expect(
      missingKeys(withPremises("wallonia", { epcCertificateDate: null })),
    ).toContain("premises.epcCertificateDate");
  });

  it("caps the Brussels term at twelve months and states both notice regimes", () => {
    for (const language of LANGUAGES) {
      const body = text(studentParams("brussels", { language }));
      // CBL art. 256 carries the term and both notice regimes.
      expect(citesArticle(body, 256), `${language} art. 256`).toBe(true);
      expect(body).toContain("470 EUR, intervalle de 420 a 520 EUR");
    }
    expect(
      missingKeys(
        studentParams("brussels", {
          startDate: "2026-09-01",
          endDate: "2027-09-30",
        }),
      ),
    ).toContain("lease.studentTermOverTwelveMonths");
    // Exactly twelve months still builds.
    expect(
      buildStudentLease(
        studentParams("brussels", {
          startDate: "2026-09-01",
          endDate: "2027-08-31",
        }),
      ).ok,
    ).toBe(true);
    expect(
      missingKeys(withMoney("brussels", { referenceRent: null })),
    ).toContain("money.referenceRent");
  });

  it("gives the three regions different article title sequences in every language", () => {
    for (const language of LANGUAGES) {
      const sequences = LEASE_REGIONS.map((region) =>
        articleTitles(region, language),
      );
      const lengths = sequences.map((s) => s.length);
      expect(new Set(lengths).size, `${language} lengths ${lengths.join(",")}`).toBe(3);
      const joined = sequences.map((s) => s.join(" | "));
      expect(new Set(joined).size, language).toBe(3);
    }
  });

  it("refuses the two void Flemish student clauses", () => {
    for (const clauseId of ["student_tacit_renewal", "student_separate_charges"] as const) {
      const result = refusal(
        buildStudentLease(
          studentParams("flanders", { selectedClauseIds: [clauseId] }),
        ),
      );
      expect(result.code, clauseId).toBe("CLAUSE_VOID");
    }
  });

  it("refuses the year one landlord exit in all three regions", () => {
    for (const region of LEASE_REGIONS) {
      const result = refusal(
        buildStudentLease(
          studentParams(region, { selectedClauseIds: ["landlord_year_one_exit"] }),
        ),
      );
      expect(result.code, region).toBe("CLAUSE_VOID");
      if (result.code === "CLAUSE_VOID") {
        expect(result.clauseIds).toEqual(["landlord_year_one_exit"]);
      }
    }
  });

  it("prints the Flemish subletting clause with its exchange and internship exception", () => {
    const exception: Record<LetterLanguage, RegExp> = {
      nl: /uitwisselingsprogramma/i,
      fr: /programme d'échange/i,
      de: /austauschprogramm/i,
      en: /exchange programme/i,
    };
    for (const language of LANGUAGES) {
      const result = buildStudentLease(
        studentParams("flanders", {
          language,
          selectedClauseIds: ["subletting_banned"],
        }),
      );
      expect(result.ok, language).toBe(true);
      if (result.ok) {
        expect(result.printedClauseIds).toEqual(["subletting_banned"]);
      }
      expect(exception[language].test(flatten(document(result))), language).toBe(
        true,
      );
    }
  });

  it("contains no em dash, en dash or banned word, and throws for a non student lease", () => {
    for (const region of LEASE_REGIONS) {
      for (const language of LANGUAGES) {
        const body = text(studentParams(region, { language }));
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
      "commercial",
    ] as const) {
      expect(() =>
        buildStudentLease(studentParams("flanders", { leaseType })),
      ).toThrow();
    }
  });

  it("is deterministic: two calls with the same params are deeply equal", () => {
    for (const region of LEASE_REGIONS) {
      const params = studentParams(region);
      expect(buildStudentLease(params)).toEqual(buildStudentLease(params));
    }
  });
});
