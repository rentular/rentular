/**
 * The residential rental agreement: one builder over one module per region.
 *
 * This module is pure: no database, no PDF renderer, no filesystem, no clock.
 * Every fact a lease states arrives as a parameter, the document date
 * included, so the same stored inputs always produce the same document.
 *
 * Residential lease law was regionalised by the sixth state reform and there
 * is no Belgian residential lease statute any more, there are three. Three
 * statutes mean three lists of mandatory written particulars, three deposit
 * caps and three sets of landlord exit grounds, so one template parameterised
 * by region would be wrong in all three. The region selects a module instead,
 * and this file holds no region's sentence: it checks the inputs, picks the
 * module, numbers what the module wrote and appends the two things that are
 * the same wherever the property stands, namely how many electronic originals
 * exist and what kind of signature the parties are putting on them.
 */

import type { LetterLanguage } from "../lib/belgianFormat";
import type { LetterBlock, LetterDocument } from "../lib/letterDocument";
import { clauseText } from "./leaseClauseText";
import {
  CLAUSE_IDS,
  selectPrintableClauses,
  type ClauseId,
} from "./leaseClauses";
import type {
  DocumentBuildResult,
  LeaseDocumentParams,
  LeaseParty,
  LeaseRegion,
  LeaseType,
} from "./leaseDocumentTypes";
import { depositCapMonths, listParticulars } from "./leaseParticulars";
import { FLANDERS_LEASE } from "./leaseTextFlanders";
import { WALLONIA_LEASE } from "./leaseTextWallonia";

/** One numbered article as a region module writes it. */
export interface LeaseArticle {
  title: string;
  paragraphs: string[];
}

/** Everything one region says, in one language. */
export interface RegionLeaseContent {
  /** The document title, also the level 1 heading. */
  title: string;
  /** The region's own articles, in order, before the optional clauses. */
  articles(params: LeaseDocumentParams): LeaseArticle[];
  signatureIntro: string;
  roleLabels: { landlord: string; tenant: string };
  optionalClausesHeading: string;
}

/** One region in four languages. A missing language is a compile error. */
export type RegionLeaseText = Record<LetterLanguage, RegionLeaseContent>;

/**
 * The region modules land one per task of this plan; the annotation widens to
 * the exhaustive `Record<LeaseRegion, RegionLeaseText>` once the third module
 * exists, and a region without a module is refused at runtime until then.
 */
const REGION_LEASE: Partial<Record<LeaseRegion, RegionLeaseText>> = {
  flanders: FLANDERS_LEASE,
  wallonia: WALLONIA_LEASE,
};

/** The closing article, which says nothing region specific. */
interface ClosingCopy {
  title: string;
  originals(count: string): string;
  electronic: string;
}

/**
 * Whether an electronically signed lease satisfies the multiple originals rule
 * of art. 8.20 of the Civil Code is unresolved in Belgian law. The line is kept
 * because the Brussels Housing Code art. 218 requires each copy to state the
 * number of originals, and the mitigation is that every signer is sent the
 * completed document.
 *
 * The signature level is stated as advanced and never as anything higher,
 * because that is what the signing provider produces.
 */
const CLOSING_COPY: Record<LetterLanguage, ClosingCopy> = {
  nl: {
    title: "Aantal exemplaren en elektronische ondertekening",
    originals: (count) =>
      `Deze overeenkomst wordt opgemaakt in ${count} elektronische originelen, één voor elke partij. Elke partij ontvangt het volledig ondertekende document.`,
    electronic:
      "De partijen ondertekenen deze overeenkomst elektronisch met een geavanceerde elektronische handtekening in de zin van verordening (EU) nr. 910/2014.",
  },
  fr: {
    title: "Nombre d'exemplaires et signature électronique",
    originals: (count) =>
      `Le présent contrat est établi en ${count} originaux électroniques, un par partie. Chaque partie reçoit le document intégralement signé.`,
    electronic:
      "Les parties signent le présent contrat par voie électronique au moyen d'une signature électronique avancée au sens du règlement (UE) n° 910/2014.",
  },
  de: {
    title: "Anzahl der Ausfertigungen und elektronische Unterzeichnung",
    originals: (count) =>
      `Dieser Vertrag wird in ${count} elektronischen Originalen errichtet, eines für jede Partei. Jede Partei erhält das vollständig unterzeichnete Dokument.`,
    electronic:
      "Die Parteien unterzeichnen diesen Vertrag elektronisch mit einer fortgeschrittenen elektronischen Signatur im Sinne der Verordnung (EU) Nr. 910/2014.",
  },
  en: {
    title: "Number of originals and electronic signing",
    originals: (count) =>
      `This agreement is drawn up in ${count} electronic originals, one for each party. Each party receives the fully signed document.`,
    electronic:
      "The parties sign this agreement electronically with an advanced electronic signature within the meaning of Regulation (EU) No 910/2014.",
  },
};

