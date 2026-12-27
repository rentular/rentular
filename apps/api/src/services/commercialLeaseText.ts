/**
 * The words of a commercial lease, deliberately minimal.
 *
 * This module is pure: no database, no PDF renderer, no filesystem, no clock.
 * Every fact a document states arrives as a parameter, the document date
 * included, so the same stored inputs always produce the same document.
 *
 * ## Why this document is short, and says so
 *
 * The commercial lease is the least researched type in scope, and the research
 * says so in as many words (14-RESEARCH.md, open question 2):
 *
 * - **Verified:** the Flemish decree of 17 June 2016 on short-term commercial
 *   leases, and the federal registration rules (four months, 0.2 per cent of
 *   the rent and charges over the term, with a minimum of 50 EUR, and a
 *   commercial lease of more than nine years by notarial deed).
 * - **Not verified:** the Handelshuurwet of 30 April 1951 itself. Sources in
 *   the research session disagreed on the triennial notice periods, and the
 *   Walloon and Brussels short-term regimes were only confirmed to exist.
 *
 * So this document states what the parties agreed and what the registration
 * rules require, and nothing else. It states **no notice period and no renewal
 * right**, because a signed lease asserting a rule nobody could source is worse
 * than a lease that leaves the question to the law. It offers **no optional
 * clause**: `listClauses` returns nothing for a commercial lease, so any
 * selected id is refused with `CLAUSE_VOID`.
 *
 * It carries no region dimension either. The three regional housing statutes do
 * not reach a commercial lease, and the one regional commercial regime the
 * research verified is Flemish and short-term, which this document does not
 * invoke. A per-region wording would be three copies of the same sentences
 * pretending to a difference that was never sourced.
 *
 * A lease whose start to end span runs past nine years is refused with
 * `lease.commercialTermOverNineYears`: such a lease needs a notarial deed and
 * cannot be produced as a private electronic deed at all.
 *
 * The owner decides in plan 14-20 whether the commercial lease ships in this
 * form or is switched off.
 */

import {
  formatEur,
  formatLongDate,
  type LetterLanguage,
} from "../lib/belgianFormat";
import type { LetterBlock, LetterDocument } from "../lib/letterDocument";
import { selectPrintableClauses, type ClauseId } from "./leaseClauses";
import type {
  DocumentBuildResult,
  LeaseDocumentParams,
  LeaseParty,
} from "./leaseDocumentTypes";
import { depositCapMonths, listParticulars } from "./leaseParticulars";

/** One numbered article: its title and the paragraphs under it. */
export interface CommercialLeaseArticle {
  title: string;
  paragraphs: string[];
}

/** The key that refuses a commercial lease needing a notarial deed. */
export const COMMERCIAL_TERM_OVER_NINE_YEARS =
  "lease.commercialTermOverNineYears";

/** Nine years, the point at which a commercial lease needs a notarial deed. */
const NOTARIAL_DEED_FROM_MONTHS = 108;

/** The registration duty on a lease that is not purely residential. */
const REGISTRATION_MINIMUM_EUR = 50;

interface CommercialLeaseCopy {
  documentTitle: string;
  articleLabel: string;
  signatureIntro: string;
  roleLandlord: string;
  roleTenant: string;

  partiesTitle: string;
  landlordIs: (identity: string) => string;
  tenantIs: (identity: string) => string;
  identityPerson: (name: string, address: string) => string;
  identityCompany: (
    company: string,
    office: string,
    enterpriseNumber: string,
  ) => string;

  premisesTitle: string;
  premisesParagraphs: (address: string, description: string) => string[];

  activityTitle: string;
  activityParagraphs: (activity: string) => string[];

  termTitle: string;
  termParagraphs: (start: string, end: string | null) => string[];

  rentTitle: string;
  rentParagraphs: (rent: string, day: string) => string[];

  chargesTitle: string;
  chargesParagraphs: (amount: string | null) => string[];

  inventoryTitle: string;
  inventoryParagraphs: string[];

  registrationTitle: string;
  registrationParagraphs: (minimum: string) => string[];

