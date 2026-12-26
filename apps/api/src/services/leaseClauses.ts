/**
 * The optional clause catalogue: which clauses exist, and what each one is
 * worth in a given region and lease type.
 *
 * This module is pure: no database, no PDF renderer, no filesystem, no clock. The
 * signing date arrives as a parameter because one of the verdicts turns on it.
 *
 * The catalogue order below is the order the landlord sees, and the ids are
 * stable: they are stored on the document row and read back when a document is
 * regenerated.
 *
 * The verdicts are the sourced rows of the research matrix. They are data the
 * owner approves, not a judgement this code makes, which is why every ruling
 * carries the article it rests on and how sure that reading is. The three LOW
 * rulings are the questions for the lawyer at the owner checkpoint.
 *
 * `selectPrintableClauses` is the only path from a selection to printable text.
 * No builder looks a clause up without going through it, which makes refusing a
 * void clause a property of the pipeline rather than a check someone has to
 * remember.
 */

import type { LeaseRegion, LeaseType } from "./leaseDocumentTypes";
import type { LetterLanguage } from "../lib/belgianFormat";

/** Every optional clause, in catalogue order. */
export const CLAUSE_IDS = [
  "pets_banned",
  "pets_conditional",
  "tenant_year_one_no_indemnity",
  "landlord_year_one_exit",
  "inventory_fixed_expert",
  "subletting_banned",
  "tenant_insurance",
  "smoking_banned",
  "garden_maintenance",
  "inventory_deadline",
  "tenant_works",
  "house_rules",
  "student_tacit_renewal",
  "student_separate_charges",
] as const;
export type ClauseId = (typeof CLAUSE_IDS)[number];

/**
 * What a clause is worth in one configuration.
 *
 * - `enforceable`: the statute permits it and a court would apply it.
 * - `permitted_unenforceable`: it may be printed and often is, but it will not
 *   be upheld against the tenant.
 * - `void`: the regional statute forbids the deviation, so the generator
 *   refuses to print it in that configuration.
 */
export type ClauseVerdict = "enforceable" | "permitted_unenforceable" | "void";

/** How sure the reading behind a ruling is. LOW goes to the lawyer. */
export type ClauseConfidence = "HIGH" | "MEDIUM" | "LOW";

/** The lease facts a verdict is computed from. */
export interface ClauseContext {
  region: LeaseRegion;
  leaseType: LeaseType;
  /** YYYY-MM-DD. One verdict turns on it. */
  signingDate: string;
}

/** One cell of the matrix: the verdict and what it rests on. */
export interface ClauseRuling {
  verdict: ClauseVerdict | "not_offered";
  basis: string;
  confidence: ClauseConfidence;
}

/**
 * Leases concluded or renewed from this date fall under the Brussels regime of
 * the ordonnance of 4 April 2024. It is a real branch, not a footnote.
 */
export const BRUSSELS_NEW_REGIME_FROM = "2024-11-01";

/** The residential and student types. Commercial carries no clause. */
const HOUSING_TYPES: LeaseType[] = [
  "residential_short",
  "residential_long",
  "residential_lifetime",
  "student",
];

function isHousing(leaseType: LeaseType): boolean {
  return HOUSING_TYPES.includes(leaseType);
}

const COMMERCIAL_NOT_OFFERED: ClauseRuling = {
  verdict: "not_offered",
  basis:
    "A commercial lease falls under the Act of 30 April 1951 on commercial leases, which has its own regime. The catalogue offers no clause there.",
  confidence: "HIGH",
};

const PETS_CASE_LAW_BASIS =
  "Neither the Flemish decree nor the Walloon decree regulates pets. The position rests on the tenant's quiet enjoyment, on the right to private and family life, and on first instance case law that is moving against absolute bans without having settled.";

