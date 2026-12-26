import { describe, it, expect } from "vitest";
import {
  LEASE_REGIONS,
  LEASE_TYPES,
  type LeaseRegion,
  type LeaseType,
} from "../leaseDocumentTypes";
import {
  CLAUSE_IDS,
  REVIEWED_SHARED_TEXT,
  clauseVerdict,
  listClauses,
  selectPrintableClauses,
  type ClauseId,
} from "../leaseClauses";
import {
  CLAUSE_TEXT,
  clauseText,
  type RegionClauseText,
} from "../leaseClauseText";
import { FLANDERS_CLAUSE_TEXT } from "../leaseClauseTextFlanders";
import { WALLONIA_CLAUSE_TEXT } from "../leaseClauseTextWallonia";
import { BRUSSELS_CLAUSE_TEXT } from "../leaseClauseTextBrussels";
import type { LetterLanguage } from "../../lib/belgianFormat";

const LANGUAGES: LetterLanguage[] = ["nl", "fr", "de", "en"];

/** Every residential and student type: the 12 configurations that carry clauses. */
const HOUSING_TYPES: LeaseType[] = [
  "residential_short",
  "residential_long",
  "residential_lifetime",
  "student",
];

const RESIDENTIAL_TYPES: LeaseType[] = [
  "residential_short",
  "residential_long",
  "residential_lifetime",
];

/** A lease signed under the Brussels regime that started on 1 November 2024. */
const NEW_REGIME = "2026-01-15";
const OLD_REGIME = "2024-10-31";

function ctx(
  region: LeaseRegion,
  leaseType: LeaseType,
  signingDate = NEW_REGIME,
) {
  return { region, leaseType, signingDate };
}

/** Banned in every language: it overstates what an appointed expert is. */
const BANNED_WORDS = /qualified|gekwalificeerd|qualifi[ée]e?|qualifiziert/i;
const DASHES = /[\u2014\u2013]/;

/** Phrases that would claim the expert's finding is beyond review. */
const OVERCLAIMS = [
  "beyond review",
  "final and binding without appeal",
  "niet aanvechtbaar",
  "sans recours",
  "unanfechtbar",
];

/** Language-specific proof that the expert clause carries what SIG-13 requires. */
const EQUAL_SHARES: Record<LetterLanguage, string> = {
  nl: "gelijke delen",
  fr: "parts egales",
  de: "zu gleichen Teilen",
  en: "equal shares",
};

const UNAVAILABLE_FALLBACK: Record<LetterLanguage, string> = {
  nl: "niet meer beschikbaar",
  fr: "indisponible",
  de: "nicht mehr verfugbar",
  en: "no longer available",
};