  closingTitle: string;
  closingParagraphs: (originals: string) => string[];
}

const COMMERCIAL_LEASE_COPY: Record<LetterLanguage, CommercialLeaseCopy> = {
  nl: {
    documentTitle: "Handelshuurovereenkomst",
    articleLabel: "Artikel",
    signatureIntro: "De partijen ondertekenen deze overeenkomst hieronder.",
    roleLandlord: "Verhuurder",
    roleTenant: "Huurder",

    partiesTitle: "Partijen",
    landlordIs: (identity) => `Verhuurder: ${identity}.`,
    tenantIs: (identity) => `Huurder: ${identity}.`,
    identityPerson: (name, address) => `${name}, wonend te ${address}`,
    identityCompany: (company, office, enterpriseNumber) =>
      `${company}, met maatschappelijke zetel te ${office}, ondernemingsnummer ${enterpriseNumber}`,

    premisesTitle: "Het gehuurde goed",
    premisesParagraphs: (address, description) => [
      `De verhuurder verhuurt aan de huurder het goed gelegen te ${address}.`,
      `De verhuurde ruimten en delen zijn: ${description}.`,
    ],

    activityTitle: "Toegelaten activiteit",
    activityParagraphs: (activity) => [
      `De huurder mag in het gehuurde goed de volgende activiteit uitoefenen: ${activity}.`,
      "Een andere bestemming vereist het voorafgaande schriftelijke akkoord van de verhuurder.",
    ],

    termTitle: "Duur",
    termParagraphs: (start, end) => [
      end === null
        ? `De overeenkomst gaat in op ${start}.`
        : `De overeenkomst gaat in op ${start} en eindigt op ${end}.`,
      "Deze overeenkomst legt geen opzeggingstermijn vast en regelt het recht op hernieuwing niet. Daarvoor geldt de wetgeving die op de handelshuur van toepassing is.",
      "Een handelshuurovereenkomst van meer dan negen jaar moet bij notariële akte worden gesloten. Deze overeenkomst wordt daarom niet voor een langere duur opgemaakt.",
    ],

    rentTitle: "Huurprijs",
    rentParagraphs: (rent, day) => [
      `De huurprijs bedraagt ${rent} per maand.`,
      `De huurder betaalt de huurprijs uiterlijk op dag ${day} van elke maand, voor de maand waarop ze betrekking heeft.`,
    ],

    chargesTitle: "Kosten en lasten",
    chargesParagraphs: (amount) =>
      amount === null
        ? ["Er zijn geen kosten verschuldigd bovenop de huurprijs."]
        : [`De kosten en lasten bedragen ${amount} per maand.`],

    inventoryTitle: "Plaatsbeschrijving",
    inventoryParagraphs: [
      "Partijen maken bij de intrede een omstandige plaatsbeschrijving op tegenspraak en voor gezamenlijke rekening.",
      "De plaatsbeschrijving wordt aan deze overeenkomst gehecht en samen met haar geregistreerd.",
    ],

    registrationTitle: "Registratie",
    registrationParagraphs: (minimum) => [
      "Deze overeenkomst wordt geregistreerd binnen vier maanden na de ondertekening. Dat is de termijn voor een huurovereenkomst die niet uitsluitend voor bewoning dient.",
      `Het registratierecht bedraagt 0,2 % van het totaal van de huurprijs en de lasten over de hele duur van de overeenkomst, met een minimum van ${minimum}.`,
      "De registratie gebeurt digitaal via MyRent.",
    ],

    closingTitle: "Ondertekening en originelen",
    closingParagraphs: (originals) => [
      `Van deze overeenkomst worden ${originals} elektronische originelen opgemaakt, een voor elke partij. Elke partij ontvangt het volledig ondertekende document.`,
      "De partijen ondertekenen elektronisch met een geavanceerde elektronische handtekening.",
    ],
  },

  fr: {
    documentTitle: "Bail commercial",
    articleLabel: "Article",
    signatureIntro: "Les parties signent le présent bail ci-dessous.",
    roleLandlord: "Bailleur",
    roleTenant: "Preneur",

    partiesTitle: "Parties",
    landlordIs: (identity) => `Bailleur: ${identity}.`,
    tenantIs: (identity) => `Preneur: ${identity}.`,
    // Worded so no French past participle has to agree with the tenant: a
    // lease carries no gender, so "domicilié"/"né" printed masculine for
    // everyone. Matches the residential leases.
    identityPerson: (name, address) =>
      `${name}, ayant son domicile à ${address}`,
    identityCompany: (company, office, enterpriseNumber) =>
      `${company}, dont le siège est établi à ${office}, numéro d'entreprise ${enterpriseNumber}`,

    premisesTitle: "Le bien loué",
    premisesParagraphs: (address, description) => [
      `Le bailleur donne en location au preneur le bien situé ${address}.`,
      `Les pièces et parties louées sont: ${description}.`,
    ],

    activityTitle: "Activité autorisée",
    activityParagraphs: (activity) => [
      `Le preneur peut exercer dans le bien loué l'activité suivante: ${activity}.`,
      "Toute autre affectation requiert l'accord écrit préalable du bailleur.",
    ],

    termTitle: "Durée",
    termParagraphs: (start, end) => [
      end === null
        ? `Le bail prend cours le ${start}.`
        : `Le bail prend cours le ${start} et se termine le ${end}.`,
      "Le présent bail ne fixe pas de délai de préavis et ne règle pas le droit au renouvellement. Ces questions relèvent de la législation applicable au bail commercial.",
      "Un bail commercial de plus de neuf ans doit être conclu par acte notarié. Le présent bail n'est dès lors pas établi pour une durée plus longue.",
    ],

    rentTitle: "Loyer",
    rentParagraphs: (rent, day) => [
      `Le loyer s'élève à ${rent} par mois.`,
      `Le preneur paie le loyer au plus tard le jour ${day} de chaque mois, pour le mois auquel il se rapporte.`,
    ],

    chargesTitle: "Charges",
    chargesParagraphs: (amount) =>
      amount === null
        ? ["Aucune charge n'est due en plus du loyer."]
        : [`Les charges s'élèvent à ${amount} par mois.`],

    inventoryTitle: "État des lieux",
    inventoryParagraphs: [
      "Les parties dressent à l'entrée un état des lieux détaillé, contradictoirement et à frais communs.",
      "L'état des lieux est annexé au présent bail et enregistré avec lui.",
    ],

    registrationTitle: "Enregistrement",
    registrationParagraphs: (minimum) => [
      "Le présent bail est enregistré dans les quatre mois de la signature. C'est le délai qui vaut pour un bail qui ne porte pas exclusivement sur une habitation.",
      `Le droit d'enregistrement s'élève à 0,2 % du total du loyer et des charges sur toute la durée du bail, avec un minimum de ${minimum}.`,
      "L'enregistrement se fait par voie numérique via MyRent.",
    ],

    closingTitle: "Signature et originaux",
    closingParagraphs: (originals) => [
      `Il est établi ${originals} originaux électroniques du présent bail, un par partie. Chaque partie reçoit le document intégralement signé.`,
      "Les parties signent par voie électronique au moyen d'une signature électronique avancée.",
    ],
  },

  de: {
    documentTitle: "Geschäftsmietvertrag",
    articleLabel: "Artikel",
    signatureIntro: "Die Parteien unterzeichnen diesen Vertrag nachstehend.",
    roleLandlord: "Vermieter",
    roleTenant: "Mieter",

    partiesTitle: "Parteien",
    landlordIs: (identity) => `Vermieter: ${identity}.`,
    tenantIs: (identity) => `Mieter: ${identity}.`,
    identityPerson: (name, address) => `${name}, wohnhaft in ${address}`,
    identityCompany: (company, office, enterpriseNumber) =>
      `${company}, mit Gesellschaftssitz in ${office}, Unternehmensnummer ${enterpriseNumber}`,

    premisesTitle: "Die Mietsache",
    premisesParagraphs: (address, description) => [
      `Der Vermieter vermietet dem Mieter das Objekt in ${address}.`,
      `Vermietet sind folgende Räume und Teile: ${description}.`,
    ],

    activityTitle: "Zulässige Tätigkeit",
    activityParagraphs: (activity) => [
      `Der Mieter darf in der Mietsache folgende Tätigkeit ausüben: ${activity}.`,
      "Jede andere Zweckbestimmung bedarf der vorherigen schriftlichen Zustimmung des Vermieters.",
    ],

    termTitle: "Dauer",
    termParagraphs: (start, end) => [
      end === null
        ? `Der Vertrag beginnt am ${start}.`
        : `Der Vertrag beginnt am ${start} und endet am ${end}.`,
      "Dieser Vertrag legt keine Kündigungsfrist fest und regelt das Recht auf Erneuerung nicht. Dafür gilt die auf den Geschäftsmietvertrag anwendbare Gesetzgebung.",
      "Ein Geschäftsmietvertrag von mehr als neun Jahren muss durch notarielle Urkunde geschlossen werden. Dieser Vertrag wird daher nicht für eine längere Dauer erstellt.",
    ],

    rentTitle: "Miete",
    rentParagraphs: (rent, day) => [
      `Die Miete beträgt ${rent} pro Monat.`,
      `Der Mieter zahlt die Miete spätestens am Tag ${day} jedes Monats, für den Monat, auf den sie sich bezieht.`,
    ],

    chargesTitle: "Kosten und Lasten",
    chargesParagraphs: (amount) =>
      amount === null
        ? ["Zusätzlich zur Miete sind keine Kosten geschuldet."]
        : [`Die Kosten und Lasten betragen ${amount} pro Monat.`],

    inventoryTitle: "Bestandsaufnahme",
    inventoryParagraphs: [
      "Die Parteien erstellen beim Einzug eine ausführliche Bestandsaufnahme im Beisein beider Parteien und auf gemeinsame Kosten.",
      "Die Bestandsaufnahme wird dem Vertrag angeheftet und zusammen mit ihm registriert.",
    ],

    registrationTitle: "Registrierung",
    registrationParagraphs: (minimum) => [
      "Dieser Vertrag wird binnen vier Monaten nach der Unterzeichnung registriert. Das ist die Frist für einen Mietvertrag, der nicht ausschließlich dem Wohnen dient.",
      `Die Registrierungsgebühr beträgt 0,2 % der Summe aus Miete und Lasten über die gesamte Vertragsdauer, mit einem Mindestbetrag von ${minimum}.`,
      "Die Registrierung erfolgt digital über MyRent.",
    ],

    closingTitle: "Unterzeichnung und Originale",
    closingParagraphs: (originals) => [
      `Von diesem Vertrag werden ${originals} elektronische Originale erstellt, eines für jede Partei. Jede Partei erhält das vollständig unterzeichnete Dokument.`,
      "Die Parteien unterzeichnen elektronisch mit einer fortgeschrittenen elektronischen Signatur.",
    ],
  },

  en: {
    documentTitle: "Commercial lease",
    articleLabel: "Article",
    signatureIntro: "The parties sign this lease below.",
    roleLandlord: "Landlord",
    roleTenant: "Tenant",

    partiesTitle: "Parties",
    landlordIs: (identity) => `Landlord: ${identity}.`,
    tenantIs: (identity) => `Tenant: ${identity}.`,
    identityPerson: (name, address) => `${name}, domiciled at ${address}`,
    identityCompany: (company, office, enterpriseNumber) =>
      `${company}, with its registered office at ${office}, enterprise number ${enterpriseNumber}`,

    premisesTitle: "The let property",
    premisesParagraphs: (address, description) => [
      `The landlord lets to the tenant the property at ${address}.`,
      `The rooms and parts let are: ${description}.`,
    ],

    activityTitle: "Permitted activity",
    activityParagraphs: (activity) => [
      `The tenant may carry on the following activity in the let property: ${activity}.`,
      "Any other use requires the landlord's prior written consent.",
    ],

    termTitle: "Term",
    termParagraphs: (start, end) => [
      end === null
        ? `The lease starts on ${start}.`
        : `The lease starts on ${start} and ends on ${end}.`,
      "This lease sets no notice period and does not regulate any renewal right. Those questions fall under the legislation applicable to commercial leases.",
      "A commercial lease of more than nine years must be concluded by notarial deed. This lease is therefore not drawn up for a longer term.",
    ],

    rentTitle: "Rent",
    rentParagraphs: (rent, day) => [
      `The rent is ${rent} per month.`,
      `The tenant pays the rent by day ${day} of each month at the latest, for the month it relates to.`,
    ],

    chargesTitle: "Costs and charges",
    chargesParagraphs: (amount) =>
      amount === null
        ? ["No charges are due on top of the rent."]
        : [`The costs and charges are ${amount} per month.`],

    inventoryTitle: "Inventory of the premises",
    inventoryParagraphs: [
      "On entry the parties draw up a detailed inventory, contradictorily and at joint cost.",
      "The inventory is annexed to this lease and registered with it.",
    ],

    registrationTitle: "Registration",
    registrationParagraphs: (minimum) => [
      "This lease is registered within four months of signature. That is the deadline for a lease that does not relate exclusively to housing.",
      `The registration duty is 0.2 % of the total of the rent and the charges over the whole term of the lease, with a minimum of ${minimum}.`,
      "Registration is done digitally through MyRent.",
    ],

    closingTitle: "Signature and originals",
    closingParagraphs: (originals) => [
      `${originals} electronic originals of this lease are drawn up, one for each party. Each party receives the fully signed document.`,
      "The parties sign electronically with an advanced electronic signature.",
    ],
  },
};

