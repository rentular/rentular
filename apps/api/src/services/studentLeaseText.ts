/**
 * The words of a student lease, written once per region and once per language.
 *
 * This module is pure: no database, no PDF renderer, no filesystem, no clock.
 * Every fact a document states arrives as a parameter, the document date
 * included, so the same stored inputs always produce the same document.
 *
 * ## Why this is not the residential lease with a different heading
 *
 * The three regions run three mutually incompatible student regimes, and the
 * differences are structural rather than verbal:
 *
 * - **Flanders**, Vlaams Woninghuurdecreet Title 3 (arts. 53 to 64). The rent
 *   is an all-in rent (art. 60) that covers the use of the property and all
 *   costs and charges, so a Flemish student lease carries no charges provision
 *   at all. A tacit renewal clause is held not to have been written (art. 63).
 *   The tenant has three enumerated exits (art. 64) and the landlord none.
 * - **Wallonia**, decret du 15 mars 2018 Chapter V (arts. 76 to 84). The term
 *   is one year unless a shorter one is agreed (art. 80). The tenant may leave
 *   on two months notice with an indemnity of three months rent, not after 15
 *   March, with three statutory exceptions (art. 81). The written particulars
 *   of art. 3 par. 1 apply in full: both given names, the domicile, the date
 *   and place of birth, the common and the private charges as two separate
 *   items, the meter arrangement and the PEB certificate.
 * - **Brussels**, Code bruxellois du Logement arts. 253 to 261. The term is
 *   twelve months and never more (art. 256 par. 1). The tenant leaves on two
 *   months notice with no indemnity; the landlord only at expiry on three
 *   months notice. Art. 218 adds the reference rent, the charges list with its
 *   calculation basis, the quotities in a co-ownership and the meter numbers.
 *
 * None of those three documents is a translation of another, so this module
 * imports no sentence from the residential lease modules and writes each
 * region from its own statute.
 *
 * The wording is a draft. The owner approves it before a generated lease
 * reaches a real tenant (plan 14-20).
 */

import {
  formatEur,
  formatLongDate,
  formatShortDate,
  type LetterLanguage,
} from "../lib/belgianFormat";
import type { LetterBlock, LetterDocument } from "../lib/letterDocument";
import { clauseText } from "./leaseClauseText";
import { selectPrintableClauses, type ClauseId } from "./leaseClauses";
import type {
  DocumentBuildResult,
  LeaseDocumentParams,
  LeaseParty,
  LeaseRegion,
} from "./leaseDocumentTypes";
import { depositCapMonths, listParticulars } from "./leaseParticulars";

/** One numbered article of a lease: its title and the paragraphs under it. */
export interface StudentLeaseArticle {
  title: string;
  paragraphs: string[];
}

/** One region and language pair of student lease content. */
export interface StudentLeaseContent {
  title: string;
  /** "Artikel", "Article". The builder appends the number. */
  articleLabel: string;
  optionalClausesHeading: string;
  signatureIntro: string;
  roleLabels: { landlord: string; tenant: string };
  /**
   * The title of the article about the official explanatory annex. A test
   * looks the article up by this title and asserts it claims nothing about the
   * annex being inside the signed file.
   */
  annexArticleTitle: string;
  articles: (params: LeaseDocumentParams) => StudentLeaseArticle[];
  closing: (params: LeaseDocumentParams) => StudentLeaseArticle;
}

/** The key that refuses a Brussels student lease longer than twelve months. */
export const STUDENT_TERM_OVER_TWELVE_MONTHS =
  "lease.studentTermOverTwelveMonths";

/** The Brussels regime of the ordonnance of 4 April 2024. */
const BRUSSELS_NEW_REGIME_FROM = "2024-11-01";

// ---------------------------------------------------------------------------
// Shared, text-free helpers
// ---------------------------------------------------------------------------

function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

/** A YYYY-MM-DD date a number of months later, with the day clamped. */
function addMonths(iso: string, months: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  const total = Number(m[1]) * 12 + (Number(m[2]) - 1) + months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  // Day 0 of the next month is the last day of this one.
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const day = Math.min(Number(m[3]), lastDay);
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
}

/**
 * Whether the start to end span runs past a number of months.
 *
 * A lease from 1 September to 31 August is twelve months, so the comparison is
 * against the first day beyond the span and not against the last day inside it.
 * An open-ended lease has no span to measure and never exceeds.
 */
function termExceedsMonths(
  startDate: string,
  endDate: string | null,
  months: number,
): boolean {
  if (endDate === null || endDate === "") return false;
  return endDate >= addMonths(startDate, months);
}

/** Both given names and the family name, with no gap where one is absent. */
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

function byLanguage<T>(
  copies: Record<LetterLanguage, T>,
  make: (copy: T) => StudentLeaseContent,
): Record<LetterLanguage, StudentLeaseContent> {
  return {
    nl: make(copies.nl),
    fr: make(copies.fr),
    de: make(copies.de),
    en: make(copies.en),
  };
}

// ---------------------------------------------------------------------------
// Flanders: Vlaams Woninghuurdecreet, Title 3
// ---------------------------------------------------------------------------

interface FlandersStudentCopy {
  documentTitle: string;
  articleLabel: string;
  optionalClausesHeading: string;
  signatureIntro: string;
  roleLandlord: string;
  roleTenant: string;

  partiesTitle: string;
  landlordIs: (identity: string) => string;
  tenantIs: (identity: string) => string;
  partiesStatute: string;
  identityBase: (name: string, domicile: string) => string;
  identityRegister: (register: string) => string;
  identityBirth: (date: string, place: string) => string;
  identityCompany: (
    company: string,
    office: string,
    enterpriseNumber: string,
  ) => string;

  premisesTitle: string;
  premisesParagraphs: (address: string, description: string) => string[];

  termTitle: string;
  termParagraphs: (start: string, end: string | null) => string[];

  rentTitle: string;
  rentParagraphs: (rent: string) => string[];

  paymentTitle: string;
  paymentParagraphs: (day: string) => string[];

  depositTitle: string;
  depositParagraphs: (amount: string, account: string | null) => string[];

  inventoryTitle: string;
  inventoryParagraphs: string[];

  tenantExitTitle: string;
  tenantExitParagraphs: string[];

  landlordExitTitle: string;
  landlordExitParagraphs: string[];

  registrationTitle: string;
  registrationParagraphs: string[];

  annexTitle: string;
  annexParagraphs: string[];

  closingTitle: string;
  closingParagraphs: (originals: string) => string[];
}

