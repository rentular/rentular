/**
 * Every lease this phase can write, on paper, for the owner's legal review,
 * and a self-check of what it wrote.
 *
 *   pnpm --filter @rentular/api exec tsx src/scripts/leaseSample.ts [outDir]
 *
 * Two jobs in one script, like formalNoticeSample.ts. It writes one folder per
 * region and language (twelve in all), each holding the nine lease documents
 * of that region in that language plus the clause wording and the reason the
 * landlord reads beside each toggle, so an approval can be given per region and
 * per language by reading one folder. And it asserts what it wrote: a void
 * clause that reached a document, a signature box off the page, an anchor
 * without a signer or a missing translation fails the run, because every one of
 * those would otherwise be invisible in a file listing and wrong on the page a
 * tenant signs.
 *
 * It needs no database, no network and no .env file: every party, address and
 * amount below is invented, so no real tenant's data can reach a sample.
 *
 * Exit code 0 means the samples are there and self-consistent. It says nothing
 * about whether the legal content is right: that is what the owner checkpoint
 * of plan 14-20 is for.
 */

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { LetterLanguage } from "../lib/belgianFormat";
import { assertFieldsWithinPage, holosignFieldsFrom } from "../lib/holosignAnchors";
import type { LetterBlock, LetterDocument } from "../lib/letterDocument";
import { renderSignableLetterPdf } from "../lib/pdfLetter";
import { buildCommercialLease } from "../services/commercialLeaseText";
import { buildKeyReceipt } from "../services/keyReceiptText";
import { clauseText } from "../services/leaseClauseText";
import {
  CLAUSE_IDS,
  clauseRuling,
  clauseVerdict,
  listClauses,
  type ClauseId,
} from "../services/leaseClauses";
import {
  LEASE_REGIONS,
  signerKeyFor,
  type DocumentBuildResult,
  type KeyReceiptParams,
  type LeaseDocumentParams,
  type LeaseMoney,
  type LeaseParty,
  type LeasePremises,
  type LeaseRegion,
  type LeaseType,
} from "../services/leaseDocumentTypes";
import { buildResidentialLease } from "../services/leaseText";
import { buildStudentLease } from "../services/studentLeaseText";

const LANGUAGES: LetterLanguage[] = ["nl", "fr", "de", "en"];

/** The four types that carry optional clauses, and the one that does not. */
const CLAUSE_TYPES: LeaseType[] = [
  "residential_short",
  "residential_long",
  "residential_lifetime",
  "student",
];
const SAMPLED_TYPES: LeaseType[] = [...CLAUSE_TYPES, "commercial"];

/** Nine lease PDFs per folder: four types twice over, plus the commercial one. */
const LEASES_PER_FOLDER = CLAUSE_TYPES.length * 2 + 1;
const FOLDER_COUNT = LEASE_REGIONS.length * LANGUAGES.length;
const KEY_RECEIPT_COUNT = LANGUAGES.length * 2;

/** A sample nobody can open is not a sample. Well above any real lease. */
const MAX_PDF_BYTES = 4_000_000;

/** U+2014 and U+2013, written as escapes so this file carries neither. */
const DASHES = /[\u2014\u2013]/;

/** The expert a fixed-expert inventory clause names. */
const INVENTORY_EXPERT = "Landmeter-expert Ilse Vandevelde";

/** Where the four message catalogues live, relative to this file. */
const MESSAGES_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../web/messages",
);

type Catalogue = Record<string, unknown>;

// ---------------------------------------------------------------------------
// The fixtures
// ---------------------------------------------------------------------------

/**
 * The free text a landlord types once and the lease prints as it was typed.
 *
 * In production one landlord fills these in once, in one language. The sample
 * carries a version per language instead, so the French folder reads as French
 * throughout and an owner reviewing it is reading the document rather than
 * translating a Dutch description in their head.
 */
interface FixtureText {
  premisesDescription: string;
  permittedActivity: string;
  chargesBreakdown: string;
  chargesAllocation: string;
  chargesCommon: string;
  chargesPrivate: string;
  referenceRent: string;
  keyFront: string;
  keyCellar: string;
  keyMailbox: string;
  meterElectricity: string;
  meterGas: string;
  meterWater: string;
}