function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

/**
 * A YYYY-MM-DD date a number of months later, with the day clamped.
 *
 * Deliberately a local copy rather than an import from the student lease
 * module: the two documents stay independent so one can be changed or switched
 * off without touching the other.
 */
function addMonths(iso: string, months: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  const total = Number(m[1]) * 12 + (Number(m[2]) - 1) + months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const day = Math.min(Number(m[3]), lastDay);
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
}

/** Whether the start to end span runs past a number of months. */
function termExceedsMonths(
  startDate: string,
  endDate: string | null,
  months: number,
): boolean {
  if (endDate === null || endDate === "") return false;
  return endDate >= addMonths(startDate, months);
}

function personName(party: LeaseParty): string {
  const given = [party.firstName, party.secondGivenName ?? ""]
    .map((value) => value.trim())
    .filter((value) => value !== "");
  return [...given, party.lastName.trim()]
    .filter((value) => value !== "")
    .join(" ");
}

function joinLines(lines: string[]): string {
  return lines
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .join(", ");
}

function identity(copy: CommercialLeaseCopy, party: LeaseParty): string {
  if (party.companyName) {
    return copy.identityCompany(
      party.companyName,
      party.domicile ?? joinLines(party.addressLines),
      party.enterpriseNumber ?? "",
    );
  }
  return copy.identityPerson(
    personName(party),
    party.domicile ?? joinLines(party.addressLines),
  );
}