const FLANDERS_STUDENT_COPY: Record<LetterLanguage, FlandersStudentCopy> = {
  nl: {
    documentTitle: "Studentenhuurovereenkomst (Vlaams Gewest)",
    articleLabel: "Artikel",
    optionalClausesHeading: "Bijkomende bedingen",
    signatureIntro: "De partijen ondertekenen deze overeenkomst hieronder.",
    roleLandlord: "Verhuurder",
    roleTenant: "Huurder",

    partiesTitle: "Partijen",
    landlordIs: (identity) => `Verhuurder: ${identity}.`,
    tenantIs: (identity) => `Huurder: ${identity}.`,
    partiesStatute:
      "Partijen sluiten een studentenhuurovereenkomst onder titel 3 van het Vlaams Woninghuurdecreet van 9 november 2018. Titel 3 is van dwingend recht (artikel 54).",
    identityBase: (name, domicile) => `${name}, wonend te ${domicile}`,
    identityRegister: (register) => `rijksregisternummer ${register}`,
    identityBirth: (date, place) => `geboren op ${date} te ${place}`,
    identityCompany: (company, office, enterpriseNumber) =>
      `${company}, met maatschappelijke zetel te ${office}, ondernemingsnummer ${enterpriseNumber}`,

    premisesTitle: "Het gehuurde goed",
    premisesParagraphs: (address, description) => [
      `De verhuurder verhuurt aan de huurder het goed gelegen te ${address}.`,
      `De verhuurde kamers en delen zijn: ${description}.`,
      "Het goed wordt verhuurd voor het verblijf van een student tijdens zijn studies.",
    ],

    termTitle: "Duur van de overeenkomst",
    termParagraphs: (start, end) => [
      end === null
        ? `De overeenkomst gaat in op ${start}. Partijen leggen de duur vast in dit artikel; het decreet schrijft voor de studentenhuurovereenkomst zelf geen duur voor.`
        : `De overeenkomst gaat in op ${start} en eindigt op ${end}.`,
      "De overeenkomst eindigt van rechtswege op het einde van die termijn, zonder dat een van de partijen moet opzeggen.",
      "Er is geen stilzwijgende verlenging. Artikel 63 van het Vlaams Woninghuurdecreet houdt een beding van stilzwijgende verlenging in een studentenhuurovereenkomst voor niet geschreven.",
    ],

    rentTitle: "All-in huurprijs",
    rentParagraphs: (rent) => [
      `De huurprijs bedraagt ${rent} per maand.`,
      "Die prijs is een all-in prijs in de zin van artikel 60 van het Vlaams Woninghuurdecreet: hij dekt het gebruik van het goed en alle kosten en lasten.",
      "Bovenop de huurprijs rekent de verhuurder alleen het verbruik van energie, water en telecommunicatie aan en de belasting op tweede verblijven. Deze overeenkomst bevat daarom geen afzonderlijke regeling van kosten en lasten.",
    ],

    paymentTitle: "Betaling van de huurprijs",
    paymentParagraphs: (day) => [
      `De huurder betaalt de huurprijs uiterlijk op dag ${day} van elke maand, voor de maand waarop ze betrekking heeft.`,
      "De betaling gebeurt door overschrijving op de rekening die de verhuurder meedeelt.",
    ],

    depositTitle: "Huurwaarborg",
    depositParagraphs: (amount, account) => {
      const out = [
        `De huurwaarborg bedraagt ${amount}.`,
        "Artikel 62 par. 1 van het Vlaams Woninghuurdecreet beperkt de waarborg bij een studentenhuurovereenkomst tot twee maanden huur en verbiedt de verhuurder ze vroeger te vragen dan drie maanden voor de overeenkomst in werking treedt.",
      ];
      if (account)
        out.push(`De waarborg wordt geplaatst op rekening ${account}.`);
      return out;
    },

    inventoryTitle: "Plaatsbeschrijving",
    inventoryParagraphs: [
      "Partijen maken een omstandige plaatsbeschrijving op tegenspraak en voor gezamenlijke rekening, hetzij in de periode dat het goed onbewoond is, hetzij in de eerste maand van bewoning (artikel 56 samen met artikel 9 par. 1 van het decreet).",
      "De plaatsbeschrijving wordt aan deze overeenkomst gehecht en samen met haar geregistreerd.",
      "Raken partijen het niet eens, dan kan elk van hen voor het verstrijken van die termijn van een maand de vrederechter vragen een deskundige aan te stellen.",
    ],

    tenantExitTitle: "Beëindiging door de huurder",
    tenantExitParagraphs: [
      "De huurder kan deze overeenkomst alleen in de drie gevallen van artikel 64 van het Vlaams Woninghuurdecreet vroegtijdig beëindigen.",
      "Eerste geval: voor de overeenkomst in werking treedt. Beëindigt de huurder minder dan drie maanden voor de inwerkingtreding, dan betaalt hij een vergoeding van twee maanden huur.",
      "Tweede geval: bij de definitieve stopzetting van zijn studies, met een bewijs daarvan en met een opzeggingstermijn van twee maanden.",
      "Derde geval: bij het overlijden van een ouder of van een andere persoon die in zijn onderhoud voorziet, met een opzeggingstermijn van twee maanden.",
    ],

    landlordExitTitle: "Beëindiging door de verhuurder",
    landlordExitParagraphs: [
      "Het decreet geeft de verhuurder geen recht om deze overeenkomst vroegtijdig te beëindigen.",
      "De verhuurder kan de overeenkomst dus niet opzeggen voor het einde van de overeengekomen termijn.",
    ],

    registrationTitle: "Registratie",
    registrationParagraphs: [
      "De verhuurder laat deze overeenkomst registreren. Dat is zijn eigen verplichting (artikel 11 van het decreet) en de kosten van een laattijdige registratie zijn volledig voor zijn rekening.",
      "De registratie gebeurt binnen twee maanden na de ondertekening en sinds 20 maart 2025 digitaal via MyRent.",
    ],

    annexTitle: "Toelichting bij de huurwetgeving",
    annexParagraphs: [
      "Zoals artikel 8, 7 van het Vlaams Woninghuurdecreet vereist, verwijst deze overeenkomst naar de toelichting bij de huurwetgeving die de Vlaamse Regering op grond van artikel 10 van het decreet bekendmaakt.",
      "Die toelichting zit niet in dit elektronische document. De verhuurder bezorgt ze apart aan de huurder.",
    ],

    closingTitle: "Ondertekening en originelen",
    closingParagraphs: (originals) => [
      `Van deze overeenkomst worden ${originals} elektronische originelen opgemaakt, een voor elke partij. Elke partij ontvangt het volledig ondertekende document.`,
      "De partijen ondertekenen elektronisch met een geavanceerde elektronische handtekening.",
    ],
  },

  fr: {
    documentTitle: "Bail étudiant (Région flamande)",
    articleLabel: "Article",
    optionalClausesHeading: "Clauses complémentaires",
    signatureIntro: "Les parties signent le présent bail ci-dessous.",
    roleLandlord: "Bailleur",
    roleTenant: "Preneur",

    partiesTitle: "Parties",
    landlordIs: (identity) => `Bailleur: ${identity}.`,
    tenantIs: (identity) => `Preneur: ${identity}.`,
    partiesStatute:
      "Les parties concluent un bail étudiant soumis au titre 3 du décret flamand sur le bail d'habitation du 9 novembre 2018. Le titre 3 est de droit impératif (article 54).",
    // Worded so no French past participle has to agree with the tenant: a
    // lease carries no gender, so "domicilié"/"né" printed masculine for
    // everyone. Matches the residential leases.
    identityBase: (name, domicile) =>
      `${name}, ayant son domicile à ${domicile}`,
    identityRegister: (register) => `numéro de registre national ${register}`,
    identityBirth: (date, place) =>
      `date et lieu de naissance : ${date} à ${place}`,
    identityCompany: (company, office, enterpriseNumber) =>
      `${company}, dont le siège est établi à ${office}, numéro d'entreprise ${enterpriseNumber}`,

    premisesTitle: "Le bien loué",
    premisesParagraphs: (address, description) => [
      `Le bailleur donne en location au preneur le bien situé ${address}.`,
      `Les pièces et parties louées sont: ${description}.`,
      "Le bien est loué pour le séjour d'un étudiant pendant ses études.",
    ],

    termTitle: "Durée du bail",
    termParagraphs: (start, end) => [
      end === null
        ? `Le bail prend cours le ${start}. Les parties en fixent la durée dans le présent article; le décret ne prescrit pas lui-même de durée pour le bail étudiant.`
        : `Le bail prend cours le ${start} et se termine le ${end}.`,
      "Le bail prend fin de plein droit au terme convenu, sans qu'une partie doive donner congé.",
      "Il n'y a pas de reconduction tacite. L'article 63 du décret flamand répute non écrite toute clause de reconduction tacite dans un bail étudiant.",
    ],

    rentTitle: "Loyer tout compris",
    rentParagraphs: (rent) => [
      `Le loyer s'élève à ${rent} par mois.`,
      "Ce loyer est un loyer tout compris au sens de l'article 60 du décret flamand: il couvre la jouissance du bien ainsi que tous les frais et toutes les charges.",
      "Le bailleur ne peut porter en compte, en plus du loyer, que la consommation d'énergie, d'eau et de télécommunications et la taxe sur les secondes résidences. Le présent bail ne contient dès lors aucun régime distinct de frais et de charges.",
    ],

    paymentTitle: "Paiement du loyer",
    paymentParagraphs: (day) => [
      `Le preneur paie le loyer au plus tard le jour ${day} de chaque mois, pour le mois auquel il se rapporte.`,
      "Le paiement se fait par virement sur le compte communiqué par le bailleur.",
    ],

    depositTitle: "Garantie locative",
    depositParagraphs: (amount, account) => {
      const out = [
        `La garantie locative s'élève à ${amount}.`,
        "L'article 62 par. 1 du décret flamand limite la garantie d'un bail étudiant à deux mois de loyer et interdit au bailleur de la demander plus de trois mois avant la prise d'effet du bail.",
      ];
      if (account) out.push(`La garantie est placée sur le compte ${account}.`);
      return out;
    },

    inventoryTitle: "État des lieux",
    inventoryParagraphs: [
      "Les parties dressent un état des lieux détaillé, contradictoirement et à frais communs, soit pendant la période où le bien est inoccupé, soit pendant le premier mois d'occupation (article 56 combiné avec l'article 9 par. 1 du décret).",
      "L'état des lieux est annexé au bail et enregistré avec lui.",
      "À défaut d'accord, chacune des parties peut, avant l'expiration de ce délai d'un mois, demander au juge de paix de désigner un expert.",
    ],

    tenantExitTitle: "Résiliation par le preneur",
    tenantExitParagraphs: [
      "Le preneur ne peut résilier le présent bail anticipativement que dans les trois cas de l'article 64 du décret flamand.",
      "Premier cas: avant la prise d'effet du bail. Si le preneur résilie moins de trois mois avant la prise d'effet, il doit une indemnité de deux mois de loyer.",
      "Deuxième cas: en cas d'arrêt définitif de ses études, sur preuve de celui-ci et moyennant un préavis de deux mois.",
      "Troisième cas: en cas de décès d'un parent ou d'une autre personne qui pourvoit à son entretien, moyennant un préavis de deux mois.",
    ],

    landlordExitTitle: "Résiliation par le bailleur",
    landlordExitParagraphs: [
      "Le décret ne donne au bailleur aucun droit de résilier le présent bail anticipativement.",
      "Le bailleur ne peut donc pas donner congé avant le terme convenu.",
    ],

    registrationTitle: "Enregistrement",
    registrationParagraphs: [
      "Le bailleur fait enregistrer le présent bail. Il s'agit de sa propre obligation (article 11 du décret) et les frais d'un enregistrement tardif sont entièrement à sa charge.",
      "L'enregistrement se fait dans les deux mois de la signature et, depuis le 20 mars 2025, par voie numérique via MyRent.",
    ],

    annexTitle: "Explication de la législation sur le bail",
    annexParagraphs: [
      "Comme l'exige l'article 8, 7 du décret flamand, le présent bail renvoie à l'explication de la législation sur le bail que le Gouvernement flamand publie en vertu de l'article 10 du décret.",
      "Cette explication ne se trouve pas dans le présent document électronique. Le bailleur la remet séparément au preneur.",
    ],

    closingTitle: "Signature et originaux",
    closingParagraphs: (originals) => [
      `Il est établi ${originals} originaux électroniques du présent bail, un par partie. Chaque partie reçoit le document intégralement signé.`,
      "Les parties signent par voie électronique au moyen d'une signature électronique avancée.",
    ],
  },

  de: {
    documentTitle: "Studentenmietvertrag (Flämische Region)",
    articleLabel: "Artikel",
    optionalClausesHeading: "Zusätzliche Bestimmungen",
    signatureIntro: "Die Parteien unterzeichnen diesen Vertrag nachstehend.",
    roleLandlord: "Vermieter",
    roleTenant: "Mieter",

    partiesTitle: "Parteien",
    landlordIs: (identity) => `Vermieter: ${identity}.`,
    tenantIs: (identity) => `Mieter: ${identity}.`,
    partiesStatute:
      "Die Parteien schließen einen Studentenmietvertrag nach Titel 3 des flämischen Wohnmietdekrets vom 9. November 2018. Titel 3 ist zwingendes Recht (Artikel 54).",
    identityBase: (name, domicile) => `${name}, wohnhaft in ${domicile}`,
    identityRegister: (register) => `Nationalregisternummer ${register}`,
    identityBirth: (date, place) => `geboren am ${date} in ${place}`,
    identityCompany: (company, office, enterpriseNumber) =>
      `${company}, mit Gesellschaftssitz in ${office}, Unternehmensnummer ${enterpriseNumber}`,

    premisesTitle: "Die Mietsache",
    premisesParagraphs: (address, description) => [
      `Der Vermieter vermietet dem Mieter das Objekt in ${address}.`,
      `Vermietet sind folgende Zimmer und Teile: ${description}.`,
      "Das Objekt wird für den Aufenthalt eines Studenten während seines Studiums vermietet.",
    ],

    termTitle: "Dauer des Vertrags",
    termParagraphs: (start, end) => [
      end === null
        ? `Der Vertrag beginnt am ${start}. Die Parteien legen die Dauer in diesem Artikel fest; das Dekret schreibt für den Studentenmietvertrag selbst keine Dauer vor.`
        : `Der Vertrag beginnt am ${start} und endet am ${end}.`,
      "Der Vertrag endet von Rechts wegen mit Ablauf dieser Frist, ohne dass eine Partei kündigen muss.",
      "Eine stillschweigende Verlängerung findet nicht statt. Nach Artikel 63 des flämischen Wohnmietdekrets gilt eine Klausel über die stillschweigende Verlängerung eines Studentenmietvertrags als nicht geschrieben.",
    ],

    rentTitle: "All-in-Miete",
    rentParagraphs: (rent) => [
      `Die Miete beträgt ${rent} pro Monat.`,
      "Diese Miete ist eine All-in-Miete im Sinne von Artikel 60 des flämischen Wohnmietdekrets: sie deckt die Nutzung des Objekts sowie sämtliche Kosten und Lasten.",
      "Zusätzlich zur Miete berechnet der Vermieter nur den Verbrauch von Energie, Wasser und Telekommunikation sowie die Steuer auf Zweitwohnungen. Dieser Vertrag enthält daher keine gesonderte Regelung der Kosten und Lasten.",
    ],

    paymentTitle: "Zahlung der Miete",
    paymentParagraphs: (day) => [
      `Der Mieter zahlt die Miete spätestens am Tag ${day} jedes Monats, für den Monat, auf den sie sich bezieht.`,
      "Die Zahlung erfolgt durch Überweisung auf das vom Vermieter mitgeteilte Konto.",
    ],

    depositTitle: "Mietkaution",
    depositParagraphs: (amount, account) => {
      const out = [
        `Die Mietkaution beträgt ${amount}.`,
        "Artikel 62 par. 1 des flämischen Wohnmietdekrets begrenzt die Kaution bei einem Studentenmietvertrag auf zwei Monatsmieten und untersagt dem Vermieter, sie früher als drei Monate vor Wirksamwerden des Vertrags zu verlangen.",
      ];
      if (account)
        out.push(`Die Kaution wird auf das Konto ${account} hinterlegt.`);
      return out;
    },

    inventoryTitle: "Bestandsaufnahme",
    inventoryParagraphs: [
      "Die Parteien erstellen eine ausführliche Bestandsaufnahme, im Beisein beider Parteien und auf gemeinsame Kosten, entweder während das Objekt unbewohnt ist oder im ersten Monat der Bewohnung (Artikel 56 in Verbindung mit Artikel 9 par. 1 des Dekrets).",
      "Die Bestandsaufnahme wird dem Vertrag angeheftet und zusammen mit ihm registriert.",
      "Einigen sich die Parteien nicht, so kann jede von ihnen vor Ablauf dieser Frist von einem Monat den Friedensrichter um die Bestellung eines Sachverständigen ersuchen.",
    ],

    tenantExitTitle: "Kündigung durch den Mieter",
    tenantExitParagraphs: [
      "Der Mieter kann diesen Vertrag nur in den drei Fällen von Artikel 64 des flämischen Wohnmietdekrets vorzeitig beenden.",
      "Erster Fall: vor Wirksamwerden des Vertrags. Kündigt der Mieter weniger als drei Monate vor dem Wirksamwerden, so schuldet er eine Entschädigung von zwei Monatsmieten.",
      "Zweiter Fall: bei endgültiger Beendigung seines Studiums, mit einem Nachweis darüber und mit einer Kündigungsfrist von zwei Monaten.",
      "Dritter Fall: beim Tod eines Elternteils oder einer anderen Person, die für seinen Unterhalt aufkommt, mit einer Kündigungsfrist von zwei Monaten.",
    ],

    landlordExitTitle: "Kündigung durch den Vermieter",
    landlordExitParagraphs: [
      "Das Dekret gibt dem Vermieter kein Recht, diesen Vertrag vorzeitig zu beenden.",
      "Der Vermieter kann daher vor Ablauf der vereinbarten Frist nicht kündigen.",
    ],

    registrationTitle: "Registrierung",
    registrationParagraphs: [
      "Der Vermieter lässt diesen Vertrag registrieren. Das ist seine eigene Pflicht (Artikel 11 des Dekrets), und die Kosten einer verspäteten Registrierung trägt er in voller Höhe.",
      "Die Registrierung erfolgt binnen zwei Monaten nach der Unterzeichnung und seit dem 20. März 2025 digital über MyRent.",
    ],

    annexTitle: "Erläuterung zum Mietrecht",
    annexParagraphs: [
      "Wie Artikel 8, 7 des flämischen Wohnmietdekrets es verlangt, verweist dieser Vertrag auf die Erläuterung zum Mietrecht, die die Flämische Regierung aufgrund von Artikel 10 des Dekrets veröffentlicht.",
      "Diese Erläuterung gehört nicht zu diesem elektronischen Dokument. Der Vermieter händigt sie dem Mieter gesondert aus.",
    ],

    closingTitle: "Unterzeichnung und Originale",
    closingParagraphs: (originals) => [
      `Von diesem Vertrag werden ${originals} elektronische Originale erstellt, eines für jede Partei. Jede Partei erhält das vollständig unterzeichnete Dokument.`,
      "Die Parteien unterzeichnen elektronisch mit einer fortgeschrittenen elektronischen Signatur.",
    ],
  },

  en: {
    documentTitle: "Student lease (Flemish Region)",
    articleLabel: "Article",
    optionalClausesHeading: "Additional provisions",
    signatureIntro: "The parties sign this lease below.",
    roleLandlord: "Landlord",
    roleTenant: "Tenant",

    partiesTitle: "Parties",
    landlordIs: (identity) => `Landlord: ${identity}.`,
    tenantIs: (identity) => `Tenant: ${identity}.`,
    partiesStatute:
      "The parties conclude a student lease under Title 3 of the Flemish Residential Lease Decree of 9 November 2018. Title 3 is mandatory law (article 54).",
    identityBase: (name, domicile) => `${name}, domiciled at ${domicile}`,
    identityRegister: (register) => `national register number ${register}`,
    identityBirth: (date, place) => `born on ${date} in ${place}`,
    identityCompany: (company, office, enterpriseNumber) =>
      `${company}, with its registered office at ${office}, enterprise number ${enterpriseNumber}`,

    premisesTitle: "The let property",
    premisesParagraphs: (address, description) => [
      `The landlord lets to the tenant the property at ${address}.`,
      `The rooms and parts let are: ${description}.`,
      "The property is let for a student to live in during their studies.",
    ],

    termTitle: "Term of the lease",
    termParagraphs: (start, end) => [
      end === null
        ? `The lease starts on ${start}. The parties set its term in this article; the decree itself prescribes no term for a student lease.`
        : `The lease starts on ${start} and ends on ${end}.`,
      "The lease ends by operation of law at that term, without either party having to give notice.",
      "There is no tacit renewal. Article 63 of the Flemish Residential Lease Decree holds a tacit renewal clause in a student lease not to have been written.",
    ],

    rentTitle: "All-in rent",
    rentParagraphs: (rent) => [
      `The rent is ${rent} per month.`,
      "That rent is an all-in rent within the meaning of article 60 of the Flemish Residential Lease Decree: it covers the use of the property and all costs and charges.",
      "On top of the rent the landlord may charge only the consumption of energy, water and telecommunications, and the second residence tax. This lease therefore carries no separate arrangement for costs and charges.",
    ],

    paymentTitle: "Payment of the rent",
    paymentParagraphs: (day) => [
      `The tenant pays the rent by day ${day} of each month at the latest, for the month it relates to.`,
      "Payment is made by transfer to the account the landlord gives.",
    ],

    depositTitle: "Rent deposit",
    depositParagraphs: (amount, account) => {
      const out = [
        `The rent deposit is ${amount}.`,
        "Article 62 par. 1 of the Flemish Residential Lease Decree caps the deposit on a student lease at two months rent and forbids the landlord to ask for it earlier than three months before the lease takes effect.",
      ];
      if (account) out.push(`The deposit is held on account ${account}.`);
      return out;
    },

    inventoryTitle: "Inventory of the premises",
    inventoryParagraphs: [
      "The parties draw up a detailed inventory, contradictorily and at joint cost, either while the property is unoccupied or within the first month of occupation (article 56 read with article 9 par. 1 of the decree).",
      "The inventory is annexed to this lease and registered with it.",
      "Failing agreement, either party may, before that one month window closes, ask the justice of the peace to appoint an expert.",
    ],

    tenantExitTitle: "Termination by the tenant",
    tenantExitParagraphs: [
      "The tenant may end this lease early only in the three cases of article 64 of the Flemish Residential Lease Decree.",
      "First case: before the lease takes effect. A tenant who terminates less than three months before it takes effect owes an indemnity of two months rent.",
      "Second case: on definitively ending their studies, with proof of it and on two months notice.",
      "Third case: on the death of a parent or of another person who provides for their maintenance, on two months notice.",
    ],

    landlordExitTitle: "Termination by the landlord",
    landlordExitParagraphs: [
      "The decree gives the landlord no right to end this lease early.",
      "The landlord therefore cannot give notice before the agreed term.",
    ],

    registrationTitle: "Registration",
    registrationParagraphs: [
      "The landlord has this lease registered. That is the landlord's own duty (article 11 of the decree) and the cost of late registration is entirely the landlord's.",
      "Registration is done within two months of signature and, since 20 March 2025, digitally through MyRent.",
    ],

    annexTitle: "Explanatory note on lease law",
    annexParagraphs: [
      "As article 8, 7 of the Flemish Residential Lease Decree requires, this lease refers to the explanatory note on lease law that the Flemish Government publishes under article 10 of the decree.",
      "That note is not contained in this electronic document. The landlord gives it to the tenant separately.",
    ],

    closingTitle: "Signature and originals",
    closingParagraphs: (originals) => [
      `${originals} electronic originals of this lease are drawn up, one for each party. Each party receives the fully signed document.`,
      "The parties sign electronically with an advanced electronic signature.",
    ],
  },
};