/** Accents stripped, so a token matches whichever way the text accents it. */
function plain(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function entryText(
  text: RegionClauseText,
  clauseId: ClauseId,
  language: LetterLanguage,
): string {
  const entry = text[clauseId][language];
  return `${entry.title}\n${entry.paragraphs.join("\n")}`;
}

/** The shape assertions every region module has to pass. */
function assertRegionTextComplete(name: string, text: RegionClauseText): void {
  for (const clauseId of CLAUSE_IDS) {
    for (const language of LANGUAGES) {
      const entry = text[clauseId][language];
      expect(entry, `${name} ${clauseId} ${language}`).toBeDefined();
      expect(
        entry.title.trim(),
        `${name} ${clauseId} ${language} title`,
      ).not.toBe("");
      expect(
        entry.paragraphs.length,
        `${name} ${clauseId} ${language} paragraphs`,
      ).toBeGreaterThan(0);
      for (const paragraph of entry.paragraphs) {
        expect(
          paragraph.trim(),
          `${name} ${clauseId} ${language} paragraph`,
        ).not.toBe("");
      }
      const blob = entryText(text, clauseId, language);
      expect(DASHES.test(blob), `${name} ${clauseId} ${language} dash`).toBe(
        false,
      );
      expect(
        BANNED_WORDS.test(blob),
        `${name} ${clauseId} ${language} banned word`,
      ).toBe(false);
    }
  }
}

/** The inventory clause carries all five elements SIG-13 names. */
function assertInventoryClause(name: string, text: RegionClauseText): void {
  for (const language of LANGUAGES) {
    const blob = entryText(text, "inventory_fixed_expert", language);
    const placeholders = blob.match(/\{expert\}/g) ?? [];
    expect(
      placeholders.length,
      `${name} ${language} expert placeholders`,
    ).toBeGreaterThanOrEqual(2);
    expect(
      plain(blob).toLowerCase(),
      `${name} ${language} equal shares`,
    ).toContain(plain(EQUAL_SHARES[language]).toLowerCase());
    expect(plain(blob).toLowerCase(), `${name} ${language} fallback`).toContain(
      plain(UNAVAILABLE_FALLBACK[language]).toLowerCase(),
    );
    for (const overclaim of OVERCLAIMS) {
      expect(blob.toLowerCase(), `${name} ${language} overclaim`).not.toContain(
        overclaim,
      );
    }
  }
}

describe("clauseVerdict, a blanket pet ban", () => {
  it("is void on a Brussels lease signed from 1 November 2024", () => {
    for (const leaseType of HOUSING_TYPES) {
      expect(
        clauseVerdict("pets_banned", ctx("brussels", leaseType, "2024-11-01")),
      ).toBe("void");
      expect(
        clauseVerdict("pets_banned", ctx("brussels", leaseType, NEW_REGIME)),
      ).toBe("void");
    }
  });

  it("is merely unenforceable in Brussels before that date and in the other two regions", () => {
    for (const leaseType of HOUSING_TYPES) {
      expect(
        clauseVerdict("pets_banned", ctx("brussels", leaseType, OLD_REGIME)),
      ).toBe("permitted_unenforceable");
      expect(clauseVerdict("pets_banned", ctx("flanders", leaseType))).toBe(
        "permitted_unenforceable",
      );
      expect(clauseVerdict("pets_banned", ctx("wallonia", leaseType))).toBe(
        "permitted_unenforceable",
      );
    }
  });

  it("is not offered on a commercial lease", () => {
    for (const region of LEASE_REGIONS) {
      expect(clauseVerdict("pets_banned", ctx(region, "commercial"))).toBe(
        "not_offered",
      );
    }
  });
});

describe("clauseVerdict, the conditional pet clause", () => {
  it("is enforceable in all three regions on every residential and student type", () => {
    for (const region of LEASE_REGIONS) {
      for (const leaseType of HOUSING_TYPES) {
        expect(clauseVerdict("pets_conditional", ctx(region, leaseType))).toBe(
          "enforceable",
        );
      }
    }
  });
});

describe("clauseVerdict, the tenant's year-one indemnity waiver", () => {
  it("is enforceable on the three residential types in every region", () => {
    for (const region of LEASE_REGIONS) {
      for (const leaseType of RESIDENTIAL_TYPES) {
        expect(
          clauseVerdict("tenant_year_one_no_indemnity", ctx(region, leaseType)),
        ).toBe("enforceable");
      }
    }
  });

  it("is enforceable on a Walloon student lease and not offered on the other two", () => {
    expect(
      clauseVerdict("tenant_year_one_no_indemnity", ctx("wallonia", "student")),
    ).toBe("enforceable");
    expect(
      clauseVerdict("tenant_year_one_no_indemnity", ctx("flanders", "student")),
    ).toBe("not_offered");
    expect(
      clauseVerdict("tenant_year_one_no_indemnity", ctx("brussels", "student")),
    ).toBe("not_offered");
    for (const region of LEASE_REGIONS) {
      expect(
        clauseVerdict(
          "tenant_year_one_no_indemnity",
          ctx(region, "commercial"),
        ),
      ).toBe("not_offered");
    }
  });
});

describe("clauseVerdict, the landlord's year-one exit", () => {
  it("is void in all twelve residential and student configurations", () => {
    for (const region of LEASE_REGIONS) {
      for (const leaseType of HOUSING_TYPES) {
        expect(
          clauseVerdict("landlord_year_one_exit", ctx(region, leaseType)),
          `${region} ${leaseType}`,
        ).toBe("void");
      }
    }
  });
});

describe("clauseVerdict, the clauses that simply hold", () => {
  const enforceableEverywhere: ClauseId[] = [
    "inventory_fixed_expert",
    "subletting_banned",
    "tenant_insurance",
    "garden_maintenance",
    "inventory_deadline",
    "tenant_works",
    "house_rules",
  ];

  it("are enforceable on every residential and student type in every region", () => {
    for (const clauseId of enforceableEverywhere) {
      for (const region of LEASE_REGIONS) {
        for (const leaseType of HOUSING_TYPES) {
          expect(
            clauseVerdict(clauseId, ctx(region, leaseType)),
            `${clauseId} ${region}`,
          ).toBe("enforceable");
        }
      }
    }
  });
});

describe("clauseVerdict, the smoking ban", () => {
  it("is permitted but unenforceable on every residential and student type", () => {
    for (const region of LEASE_REGIONS) {
      for (const leaseType of HOUSING_TYPES) {
        expect(clauseVerdict("smoking_banned", ctx(region, leaseType))).toBe(
          "permitted_unenforceable",
        );
      }
    }
  });
});

describe("clauseVerdict, the two Flemish student clauses", () => {
  it("are void on a Flemish student lease and not offered anywhere else", () => {
    for (const clauseId of [
      "student_tacit_renewal",
      "student_separate_charges",
    ] as ClauseId[]) {
      expect(clauseVerdict(clauseId, ctx("flanders", "student"))).toBe("void");
      for (const region of LEASE_REGIONS) {
        for (const leaseType of LEASE_TYPES) {
          if (region === "flanders" && leaseType === "student") continue;
          expect(
            clauseVerdict(clauseId, ctx(region, leaseType)),
            `${clauseId} ${region} ${leaseType}`,
          ).toBe("not_offered");
        }
      }
    }
  });
});

describe("listClauses", () => {
  it("is empty for a commercial lease in every region", () => {
    for (const region of LEASE_REGIONS) {
      expect(listClauses(ctx(region, "commercial"))).toEqual([]);
      for (const clauseId of CLAUSE_IDS) {
        expect(clauseVerdict(clauseId, ctx(region, "commercial"))).toBe(
          "not_offered",
        );
      }
    }
  });

  it("omits not_offered rows and groups enforceable, then unenforceable, then void", () => {
    for (const region of LEASE_REGIONS) {
      for (const leaseType of HOUSING_TYPES) {
        const rows = listClauses(ctx(region, leaseType));
        const order = ["enforceable", "permitted_unenforceable", "void"];
        const positions = rows.map((row) => order.indexOf(row.verdict));
        expect(positions).toEqual([...positions].sort((a, b) => a - b));
        for (const row of rows) {
          expect(row.verdict).not.toBe("not_offered");
          expect(clauseVerdict(row.clauseId, ctx(region, leaseType))).toBe(
            row.verdict,
          );
        }
        // Catalogue order inside each group.
        for (const verdict of order) {
          const group = rows
            .filter((row) => row.verdict === verdict)
            .map((row) => row.clauseId);
          const catalogue = CLAUSE_IDS.filter((id) => group.includes(id));
          expect(group).toEqual(catalogue);
        }
      }
    }
  });
});

describe("selectPrintableClauses", () => {
  it("refuses a void clause, a clause that is not offered, and an unknown id", () => {
    const result = selectPrintableClauses(
      [
        "landlord_year_one_exit",
        "student_tacit_renewal",
        "house_rules",
        "not_a_clause" as ClauseId,
      ],
      ctx("flanders", "student"),
    );
    expect(result.printable).toEqual(["house_rules"]);
    expect(result.refused).toEqual([
      "landlord_year_one_exit",
      "student_tacit_renewal",
      "not_a_clause",
    ]);
  });

  it("never returns a void id as printable, with every clause selected", () => {
    for (const region of LEASE_REGIONS) {
      for (const leaseType of LEASE_TYPES) {
        const result = selectPrintableClauses(
          [...CLAUSE_IDS],
          ctx(region, leaseType),
        );
        for (const clauseId of result.printable) {
          expect(
            clauseVerdict(clauseId, ctx(region, leaseType)),
            `${region} ${leaseType}`,
          ).not.toBe("void");
        }
        expect(result.printable).not.toContain("landlord_year_one_exit");
      }
    }
  });
});

describe("FLANDERS_CLAUSE_TEXT", () => {
  it("has a complete, clean entry for every clause in all four languages", () => {
    assertRegionTextComplete("flanders", FLANDERS_CLAUSE_TEXT);
  });

  it("carries the five elements of the inventory clause in every language", () => {
    assertInventoryClause("flanders", FLANDERS_CLAUSE_TEXT);
  });

  it("keeps the exchange programme and internship exception of art. 59", () => {
    const tokens: Record<LetterLanguage, string[]> = {
      nl: ["uitwisselingsprogramma", "stage"],
      fr: ["programme d'echange", "stage"],
      de: ["Austauschprogramm", "Praktikum"],
      en: ["exchange programme", "internship"],
    };
    for (const language of LANGUAGES) {
      const blob = plain(
        entryText(FLANDERS_CLAUSE_TEXT, "subletting_banned", language),
      ).toLowerCase();
      for (const token of tokens[language]) {
        expect(blob, `flanders subletting ${language} ${token}`).toContain(
          plain(token).toLowerCase(),
        );
      }
    }
  });
});

describe("WALLONIA_CLAUSE_TEXT", () => {
  it("has a complete, clean entry for every clause in all four languages", () => {
    assertRegionTextComplete("wallonia", WALLONIA_CLAUSE_TEXT);
  });

  it("carries the five elements of the inventory clause in every language", () => {
    assertInventoryClause("wallonia", WALLONIA_CLAUSE_TEXT);
  });

  it("states a joint appointment with the costs borne in equal shares", () => {
    const tokens: Record<LetterLanguage, string> = {
      nl: "gezamenlijk",
      fr: "conjointement",
      de: "gemeinsam",
      en: "jointly",
    };
    for (const language of LANGUAGES) {
      const blob = plain(
        entryText(WALLONIA_CLAUSE_TEXT, "inventory_fixed_expert", language),
      ).toLowerCase();
      expect(blob, `wallonia joint appointment ${language}`).toContain(
        plain(tokens[language]).toLowerCase(),
      );
    }
  });
});

describe("BRUSSELS_CLAUSE_TEXT", () => {
  it("has a complete, clean entry for every clause in all four languages", () => {
    assertRegionTextComplete("brussels", BRUSSELS_CLAUSE_TEXT);
  });

  it("carries the five elements of the inventory clause in every language", () => {
    assertInventoryClause("brussels", BRUSSELS_CLAUSE_TEXT);
  });

  it("mentions the meter readings, the meter numbers and the EAN codes", () => {
    const tokens: Record<LetterLanguage, string[]> = {
      nl: ["meterstanden", "meternummers", "ean"],
      fr: ["releves des compteurs", "numeros de compteur", "ean"],
      de: ["zahlerstande", "zahlernummern", "ean"],
      en: ["meter readings", "meter numbers", "ean"],
    };
    for (const language of LANGUAGES) {
      const blob = plain(
        entryText(BRUSSELS_CLAUSE_TEXT, "inventory_fixed_expert", language),
      ).toLowerCase();
      for (const token of tokens[language]) {
        expect(blob, `brussels meters ${language} ${token}`).toContain(
          plain(token).toLowerCase(),
        );
      }
    }
  });

  it("words the insurance clause as a restatement of the statutory default", () => {
    const tokens: Record<LetterLanguage, string[]> = {
      nl: ["1 november 2024", "herneemt"],
      fr: ["1er novembre 2024", "reprend"],
      de: ["1. November 2024", "wiederholt"],
      en: ["1 November 2024", "restates"],
    };
    for (const language of LANGUAGES) {
      const blob = plain(
        entryText(BRUSSELS_CLAUSE_TEXT, "tenant_insurance", language),
      ).toLowerCase();
      for (const token of tokens[language]) {
        expect(blob, `brussels insurance ${language} ${token}`).toContain(
          plain(token).toLowerCase(),
        );
      }
    }
  });
});

describe("CLAUSE_TEXT and clauseText", () => {
  it("carries the three region modules under their own region", () => {
    expect(CLAUSE_TEXT.flanders).toBe(FLANDERS_CLAUSE_TEXT);
    expect(CLAUSE_TEXT.wallonia).toBe(WALLONIA_CLAUSE_TEXT);
    expect(CLAUSE_TEXT.brussels).toBe(BRUSSELS_CLAUSE_TEXT);
  });

  it("returns a title and at least one paragraph for every printable clause", () => {
    for (const region of LEASE_REGIONS) {
      for (const leaseType of LEASE_TYPES) {
        const { printable } = selectPrintableClauses(
          [...CLAUSE_IDS],
          ctx(region, leaseType),
        );
        for (const clauseId of printable) {
          for (const language of LANGUAGES) {
            const entry = clauseText(clauseId, region, language, {
              inventoryExpertName: "Landmeter Devos",
            });
            expect(
              entry.title.trim(),
              `${region} ${clauseId} ${language}`,
            ).not.toBe("");
            expect(entry.paragraphs.length).toBeGreaterThan(0);
          }
        }
      }
    }
  });

  it("replaces every expert placeholder with the name passed in", () => {
    for (const region of LEASE_REGIONS) {
      for (const language of LANGUAGES) {
        const entry = clauseText("inventory_fixed_expert", region, language, {
          inventoryExpertName: "Landmeetkantoor Devos en Partners",
        });
        const blob = `${entry.title}\n${entry.paragraphs.join("\n")}`;
        expect(blob, `${region} ${language}`).not.toContain("{expert}");
        expect(blob).toContain("Landmeetkantoor Devos en Partners");
      }
    }
  });

  it("never needs text for a void clause: the gate refuses it first", () => {
    for (const region of LEASE_REGIONS) {
      for (const leaseType of LEASE_TYPES) {
        const { printable, refused } = selectPrintableClauses(
          [...CLAUSE_IDS],
          ctx(region, leaseType),
        );
        for (const clauseId of printable) {
          expect(
            clauseVerdict(clauseId, ctx(region, leaseType)),
            `${region} ${leaseType}`,
          ).not.toBe("void");
        }
        for (const clauseId of CLAUSE_IDS) {
          if (clauseVerdict(clauseId, ctx(region, leaseType)) === "void") {
            expect(refused, `${region} ${leaseType} ${clauseId}`).toContain(
              clauseId,
            );
          }
        }
      }
    }
  });

  it("shares no paragraph between two regions unless the sharing was reviewed", () => {
    const reviewed = new Set(
      REVIEWED_SHARED_TEXT.flatMap((row) =>
        row.regions.flatMap((a) =>
          row.regions.map(
            (b) => `${row.clauseId}|${row.language}|${[a, b].sort().join("+")}`,
          ),
        ),
      ),
    );
    for (const clauseId of CLAUSE_IDS) {
      for (const language of LANGUAGES) {
        for (let i = 0; i < LEASE_REGIONS.length; i += 1) {
          for (let j = i + 1; j < LEASE_REGIONS.length; j += 1) {
            const a = LEASE_REGIONS[i];
            const b = LEASE_REGIONS[j];
            const left = CLAUSE_TEXT[a][clauseId][language].paragraphs;
            const right = CLAUSE_TEXT[b][clauseId][language].paragraphs;
            const shared = left.filter((paragraph) =>
              right.includes(paragraph),
            );
            if (shared.length === 0) continue;
            expect(
              reviewed.has(
                `${clauseId}|${language}|${[a, b].sort().join("+")}`,
              ),
              `${clauseId} ${language} shared between ${a} and ${b}: ${shared[0]}`,
            ).toBe(true);
          }
        }
      }
    }
  });
});

describe("REVIEWED_SHARED_TEXT", () => {
  it("only ever names clauses and regions that exist", () => {
    for (const row of REVIEWED_SHARED_TEXT) {
      expect(CLAUSE_IDS).toContain(row.clauseId);
      for (const region of row.regions) expect(LEASE_REGIONS).toContain(region);
      expect(LANGUAGES).toContain(row.language);
      expect(row.reviewNote.trim()).not.toBe("");
    }
  });
});

describe("selectPrintableClauses ordering", () => {
  // Regression guard. Phase 14 shipped two document builders against this
  // function. The residential builder re-sorted the result through CLAUSE_IDS;
  // the student builder printed it as returned. The same clause selection
  // therefore produced two different article orders across the two documents.
  // The fix is here rather than in each caller, so no future builder can
  // reintroduce it.
  it("returns catalogue order however the selection is ordered", () => {
    // Every region and lease type, so this cannot pass vacuously on a
    // combination that happens to refuse everything.
    let sawPrintable = false;
    for (const region of LEASE_REGIONS) {
      for (const leaseType of LEASE_TYPES) {
        const selection = [...CLAUSE_IDS].reverse();
        const forward = selectPrintableClauses(
          [...CLAUSE_IDS],
          ctx(region, leaseType),
        ).printable;
        const reversed = selectPrintableClauses(
          selection,
          ctx(region, leaseType),
        ).printable;

        expect(reversed, `${region} ${leaseType}`).toEqual(forward);
        const positions = forward.map((id) => CLAUSE_IDS.indexOf(id));
        expect(positions, `${region} ${leaseType}`).toEqual(
          [...positions].sort((a, b) => a - b),
        );
        if (forward.length > 0) sawPrintable = true;
      }
    }
    expect(sawPrintable).toBe(true);
  });

  it("does not duplicate a clause selected twice", () => {
    const { printable } = selectPrintableClauses(
      ["house_rules", "house_rules"],
      ctx("flanders", "residential_long"),
    );
    expect(printable).toEqual(["house_rules"]);
  });
});