function articlesFor(
  copy: CommercialLeaseCopy,
  params: LeaseDocumentParams,
): CommercialLeaseArticle[] {
  return [
    {
      title: copy.partiesTitle,
      paragraphs: [
        copy.landlordIs(identity(copy, params.landlord)),
        ...params.tenants.map((tenant) =>
          copy.tenantIs(identity(copy, tenant)),
        ),
      ],
    },
    {
      title: copy.premisesTitle,
      paragraphs: copy.premisesParagraphs(
        joinLines(params.premises.addressLines),
        params.premises.description ?? "",
      ),
    },
    {
      title: copy.activityTitle,
      paragraphs: copy.activityParagraphs(
        params.premises.permittedActivity ?? "",
      ),
    },
    {
      title: copy.termTitle,
      paragraphs: copy.termParagraphs(
        formatLongDate(params.startDate, params.language),
        params.endDate ? formatLongDate(params.endDate, params.language) : null,
      ),
    },
    {
      title: copy.rentTitle,
      paragraphs: copy.rentParagraphs(
        formatEur(params.money.monthlyRent),
        String(params.money.paymentDay),
      ),
    },
    {
      title: copy.chargesTitle,
      // No branch on money.chargesType: the billing method is never asked on a
      // commercial lease, so the document states the amount and nothing about
      // how it is settled.
      paragraphs: copy.chargesParagraphs(
        params.money.monthlyCharges > 0
          ? formatEur(params.money.monthlyCharges)
          : null,
      ),
    },
    { title: copy.inventoryTitle, paragraphs: copy.inventoryParagraphs },
    {
      title: copy.registrationTitle,
      paragraphs: copy.registrationParagraphs(
        formatEur(REGISTRATION_MINIMUM_EUR),
      ),
    },
  ];
}