const FIXTURE_TEXT: Record<LetterLanguage, FixtureText> = {
  nl: {
    premisesDescription:
      "een appartement op de tweede verdieping met twee slaapkamers, een badkamer, een keuken, een woonkamer, een terras en een kelderberging",
    permittedActivity:
      "de uitbating van een boekhandel met een leeshoek, met verkoop in het klein aan particulieren",
    chargesBreakdown:
      "onderhoud van de gemeenschappelijke delen, de lift, de gemeenschappelijke verlichting en het water",
    chargesAllocation:
      "volgens de aandelen van het gehuurde goed in de gemeenschappelijke delen",
    chargesCommon:
      "onderhoud van de gemeenschappelijke delen en de lift, 60,00 euro per maand",
    chargesPrivate: "water en verwarming, 40,00 euro per maand",
    referenceRent: "1.040,00 euro tot 1.260,00 euro",
    keyFront: "voordeur van het gebouw",
    keyCellar: "kelderberging",
    keyMailbox: "brievenbus",
    meterElectricity: "elektriciteit",
    meterGas: "aardgas",
    meterWater: "water",
  },
  fr: {
    premisesDescription:
      "un appartement au deuxi\u00e8me \u00e9tage comprenant deux chambres, une salle de bain, une cuisine, un s\u00e9jour, une terrasse et une cave",
    permittedActivity:
      "l'exploitation d'une librairie avec un coin lecture, avec vente au d\u00e9tail \u00e0 des particuliers",
    chargesBreakdown:
      "l'entretien des parties communes, l'ascenseur, l'\u00e9clairage commun et l'eau",
    chargesAllocation:
      "selon les quotit\u00e9s du bien lou\u00e9 dans les parties communes",
    chargesCommon:
      "entretien des parties communes et de l'ascenseur, 60,00 euros par mois",
    chargesPrivate: "eau et chauffage, 40,00 euros par mois",
    referenceRent: "1.040,00 euros \u00e0 1.260,00 euros",
    keyFront: "porte d'entr\u00e9e de l'immeuble",
    keyCellar: "cave",
    keyMailbox: "bo\u00eete aux lettres",
    meterElectricity: "\u00e9lectricit\u00e9",
    meterGas: "gaz naturel",
    meterWater: "eau",
  },
  de: {
    premisesDescription:
      "eine Wohnung im zweiten Stock mit zwei Schlafzimmern, einem Badezimmer, einer K\u00fcche, einem Wohnzimmer, einer Terrasse und einem Kellerabteil",
    permittedActivity:
      "der Betrieb einer Buchhandlung mit Leseecke, mit Einzelverkauf an Privatpersonen",
    chargesBreakdown:
      "Unterhalt der Gemeinschaftsteile, Aufzug, Gemeinschaftsbeleuchtung und Wasser",
    chargesAllocation:
      "nach den Anteilen des Mietobjekts an den Gemeinschaftsteilen",
    chargesCommon:
      "Unterhalt der Gemeinschaftsteile und des Aufzugs, 60,00 Euro pro Monat",
    chargesPrivate: "Wasser und Heizung, 40,00 Euro pro Monat",
    referenceRent: "1.040,00 Euro bis 1.260,00 Euro",
    keyFront: "Haust\u00fcr des Geb\u00e4udes",
    keyCellar: "Kellerabteil",
    keyMailbox: "Briefkasten",
    meterElectricity: "Strom",
    meterGas: "Erdgas",
    meterWater: "Wasser",
  },
  en: {
    premisesDescription:
      "a second floor apartment with two bedrooms, a bathroom, a kitchen, a living room, a terrace and a cellar storage room",
    permittedActivity:
      "running a bookshop with a reading corner, with retail sales to private customers",
    chargesBreakdown:
      "upkeep of the common parts, the lift, the common lighting and the water",
    chargesAllocation:
      "according to the quotities of the let property in the common parts",
    // Belgian number format, which is what formatEur prints in every language,
    // so the free text and the formatted amounts on the same page agree.
    chargesCommon: "upkeep of the common parts and the lift, 60,00 euro a month",
    chargesPrivate: "water and heating, 40,00 euro a month",
    referenceRent: "1.040,00 euro to 1.260,00 euro",
    keyFront: "front door of the building",
    keyCellar: "cellar storage room",
    keyMailbox: "letter box",
    meterElectricity: "electricity",
    meterGas: "natural gas",
    meterWater: "water",
  },
};

/** Meter numbers and EAN codes, the same in every language. */
const METER_CODES =
  "elektriciteit 541234567 met EAN 541448800000012345, aardgas 598765432 met EAN 541448800000054321";

/**
 * The first tenant, whose given name carries two characters that do not exist
 * in the single-byte encoding of the built-in PDF fonts. If the renderer ever
 * stops embedding glyphs, her name is where it shows first.
 */
function tenantWithGlyphs(): LeaseParty {
  return {
    role: "tenant",
    signerKey: signerKeyFor("tenant", 0),
    firstName: "Ma\u0142gorzata",
    lastName: "Wi\u015bniewska",
    secondGivenName: "Zofia",
    email: "malgorzata.wisniewska@example.com",
    addressLines: ["Paardenmarkt 18", "2000 Antwerpen"],
    domicile: "Paardenmarkt 18, 2000 Antwerpen",
    nationalRegister: "92.04.18-345.67",
    birthDate: "1992-04-18",
    birthPlace: "Gdansk",
    companyName: null,
    enterpriseNumber: null,
  };
}

/** The second tenant, who confirmed he has no second given name. */
function tenantWithoutSecondName(): LeaseParty {
  return {
    role: "tenant",
    signerKey: signerKeyFor("tenant", 1),
    firstName: "Tobias",
    lastName: "Vermeiren",
    // The empty string is the answer "there is none", not an unanswered field.
    secondGivenName: "",
    email: "tobias.vermeiren@example.com",
    addressLines: ["Paardenmarkt 18", "2000 Antwerpen"],
    domicile: "Paardenmarkt 18, 2000 Antwerpen",
    nationalRegister: "90.11.02-456.78",
    birthDate: "1990-11-02",
    birthPlace: "Turnhout",
    companyName: null,
    enterpriseNumber: null,
  };
}