/** Why a year-one landlord exit is void, per configuration. */
const LANDLORD_EXIT_BASIS: Record<string, string> = {
  "flanders:residential_long":
    "Flemish decree arts. 17 to 19 are a closed list of landlord exits and none of them is a year-one termination on three months notice. Art. 6 makes Title 2 mandatory.",
  "flanders:residential_short":
    "Flemish decree art. 21 par. 1 al. 2 disapplies arts. 17 to 20 outright, so the landlord has no early exit to extend.",
  "flanders:student":
    "Flemish decree art. 64 gives the landlord no early termination at all, and art. 54 makes Title 3 mandatory with no escape clause.",
  "wallonia:residential_long":
    "Walloon decree art. 55 pars. 2 to 4 is a closed list and each paragraph lets the parties exclude or limit the right, never extend it.",
  "wallonia:residential_short":
    "Walloon decree art. 55 par. 6 al. 5 lets the landlord end a short lease only after the first year, only on the own-occupation ground, with three months notice and one month of indemnity. The clause contradicts all three conditions at once.",
  "wallonia:student":
    "The Walloon student chapter gives the landlord no early exit, and art. 84 makes it mandatory.",
  "brussels:residential_long":
    "Brussels Housing Code art. 237 pars. 2 to 4 has the same closed-list structure and the same exclude-or-limit wording.",
  "brussels:residential_short":
    "Brussels Housing Code art. 238 allows a landlord exit only after the first year, for personal or family occupation, with three months notice and one month of indemnity. The works and no-motive exits do not apply to short leases at all.",
  "brussels:student":
    "Brussels Housing Code art. 256 lets the landlord terminate only at expiry, with three months notice.",
};

const LANDLORD_EXIT_LIFETIME_BASIS =
  "Flemish art. 23, Walloon art. 55 par. 8 and Brussels Housing Code art. 239 par. 2 all disapply the landlord's statutory exits unless the parties agree otherwise. The settled reading is that the parties may opt back into the statutory grounds, not invent new ones, because those grounds stay mandatory in their own terms. The text does not say so in words. This is a question for the lawyer at the owner checkpoint.";

/** Always enforceable on housing, in all three regions. */
function enforceableOnHousing(
  basis: string,
): (ctx: ClauseContext) => ClauseRuling {
  return (ctx) =>
    isHousing(ctx.leaseType)
      ? { verdict: "enforceable", basis, confidence: "HIGH" }
      : COMMERCIAL_NOT_OFFERED;
}

/**
 * The matrix, as data. One entry per clause, resolved against the lease's own
 * region, type and signing date.
 */