function flandersIdentity(
  copy: FlandersStudentCopy,
  party: LeaseParty,
): string {
  if (party.companyName) {
    return copy.identityCompany(
      party.companyName,
      party.domicile ?? "",
      party.enterpriseNumber ?? "",
    );
  }
  const base = copy.identityBase(personName(party), party.domicile ?? "");
  // Flemish art. 8: the national register number or, failing that, the date and
  // place of birth. The particulars gate guarantees one of the two is answered.
  if (party.nationalRegister) {
    return `${base}, ${copy.identityRegister(party.nationalRegister)}`;
  }
  if (party.birthDate && party.birthPlace) {
    return `${base}, ${copy.identityBirth(formatShortDate(party.birthDate), party.birthPlace)}`;
  }
  return base;
}

function flandersContent(copy: FlandersStudentCopy): StudentLeaseContent {
  return {
    title: copy.documentTitle,
    articleLabel: copy.articleLabel,
    optionalClausesHeading: copy.optionalClausesHeading,
    signatureIntro: copy.signatureIntro,
    roleLabels: { landlord: copy.roleLandlord, tenant: copy.roleTenant },
    annexArticleTitle: copy.annexTitle,
    articles: (params) => [
      {
        title: copy.partiesTitle,
        paragraphs: [
          copy.landlordIs(flandersIdentity(copy, params.landlord)),
          ...params.tenants.map((tenant) =>
            copy.tenantIs(flandersIdentity(copy, tenant)),
          ),
          copy.partiesStatute,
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
        title: copy.termTitle,
        paragraphs: copy.termParagraphs(
          formatLongDate(params.startDate, params.language),
          params.endDate
            ? formatLongDate(params.endDate, params.language)
            : null,
        ),
      },
      {
        title: copy.rentTitle,
        paragraphs: copy.rentParagraphs(formatEur(params.money.monthlyRent)),
      },
      {
        title: copy.paymentTitle,
        paragraphs: copy.paymentParagraphs(String(params.money.paymentDay)),
      },
      {
        title: copy.depositTitle,
        paragraphs: copy.depositParagraphs(
          formatEur(params.money.deposit),
          params.money.depositAccount,
        ),
      },
      { title: copy.inventoryTitle, paragraphs: copy.inventoryParagraphs },
      { title: copy.tenantExitTitle, paragraphs: copy.tenantExitParagraphs },
      {
        title: copy.landlordExitTitle,
        paragraphs: copy.landlordExitParagraphs,
      },
      {
        title: copy.registrationTitle,
        paragraphs: copy.registrationParagraphs,
      },
      { title: copy.annexTitle, paragraphs: copy.annexParagraphs },
    ],
    closing: (params) => ({
      title: copy.closingTitle,
      paragraphs: copy.closingParagraphs(String(params.tenants.length + 1)),
    }),
  };
}

// ---------------------------------------------------------------------------
// Wallonia: decret du 15 mars 2018, Chapter V
// ---------------------------------------------------------------------------

interface WalloniaStudentCopy {
  documentTitle: string;
  articleLabel: string;
  optionalClausesHeading: string;
  signatureIntro: string;
  roleLandlord: string;
  roleTenant: string;

  partiesTitle: string;
  landlordIs: (identity: string) => string;
  tenantIs: (identity: string) => string;
  partiesStatute: string;
  identityBase: (name: string, domicile: string) => string;
  identityBirth: (date: string, place: string) => string;
  identityCompany: (
    company: string,
    office: string,
    enterpriseNumber: string,
  ) => string;

  leaseTypeTitle: string;
  leaseTypeParagraphs: string[];

  premisesTitle: string;
  premisesParagraphs: (address: string, description: string) => string[];

  termTitle: string;
  termParagraphs: (start: string, end: string | null) => string[];

  rentTitle: string;
  rentParagraphs: (rent: string, day: string) => string[];

  chargesTitle: string;
  chargesNone: string;
  chargesCommon: (nature: string) => string;
  chargesCommonNone: string;
  chargesPrivate: (nature: string) => string;
  chargesPrivateNone: string;
  chargesFixed: (amount: string) => string;
  chargesProvision: (amount: string) => string;
  chargesAllocation: (method: string) => string;

  metersTitle: string;
  metersIndividual: string;
  metersCollective: string;
  metersMixed: string;

  epcTitle: string;
  epcParagraphs: (date: string, index: string) => string[];

  depositTitle: string;
  depositParagraphs: (amount: string, account: string | null) => string[];

  inventoryTitle: string;
  inventoryParagraphs: string[];

  tenantExitTitle: string;
  tenantExitParagraphs: string[];

  landlordExitTitle: string;
  landlordExitParagraphs: string[];

  registrationTitle: string;
  registrationParagraphs: string[];

  annexTitle: string;
  annexParagraphs: string[];

  closingTitle: string;
  closingParagraphs: (originals: string) => string[];
}

const WALLONIA_STUDENT_COPY: Record<LetterLanguage, WalloniaStudentCopy> = {
  nl: {
    documentTitle: "Studentenhuurovereenkomst (Waals Gewest)",
    articleLabel: "Artikel",
    optionalClausesHeading: "Bijkomende bedingen",
    signatureIntro: "De partijen ondertekenen deze overeenkomst hieronder.",
    roleLandlord: "Verhuurder",
    roleTenant: "Huurder",

    partiesTitle: "Partijen",
    landlordIs: (identity) => `Verhuurder: ${identity}.`,
    tenantIs: (identity) => `Huurder: ${identity}.`,
    partiesStatute:
      "Partijen sluiten een studentenhuurovereenkomst onder hoofdstuk V van het Waalse decreet van 15 maart 2018 betreffende de woninghuurovereenkomst. Artikel 84 van dat decreet maakt dat hoofdstuk dwingend.",
    identityBase: (name, domicile) => `${name}, wonend te ${domicile}`,
    identityBirth: (date, place) => `geboren op ${date} te ${place}`,
    identityCompany: (company, office, enterpriseNumber) =>
      `${company}, met maatschappelijke zetel te ${office}, ondernemingsnummer ${enterpriseNumber}`,

    leaseTypeTitle: "Aard van de overeenkomst",
    leaseTypeParagraphs: [
      "Deze overeenkomst is een studentenhuurovereenkomst in de zin van de artikelen 76 tot 84 van het decreet van 15 maart 2018. Artikel 3 par. 1 van het decreet verplicht de aard van de overeenkomst in het geschrift te vermelden.",
    ],

    premisesTitle: "Het gehuurde goed",
    premisesParagraphs: (address, description) => [
      `De verhuurder verhuurt aan de huurder het goed gelegen te ${address}.`,
      `De verhuurde ruimten en delen zijn: ${description}.`,
    ],

    termTitle: "Duur",
    termParagraphs: (start, end) => [
      end === null
        ? `De overeenkomst gaat in op ${start}.`
        : `De overeenkomst gaat in op ${start} en eindigt op ${end}.`,
      "Artikel 80 van het decreet stelt de duur van de studentenhuurovereenkomst op een jaar, tenzij partijen een kortere duur afspreken.",
      "De overeenkomst eindigt op de overeengekomen vervaldag.",
    ],

    rentTitle: "Huurprijs",
    rentParagraphs: (rent, day) => [
      `De huurprijs bedraagt ${rent} per maand, kosten niet inbegrepen.`,
      `De huurder betaalt de huurprijs uiterlijk op dag ${day} van elke maand.`,
    ],

    chargesTitle: "Kosten en lasten",
    chargesNone: "Er zijn geen kosten verschuldigd bovenop de huurprijs.",
    chargesCommon: (nature) =>
      `Gemeenschappelijke kosten, aard en maandbedrag: ${nature}.`,
    chargesCommonNone:
      "De verhuurder heeft bevestigd dat er geen gemeenschappelijke kosten worden aangerekend.",
    chargesPrivate: (nature) =>
      `Privatieve kosten, aard en maandbedrag: ${nature}.`,
    chargesPrivateNone:
      "De verhuurder heeft bevestigd dat er geen privatieve kosten worden aangerekend.",
    chargesFixed: (amount) =>
      `De kosten zijn forfaitair: het bedrag van ${amount} per maand is definitief en wordt niet afgerekend op de werkelijke kosten.`,
    chargesProvision: (amount) =>
      `De kosten zijn provisioneel: het bedrag van ${amount} per maand is een voorschot dat wordt afgerekend op de werkelijke kosten.`,
    chargesAllocation: (method) =>
      `Wijze van berekening en verdeling van de kosten: ${method}.`,

    metersTitle: "Meters",
    metersIndividual:
      "Het gehuurde goed beschikt over individuele meters voor water, gas en elektriciteit.",
    metersCollective:
      "Het gehuurde goed beschikt niet over individuele meters; de meters zijn gemeenschappelijk.",
    metersMixed:
      "Het gehuurde goed beschikt voor een deel van de nutsvoorzieningen over individuele meters en voor het andere deel over gemeenschappelijke meters.",

    epcTitle: "PEB-certificaat",
    epcParagraphs: (date, index) => [
      `De datum van het laatste PEB-certificaat van het gehuurde goed is ${date}.`,
      `De prestatie-index van het gehuurde goed is: ${index}.`,
    ],

    depositTitle: "Huurwaarborg",
    depositParagraphs: (amount, account) => {
      const out = [
        `De huurwaarborg bedraagt ${amount}.`,
        "Artikel 82/1 van het decreet beperkt de waarborg bij een studentenhuurovereenkomst tot twee maanden huur.",
      ];
      if (account)
        out.push(`De waarborg wordt geplaatst op rekening ${account}.`);
      return out;
    },

    inventoryTitle: "Plaatsbeschrijving",
    inventoryParagraphs: [
      "Partijen maken een omstandige plaatsbeschrijving op tegenspraak, hetzij in de periode dat het goed onbewoond is, hetzij in de eerste maand van bewoning (artikel 27 van het decreet).",
      "Stellen partijen samen een deskundige aan, dan worden de kosten gezamenlijk en in gelijke delen gedragen. Stelt een partij alleen een deskundige aan, dan draagt die partij de kosten.",
      "Artikel 25/1 van het decreet houdt elk beding dat de kosten van de tussenkomst van een derde ten laste van de huurder legt voor niet geschreven, tenzij de huurder die tussenkomst zelf heeft besteld.",
    ],

    tenantExitTitle: "Beëindiging door de huurder",
    tenantExitParagraphs: [
      "De huurder kan de overeenkomst op elk ogenblik beëindigen met een opzeggingstermijn van twee maanden en een vergoeding van drie maanden huur (artikel 81 van het decreet).",
      "De opzegging kan niet na 15 maart worden gegeven.",
      "De vergoeding is niet verschuldigd wanneer de inschrijving van de huurder wordt geweigerd of opgegeven, wanneer een overdracht van de huurovereenkomst wordt aanvaard, of bij het overlijden van een ouder of van een andere persoon die in zijn onderhoud voorziet.",
    ],

    landlordExitTitle: "Beëindiging door de verhuurder",
    landlordExitParagraphs: [
      "Hoofdstuk V van het decreet geeft de verhuurder geen recht om de studentenhuurovereenkomst vroegtijdig te beëindigen.",
      "De verhuurder kan de overeenkomst dus niet opzeggen voor de overeengekomen vervaldag.",
    ],

    registrationTitle: "Registratie",
    registrationParagraphs: [
      "De verhuurder laat deze overeenkomst registreren. Dat is zijn eigen verplichting (artikel 53 van het decreet) en de kosten van een laattijdige registratie zijn volledig voor zijn rekening.",
      "De registratie gebeurt binnen twee maanden na de ondertekening en sinds 20 maart 2025 digitaal via MyRent.",
    ],

    annexTitle: "Toelichtingsbijlage",
    annexParagraphs: [
      "Artikel 3 par. 2 van het decreet van 15 maart 2018 vereist dat de officiële toelichtingsbijlage van het Waalse Gewest de huurovereenkomst vergezelt.",
      "Die toelichtingsbijlage zit niet in dit elektronische document. De verhuurder overhandigt ze apart aan de huurder.",
    ],

    closingTitle: "Ondertekening en originelen",
    closingParagraphs: (originals) => [
      `Van deze overeenkomst worden ${originals} elektronische originelen opgemaakt, een voor elke partij. Elke partij ontvangt het volledig ondertekende document.`,
      "De partijen ondertekenen elektronisch met een geavanceerde elektronische handtekening.",
    ],
  },

  fr: {
    documentTitle: "Bail étudiant (Région wallonne)",
    articleLabel: "Article",
    optionalClausesHeading: "Clauses complémentaires",
    signatureIntro: "Les parties signent le présent bail ci-dessous.",
    roleLandlord: "Bailleur",
    roleTenant: "Preneur",

    partiesTitle: "Parties",
    landlordIs: (identity) => `Bailleur: ${identity}.`,
    tenantIs: (identity) => `Preneur: ${identity}.`,
    partiesStatute:
      "Les parties concluent un bail étudiant régi par le chapitre V du décret wallon du 15 mars 2018 relatif au bail d'habitation. L'article 84 de ce décret rend ce chapitre impératif.",
    identityBase: (name, domicile) =>
      `${name}, ayant son domicile à ${domicile}`,
    identityBirth: (date, place) =>
      `date et lieu de naissance : ${date} à ${place}`,
    identityCompany: (company, office, enterpriseNumber) =>
      `${company}, dont le siège est établi à ${office}, numéro d'entreprise ${enterpriseNumber}`,

    leaseTypeTitle: "Type de bail",
    leaseTypeParagraphs: [
      "Le présent contrat est un bail étudiant au sens des articles 76 à 84 du décret du 15 mars 2018. L'article 3 par. 1 du décret impose que le type de bail figure dans l'écrit.",
    ],

    premisesTitle: "Le bien loué",
    premisesParagraphs: (address, description) => [
      `Le bailleur donne en location au preneur le bien situé ${address}.`,
      `Les pièces et parties louées sont: ${description}.`,
    ],

    termTitle: "Durée",
    termParagraphs: (start, end) => [
      end === null
        ? `Le bail prend cours le ${start}.`
        : `Le bail prend cours le ${start} et se termine le ${end}.`,
      "L'article 80 du décret fixe la durée du bail étudiant à un an, sauf si les parties conviennent d'une durée plus courte.",
      "Le bail prend fin au terme convenu.",
    ],

    rentTitle: "Loyer",
    rentParagraphs: (rent, day) => [
      `Le loyer s'élève à ${rent} par mois, hors charges.`,
      `Le preneur paie le loyer au plus tard le jour ${day} de chaque mois.`,
    ],

    chargesTitle: "Charges",
    chargesNone: "Aucune charge n'est due en plus du loyer.",
    chargesCommon: (nature) =>
      `Charges communes, nature et montant mensuel: ${nature}.`,
    chargesCommonNone:
      "Le bailleur a confirmé qu'aucune charge commune n'est portée en compte.",
    chargesPrivate: (nature) =>
      `Charges privatives, nature et montant mensuel: ${nature}.`,
    chargesPrivateNone:
      "Le bailleur a confirmé qu'aucune charge privative n'est portée en compte.",
    chargesFixed: (amount) =>
      `Les charges sont forfaitaires: le montant de ${amount} par mois est définitif et n'est pas décompté sur les frais réels.`,
    chargesProvision: (amount) =>
      `Les charges sont provisionnelles: le montant de ${amount} par mois est une avance décomptée sur les frais réels.`,
    chargesAllocation: (method) =>
      `Mode de calcul et de répartition des charges: ${method}.`,

    metersTitle: "Compteurs",
    metersIndividual:
      "Le bien loué dispose de compteurs individuels pour l'eau, le gaz et l'électricité.",
    metersCollective:
      "Le bien loué ne dispose pas de compteurs individuels; les compteurs sont collectifs.",
    metersMixed:
      "Le bien loué dispose de compteurs individuels pour une partie des fournitures et de compteurs collectifs pour l'autre partie.",

    epcTitle: "Certificat PEB",
    epcParagraphs: (date, index) => [
      `La date du dernier certificat PEB du bien loué est le ${date}.`,
      `L'indice de performance du bien loué est: ${index}.`,
    ],

    depositTitle: "Garantie locative",
    depositParagraphs: (amount, account) => {
      const out = [
        `La garantie locative s'élève à ${amount}.`,
        "L'article 82/1 du décret limite la garantie d'un bail étudiant à deux mois de loyer.",
      ];
      if (account) out.push(`La garantie est placée sur le compte ${account}.`);
      return out;
    },

    inventoryTitle: "État des lieux",
    inventoryParagraphs: [
      "Les parties dressent un état des lieux détaillé et contradictoire, soit pendant la période où le bien est inoccupé, soit pendant le premier mois d'occupation (article 27 du décret).",
      "Si les parties désignent ensemble un expert, les frais sont supportés à frais communs et à parts égales. Si une seule partie désigne un expert, cette partie en supporte les frais.",
      "L'article 25/1 du décret répute non écrite toute clause qui met à charge du preneur les frais d'intervention d'un tiers, sauf si le preneur est le commanditaire de cette intervention.",
    ],

    tenantExitTitle: "Résiliation par le preneur",
    tenantExitParagraphs: [
      "Le preneur peut résilier le bail à tout moment moyennant un préavis de deux mois et une indemnité de trois mois de loyer (article 81 du décret).",
      "Le congé ne peut pas être donné après le 15 mars.",
      "L'indemnité n'est pas due lorsque l'inscription du preneur est refusée ou abandonnée, lorsqu'une cession du bail est acceptée, ou en cas de décès d'un parent ou d'une autre personne qui pourvoit à son entretien.",
    ],

    landlordExitTitle: "Résiliation par le bailleur",
    landlordExitParagraphs: [
      "Le chapitre V du décret ne donne au bailleur aucun droit de résilier le bail étudiant anticipativement.",
      "Le bailleur ne peut donc pas donner congé avant le terme convenu.",
    ],

    registrationTitle: "Enregistrement",
    registrationParagraphs: [
      "Le bailleur fait enregistrer le présent bail. Il s'agit de sa propre obligation (article 53 du décret) et les frais d'un enregistrement tardif sont entièrement à sa charge.",
      "L'enregistrement se fait dans les deux mois de la signature et, depuis le 20 mars 2025, par voie numérique via MyRent.",
    ],

    annexTitle: "Annexe explicative",
    annexParagraphs: [
      "L'article 3 par. 2 du décret du 15 mars 2018 exige que l'annexe explicative officielle de la Région wallonne accompagne le bail.",
      "Cette annexe ne se trouve pas dans le présent document électronique. Le bailleur la remet séparément au preneur.",
    ],

    closingTitle: "Signature et originaux",
    closingParagraphs: (originals) => [
      `Il est établi ${originals} originaux électroniques du présent bail, un par partie. Chaque partie reçoit le document intégralement signé.`,
      "Les parties signent par voie électronique au moyen d'une signature électronique avancée.",
    ],
  },

  de: {
    documentTitle: "Studentenmietvertrag (Wallonische Region)",
    articleLabel: "Artikel",
    optionalClausesHeading: "Zusätzliche Bestimmungen",
    signatureIntro: "Die Parteien unterzeichnen diesen Vertrag nachstehend.",
    roleLandlord: "Vermieter",
    roleTenant: "Mieter",

    partiesTitle: "Parteien",
    landlordIs: (identity) => `Vermieter: ${identity}.`,
    tenantIs: (identity) => `Mieter: ${identity}.`,
    partiesStatute:
      "Die Parteien schließen einen Studentenmietvertrag nach Kapitel V des wallonischen Dekrets vom 15. März 2018 über den Wohnungsmietvertrag. Artikel 84 dieses Dekrets macht das Kapitel zwingend.",
    identityBase: (name, domicile) => `${name}, wohnhaft in ${domicile}`,
    identityBirth: (date, place) => `geboren am ${date} in ${place}`,
    identityCompany: (company, office, enterpriseNumber) =>
      `${company}, mit Gesellschaftssitz in ${office}, Unternehmensnummer ${enterpriseNumber}`,

    leaseTypeTitle: "Art des Vertrags",
    leaseTypeParagraphs: [
      "Dieser Vertrag ist ein Studentenmietvertrag im Sinne der Artikel 76 bis 84 des Dekrets vom 15. März 2018. Artikel 3 par. 1 des Dekrets verlangt, dass die Art des Vertrags in der Urkunde steht.",
    ],

    premisesTitle: "Die Mietsache",
    premisesParagraphs: (address, description) => [
      `Der Vermieter vermietet dem Mieter das Objekt in ${address}.`,
      `Vermietet sind folgende Räume und Teile: ${description}.`,
    ],

    termTitle: "Dauer",
    termParagraphs: (start, end) => [
      end === null
        ? `Der Vertrag beginnt am ${start}.`
        : `Der Vertrag beginnt am ${start} und endet am ${end}.`,
      "Artikel 80 des Dekrets setzt die Dauer des Studentenmietvertrags auf ein Jahr fest, sofern die Parteien keine kürzere Dauer vereinbaren.",
      "Der Vertrag endet zum vereinbarten Termin.",
    ],

    rentTitle: "Miete",
    rentParagraphs: (rent, day) => [
      `Die Miete beträgt ${rent} pro Monat, ohne Nebenkosten.`,
      `Der Mieter zahlt die Miete spätestens am Tag ${day} jedes Monats.`,
    ],

    chargesTitle: "Kosten und Lasten",
    chargesNone: "Zusätzlich zur Miete sind keine Kosten geschuldet.",
    chargesCommon: (nature) =>
      `Gemeinschaftliche Kosten, Art und monatlicher Betrag: ${nature}.`,
    chargesCommonNone:
      "Der Vermieter hat bestätigt, dass keine gemeinschaftlichen Kosten berechnet werden.",
    chargesPrivate: (nature) =>
      `Private Kosten, Art und monatlicher Betrag: ${nature}.`,
    chargesPrivateNone:
      "Der Vermieter hat bestätigt, dass keine privaten Kosten berechnet werden.",
    chargesFixed: (amount) =>
      `Die Kosten sind pauschal: der Betrag von ${amount} pro Monat ist endgültig und wird nicht mit den tatsächlichen Kosten abgerechnet.`,
    chargesProvision: (amount) =>
      `Die Kosten sind Vorschüsse: der Betrag von ${amount} pro Monat ist eine Vorauszahlung, die mit den tatsächlichen Kosten abgerechnet wird.`,
    chargesAllocation: (method) =>
      `Art der Berechnung und der Verteilung der Kosten: ${method}.`,

    metersTitle: "Zähler",
    metersIndividual:
      "Die Mietsache verfügt über eigene Zähler für Wasser, Gas und Strom.",
    metersCollective:
      "Die Mietsache verfügt über keine eigenen Zähler; die Zähler sind gemeinschaftlich.",
    metersMixed:
      "Die Mietsache verfügt für einen Teil der Versorgung über eigene Zähler und für den anderen Teil über gemeinschaftliche Zähler.",

    epcTitle: "PEB-Zertifikat",
    epcParagraphs: (date, index) => [
      `Das Datum des letzten PEB-Zertifikats der Mietsache ist der ${date}.`,
      `Der Leistungsindex der Mietsache lautet: ${index}.`,
    ],

    depositTitle: "Mietkaution",
    depositParagraphs: (amount, account) => {
      const out = [
        `Die Mietkaution beträgt ${amount}.`,
        "Artikel 82/1 des Dekrets begrenzt die Kaution bei einem Studentenmietvertrag auf zwei Monatsmieten.",
      ];
      if (account)
        out.push(`Die Kaution wird auf das Konto ${account} hinterlegt.`);
      return out;
    },

    inventoryTitle: "Bestandsaufnahme",
    inventoryParagraphs: [
      "Die Parteien erstellen eine ausführliche Bestandsaufnahme im Beisein beider Parteien, entweder während das Objekt unbewohnt ist oder im ersten Monat der Bewohnung (Artikel 27 des Dekrets).",
      "Bestellen die Parteien gemeinsam einen Sachverständigen, so tragen sie die Kosten gemeinsam und zu gleichen Teilen. Bestellt eine Partei allein einen Sachverständigen, so trägt diese Partei die Kosten.",
      "Nach Artikel 25/1 des Dekrets gilt jede Klausel, die dem Mieter die Kosten der Tätigkeit eines Dritten auferlegt, als nicht geschrieben, es sei denn, der Mieter hat diese Tätigkeit selbst in Auftrag gegeben.",
    ],

    tenantExitTitle: "Kündigung durch den Mieter",
    tenantExitParagraphs: [
      "Der Mieter kann den Vertrag jederzeit mit einer Kündigungsfrist von zwei Monaten und einer Entschädigung von drei Monatsmieten beenden (Artikel 81 des Dekrets).",
      "Die Kündigung kann nicht nach dem 15. März ausgesprochen werden.",
      "Die Entschädigung ist nicht geschuldet, wenn die Einschreibung des Mieters abgelehnt oder aufgegeben wird, wenn eine Übertragung des Mietvertrags angenommen wird, oder beim Tod eines Elternteils oder einer anderen Person, die für seinen Unterhalt aufkommt.",
    ],

    landlordExitTitle: "Kündigung durch den Vermieter",
    landlordExitParagraphs: [
      "Kapitel V des Dekrets gibt dem Vermieter kein Recht, den Studentenmietvertrag vorzeitig zu beenden.",
      "Der Vermieter kann daher vor dem vereinbarten Termin nicht kündigen.",
    ],

    registrationTitle: "Registrierung",
    registrationParagraphs: [
      "Der Vermieter lässt diesen Vertrag registrieren. Das ist seine eigene Pflicht (Artikel 53 des Dekrets), und die Kosten einer verspäteten Registrierung trägt er in voller Höhe.",
      "Die Registrierung erfolgt binnen zwei Monaten nach der Unterzeichnung und seit dem 20. März 2025 digital über MyRent.",
    ],

    annexTitle: "Erläuternde Anlage",
    annexParagraphs: [
      "Artikel 3 par. 2 des Dekrets vom 15. März 2018 verlangt, dass die amtliche erläuternde Anlage der Wallonischen Region den Mietvertrag begleitet.",
      "Diese Anlage gehört nicht zu diesem elektronischen Dokument. Der Vermieter händigt sie dem Mieter gesondert aus.",
    ],

    closingTitle: "Unterzeichnung und Originale",
    closingParagraphs: (originals) => [
      `Von diesem Vertrag werden ${originals} elektronische Originale erstellt, eines für jede Partei. Jede Partei erhält das vollständig unterzeichnete Dokument.`,
      "Die Parteien unterzeichnen elektronisch mit einer fortgeschrittenen elektronischen Signatur.",
    ],
  },

  en: {
    documentTitle: "Student lease (Walloon Region)",
    articleLabel: "Article",
    optionalClausesHeading: "Additional provisions",
    signatureIntro: "The parties sign this lease below.",
    roleLandlord: "Landlord",
    roleTenant: "Tenant",

    partiesTitle: "Parties",
    landlordIs: (identity) => `Landlord: ${identity}.`,
    tenantIs: (identity) => `Tenant: ${identity}.`,
    partiesStatute:
      "The parties conclude a student lease under Chapter V of the Walloon decree of 15 March 2018 on the residential lease. Article 84 of that decree makes the chapter mandatory.",
    identityBase: (name, domicile) => `${name}, domiciled at ${domicile}`,
    identityBirth: (date, place) => `born on ${date} in ${place}`,
    identityCompany: (company, office, enterpriseNumber) =>
      `${company}, with its registered office at ${office}, enterprise number ${enterpriseNumber}`,

    leaseTypeTitle: "Type of lease",
    leaseTypeParagraphs: [
      "This contract is a student lease within the meaning of articles 76 to 84 of the decree of 15 March 2018. Article 3 par. 1 of the decree requires the type of lease to appear in the written document.",
    ],

    premisesTitle: "The let property",
    premisesParagraphs: (address, description) => [
      `The landlord lets to the tenant the property at ${address}.`,
      `The rooms and parts let are: ${description}.`,
    ],

    termTitle: "Term",
    termParagraphs: (start, end) => [
      end === null
        ? `The lease starts on ${start}.`
        : `The lease starts on ${start} and ends on ${end}.`,
      "Article 80 of the decree sets the term of a student lease at one year, unless the parties agree a shorter one.",
      "The lease ends at the agreed term.",
    ],

    rentTitle: "Rent",
    rentParagraphs: (rent, day) => [
      `The rent is ${rent} per month, excluding charges.`,
      `The tenant pays the rent by day ${day} of each month at the latest.`,
    ],

    chargesTitle: "Costs and charges",
    chargesNone: "No charges are due on top of the rent.",
    chargesCommon: (nature) =>
      `Common charges, nature and monthly amount: ${nature}.`,
    chargesCommonNone:
      "The landlord confirmed that no common charges are levied.",
    chargesPrivate: (nature) =>
      `Private charges, nature and monthly amount: ${nature}.`,
    chargesPrivateNone:
      "The landlord confirmed that no private charges are levied.",
    chargesFixed: (amount) =>
      `The charges are a lump sum: the amount of ${amount} per month is final and is not settled against the actual costs.`,
    chargesProvision: (amount) =>
      `The charges are advance payments: the amount of ${amount} per month is an advance settled against the actual costs.`,
    chargesAllocation: (method) =>
      `Method of calculating and allocating the charges: ${method}.`,

    metersTitle: "Meters",
    metersIndividual:
      "The let property has individual meters for water, gas and electricity.",
    metersCollective:
      "The let property has no individual meters; the meters are collective.",
    metersMixed:
      "The let property has individual meters for part of the supply and collective meters for the rest.",

    epcTitle: "PEB certificate",
    epcParagraphs: (date, index) => [
      `The date of the last PEB certificate of the let property is ${date}.`,
      `The performance index of the let property is: ${index}.`,
    ],

    depositTitle: "Rent deposit",
    depositParagraphs: (amount, account) => {
      const out = [
        `The rent deposit is ${amount}.`,
        "Article 82/1 of the decree caps the deposit on a student lease at two months rent.",
      ];
      if (account) out.push(`The deposit is held on account ${account}.`);
      return out;
    },

    inventoryTitle: "Inventory of the premises",
    inventoryParagraphs: [
      "The parties draw up a detailed and contradictory inventory, either while the property is unoccupied or within the first month of occupation (article 27 of the decree).",
      "Where the parties jointly appoint an expert, the cost is borne in common and in equal shares. Where one party alone appoints an expert, that party bears the cost.",
      "Article 25/1 of the decree holds not to have been written any clause charging the tenant for a third party's intervention, unless the tenant commissioned that intervention.",
    ],

    tenantExitTitle: "Termination by the tenant",
    tenantExitParagraphs: [
      "The tenant may end the lease at any time on two months notice and against an indemnity of three months rent (article 81 of the decree).",
      "Notice may not be given after 15 March.",
      "The indemnity is not due where the tenant's enrolment is refused or abandoned, where an assignment of the lease is accepted, or on the death of a parent or of another person who provides for the tenant's maintenance.",
    ],

    landlordExitTitle: "Termination by the landlord",
    landlordExitParagraphs: [
      "Chapter V of the decree gives the landlord no right to end a student lease early.",
      "The landlord therefore cannot give notice before the agreed term.",
    ],

    registrationTitle: "Registration",
    registrationParagraphs: [
      "The landlord has this lease registered. That is the landlord's own duty (article 53 of the decree) and the cost of late registration is entirely the landlord's.",
      "Registration is done within two months of signature and, since 20 March 2025, digitally through MyRent.",
    ],

    annexTitle: "Explanatory annex",
    annexParagraphs: [
      "Article 3 par. 2 of the decree of 15 March 2018 requires the official explanatory annex of the Walloon Region to accompany the lease.",
      "That annex is not contained in this electronic document. The landlord gives it to the tenant separately.",
    ],

    closingTitle: "Signature and originals",
    closingParagraphs: (originals) => [
      `${originals} electronic originals of this lease are drawn up, one for each party. Each party receives the fully signed document.`,
      "The parties sign electronically with an advanced electronic signature.",
    ],
  },
};

function walloniaIdentity(
  copy: WalloniaStudentCopy,
  party: LeaseParty,
): string {
  if (party.companyName) {
    return copy.identityCompany(
      party.companyName,
      party.domicile ?? "",
      party.enterpriseNumber ?? "",
    );
  }
  const base = copy.identityBase(personName(party), party.domicile ?? "");
  // Walloon art. 3 par. 1 wants the date and place of birth outright, with no
  // register-number route.
  if (party.birthDate && party.birthPlace) {
    return `${base}, ${copy.identityBirth(formatShortDate(party.birthDate), party.birthPlace)}`;
  }
  return base;
}

function walloniaCharges(
  copy: WalloniaStudentCopy,
  params: LeaseDocumentParams,
): string[] {
  const { money } = params;
  if (money.monthlyCharges <= 0) return [copy.chargesNone];
  const amount = formatEur(money.monthlyCharges);
  const out: string[] = [];
  // Walloon art. 3 par. 1 wants the common and the private charges as two
  // separate items. An item confirmed as none is printed as a statement rather
  // than dropped, so the reader can see the question was answered.
  out.push(
    money.chargesCommon === "" || money.chargesCommon === null
      ? copy.chargesCommonNone
      : copy.chargesCommon(money.chargesCommon),
  );
  out.push(
    money.chargesPrivate === "" || money.chargesPrivate === null
      ? copy.chargesPrivateNone
      : copy.chargesPrivate(money.chargesPrivate),
  );
  out.push(
    money.chargesType === "provision"
      ? copy.chargesProvision(amount)
      : copy.chargesFixed(amount),
  );
  if (money.chargesType === "provision" && money.chargesAllocation) {
    out.push(copy.chargesAllocation(money.chargesAllocation));
  }
  return out;
}

function walloniaMeters(
  copy: WalloniaStudentCopy,
  params: LeaseDocumentParams,
): string[] {
  switch (params.premises.metersKind) {
    case "collective":
      return [copy.metersCollective];
    case "mixed":
      return [copy.metersMixed];
    default:
      return [copy.metersIndividual];
  }
}

function walloniaContent(copy: WalloniaStudentCopy): StudentLeaseContent {
  return {
    title: copy.documentTitle,
    articleLabel: copy.articleLabel,
    optionalClausesHeading: copy.optionalClausesHeading,
    signatureIntro: copy.signatureIntro,
    roleLabels: { landlord: copy.roleLandlord, tenant: copy.roleTenant },
    annexArticleTitle: copy.annexTitle,
    articles: (params) => [
      {
        title: copy.partiesTitle,
        paragraphs: [
          copy.landlordIs(walloniaIdentity(copy, params.landlord)),
          ...params.tenants.map((tenant) =>
            copy.tenantIs(walloniaIdentity(copy, tenant)),
          ),
          copy.partiesStatute,
        ],
      },
      { title: copy.leaseTypeTitle, paragraphs: copy.leaseTypeParagraphs },
      {
        title: copy.premisesTitle,
        paragraphs: copy.premisesParagraphs(
          joinLines(params.premises.addressLines),
          params.premises.description ?? "",
        ),
      },
      {
        title: copy.termTitle,
        paragraphs: copy.termParagraphs(
          formatLongDate(params.startDate, params.language),
          params.endDate
            ? formatLongDate(params.endDate, params.language)
            : null,
        ),
      },
      {
        title: copy.rentTitle,
        paragraphs: copy.rentParagraphs(
          formatEur(params.money.monthlyRent),
          String(params.money.paymentDay),
        ),
      },
      { title: copy.chargesTitle, paragraphs: walloniaCharges(copy, params) },
      { title: copy.metersTitle, paragraphs: walloniaMeters(copy, params) },
      {
        title: copy.epcTitle,
        paragraphs: copy.epcParagraphs(
          formatShortDate(params.premises.epcCertificateDate ?? ""),
          params.premises.epcIndex ?? "",
        ),
      },
      {
        title: copy.depositTitle,
        paragraphs: copy.depositParagraphs(
          formatEur(params.money.deposit),
          params.money.depositAccount,
        ),
      },
      { title: copy.inventoryTitle, paragraphs: copy.inventoryParagraphs },
      { title: copy.tenantExitTitle, paragraphs: copy.tenantExitParagraphs },
      {
        title: copy.landlordExitTitle,
        paragraphs: copy.landlordExitParagraphs,
      },
      {
        title: copy.registrationTitle,
        paragraphs: copy.registrationParagraphs,
      },
      { title: copy.annexTitle, paragraphs: copy.annexParagraphs },
    ],
    closing: (params) => ({
      title: copy.closingTitle,
      paragraphs: copy.closingParagraphs(String(params.tenants.length + 1)),
    }),
  };
}

// ---------------------------------------------------------------------------
// Brussels: Code bruxellois du Logement, arts. 253 to 261
// ---------------------------------------------------------------------------

interface BrusselsStudentCopy {
  documentTitle: string;
  articleLabel: string;
  optionalClausesHeading: string;
  signatureIntro: string;
  roleLandlord: string;
  roleTenant: string;

  partiesTitle: string;
  landlordIs: (identity: string) => string;
  tenantIs: (identity: string) => string;
  partiesStatute: string;
  identityBase: (name: string, domicile: string) => string;
  identityWithoutDomicile: (name: string) => string;
  identityCompany: (
    company: string,
    office: string,
    enterpriseNumber: string,
  ) => string;

  premisesTitle: string;
  premisesParagraphs: (address: string, description: string) => string[];

  termTitle: string;
  termParagraphs: (start: string, end: string | null) => string[];

  rentTitle: string;
  rentParagraphs: (rent: string, day: string) => string[];

  referenceRentTitle: string;
  referenceRentParagraphs: (value: string) => string[];

  chargesTitle: string;
  chargesNone: string;
  chargesList: (list: string) => string;
  chargesAmount: (amount: string) => string;
  chargesFixed: string;
  chargesProvision: string;
  chargesAllocation: (method: string) => string;

  quotitiesTitle: string;
  quotitiesValue: (quotities: string) => string;
  quotitiesNone: string;

  metersTitle: string;
  metersIndividual: string;
  metersCollective: string;
  metersMixed: string;
  metersNumbers: (meters: string) => string;

  depositTitle: string;
  depositAmount: (amount: string) => string;
  depositCapNew: string;
  depositCapOld: string;
  depositAccount: (account: string) => string;

  inventoryTitle: string;
  inventoryParagraphs: string[];

  registrationTitle: string;
  registrationParagraphs: string[];

  annexTitle: string;
  annexParagraphs: string[];

  closingTitle: string;
  closingParagraphs: (originals: string) => string[];
}

const BRUSSELS_STUDENT_COPY: Record<LetterLanguage, BrusselsStudentCopy> = {
  nl: {
    documentTitle: "Studentenhuurovereenkomst (Brussels Hoofdstedelijk Gewest)",
    articleLabel: "Artikel",
    optionalClausesHeading: "Bijkomende bedingen",
    signatureIntro: "De partijen ondertekenen deze overeenkomst hieronder.",
    roleLandlord: "Verhuurder",
    roleTenant: "Huurder",

    partiesTitle: "Partijen",
    landlordIs: (identity) => `Verhuurder: ${identity}.`,
    tenantIs: (identity) => `Huurder: ${identity}.`,
    partiesStatute:
      "Partijen sluiten een studentenhuurovereenkomst die wordt beheerst door de artikelen 253 tot 261 van de Brusselse Huisvestingscode.",
    identityBase: (name, domicile) => `${name}, wonend te ${domicile}`,
    identityWithoutDomicile: (name) => name,
    identityCompany: (company, office, enterpriseNumber) =>
      `${company}, met maatschappelijke zetel te ${office}, ondernemingsnummer ${enterpriseNumber}`,

    premisesTitle: "Het gehuurde goed",
    premisesParagraphs: (address, description) => [
      `De verhuurder verhuurt aan de huurder het goed gelegen te ${address}.`,
      `De verhuurde ruimten en delen zijn: ${description}.`,
    ],

    termTitle: "Duur en einde van de overeenkomst",
    termParagraphs: (start, end) => [
      end === null
        ? `De overeenkomst gaat in op ${start}.`
        : `De overeenkomst gaat in op ${start} en eindigt op ${end}.`,
      "Artikel 256 par. 1 van de Brusselse Huisvestingscode stelt de duur van de studentenhuurovereenkomst op twaalf maanden en laat geen langere duur toe.",
      "De huurder kan de overeenkomst op elk ogenblik beëindigen met een opzeggingstermijn van twee maanden en zonder vergoeding (artikel 256 par. 2).",
      "De verhuurder kan de overeenkomst alleen op de vervaldag beëindigen, met een opzeggingstermijn van drie maanden.",
      "Een overeenkomst van minder dan drie maanden kan niet vroegtijdig worden beëindigd.",
    ],

    rentTitle: "Huurprijs",
    rentParagraphs: (rent, day) => [
      `De huurprijs bedraagt ${rent} per maand, privatieve en gemeenschappelijke kosten niet inbegrepen.`,
      `De huurder betaalt de huurprijs uiterlijk op dag ${day} van elke maand.`,
    ],

    referenceRentTitle: "Referentiehuurprijs",
    referenceRentParagraphs: (value) => [
      `De referentiehuurprijs die op loyers.brussels voor een vergelijkbaar goed wordt bekendgemaakt, is: ${value}.`,
      "Artikel 218 van de Brusselse Huisvestingscode verplicht die vermelding in de huurovereenkomst.",
    ],

    chargesTitle: "Kosten en lasten",
    chargesNone: "Er zijn geen kosten verschuldigd bovenop de huurprijs.",
    chargesList: (list) => `Lijst van de kosten: ${list}.`,
    chargesAmount: (amount) => `Bedrag: ${amount} per maand.`,
    chargesFixed:
      "Berekeningsbasis: de kosten zijn forfaitair en worden niet afgerekend op de werkelijke kosten.",
    chargesProvision:
      "Berekeningsbasis: de kosten zijn provisies die worden afgerekend op de werkelijke kosten.",
    chargesAllocation: (method) => `Berekeningswijze van de kosten: ${method}.`,

    quotitiesTitle: "Quotiteiten in de mede-eigendom",
    quotitiesValue: (quotities) =>
      `De quotiteiten van het gehuurde goed in de mede-eigendom zijn: ${quotities}.`,
    quotitiesNone:
      "De verhuurder heeft bevestigd dat het gehuurde goed geen deel uitmaakt van een mede-eigendom.",

    metersTitle: "Meters",
    metersIndividual:
      "Het gehuurde goed beschikt over individuele meters voor water, gas en elektriciteit.",
    metersCollective:
      "Het gehuurde goed beschikt niet over individuele meters; de meters zijn gemeenschappelijk.",
    metersMixed:
      "Het gehuurde goed beschikt voor een deel van de nutsvoorzieningen over individuele meters en voor het andere deel over gemeenschappelijke meters.",
    metersNumbers: (meters) => `Meternummers en EAN-codes: ${meters}.`,

    depositTitle: "Huurwaarborg",
    depositAmount: (amount) => `De huurwaarborg bedraagt ${amount}.`,
    depositCapNew:
      "Voor overeenkomsten die vanaf 1 november 2024 worden gesloten of hernieuwd, mag de waarborg niet meer bedragen dan twee maanden huur en moet ze een van de vormen aannemen die de Huisvestingscode opsomt.",
    depositCapOld:
      "Voor overeenkomsten die voor 1 november 2024 zijn gesloten, kan de waarborg naargelang de gekozen vorm oplopen tot drie maanden huur.",
    depositAccount: (account) =>
      `De waarborg wordt geplaatst op rekening ${account}.`,

    inventoryTitle: "Plaatsbeschrijving",
    inventoryParagraphs: [
      "Partijen maken een omstandige plaatsbeschrijving op tegenspraak, hetzij in de periode dat het goed onbewoond is, hetzij in de eerste maand van bewoning (artikel 220 van de Brusselse Huisvestingscode).",
      "Partijen kunnen samen een gespecialiseerde derde aanstellen; zijn erelonen worden onder hen verdeeld. Een partij die haar eigen deskundige aanstelt, draagt daarvan alleen de kosten.",
      "Bestaan er individuele meters, dan nemen de plaatsbeschrijving bij intrede en bij uittrede de meterstanden, de meternummers en de EAN-codes over.",
      "De plaatsbeschrijving bij uittrede wordt opgemaakt nadat de huurder het goed heeft verlaten en voor de sleutels aan de verhuurder worden overhandigd, en uiterlijk binnen de maand na het verlaten van het goed.",
    ],

    registrationTitle: "Registratie",
    registrationParagraphs: [
      "De verhuurder laat deze overeenkomst binnen twee maanden na de ondertekening registreren. De kosten van een laattijdige registratie zijn volledig voor zijn rekening.",
      "Sinds het arrest van het Grondwettelijk Hof van 3 april 2025 wordt een Brusselse huurovereenkomst zowel bij het federale register MyRent als bij het gewestelijke register IRISrent geregistreerd; geen van beide vervangt het andere.",
      "Zolang de overeenkomst niet is geregistreerd, kan de huurprijs niet worden geïndexeerd.",
    ],

    annexTitle: "Toelichtingsbijlage",
    annexParagraphs: [
      "Artikel 218 par. 5 van de Brusselse Huisvestingscode vereist dat de officiële toelichtingsbijlage van het Brussels Hoofdstedelijk Gewest de huurovereenkomst vergezelt.",
      "Die toelichtingsbijlage zit niet in dit elektronische document. De verhuurder overhandigt ze apart aan de huurder.",
    ],

    closingTitle: "Ondertekening en originelen",
    closingParagraphs: (originals) => [
      `Van deze overeenkomst worden ${originals} elektronische originelen opgemaakt, een voor elke partij, en deze overeenkomst vermeldt dat aantal zoals artikel 218 par. 6 van de Brusselse Huisvestingscode vereist.`,
      "Elke partij ontvangt het volledig ondertekende document.",
      "De partijen ondertekenen elektronisch met een geavanceerde elektronische handtekening.",
    ],
  },

  fr: {
    documentTitle: "Bail étudiant (Région de Bruxelles-Capitale)",
    articleLabel: "Article",
    optionalClausesHeading: "Clauses complémentaires",
    signatureIntro: "Les parties signent le présent bail ci-dessous.",
    roleLandlord: "Bailleur",
    roleTenant: "Preneur",

    partiesTitle: "Parties",
    landlordIs: (identity) => `Bailleur: ${identity}.`,
    tenantIs: (identity) => `Preneur: ${identity}.`,
    partiesStatute:
      "Les parties concluent un bail étudiant régi par les articles 253 à 261 du Code bruxellois du Logement.",
    identityBase: (name, domicile) =>
      `${name}, ayant son domicile à ${domicile}`,
    identityWithoutDomicile: (name) => name,
    identityCompany: (company, office, enterpriseNumber) =>
      `${company}, dont le siège est établi à ${office}, numéro d'entreprise ${enterpriseNumber}`,

    premisesTitle: "Le bien loué",
    premisesParagraphs: (address, description) => [
      `Le bailleur donne en location au preneur le bien situé ${address}.`,
      `Les pièces et parties louées sont: ${description}.`,
    ],

    termTitle: "Durée et fin du bail",
    termParagraphs: (start, end) => [
      end === null
        ? `Le bail prend cours le ${start}.`
        : `Le bail prend cours le ${start} et se termine le ${end}.`,
      "L'article 256 par. 1 du Code bruxellois du Logement fixe la durée du bail étudiant à douze mois et ne permet pas une durée plus longue.",
      "Le preneur peut résilier le bail à tout moment moyennant un préavis de deux mois et sans indemnité (article 256 par. 2).",
      "Le bailleur ne peut mettre fin au bail qu'à son échéance, moyennant un préavis de trois mois.",
      "Un bail d'une durée inférieure à trois mois ne peut pas être résilié anticipativement.",
    ],

    rentTitle: "Loyer",
    rentParagraphs: (rent, day) => [
      `Le loyer s'élève à ${rent} par mois, hors charges privatives et communes.`,
      `Le preneur paie le loyer au plus tard le jour ${day} de chaque mois.`,
    ],

    referenceRentTitle: "Loyer de référence",
    referenceRentParagraphs: (value) => [
      `Le loyer de référence publié sur loyers.brussels pour un bien comparable est: ${value}.`,
      "L'article 218 du Code bruxellois du Logement impose que cette donnée figure dans le bail.",
    ],

    chargesTitle: "Charges",
    chargesNone: "Aucune charge n'est due en plus du loyer.",
    chargesList: (list) => `Liste des charges: ${list}.`,
    chargesAmount: (amount) => `Montant: ${amount} par mois.`,
    chargesFixed:
      "Base de calcul: les charges sont forfaitaires et ne sont pas décomptées sur les frais réels.",
    chargesProvision:
      "Base de calcul: les charges sont des provisions décomptées sur les frais réels.",
    chargesAllocation: (method) => `Méthode de calcul des charges: ${method}.`,

    quotitiesTitle: "Quotités dans la copropriété",
    quotitiesValue: (quotities) =>
      `Les quotités du bien loué dans la copropriété sont: ${quotities}.`,
    quotitiesNone:
      "Le bailleur a confirmé que le bien loué ne fait pas partie d'une copropriété.",

    metersTitle: "Compteurs",
    metersIndividual:
      "Le bien loué dispose de compteurs individuels pour l'eau, le gaz et l'électricité.",
    metersCollective:
      "Le bien loué ne dispose pas de compteurs individuels; les compteurs sont collectifs.",
    metersMixed:
      "Le bien loué dispose de compteurs individuels pour une partie des fournitures et de compteurs collectifs pour l'autre partie.",
    metersNumbers: (meters) => `Numéros de compteur et codes EAN: ${meters}.`,

    depositTitle: "Garantie locative",
    depositAmount: (amount) => `La garantie locative s'élève à ${amount}.`,
    depositCapNew:
      "Pour les baux conclus ou renouvelés à partir du 1er novembre 2024, la garantie ne peut excéder deux mois de loyer et doit prendre une des formes énumérées par le Code.",
    depositCapOld:
      "Pour les baux conclus avant le 1er novembre 2024, la garantie peut atteindre trois mois de loyer selon la forme choisie.",
    depositAccount: (account) =>
      `La garantie est placée sur le compte ${account}.`,

    inventoryTitle: "État des lieux",
    inventoryParagraphs: [
      "Les parties dressent un état des lieux détaillé et contradictoire, soit pendant la période où le bien est inoccupé, soit pendant le premier mois d'occupation (article 220 du Code bruxellois du Logement).",
      "Les parties peuvent désigner ensemble un tiers spécialisé, dont les honoraires sont partagés entre elles. Une partie qui désigne son propre expert en supporte seule les frais.",
      "Lorsque des compteurs individuels existent, les états des lieux d'entrée et de sortie reprennent les relevés, les numéros de compteur et les codes EAN.",
      "L'état des lieux de sortie est établi après la libération des lieux par le preneur et avant la remise des clés au bailleur, et au plus tard dans le mois de la libération des lieux.",
    ],

    registrationTitle: "Enregistrement",
    registrationParagraphs: [
      "Le bailleur fait enregistrer le présent bail dans les deux mois de la signature. Les frais d'un enregistrement tardif sont entièrement à sa charge.",
      "Depuis l'arrêt de la Cour constitutionnelle du 3 avril 2025, un bail bruxellois s'enregistre auprès du registre fédéral MyRent et du registre régional IRISrent; aucun des deux ne remplace l'autre.",
      "Tant que le bail n'est pas enregistré, le loyer ne peut pas être indexé.",
    ],

    annexTitle: "Annexe explicative",
    annexParagraphs: [
      "L'article 218 par. 5 du Code bruxellois du Logement exige que l'annexe explicative officielle de la Région de Bruxelles-Capitale accompagne le bail.",
      "Cette annexe ne se trouve pas dans le présent document électronique. Le bailleur la remet séparément au preneur.",
    ],

    closingTitle: "Signature et originaux",
    closingParagraphs: (originals) => [
      `Il est établi ${originals} originaux électroniques du présent bail, un par partie, et le présent bail mentionne ce nombre comme l'exige l'article 218 par. 6 du Code bruxellois du Logement.`,
      "Chaque partie reçoit le document intégralement signé.",
      "Les parties signent par voie électronique au moyen d'une signature électronique avancée.",
    ],
  },

  de: {
    documentTitle: "Studentenmietvertrag (Region Brüssel-Hauptstadt)",
    articleLabel: "Artikel",
    optionalClausesHeading: "Zusätzliche Bestimmungen",
    signatureIntro: "Die Parteien unterzeichnen diesen Vertrag nachstehend.",
    roleLandlord: "Vermieter",
    roleTenant: "Mieter",

    partiesTitle: "Parteien",
    landlordIs: (identity) => `Vermieter: ${identity}.`,
    tenantIs: (identity) => `Mieter: ${identity}.`,
    partiesStatute:
      "Die Parteien schließen einen Studentenmietvertrag, der den Artikeln 253 bis 261 des Brüsseler Wohngesetzbuches unterliegt.",
    identityBase: (name, domicile) => `${name}, wohnhaft in ${domicile}`,
    identityWithoutDomicile: (name) => name,
    identityCompany: (company, office, enterpriseNumber) =>
      `${company}, mit Gesellschaftssitz in ${office}, Unternehmensnummer ${enterpriseNumber}`,

    premisesTitle: "Die Mietsache",
    premisesParagraphs: (address, description) => [
      `Der Vermieter vermietet dem Mieter das Objekt in ${address}.`,
      `Vermietet sind folgende Räume und Teile: ${description}.`,
    ],

    termTitle: "Dauer und Ende des Vertrags",
    termParagraphs: (start, end) => [
      end === null
        ? `Der Vertrag beginnt am ${start}.`
        : `Der Vertrag beginnt am ${start} und endet am ${end}.`,
      "Artikel 256 par. 1 des Brüsseler Wohngesetzbuches setzt die Dauer des Studentenmietvertrags auf zwölf Monate fest und lässt keine längere Dauer zu.",
      "Der Mieter kann den Vertrag jederzeit mit einer Kündigungsfrist von zwei Monaten und ohne Entschädigung beenden (Artikel 256 par. 2).",
      "Der Vermieter kann den Vertrag nur zu seinem Ablauf beenden, mit einer Kündigungsfrist von drei Monaten.",
      "Ein Vertrag mit einer Dauer von weniger als drei Monaten kann nicht vorzeitig beendet werden.",
    ],

    rentTitle: "Miete",
    rentParagraphs: (rent, day) => [
      `Die Miete beträgt ${rent} pro Monat, ohne private und gemeinschaftliche Nebenkosten.`,
      `Der Mieter zahlt die Miete spätestens am Tag ${day} jedes Monats.`,
    ],

    referenceRentTitle: "Referenzmiete",
    referenceRentParagraphs: (value) => [
      `Die auf loyers.brussels für ein vergleichbares Objekt veröffentlichte Referenzmiete lautet: ${value}.`,
      "Artikel 218 des Brüsseler Wohngesetzbuches verlangt diese Angabe im Mietvertrag.",
    ],

    chargesTitle: "Kosten und Lasten",
    chargesNone: "Zusätzlich zur Miete sind keine Kosten geschuldet.",
    chargesList: (list) => `Liste der Kosten: ${list}.`,
    chargesAmount: (amount) => `Betrag: ${amount} pro Monat.`,
    chargesFixed:
      "Berechnungsgrundlage: die Kosten sind pauschal und werden nicht mit den tatsächlichen Kosten abgerechnet.",
    chargesProvision:
      "Berechnungsgrundlage: die Kosten sind Vorschüsse, die mit den tatsächlichen Kosten abgerechnet werden.",
    chargesAllocation: (method) => `Berechnungsmethode der Kosten: ${method}.`,

    quotitiesTitle: "Anteile am Miteigentum",
    quotitiesValue: (quotities) =>
      `Die Anteile der Mietsache am Miteigentum betragen: ${quotities}.`,
    quotitiesNone:
      "Der Vermieter hat bestätigt, dass die Mietsache nicht zu einem Miteigentum gehört.",

    metersTitle: "Zähler",
    metersIndividual:
      "Die Mietsache verfügt über eigene Zähler für Wasser, Gas und Strom.",
    metersCollective:
      "Die Mietsache verfügt über keine eigenen Zähler; die Zähler sind gemeinschaftlich.",
    metersMixed:
      "Die Mietsache verfügt für einen Teil der Versorgung über eigene Zähler und für den anderen Teil über gemeinschaftliche Zähler.",
    metersNumbers: (meters) => `Zählernummern und EAN-Codes: ${meters}.`,

    depositTitle: "Mietkaution",
    depositAmount: (amount) => `Die Mietkaution beträgt ${amount}.`,
    depositCapNew:
      "Für Verträge, die ab dem 1. November 2024 geschlossen oder erneuert werden, darf die Kaution zwei Monatsmieten nicht übersteigen und muss eine der im Gesetzbuch aufgezählten Formen annehmen.",
    depositCapOld:
      "Für Verträge, die vor dem 1. November 2024 geschlossen wurden, kann die Kaution je nach gewählter Form bis zu drei Monatsmieten betragen.",
    depositAccount: (account) =>
      `Die Kaution wird auf das Konto ${account} hinterlegt.`,

    inventoryTitle: "Bestandsaufnahme",
    inventoryParagraphs: [
      "Die Parteien erstellen eine ausführliche Bestandsaufnahme im Beisein beider Parteien, entweder während das Objekt unbewohnt ist oder im ersten Monat der Bewohnung (Artikel 220 des Brüsseler Wohngesetzbuches).",
      "Die Parteien können gemeinsam einen spezialisierten Dritten bestellen, dessen Honorar sie unter sich teilen. Eine Partei, die ihren eigenen Sachverständigen bestellt, trägt dessen Kosten allein.",
      "Bestehen eigene Zähler, so übernehmen die Bestandsaufnahmen bei Einzug und bei Auszug die Zählerstände, die Zählernummern und die EAN-Codes.",
      "Die Bestandsaufnahme bei Auszug wird erstellt, nachdem der Mieter das Objekt geräumt hat und bevor die Schlüssel dem Vermieter übergeben werden, spätestens jedoch binnen eines Monats nach der Räumung.",
    ],

    registrationTitle: "Registrierung",
    registrationParagraphs: [
      "Der Vermieter lässt diesen Vertrag binnen zwei Monaten nach der Unterzeichnung registrieren. Die Kosten einer verspäteten Registrierung trägt er in voller Höhe.",
      "Seit dem Urteil des Verfassungsgerichtshofs vom 3. April 2025 wird ein Brüsseler Mietvertrag sowohl beim föderalen Register MyRent als auch beim regionalen Register IRISrent registriert; keines von beiden ersetzt das andere.",
      "Solange der Vertrag nicht registriert ist, kann die Miete nicht indexiert werden.",
    ],

    annexTitle: "Erläuternde Anlage",
    annexParagraphs: [
      "Artikel 218 par. 5 des Brüsseler Wohngesetzbuches verlangt, dass die amtliche erläuternde Anlage der Region Brüssel-Hauptstadt den Mietvertrag begleitet.",
      "Diese Anlage gehört nicht zu diesem elektronischen Dokument. Der Vermieter händigt sie dem Mieter gesondert aus.",
    ],

    closingTitle: "Unterzeichnung und Originale",
    closingParagraphs: (originals) => [
      `Von diesem Vertrag werden ${originals} elektronische Originale erstellt, eines für jede Partei, und dieser Vertrag nennt diese Zahl, wie Artikel 218 par. 6 des Brüsseler Wohngesetzbuches es verlangt.`,
      "Jede Partei erhält das vollständig unterzeichnete Dokument.",
      "Die Parteien unterzeichnen elektronisch mit einer fortgeschrittenen elektronischen Signatur.",
    ],
  },

  en: {
    documentTitle: "Student lease (Brussels Capital Region)",
    articleLabel: "Article",
    optionalClausesHeading: "Additional provisions",
    signatureIntro: "The parties sign this lease below.",
    roleLandlord: "Landlord",
    roleTenant: "Tenant",

    partiesTitle: "Parties",
    landlordIs: (identity) => `Landlord: ${identity}.`,
    tenantIs: (identity) => `Tenant: ${identity}.`,
    partiesStatute:
      "The parties conclude a student lease governed by articles 253 to 261 of the Brussels Housing Code.",
    identityBase: (name, domicile) => `${name}, domiciled at ${domicile}`,
    identityWithoutDomicile: (name) => name,
    identityCompany: (company, office, enterpriseNumber) =>
      `${company}, with its registered office at ${office}, enterprise number ${enterpriseNumber}`,

    premisesTitle: "The let property",
    premisesParagraphs: (address, description) => [
      `The landlord lets to the tenant the property at ${address}.`,
      `The rooms and parts let are: ${description}.`,
    ],

    termTitle: "Term and end of the lease",
    termParagraphs: (start, end) => [
      end === null
        ? `The lease starts on ${start}.`
        : `The lease starts on ${start} and ends on ${end}.`,
      "Article 256 par. 1 of the Brussels Housing Code sets the term of a student lease at twelve months and permits no longer term.",
      "The tenant may end the lease at any time on two months notice and with no indemnity (article 256 par. 2).",
      "The landlord may end the lease only at its expiry, on three months notice.",
      "A lease of under three months cannot be terminated early.",
    ],

    rentTitle: "Rent",
    rentParagraphs: (rent, day) => [
      `The rent is ${rent} per month, excluding private and common charges.`,
      `The tenant pays the rent by day ${day} of each month at the latest.`,
    ],

    referenceRentTitle: "Reference rent",
    referenceRentParagraphs: (value) => [
      `The reference rent published on loyers.brussels for a comparable property is: ${value}.`,
      "Article 218 of the Brussels Housing Code requires that figure to appear in the lease.",
    ],

    chargesTitle: "Costs and charges",
    chargesNone: "No charges are due on top of the rent.",
    chargesList: (list) => `List of the charges: ${list}.`,
    chargesAmount: (amount) => `Amount: ${amount} per month.`,
    chargesFixed:
      "Calculation basis: the charges are a lump sum and are not settled against the actual costs.",
    chargesProvision:
      "Calculation basis: the charges are advance payments settled against the actual costs.",
    chargesAllocation: (method) =>
      `Method of calculating the charges: ${method}.`,

    quotitiesTitle: "Quotities in the co-ownership",
    quotitiesValue: (quotities) =>
      `The quotities of the let property in the co-ownership are: ${quotities}.`,
    quotitiesNone:
      "The landlord confirmed that the let property is not in a co-ownership.",

    metersTitle: "Meters",
    metersIndividual:
      "The let property has individual meters for water, gas and electricity.",
    metersCollective:
      "The let property has no individual meters; the meters are collective.",
    metersMixed:
      "The let property has individual meters for part of the supply and collective meters for the rest.",
    metersNumbers: (meters) => `Meter numbers and EAN codes: ${meters}.`,

    depositTitle: "Rent deposit",
    depositAmount: (amount) => `The rent deposit is ${amount}.`,
    depositCapNew:
      "For leases concluded or renewed from 1 November 2024, the deposit may not exceed two months rent and must take one of the forms the Code lists.",
    depositCapOld:
      "For leases concluded before 1 November 2024, the deposit may reach three months rent depending on the form chosen.",
    depositAccount: (account) => `The deposit is held on account ${account}.`,

    inventoryTitle: "Inventory of the premises",
    inventoryParagraphs: [
      "The parties draw up a detailed and contradictory inventory, either while the property is unoccupied or within the first month of occupation (article 220 of the Brussels Housing Code).",
      "The parties may jointly appoint one specialised third party, whose fees they share. A party appointing its own expert bears that cost alone.",
      "Where individual meters exist, the entry and exit inventories carry the readings, the meter numbers and the EAN codes.",
      "The exit inventory is drawn up after the tenant has vacated and before the keys are handed back to the landlord, and within one month of vacating at the latest.",
    ],

    registrationTitle: "Registration",
    registrationParagraphs: [
      "The landlord has this lease registered within two months of signature. The cost of late registration is entirely the landlord's.",
      "Since the Constitutional Court judgment of 3 April 2025, a Brussels lease is registered both with the federal register MyRent and with the regional register IRISrent; neither replaces the other.",
      "While the lease is not registered, the rent cannot be indexed.",
    ],

    annexTitle: "Explanatory annex",
    annexParagraphs: [
      "Article 218 par. 5 of the Brussels Housing Code requires the official explanatory annex of the Brussels Capital Region to accompany the lease.",
      "That annex is not contained in this electronic document. The landlord gives it to the tenant separately.",
    ],

    closingTitle: "Signature and originals",
    closingParagraphs: (originals) => [
      `${originals} electronic originals of this lease are drawn up, one for each party, and this lease states that number as article 218 par. 6 of the Brussels Housing Code requires.`,
      "Each party receives the fully signed document.",
      "The parties sign electronically with an advanced electronic signature.",
    ],
  },
};

function brusselsIdentity(
  copy: BrusselsStudentCopy,
  party: LeaseParty,
): string {
  if (party.companyName) {
    return copy.identityCompany(
      party.companyName,
      party.domicile ?? "",
      party.enterpriseNumber ?? "",
    );
  }
  const name = personName(party);
  // CBL art. 218 asks for the complete identity and names no field, so the
  // domicile is printed when it was answered and never demanded.
  return party.domicile
    ? copy.identityBase(name, party.domicile)
    : copy.identityWithoutDomicile(name);
}

function brusselsCharges(
  copy: BrusselsStudentCopy,
  params: LeaseDocumentParams,
): string[] {
  const { money } = params;
  if (money.monthlyCharges <= 0) return [copy.chargesNone];
  const out = [
    copy.chargesList(money.chargesBreakdown ?? ""),
    copy.chargesAmount(formatEur(money.monthlyCharges)),
    money.chargesType === "provision"
      ? copy.chargesProvision
      : copy.chargesFixed,
  ];
  if (money.chargesType === "provision" && money.chargesAllocation) {
    out.push(copy.chargesAllocation(money.chargesAllocation));
  }
  return out;
}

function brusselsMeters(
  copy: BrusselsStudentCopy,
  params: LeaseDocumentParams,
): string[] {
  const { metersKind, meters } = params.premises;
  if (metersKind === "collective") return [copy.metersCollective];
  const out = [
    metersKind === "mixed" ? copy.metersMixed : copy.metersIndividual,
  ];
  if (meters) out.push(copy.metersNumbers(meters));
  return out;
}

function brusselsDeposit(
  copy: BrusselsStudentCopy,
  params: LeaseDocumentParams,
): string[] {
  const out = [
    copy.depositAmount(formatEur(params.money.deposit)),
    params.signingDate >= BRUSSELS_NEW_REGIME_FROM
      ? copy.depositCapNew
      : copy.depositCapOld,
  ];
  if (params.money.depositAccount) {
    out.push(copy.depositAccount(params.money.depositAccount));
  }
  return out;
}

function brusselsContent(copy: BrusselsStudentCopy): StudentLeaseContent {
  return {
    title: copy.documentTitle,
    articleLabel: copy.articleLabel,
    optionalClausesHeading: copy.optionalClausesHeading,
    signatureIntro: copy.signatureIntro,
    roleLabels: { landlord: copy.roleLandlord, tenant: copy.roleTenant },
    annexArticleTitle: copy.annexTitle,
    articles: (params) => [
      {
        title: copy.partiesTitle,
        paragraphs: [
          copy.landlordIs(brusselsIdentity(copy, params.landlord)),
          ...params.tenants.map((tenant) =>
            copy.tenantIs(brusselsIdentity(copy, tenant)),
          ),
          copy.partiesStatute,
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
        title: copy.termTitle,
        paragraphs: copy.termParagraphs(
          formatLongDate(params.startDate, params.language),
          params.endDate
            ? formatLongDate(params.endDate, params.language)
            : null,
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
        title: copy.referenceRentTitle,
        paragraphs: copy.referenceRentParagraphs(
          params.money.referenceRent ?? "",
        ),
      },
      { title: copy.chargesTitle, paragraphs: brusselsCharges(copy, params) },
      {
        title: copy.quotitiesTitle,
        paragraphs: [
          params.money.quotities
            ? copy.quotitiesValue(params.money.quotities)
            : copy.quotitiesNone,
        ],
      },
      { title: copy.metersTitle, paragraphs: brusselsMeters(copy, params) },
      { title: copy.depositTitle, paragraphs: brusselsDeposit(copy, params) },
      { title: copy.inventoryTitle, paragraphs: copy.inventoryParagraphs },
      {
        title: copy.registrationTitle,
        paragraphs: copy.registrationParagraphs,
      },
      { title: copy.annexTitle, paragraphs: copy.annexParagraphs },
    ],
    closing: (params) => ({
      title: copy.closingTitle,
      paragraphs: copy.closingParagraphs(String(params.tenants.length + 1)),
    }),
  };
}

// ---------------------------------------------------------------------------
// The catalogue and the builder
// ---------------------------------------------------------------------------

/**
 * Every student lease, region first and then language. A missing region or a
 * missing language is a compile error.
 */
export const STUDENT_LEASE: Record<
  LeaseRegion,
  Record<LetterLanguage, StudentLeaseContent>
> = {
  flanders: byLanguage(FLANDERS_STUDENT_COPY, flandersContent),
  wallonia: byLanguage(WALLONIA_STUDENT_COPY, walloniaContent),
  brussels: byLanguage(BRUSSELS_STUDENT_COPY, brusselsContent),
};

/**
 * Everything the lease still has to be told, plus the one refusal that is not
 * a particular: a Brussels student lease longer than twelve months. CBL art.
 * 256 par. 1 does not shorten such a lease, it takes it out of the student
 * regime altogether, so the document cannot be written as a student lease.
 */
function missingParticulars(params: LeaseDocumentParams): string[] {
  const missing = listParticulars(params)
    .filter((descriptor) => descriptor.required)
    .map((descriptor) => descriptor.key);
  if (
    params.region === "brussels" &&
    termExceedsMonths(params.startDate, params.endDate, 12)
  ) {
    missing.push(STUDENT_TERM_OVER_TWELVE_MONTHS);
  }
  return missing;
}

/**
 * The student lease for one region, type and language, or the reason there is
 * none.
 *
 * The gates run in one order and every one of them refuses rather than warns:
 * the mandatory particulars, the regional deposit cap, and the clause
 * selection. A void or not-offered clause never reaches `clauseText`, because
 * only the ids `selectPrintableClauses` returns as printable are looked up.
 */
export function buildStudentLease(
  params: LeaseDocumentParams,
): DocumentBuildResult {
  if (params.leaseType !== "student") {
    throw new Error(
      `buildStudentLease was given a ${params.leaseType} lease; use the builder for that type`,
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

  const content = STUDENT_LEASE[params.region][params.language];
  const blocks: LetterBlock[] = [
    { kind: "heading", text: content.title, level: 1 },
  ];

  let number = 0;
  const article = (entry: StudentLeaseArticle): void => {
    number += 1;
    blocks.push({
      kind: "article",
      number: `${content.articleLabel} ${number}`,
      title: entry.title,
      paragraphs: entry.paragraphs,
    });
  };

  for (const entry of content.articles(params)) article(entry);

  if (printable.length > 0) {
    blocks.push({
      kind: "heading",
      text: content.optionalClausesHeading,
      level: 2,
    });
    for (const clauseId of printable) {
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

  article(content.closing(params));

  blocks.push({
    kind: "signatureFields",
    intro: content.signatureIntro,
    signers: [
      ...params.tenants.map((tenant) => ({
        signerKey: tenant.signerKey,
        roleLabel: content.roleLabels.tenant,
        name: personName(tenant),
      })),
      {
        signerKey: params.landlord.signerKey,
        roleLabel: content.roleLabels.landlord,
        name: params.landlord.companyName ?? personName(params.landlord),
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

  const printedClauseIds: ClauseId[] = [...printable];
  return { ok: true, document, printedClauseIds };
}