/** The company tenant of the commercial sample. */
function tenantCompany(): LeaseParty {
  return {
    role: "tenant",
    signerKey: signerKeyFor("tenant", 0),
    firstName: "Ewa",
    lastName: "Kowalczyk",
    secondGivenName: "Hanna",
    email: "ewa.kowalczyk@example.com",
    addressLines: ["Nieuwstraat 44", "2000 Antwerpen"],
    domicile: "Nieuwstraat 44, 2000 Antwerpen",
    nationalRegister: null,
    birthDate: null,
    birthPlace: null,
    companyName: "Boekhandel Kowalczyk BV",
    enterpriseNumber: "0756.312.498",
  };
}

function landlordParty(): LeaseParty {
  return {
    role: "landlord",
    signerKey: signerKeyFor("landlord", 0),
    firstName: "Hendrik",
    lastName: "Beeckman",
    secondGivenName: "Jozef",
    email: "hendrik.beeckman@example.com",
    addressLines: ["Lange Leemstraat 7", "2018 Antwerpen"],
    domicile: "Lange Leemstraat 7, 2018 Antwerpen",
    nationalRegister: "66.08.23-567.89",
    birthDate: "1966-08-23",
    birthPlace: "Mechelen",
    companyName: null,
    enterpriseNumber: null,
  };
}

/** Start, end and signing dates per lease type. */
function datesFor(leaseType: LeaseType): {
  signingDate: string;
  startDate: string;
  endDate: string | null;
} {
  switch (leaseType) {
    case "residential_short":
      return {
        signingDate: "2026-12-01",
        startDate: "2027-01-01",
        endDate: "2029-12-31",
      };
    case "residential_lifetime":
      return {
        signingDate: "2026-12-01",
        startDate: "2027-01-01",
        endDate: null,
      };
    case "student":
      // Twelve months to the day: Brussels CBL art. 256 par. 1 takes a longer
      // one out of the student regime altogether.
      return {
        signingDate: "2026-07-01",
        startDate: "2026-09-01",
        endDate: "2027-08-31",
      };
    case "commercial":
      return {
        signingDate: "2026-12-01",
        startDate: "2027-01-01",
        endDate: "2029-12-31",
      };
    default:
      return {
        signingDate: "2026-12-01",
        startDate: "2027-01-01",
        endDate: "2035-12-31",
      };
  }
}

function premisesFor(
  leaseType: LeaseType,
  language: LetterLanguage,
): LeasePremises {
  const text = FIXTURE_TEXT[language];
  return {
    addressLines: ["Lange Leemstraat 7, bus 3", "2018 Antwerpen"],
    description: text.premisesDescription,
    permittedActivity:
      leaseType === "commercial" ? text.permittedActivity : null,
    epcCertificateDate: "2024-03-19",
    epcIndex: "168 kWh/m2",
    metersKind: "individual",
    meters: METER_CODES,
  };
}

function moneyFor(
  region: LeaseRegion,
  leaseType: LeaseType,
  language: LetterLanguage,
  allClausesOn: boolean,
): LeaseMoney {
  const text = FIXTURE_TEXT[language];
  const commercial = leaseType === "commercial";
  const monthlyRent = commercial ? 1800 : 1150;
  // Flemish art. 60: a student lease carries an all-in rent covering the use
  // and all costs, so this fixture charges nothing beside the rent there.
  const allIn = region === "flanders" && leaseType === "student";
  const monthlyCharges = allIn ? 0 : commercial ? 150 : 100;
  return {
    monthlyRent,
    monthlyCharges,
    // Both wordings of the billing method are on paper in every folder: the
    // all-clauses samples bill advance payments, the no-clause samples a lump
    // sum. Plan 04 never asks it on a commercial lease, so there it stays null.
    chargesType: allIn || commercial ? null : allClausesOn ? "provision" : "fixed",
    chargesBreakdown: text.chargesBreakdown,
    chargesAllocation: text.chargesAllocation,
    chargesCommon: text.chargesCommon,
    chargesPrivate: text.chargesPrivate,
    quotities: "85/1000",
    // Two months of rent, which is at or under the cap in all three regions for
    // every type this script samples.
    deposit: 2 * monthlyRent,
    depositAccount: "BE68 5390 0754 7034",
    paymentDay: 5,
    referenceRent: text.referenceRent,
  };
}

/** Every clause the region and type permits, in catalogue order. */
function permittedClauseIds(
  region: LeaseRegion,
  leaseType: LeaseType,
  signingDate: string,
): ClauseId[] {
  return listClauses({ region, leaseType, signingDate })
    .filter((row) => row.verdict !== "void")
    .map((row) => row.clauseId);
}

function leaseParams(
  region: LeaseRegion,
  leaseType: LeaseType,
  language: LetterLanguage,
  allClausesOn: boolean,
): LeaseDocumentParams {
  const dates = datesFor(leaseType);
  const commercial = leaseType === "commercial";
  const selectedClauseIds = allClausesOn
    ? permittedClauseIds(region, leaseType, dates.signingDate)
    : [];
  return {
    region,
    leaseType,
    language,
    landlord: landlordParty(),
    tenants: commercial
      ? [tenantCompany()]
      : [tenantWithGlyphs(), tenantWithoutSecondName()],
    premises: premisesFor(leaseType, language),
    money: moneyFor(region, leaseType, language, allClausesOn),
    signingDate: dates.signingDate,
    startDate: dates.startDate,
    endDate: dates.endDate,
    documentDate: dates.signingDate,
    selectedClauseIds,
    clauseInputs: { inventoryExpertName: INVENTORY_EXPERT },
  };
}