const CLAUSE_MATRIX: Record<ClauseId, (ctx: ClauseContext) => ClauseRuling> = {
  pets_banned: (ctx) => {
    if (!isHousing(ctx.leaseType)) return COMMERCIAL_NOT_OFFERED;
    if (ctx.region === "brussels") {
      if (ctx.signingDate >= BRUSSELS_NEW_REGIME_FROM) {
        return {
          verdict: "void",
          basis:
            "Brussels Housing Code art. 218/1, inserted by the ordonnance of 4 April 2024: a provision purely and simply prohibiting the keeping of a pet in the let premises is not valid. A conditional clause stays valid.",
          confidence: "HIGH",
        };
      }
      return {
        verdict: "permitted_unenforceable",
        basis:
          "The prohibition of a blanket pet ban belongs to the new Brussels regime only. A lease concluded before 1 November 2024 falls back on the general case law position.",
        confidence: "MEDIUM",
      };
    }
    return {
      verdict: "permitted_unenforceable",
      basis: PETS_CASE_LAW_BASIS,
      confidence: "MEDIUM",
    };
  },

  pets_conditional: enforceableOnHousing(
    "Conditioning the keeping of an animal on the absence of nuisance, and limiting the number or the species on reasonable grounds, is the version that holds. Brussels Housing Code art. 218/1 expressly blesses it, and it is the version the case law in the other two regions upholds.",
  ),

  tenant_year_one_no_indemnity: (ctx) => {
    if (!isHousing(ctx.leaseType)) return COMMERCIAL_NOT_OFFERED;
    if (ctx.leaseType !== "student") {
      return {
        verdict: "enforceable",
        basis:
          "The early-termination indemnity is the landlord's own claim. Waiving it is a deviation in the protected party's favour, which law that is mandatory in the tenant's favour permits. Flemish art. 22 par. 2 proves the inverse: the legislator had to legislate expressly to let one narrow category exclude the tenant's exit right.",
        confidence: "HIGH",
      };
    }
    if (ctx.region === "wallonia") {
      return {
        verdict: "enforceable",
        basis:
          "The Walloon student indemnity is three months of rent with named exceptions (art. 81). A waiver of it is a concession in the tenant's favour and holds.",
        confidence: "HIGH",
      };
    }
    return {
      verdict: "not_offered",
      basis:
        ctx.region === "flanders"
          ? "Flemish art. 64 gives the student three enumerated exits and no general year-one indemnity, so the clause does not engage."
          : "Brussels Housing Code art. 256 par. 2 already gives the student two months notice with no indemnity, so the clause would add nothing.",
      confidence: "HIGH",
    };
  },

  landlord_year_one_exit: (ctx) => {
    if (!isHousing(ctx.leaseType)) return COMMERCIAL_NOT_OFFERED;
    if (ctx.leaseType === "residential_lifetime") {
      return {
        verdict: "void",
        basis: LANDLORD_EXIT_LIFETIME_BASIS,
        confidence: "LOW",
      };
    }
    return {
      verdict: "void",
      basis: LANDLORD_EXIT_BASIS[`${ctx.region}:${ctx.leaseType}`],
      confidence: "HIGH",
    };
  },

  inventory_fixed_expert: (ctx) => {
    if (!isHousing(ctx.leaseType)) return COMMERCIAL_NOT_OFFERED;
    if (ctx.region === "wallonia") {
      return {
        verdict: "enforceable",
        basis:
          "Walloon art. 27 par. 1 expressly contemplates a joint appointment with the costs borne in common and in equal shares. Art. 25/1 deems unwritten any clause charging a third party's intervention to the tenant unless the tenant commissioned it, so equal shares is the only safe split.",
        confidence: "HIGH",
      };
    }
    if (ctx.region === "brussels") {
      return {
        verdict: "enforceable",
        basis:
          "Brussels Housing Code art. 220: the parties may agree to appoint one specialised third party and the expert's fees are shared between them.",
        confidence: "HIGH",
      };
    }
    return {
      verdict: "enforceable",
      basis:
        "Flemish art. 9 par. 1 requires the inventory to be drawn up contradictorily and at joint cost, and nothing forbids the parties naming the person who draws it up. Art. 56 extends art. 9 to the student lease.",
      confidence: "HIGH",
    };
  },

  subletting_banned: enforceableOnHousing(
    "A restatement of the statutory position on subletting and assignment. On a Flemish student lease art. 59 already prohibits it and forces the landlord's consent where the student is abroad on an exchange programme or an internship, so the clause must carry that exception rather than contradict it.",
  ),

  tenant_insurance: (ctx) => {
    if (!isHousing(ctx.leaseType)) return COMMERCIAL_NOT_OFFERED;
    if (
      ctx.region === "brussels" &&
      ctx.signingDate >= BRUSSELS_NEW_REGIME_FROM
    ) {
      return {
        verdict: "enforceable",
        basis:
          "Brussels Housing Code art. 220/1 makes tenant insurance against fire and water damage the statutory default from 1 November 2024, and the parties may contract out of it. A clause restates the default rather than inventing it.",
        confidence: "HIGH",
      };
    }
    return {
      verdict: "enforceable",
      basis:
        "An obligation to insure against fire and water damage, with proof each year, is a standard accessory obligation and nothing in the regional statutes forbids it.",
      confidence: "HIGH",
    };
  },

  smoking_banned: (ctx) =>
    isHousing(ctx.leaseType)
      ? {
          verdict: "permitted_unenforceable",
          basis:
            "No statute regulates smoking in a let dwelling. The clause has the same structural problem as a blanket pet ban: it reaches into private life inside the home, and a nuisance and damage framing holds better. This needs its own research pass and is a question for the lawyer at the owner checkpoint.",
          confidence: "LOW",
        }
      : COMMERCIAL_NOT_OFFERED,

  garden_maintenance: enforceableOnHousing(
    "Splitting the garden upkeep and the small repairs is enforceable within Flemish arts. 25 to 28 and the equivalent Walloon and Brussels provisions. Each region has or will have a government list of small repairs, and Flanders publishes a separate list for the student lease (art. 58 al. 2).",
  ),

  inventory_deadline: enforceableOnHousing(
    "A deadline for the entry inventory is enforceable as long as it does not run past the statutory window, which closes one month into the occupation in all three regions.",
  ),

  tenant_works: enforceableOnHousing(
    "Works and alterations by the tenant may be made subject to the landlord's prior written consent. In Brussels the clause must not contradict the energy and accessibility works rights the Housing Code art. 221 gives the landlord on a nine year lease.",
  ),

  house_rules: enforceableOnHousing(
    "Compliance with the house rules and the decisions of the co-ownership is standard for an apartment and nothing in the regional statutes forbids it.",
  ),

  student_tacit_renewal: (ctx) => {
    if (ctx.region === "flanders" && ctx.leaseType === "student") {
      return {
        verdict: "void",
        basis:
          "Flemish art. 63: a tacit renewal clause in a student lease is held not to have been written.",
        confidence: "HIGH",
      };
    }
    return {
      verdict: "not_offered",
      basis:
        "Tacit renewal of a student lease is only a clause worth offering where the Flemish decree forbids it. Walloon art. 80 and Brussels Housing Code art. 256 regulate the term themselves.",
      confidence: "HIGH",
    };
  },

  student_separate_charges: (ctx) => {
    if (ctx.region === "flanders" && ctx.leaseType === "student") {
      return {
        verdict: "void",
        basis:
          "Flemish art. 60 requires an all-in rent covering the use and all costs and charges, except the consumption of energy, water and telecom and the second residence tax. A Flemish student lease cannot carry a separate charges provision at all.",
        confidence: "HIGH",
      };
    }
    return {
      verdict: "not_offered",
      basis:
        "Charging the charges separately is only a clause worth offering where the Flemish all-in rule forbids it.",
      confidence: "HIGH",
    };
  },
};