/** Everything the lease still has to be told, plus the nine year refusal. */
function missingParticulars(params: LeaseDocumentParams): string[] {
  const missing = listParticulars(params)
    .filter((descriptor) => descriptor.required)
    .map((descriptor) => descriptor.key);
  if (
    termExceedsMonths(
      params.startDate,
      params.endDate,
      NOTARIAL_DEED_FROM_MONTHS,
    )
  ) {
    missing.push(COMMERCIAL_TERM_OVER_NINE_YEARS);
  }
  return missing;
}

/**
 * The minimal commercial lease in one language, or the reason there is none.
 *
 * The gates run in one order: the mandatory particulars and the nine year
 * refusal, the deposit cap (which `depositCapMonths` returns as null for a
 * commercial lease, so no cap is applied today and a future one would apply
 * here without a change), and the clause selection, which refuses every
 * selected id because the catalogue offers none here.
 */
export function buildCommercialLease(
  params: LeaseDocumentParams,
): DocumentBuildResult {
  if (params.leaseType !== "commercial") {
    throw new Error(
      `buildCommercialLease was given a ${params.leaseType} lease; use the builder for that type`,
    );
  }

  const missing = missingParticulars(params);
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
    params.money.deposit > capMonths * params.money.monthlyRent
  ) {
    return { ok: false, code: "DEPOSIT_OVER_CAP", capMonths };
  }

  const { refused } = selectPrintableClauses(params.selectedClauseIds, {
    region: params.region,
    leaseType: params.leaseType,
    signingDate: params.signingDate,
  });
  if (refused.length > 0) {
    return { ok: false, code: "CLAUSE_VOID", clauseIds: refused };
  }

  const copy = COMMERCIAL_LEASE_COPY[params.language];
  const blocks: LetterBlock[] = [
    { kind: "heading", text: copy.documentTitle, level: 1 },
  ];

  let number = 0;
  const article = (entry: CommercialLeaseArticle): void => {
    number += 1;
    blocks.push({
      kind: "article",
      number: `${copy.articleLabel} ${number}`,
      title: entry.title,
      paragraphs: entry.paragraphs,
    });
  };

  for (const entry of articlesFor(copy, params)) article(entry);
  article({
    title: copy.closingTitle,
    paragraphs: copy.closingParagraphs(String(params.tenants.length + 1)),
  });

  blocks.push({
    kind: "signatureFields",
    intro: copy.signatureIntro,
    signers: [
      ...params.tenants.map((tenant) => ({
        signerKey: tenant.signerKey,
        roleLabel: copy.roleTenant,
        name: tenant.companyName ?? personName(tenant),
      })),
      {
        signerKey: params.landlord.signerKey,
        roleLabel: copy.roleLandlord,
        name: params.landlord.companyName ?? personName(params.landlord),
      },
    ],
  });

  const document: LetterDocument = {
    language: params.language,
    title: copy.documentTitle,
    senderLines: [],
    addresseeLines: [],
    placeAndDate: "",
    subject: copy.documentTitle,
    layout: "contract",
    blocks,
  };

  const printedClauseIds: ClauseId[] = [];
  return { ok: true, document, printedClauseIds };
}