function keyReceiptParams(
  language: LetterLanguage,
  direction: "in" | "out",
): KeyReceiptParams {
  const text = FIXTURE_TEXT[language];
  return {
    // Brussels, because CBL art. 220 adds a sentence the other two regions do
    // not print, so these eight samples show the longest version of the page.
    region: "brussels",
    language,
    landlord: landlordParty(),
    tenants: [tenantWithGlyphs(), tenantWithoutSecondName()],
    premisesAddressLines: ["Lange Leemstraat 7, bus 3", "2018 Antwerpen"],
    direction,
    handoverDate: direction === "in" ? "2027-01-01" : "2035-12-31",
    keys: [
      { description: text.keyFront, count: 2 },
      { description: text.keyCellar, count: 1 },
      { description: text.keyMailbox, count: 2 },
    ],
    meters: [
      { name: text.meterElectricity, index: "14523" },
      { name: text.meterGas, index: "8841" },
      { name: text.meterWater, index: "617" },
    ],
    lockChange: direction === "out" ? "tenant" : "none",
    documentDate: direction === "in" ? "2027-01-01" : "2035-12-31",
  };
}

// ---------------------------------------------------------------------------
// Reading the documents back
// ---------------------------------------------------------------------------

function blockText(block: LetterBlock): string {
  switch (block.kind) {
    case "paragraph":
      return block.text;
    case "heading":
      return block.text;
    case "article":
      return [block.number, block.title, ...block.paragraphs].join("\n");
    case "table":
      return [block.columns.map((column) => column.header), ...block.rows]
        .map((row) => row.join(" | "))
        .join("\n");
    case "amounts":
      return block.rows.map((row) => `${row.label}: ${row.value}`).join("\n");
    case "signature":
      return `${block.closing}\n${block.name}`;
    case "signatureFields":
      return [
        block.intro ?? "",
        ...block.signers.map((signer) => `${signer.roleLabel}: ${signer.name}`),
      ].join("\n");
  }
}

function documentText(document: LetterDocument): string {
  return [document.title, ...document.blocks.map(blockText)].join("\n");
}

/** Every article title the document prints, for the void clause check. */
function articleTitles(document: LetterDocument): string[] {
  return document.blocks
    .filter((block): block is Extract<LetterBlock, { kind: "article" }> =>
      block.kind === "article",
    )
    .map((block) => block.title);
}

// ---------------------------------------------------------------------------
// The catalogues
// ---------------------------------------------------------------------------

function readCatalogue(language: LetterLanguage): Catalogue {
  const raw = readFileSync(join(MESSAGES_DIR, language, "common.json"), "utf-8");
  return JSON.parse(raw) as Catalogue;
}