/** The three types this builder writes. Students and shops have their own. */
const RESIDENTIAL_TYPES: LeaseType[] = [
  "residential_short",
  "residential_long",
  "residential_lifetime",
];

/** Cent tolerance, so a deposit exactly at the cap is not refused by rounding. */
const CAP_TOLERANCE = 0.005;

/** The name a signature box carries. */
function signerName(party: LeaseParty): string {
  if (party.companyName) return party.companyName;
  const given = [party.firstName, party.secondGivenName]
    .filter((part) => (part ?? "").trim() !== "")
    .join(" ");
  return `${given} ${party.lastName}`.trim();
}

/**
 * Write the residential lease.
 *
 * The order of the checks is the order in which a refusal is cheapest to act
 * on: an unanswered particular is a form to fill in, a deposit over the cap is
 * a figure to correct, and a void clause is a selection to change.
 *
 * Throws for a student or a commercial lease: those are different statutes
 * with their own builders, and silently writing a residential lease for them
 * would be worse than failing.
 */
export function buildResidentialLease(
  params: LeaseDocumentParams,
): DocumentBuildResult {
  if (!RESIDENTIAL_TYPES.includes(params.leaseType)) {
    throw new Error(
      `buildResidentialLease does not write a ${params.leaseType} lease`,
    );
  }

  const missing = listParticulars(params)
    .filter((descriptor) => descriptor.required)
    .map((descriptor) => descriptor.key);
  if (missing.length > 0) {
    return { ok: false, code: "MISSING_PARTICULARS", missing };
  }

  const capMonths = depositCapMonths(
    params.region,
    params.leaseType,
    params.signingDate,
  );
  if (
    capMonths !== null &&
    params.money.deposit >
      capMonths * params.money.monthlyRent + CAP_TOLERANCE
  ) {
    return { ok: false, code: "DEPOSIT_OVER_CAP", capMonths };
  }

  const { printable, refused } = selectPrintableClauses(
    params.selectedClauseIds,
    {
      region: params.region,
      leaseType: params.leaseType,
      signingDate: params.signingDate,
    },
  );
  if (refused.length > 0) {
    return { ok: false, code: "CLAUSE_VOID", clauseIds: refused };
  }
  // The landlord's selection arrives in whatever order the form sent it; the
  // document prints the catalogue order, which is the order the landlord read.
  const printedClauseIds: ClauseId[] = CLAUSE_IDS.filter((id) =>
    printable.includes(id),
  );

  const region = REGION_LEASE[params.region];
  if (!region) {
    throw new Error(`no lease wording for the ${params.region} region`);
  }
  const content = region[params.language];

  const blocks: LetterBlock[] = [
    { kind: "heading", text: content.title, level: 1 },
  ];
  let number = 0;
  const article = (entry: LeaseArticle): void => {
    number += 1;
    blocks.push({
      kind: "article",
      number: `${number}.`,
      title: entry.title,
      paragraphs: entry.paragraphs,
    });
  };

  for (const entry of content.articles(params)) article(entry);

  if (printedClauseIds.length > 0) {
    blocks.push({
      kind: "heading",
      text: content.optionalClausesHeading,
      level: 2,
    });
    for (const clauseId of printedClauseIds) {
      article(
        clauseText(
          clauseId,
          params.region,
          params.language,
          params.clauseInputs,
        ),
      );
    }
  }

  const closing = CLOSING_COPY[params.language];
  article({
    title: closing.title,
    paragraphs: [
      closing.originals(String(params.tenants.length + 1)),
      closing.electronic,
    ],
  });

  blocks.push({
    kind: "signatureFields",
    intro: content.signatureIntro,
    signers: [
      ...params.tenants.map((tenant) => ({
        signerKey: tenant.signerKey,
        roleLabel: content.roleLabels.tenant,
        name: signerName(tenant),
      })),
      {
        signerKey: params.landlord.signerKey,
        roleLabel: content.roleLabels.landlord,
        name: signerName(params.landlord),
      },
    ],
  });

  const document: LetterDocument = {
    language: params.language,
    title: content.title,
    senderLines: [],
    addresseeLines: [],
    placeAndDate: "",
    subject: content.title,
    layout: "contract",
    blocks,
  };

  return { ok: true, document, printedClauseIds };
}