/** The full ruling for one clause in one configuration. */
export function clauseRuling(
  clauseId: ClauseId,
  ctx: ClauseContext,
): ClauseRuling {
  const resolve = CLAUSE_MATRIX[clauseId];
  if (!resolve) {
    return {
      verdict: "not_offered",
      basis: "Unknown clause id.",
      confidence: "HIGH",
    };
  }
  return resolve(ctx);
}

/** What this clause is worth on this lease, or that it is not on offer at all. */
export function clauseVerdict(
  clauseId: ClauseId,
  ctx: ClauseContext,
): ClauseVerdict | "not_offered" {
  return clauseRuling(clauseId, ctx).verdict;
}

const VERDICT_ORDER: ClauseVerdict[] = [
  "enforceable",
  "permitted_unenforceable",
  "void",
];

/**
 * Every clause on offer for this lease, grouped by verdict and in catalogue
 * order inside each group. Clauses that are not offered are left out.
 */
export function listClauses(
  ctx: ClauseContext,
): Array<{ clauseId: ClauseId; verdict: ClauseVerdict }> {
  const rows: Array<{ clauseId: ClauseId; verdict: ClauseVerdict }> = [];
  for (const verdict of VERDICT_ORDER) {
    for (const clauseId of CLAUSE_IDS) {
      if (clauseVerdict(clauseId, ctx) === verdict)
        rows.push({ clauseId, verdict });
    }
  }
  return rows;
}

/**
 * The single gate between a selection and printable text.
 *
 * A void or not-offered id lands in `refused` and never in `printable`, and so
 * does an id that is not in the catalogue at all. Builders look text up only
 * for the ids this returns as printable.
 */
export function selectPrintableClauses(
  selected: ClauseId[],
  ctx: ClauseContext,
): { printable: ClauseId[]; refused: ClauseId[] } {
  const accepted = new Set<ClauseId>();
  const refused: ClauseId[] = [];
  for (const clauseId of selected) {
    if (!CLAUSE_IDS.includes(clauseId)) {
      refused.push(clauseId);
      continue;
    }
    const verdict = clauseVerdict(clauseId, ctx);
    if (verdict === "void" || verdict === "not_offered") refused.push(clauseId);
    else accepted.add(clauseId);
  }
  // Catalogue order, not selection order. A landlord ticks boxes in whatever
  // order they happen to read them, and `selected` arrives in that order. Two
  // landlords choosing the same clauses must get the same document, so the
  // printable list is rebuilt from CLAUSE_IDS. Returning selection order here
  // let the student lease and the residential lease number the same clauses
  // differently, which is not acceptable in a document a tenant signs.
  const printable: ClauseId[] = CLAUSE_IDS.filter((id) => accepted.has(id));
  return { printable, refused };
}

/**
 * Where two regions deliberately carry the same sentence.
 *
 * The three regions are three statutes, so identical wording across two of them
 * is a drafting shortcut until someone records why it is not. The cross-region
 * test reads this list; it does not read a suppression flag.
 */
export const REVIEWED_SHARED_TEXT: Array<{
  clauseId: ClauseId;
  regions: LeaseRegion[];
  language: LetterLanguage;
  reviewNote: string;
}> = [];