/** One dotted key out of a catalogue, or null when it is missing or not a string. */
function lookup(catalogue: Catalogue, key: string): string | null {
  let node: unknown = catalogue;
  for (const part of key.split(".")) {
    if (typeof node !== "object" || node === null) return null;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === "string" ? node : null;
}

/** Every leaf key under a dotted prefix, in the order the catalogue holds them. */
function leafKeys(catalogue: Catalogue, prefix: string): string[] {
  let node: unknown = catalogue;
  for (const part of prefix.split(".")) {
    if (typeof node !== "object" || node === null) return [];
    node = (node as Record<string, unknown>)[part];
  }
  const out: string[] = [];
  const walk = (value: unknown, path: string): void => {
    if (typeof value === "string") {
      out.push(path);
      return;
    }
    if (typeof value === "object" && value !== null) {
      for (const [name, child] of Object.entries(value)) {
        walk(child, `${path}.${name}`);
      }
    }
  };
  walk(node, prefix);
  return out;
}

/**
 * The screen texts this phase added after the owner approved the UI contract.
 *
 * The three group prefixes are read out of the English catalogue rather than
 * listed one by one, so a key added to a group later cannot slip past the
 * review by not being on a hand-written list.
 */
function uiAdditionKeys(english: Catalogue): string[] {
  return [
    ...leafKeys(english, "signing.particulars"),
    "signing.send.annexNote",
    "signing.documents.waitingToSend",
    "signing.documents.discardButton",
    "signing.documents.discardConfirmTitle",
    "signing.documents.discardConfirmBody",
    "signing.documents.undelivered",
    "signing.documents.incompleteDraft",
    "signing.documents.sendingSlow",
    "signing.errors.MISSING_PARTICULARS",
    "signing.errors.DEPOSIT_OVER_CAP",
    "signing.errors.CLAUSE_VOID",
    "signing.errors.RECIPIENT_MISSING_EMAIL",
    "signing.errors.DOCUMENT_IN_FLIGHT",
    "signing.errors.NOT_CONNECTED",
    "signing.errors.PROVIDER_DOCUMENT_GONE",
    "signing.errors.SEND_FORBIDDEN",
    ...leafKeys(english, "signing.region"),
    ...leafKeys(english, "signing.role"),
  ];
}

// ---------------------------------------------------------------------------
// The review files
// ---------------------------------------------------------------------------

const VERDICT_LABEL: Record<string, string> = {
  enforceable: "enforceable",
  permitted_unenforceable: "permitted but unenforceable",
  void: "void, never printed",
  not_offered: "not offered for this lease type",
};

const VERDICT_CODE: Record<string, string> = {
  enforceable: "E",
  permitted_unenforceable: "PU",
  void: "VOID",
  not_offered: "n/a",
};

const TYPE_LABEL: Record<LeaseType, string> = {
  residential_short: "short",
  residential_long: "long",
  residential_lifetime: "lifetime",
  student: "student",
  commercial: "commercial",
};

const REGION_LABEL: Record<LeaseRegion, string> = {
  flanders: "Flanders",
  wallonia: "Wallonia",
  brussels: "Brussels",
};

const LANGUAGE_LABEL: Record<LetterLanguage, string> = {
  nl: "Dutch",
  fr: "French",
  de: "German",
  en: "English",
};

function verdictOf(
  clauseId: ClauseId,
  region: LeaseRegion,
  leaseType: LeaseType,
): string {
  return clauseVerdict(clauseId, {
    region,
    leaseType,
    signingDate: datesFor(leaseType).signingDate,
  });
}

/** True when this region never prints the clause, whatever the lease type. */
function neverPrinted(clauseId: ClauseId, region: LeaseRegion): boolean {
  return SAMPLED_TYPES.every((leaseType) => {
    const verdict = verdictOf(clauseId, region, leaseType);
    return verdict === "void" || verdict === "not_offered";
  });
}

function pad(value: string, width: number): string {
  return value.length >= width ? value : value + " ".repeat(width - value.length);
}

/** The language neutral verdict matrix: 14 clauses by 15 configurations. */
function verdictsText(): string {
  const lines: string[] = [
    "Optional clause verdicts: 14 clauses by 15 region and lease type pairs",
    "",
    "Drafted from statute research by Claude. No lawyer has read them.",
    "The reasons shown to the landlord and the clause wording itself are in the",
    "twelve clauses.txt files, one per region and language.",
    "",
    "Legend:",
    "  E     the statute permits it and a court would apply it",
    "  PU    it may be printed and often is, but it will not be upheld against",
    "        the tenant; it works as a statement of intent",
    "  VOID  the regional statute forbids the deviation, so the generator",
    "        refuses to print it in that configuration",
    "  n/a   not offered for that lease type at all",
    "",
  ];

  const idWidth = Math.max(...CLAUSE_IDS.map((id) => id.length)) + 2;
  for (const region of LEASE_REGIONS) {
    lines.push(`${REGION_LABEL[region]}`);
    lines.push(
      pad("clause", idWidth) +
        SAMPLED_TYPES.map((leaseType) => pad(TYPE_LABEL[leaseType], 12)).join(""),
    );
    lines.push("-".repeat(idWidth + 12 * SAMPLED_TYPES.length));
    for (const clauseId of CLAUSE_IDS) {
      lines.push(
        pad(clauseId, idWidth) +
          SAMPLED_TYPES.map((leaseType) =>
            pad(VERDICT_CODE[verdictOf(clauseId, region, leaseType)] ?? "?", 12),
          ).join(""),
      );
    }
    lines.push("");
  }

  lines.push("Rulings this research is least sure of (the lawyer questions)");
  lines.push("");
  for (const region of LEASE_REGIONS) {
    for (const clauseId of CLAUSE_IDS) {
      for (const leaseType of SAMPLED_TYPES) {
        const ruling = clauseRuling(clauseId, {
          region,
          leaseType,
          signingDate: datesFor(leaseType).signingDate,
        });
        if (ruling.confidence !== "LOW") continue;
        lines.push(
          `${REGION_LABEL[region]}, ${TYPE_LABEL[leaseType]}, ${clauseId}: ${
            VERDICT_LABEL[ruling.verdict] ?? ruling.verdict
          }`,
        );
        lines.push(`  ${ruling.basis}`);
        lines.push("");
      }
    }
  }
  return lines.join("\n");
}

/** The clause wording and the landlord's reason, for one region and language. */
function clausesText(
  region: LeaseRegion,
  language: LetterLanguage,
  catalogue: Catalogue,
  failures: string[],
): string {
  const lines: string[] = [
    `Optional clauses: ${REGION_LABEL[region]}, in ${LANGUAGE_LABEL[language]}`,
    "",
    "For each of the 14 clauses: the name and the reason the landlord reads",
    "beside the toggle, the verdict per lease type, and the clause as it prints",
    "in this language. A clause this region never prints is listed with its",
    "verdict and without its wording.",
    "",
  ];

  CLAUSE_IDS.forEach((clauseId, index) => {
    const name = lookup(catalogue, `signing.clauses.name.${clauseId}`);
    const reason = lookup(
      catalogue,
      `signing.clauses.reason.${clauseId}.${region}`,
    );
    if (name === null || name.trim() === "") {
      failures.push(`signing.clauses.name.${clauseId} is missing from ${language}`);
    }
    if (reason === null || reason.trim() === "") {
      failures.push(
        `signing.clauses.reason.${clauseId}.${region} is missing from ${language}`,
      );
    }

    lines.push(`[${index + 1} of ${CLAUSE_IDS.length}] ${clauseId}`);
    lines.push(`  Name the landlord sees: ${name ?? "(missing)"}`);
    lines.push(`  Reason the landlord sees: ${reason ?? "(missing)"}`);
    lines.push("  Verdict per lease type:");
    for (const leaseType of SAMPLED_TYPES) {
      const verdict = verdictOf(clauseId, region, leaseType);
      lines.push(
        `    ${pad(TYPE_LABEL[leaseType], 12)}${VERDICT_LABEL[verdict] ?? verdict}`,
      );
    }

    if (neverPrinted(clauseId, region)) {
      lines.push(
        "  This clause is never printed in this region, in any lease type, so",
      );
      lines.push("  its wording is left out of this file on purpose.");
      lines.push("");
      return;
    }

    const entry = clauseText(clauseId, region, language, {
      inventoryExpertName: INVENTORY_EXPERT,
    });
    lines.push("  Clause as it prints:");
    lines.push(`    ${entry.title}`);
    for (const paragraph of entry.paragraphs) {
      lines.push(`      ${paragraph}`);
    }
    lines.push("");
  });

  return lines.join("\n");
}

/** The checklist the owner answers from. */
function reviewText(outDir: string): string {
  const lines: string[] = [
    "Lease and clause review: what we need from you",
    "",
    `Everything below is in ${outDir}.`,
    "All of it was drafted from statute research by Claude. No lawyer has read it.",
    "Until you approve a region and language pair, no generated lease in that",
    "region and language should go to a real tenant.",
    "",
    "What is here",
    "",
    "  verdicts.txt      the 14 optional clauses by 15 region and lease type",
    "                    pairs, with the verdict in each cell. Language neutral.",
    "  <region>/<lang>/  one folder per region and language, twelve in all. Each",
    "                    holds nine lease PDFs (three residential types and the",
    "                    student lease, once with every permitted clause on and",
    "                    once with none, plus the commercial lease) and",
    "                    clauses.txt with the clause wording and the reason the",
    "                    landlord reads beside each toggle.",
    "  key-receipts/     the key receipt in four languages, both directions.",
    "                    Rendered for Brussels, which prints one sentence more",
    "                    than the other two regions.",
    "  ui-additions.txt  the screen texts this phase added after you approved",
    "                    the UI contract, in all four languages.",
    "",
    "Step 1. Read verdicts.txt and confirm the three verdicts the research set",
    "against the original brief:",
    "",
    "  a blanket pet ban is void in Brussels and only permitted but",
    "  unenforceable in Flanders and Wallonia  .......................... [      ]",
    "  a first year landlord exit is void everywhere, residential and",
    "  student alike  ................................................... [      ]",
    "  a Flemish student lease can carry neither separate charges nor",
    "  tacit renewal  ................................................... [      ]",
    "",
    "Step 2. One decision per region and language pair. Write approved,",
    "corrections (with the clause id or article, the lease type and the new",
    "verdict or wording), not approved, or hold. A pair you do not mention is",
    "recorded as not approved, never as approved by silence. Hold means the",
    "software is changed so that pair cannot be generated at all.",
    "",
  ];

  for (const region of LEASE_REGIONS) {
    for (const language of LANGUAGES) {
      const folder = `${region}/${language}`;
      lines.push(
        `  ${pad(folder, 20)}${pad(
          `${REGION_LABEL[region]} in ${LANGUAGE_LABEL[language]}`,
          26,
        )}[                    ]`,
      );
    }
  }

  lines.push("");
  lines.push("Step 3. The four open questions. Each needs one of: ship as drafted,");
  lines.push("change to (say what), or hold until a lawyer answers.");
  lines.push("");
  lines.push(
    "  (a) landlord exit on a lifetime lease. Whether the parties may opt back",
  );
  lines.push(
    "      into the statutory exit grounds on a lifetime lease, or into none at",
  );
  lines.push(
    "      all. Drafted as void for that type. Confidence: low  ......... [      ]",
  );
  lines.push("");
  lines.push(
    "  (b) the smoking clause. Drafted as permitted but unenforceable in all",
  );
  lines.push(
    "      three regions, on the same reasoning as the pet ban. No statute",
  );
  lines.push(
    "      regulates it. Confidence: low  ............................... [      ]",
  );
  lines.push("");
  lines.push(
    "  (c) electronic originals under art. 8.20 of the Civil Code. Whether an",
  );
  lines.push(
    "      electronically signed lease satisfies the multiple originals rule.",
  );
  lines.push(
    "      The lease states the number of originals and every signer is sent",
  );
  lines.push(
    "      the completed file, which mitigates it and does not resolve it  [      ]",
  );
  lines.push("");
  lines.push(
    "  (d) the explanatory annex in Wallonia and Brussels. Answered by you on",
  );
  lines.push(
    "      2026-12-26: ship as drafted, the annex is referenced in the lease,",
  );
  lines.push(
    "      is not part of the electronic document, and is handed over",
  );
  lines.push(
    "      separately by the landlord. Recorded, not re-asked.",
  );
  lines.push("");
  lines.push("Step 4. The commercial lease. It ships in its minimal form, or it is");
  lines.push("switched off until it has been reviewed. Which one?");
  lines.push("");
  lines.push("  commercial lease  ................................................ [      ]");
  lines.push("");
  lines.push("Step 5. ui-additions.txt, one decision for the file: approved, or");
  lines.push("corrections by key and language. One line in it is worth a second look:");
  lines.push("the text shown while Rentular is still confirming a send with Holosign");
  lines.push("appears on most ordinary sends and not only on faults, because Holosign");
  lines.push("sends us no webhook and the confirmation waits for the next");
  lines.push("reconciliation run.");
  lines.push("");
  lines.push("  added screen texts  .............................................. [      ]");
  lines.push("");
  lines.push("Reply with the twelve decisions, the answers to (a), (b) and (c), the");
  lines.push("commercial decision and the decision on the added screen texts.");
  return lines.join("\n");
}

/** Every added screen text, key by key, with its four values under each other. */
function uiAdditionsText(
  catalogues: Record<LetterLanguage, Catalogue>,
  failures: string[],
): string {
  const keys = uiAdditionKeys(catalogues.en);
  const lines: string[] = [
    "Screen texts added after the UI contract was approved",
    "",
    `${keys.length} keys, each in all four languages. These are the texts this`,
    "phase added beyond the approved UI contract: the questions the send dialog",
    "asks for the legally required particulars, the note about the explanatory",
    "annex, the texts for a document that is waiting, incomplete, slow to",
    "confirm or could not be emailed, the region and role names, and the newer",
    "error messages.",
    "",
    "One of them is worth a second look. The line shown while Rentular is still",
    "confirming a send with Holosign appears on most ordinary sends, not only on",
    "faults, because Holosign sends us no webhook and the confirmation waits for",
    "the next reconciliation run.",
    "",
  ];

  for (const key of keys) {
    lines.push(key);
    for (const language of LANGUAGES) {
      const value = lookup(catalogues[language], key);
      if (value === null || value.trim() === "") {
        failures.push(`${key} has no value in the ${language} catalogue`);
        lines.push(`  ${language}: (missing)`);
        continue;
      }
      lines.push(`  ${language}: ${value}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Writing and checking
// ---------------------------------------------------------------------------

function writeText(path: string, content: string, failures: string[]): void {
  if (DASHES.test(content)) {
    failures.push(`${path} contains an em dash or an en dash`);
  }
  writeFileSync(path, content, "utf-8");
}

function describeRefusal(result: Exclude<DocumentBuildResult, { ok: true }>): string {
  switch (result.code) {
    case "MISSING_PARTICULARS":
      return `MISSING_PARTICULARS (${result.missing.join(", ")})`;
    case "DEPOSIT_OVER_CAP":
      return `DEPOSIT_OVER_CAP (cap ${result.capMonths} months)`;
    case "CLAUSE_VOID":
      return `CLAUSE_VOID (${result.clauseIds.join(", ")})`;
  }
}

function buildLease(params: LeaseDocumentParams): DocumentBuildResult {
  if (params.leaseType === "student") return buildStudentLease(params);
  if (params.leaseType === "commercial") return buildCommercialLease(params);
  return buildResidentialLease(params);
}

/** Render one document, write it, and check everything checkable about it. */
async function writePdf(
  path: string,
  label: string,
  document: LetterDocument,
  signerCount: number,
  failures: string[],
): Promise<void> {
  const text = documentText(document);
  if (DASHES.test(text)) {
    failures.push(`${label} contains an em dash or an en dash`);
  }

  const { bytes, anchors, pageCount } = await renderSignableLetterPdf(document);
  writeFileSync(path, bytes);

  if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") {
    failures.push(`${label} has no %PDF- header`);
  }
  if (bytes.length >= MAX_PDF_BYTES) {
    failures.push(`${label} is ${bytes.length} bytes, over the ${MAX_PDF_BYTES} limit`);
  }
  if (anchors.length !== signerCount) {
    failures.push(
      `${label} placed ${anchors.length} signature boxes for ${signerCount} signers`,
    );
  }
  try {
    assertFieldsWithinPage(holosignFieldsFrom(anchors), pageCount);
  } catch (err) {
    failures.push(`${label}: ${(err as Error).message}`);
  }
}

/** No clause this configuration refuses may have reached the document. */
function checkNoVoidClause(
  label: string,
  params: LeaseDocumentParams,
  result: Extract<DocumentBuildResult, { ok: true }>,
  failures: string[],
): void {
  const titles = new Set(articleTitles(result.document));
  for (const clauseId of CLAUSE_IDS) {
    const verdict = verdictOf(clauseId, params.region, params.leaseType);
    if (verdict !== "void" && verdict !== "not_offered") continue;
    if (result.printedClauseIds.includes(clauseId)) {
      failures.push(`${label} printed ${clauseId}, which is ${verdict} here`);
    }
    const title = clauseText(clauseId, params.region, params.language, {
      inventoryExpertName: INVENTORY_EXPERT,
    }).title;
    if (titles.has(title)) {
      failures.push(
        `${label} carries the article "${title}" of ${clauseId}, which is ${verdict} here`,
      );
    }
  }
}

async function main(): Promise<void> {
  const outDir = process.argv[2] || join(tmpdir(), "rentular-lease-samples");
  const failures: string[] = [];

  const catalogues = {
    nl: readCatalogue("nl"),
    fr: readCatalogue("fr"),
    de: readCatalogue("de"),
    en: readCatalogue("en"),
  } satisfies Record<LetterLanguage, Catalogue>;

  mkdirSync(outDir, { recursive: true });

  let leasePdfs = 0;
  const clauseFiles = new Map<string, string>();

  for (const region of LEASE_REGIONS) {
    for (const language of LANGUAGES) {
      const folder = join(outDir, region, language);
      mkdirSync(folder, { recursive: true });

      for (const leaseType of SAMPLED_TYPES) {
        const variants: Array<{ allOn: boolean; name: string }> =
          leaseType === "commercial"
            ? [{ allOn: false, name: "commercial.pdf" }]
            : [
                { allOn: true, name: `${leaseType}-all-clauses.pdf` },
                { allOn: false, name: `${leaseType}-no-clauses.pdf` },
              ];

        for (const variant of variants) {
          const params = leaseParams(region, leaseType, language, variant.allOn);
          const label = `${region}/${language}/${variant.name}`;
          const result = buildLease(params);
          if (!result.ok) {
            failures.push(`${label} was refused: ${describeRefusal(result)}`);
            continue;
          }
          checkNoVoidClause(label, params, result, failures);
          await writePdf(
            join(folder, variant.name),
            label,
            result.document,
            params.tenants.length + 1,
            failures,
          );
          leasePdfs++;
        }
      }

      const clauses = clausesText(region, language, catalogues[language], failures);
      writeText(join(folder, "clauses.txt"), clauses, failures);
      clauseFiles.set(`${region}/${language}`, clauses);

      const written = readdirSync(folder);
      const pdfCount = written.filter((name) => name.endsWith(".pdf")).length;
      if (pdfCount !== LEASES_PER_FOLDER) {
        failures.push(
          `${region}/${language} holds ${pdfCount} lease PDFs, expected ${LEASES_PER_FOLDER}`,
        );
      }
      if (clauses.trim() === "") {
        failures.push(`${region}/${language}/clauses.txt is empty`);
      }
      for (const clauseId of CLAUSE_IDS) {
        if (!clauses.includes(clauseId)) {
          failures.push(`${region}/${language}/clauses.txt does not name ${clauseId}`);
        }
      }
    }
  }

  // Two regions reading the same in one language would mean a region's own
  // statute never made it into the wording.
  for (const language of LANGUAGES) {
    for (let i = 0; i < LEASE_REGIONS.length; i++) {
      for (let j = i + 1; j < LEASE_REGIONS.length; j++) {
        const one = `${LEASE_REGIONS[i]}/${language}`;
        const two = `${LEASE_REGIONS[j]}/${language}`;
        if (clauseFiles.get(one) === clauseFiles.get(two)) {
          failures.push(`${one}/clauses.txt and ${two}/clauses.txt are identical`);
        }
      }
    }
  }

  const receiptDir = join(outDir, "key-receipts");
  mkdirSync(receiptDir, { recursive: true });
  let receiptPdfs = 0;
  for (const language of LANGUAGES) {
    for (const direction of ["in", "out"] as const) {
      const params = keyReceiptParams(language, direction);
      const label = `key-receipts/key-receipt-${language}-${direction}.pdf`;
      const result = buildKeyReceipt(params);
      if (!result.ok) {
        failures.push(`${label} was refused: ${result.missing.join(", ")}`);
        continue;
      }
      await writePdf(
        join(receiptDir, `key-receipt-${language}-${direction}.pdf`),
        label,
        result.document,
        params.tenants.length + 1,
        failures,
      );
      receiptPdfs++;
    }
  }

  writeText(join(outDir, "verdicts.txt"), verdictsText(), failures);
  writeText(join(outDir, "REVIEW.txt"), reviewText(outDir), failures);
  writeText(
    join(outDir, "ui-additions.txt"),
    uiAdditionsText(catalogues, failures),
    failures,
  );

  if (clauseFiles.size !== FOLDER_COUNT) {
    failures.push(`${clauseFiles.size} region and language folders, expected ${FOLDER_COUNT}`);
  }
  if (leasePdfs !== FOLDER_COUNT * LEASES_PER_FOLDER) {
    failures.push(
      `${leasePdfs} lease PDFs, expected ${FOLDER_COUNT * LEASES_PER_FOLDER}`,
    );
  }
  if (receiptPdfs !== KEY_RECEIPT_COUNT) {
    failures.push(`${receiptPdfs} key receipt PDFs, expected ${KEY_RECEIPT_COUNT}`);
  }

  if (failures.length > 0) {
    for (const failure of failures) console.error(`[LeaseSample] ${failure}`);
    console.error(`FAIL: ${failures.length} problems in the lease samples`);
    process.exitCode = 1;
    return;
  }

  console.log(`[LeaseSample] out dir: ${outDir}`);
  console.log(
    `[LeaseSample] folders: ${clauseFiles.size}, lease PDFs: ${leasePdfs}, key receipt PDFs: ${receiptPdfs}`,
  );
}

main().catch((err) => {
  console.error("[LeaseSample] threw:", err);
  console.error("FAIL: the lease samples could not be written");
  process.exit(1);
});
