/**
 * The words of a key receipt: which keys changed hands, on what date, in which
 * direction, and what the document is not.
 *
 * This module is pure: no database, no PDF renderer, no filesystem, no clock. Every
 * fact arrives as a parameter, the document date included, so the same stored
 * inputs always produce the same receipt.
 *
 * No statute prescribes a key receipt in any of the three regions. That makes
 * it an evidentiary document, and the text says so rather than inventing a
 * legal status for it: the disclaiming sentence is the catalogue's
 * `signing.send.inventoryNote`, word for word, so the sentence the landlord
 * reads in the send dialog is the sentence the tenant signs.
 */

import { formatLongDate, type LetterLanguage } from "../lib/belgianFormat";
import type { LetterBlock, LetterDocument } from "../lib/letterDocument";
import type { KeyReceiptParams, LeaseParty } from "./leaseDocumentTypes";

/** The caps the send route enforces again with zod. */
const MAX_DESCRIPTION = 120;
const MAX_METER_NAME = 120;
const MAX_METER_READING = 60;

/** Every sentence the receipt can print, in one language. */
interface KeyReceiptCopy {
  title: string;
  parties: (landlord: string, tenants: string) => string;
  premises: (address: string) => string;
  drawnUp: (date: string) => string;
  handoverIn: (date: string) => string;
  handoverOut: (date: string) => string;
  keysHeading: string;
  keyDescription: string;
  keyCount: string;
  keyTotal: (total: string) => string;
  metersHeading: string;
  meterName: string;
  meterReading: string;
  lockNone: string;
  lockLandlord: string;
  lockTenant: string;
  /** Copied from signing.send.inventoryNote, which the dialog also shows. */
  inventoryNote: string;
  /** Brussels only: CBL art. 220 puts the exit report before the keys. */
  brusselsExitTiming: string;
  signatureIntro: string;
  closing: string;
  roleLandlord: string;
  roleTenant: string;
  /** How the language joins the last two names of a list. */
  and: string;
}

export const KEY_RECEIPT_COPY: Record<LetterLanguage, KeyReceiptCopy> = {
  nl: {
    title: "Bewijs van sleuteloverdracht",
    parties: (landlord, tenants) => `Verhuurder: ${landlord}. Huurder: ${tenants}.`,
    premises: (address) => `Gehuurd goed: ${address}.`,
    drawnUp: (date) => `Dit bewijs is opgemaakt op ${date}.`,
    handoverIn: (date) =>
      `Op ${date} heeft de verhuurder de hieronder vermelde sleutels aan de huurder overhandigd.`,
    handoverOut: (date) =>
      `Op ${date} heeft de huurder de hieronder vermelde sleutels aan de verhuurder teruggegeven.`,
    keysHeading: "De sleutels",
    keyDescription: "Omschrijving",
    keyCount: "Aantal",
    keyTotal: (total) => `Totaal aantal vermelde sleutels: ${total}.`,
    metersHeading: "De meterstanden",
    meterName: "Meter",
    meterReading: "Stand",
    lockNone: "Er is geen slot en geen cilinder vervangen.",
    lockLandlord: "De verhuurder heeft een slot of cilinder vervangen.",
    lockTenant: "De huurder heeft een slot of cilinder vervangen.",
    inventoryNote:
      "Dit bewijs legt vast dat de sleutels op de datum hierboven overhandigd zijn. Het is geen plaatsbeschrijving en komt niet in de plaats van een plaatsbeschrijving.",
    brusselsExitTiming:
      "Wordt bij vertrek een tegensprekelijk verslag over de staat van het goed opgemaakt, dan gebeurt dat nadat de huurder het goed heeft verlaten en voordat de sleutels aan de verhuurder worden teruggegeven.",
    signatureIntro: "Ondertekend door de partijen:",
    closing:
      "De partijen ondertekenen dit bewijs elektronisch, met een geavanceerde elektronische handtekening.",
    roleLandlord: "Verhuurder",
    roleTenant: "Huurder",
    and: " en ",
  },
  fr: {
    title: "Re\u00e7u de remise des cl\u00e9s",
    parties: (landlord, tenants) => `Bailleur : ${landlord}. Preneur : ${tenants}.`,
    premises: (address) => `Bien lou\u00e9 : ${address}.`,
    drawnUp: (date) => `Le pr\u00e9sent re\u00e7u a \u00e9t\u00e9 \u00e9tabli le ${date}.`,
    handoverIn: (date) =>
      `Le ${date}, le bailleur a remis au preneur les cl\u00e9s mentionn\u00e9es ci-dessous.`,
    handoverOut: (date) =>
      `Le ${date}, le preneur a restitu\u00e9 au bailleur les cl\u00e9s mentionn\u00e9es ci-dessous.`,
    keysHeading: "Les cl\u00e9s",
    keyDescription: "Description",
    keyCount: "Nombre",
    keyTotal: (total) => `Nombre total de cl\u00e9s mentionn\u00e9es : ${total}.`,
    metersHeading: "Les relev\u00e9s de compteurs",
    meterName: "Compteur",
    meterReading: "Relev\u00e9",
    lockNone: "Aucune serrure et aucun cylindre n'a \u00e9t\u00e9 remplac\u00e9.",
    lockLandlord: "Le bailleur a remplac\u00e9 une serrure ou un cylindre.",
    lockTenant: "Le preneur a remplac\u00e9 une serrure ou un cylindre.",
    inventoryNote:
      "Ce re\u00e7u atteste que les cl\u00e9s ont chang\u00e9 de mains \u00e0 la date indiqu\u00e9e. Ce n'est pas un \u00e9tat des lieux et il n'en tient pas lieu.",
    brusselsExitTiming:
      "Lorsqu'un constat contradictoire de sortie est dress\u00e9, il l'est apr\u00e8s que le preneur a lib\u00e9r\u00e9 les lieux et avant la remise des cl\u00e9s au bailleur.",
    signatureIntro: "Sign\u00e9 par les parties :",
    closing:
      "Les parties signent ce re\u00e7u par voie \u00e9lectronique, avec une signature \u00e9lectronique avanc\u00e9e.",
    roleLandlord: "Bailleur",
    roleTenant: "Preneur",
    and: " et ",
  },
  de: {
    title: "Best\u00e4tigung der Schl\u00fcssel\u00fcbergabe",
    parties: (landlord, tenants) => `Vermieter: ${landlord}. Mieter: ${tenants}.`,
    premises: (address) => `Mietobjekt: ${address}.`,
    drawnUp: (date) => `Diese Best\u00e4tigung wurde am ${date} erstellt.`,
    handoverIn: (date) =>
      `Am ${date} hat der Vermieter dem Mieter die unten aufgef\u00fchrten Schl\u00fcssel \u00fcbergeben.`,
    handoverOut: (date) =>
      `Am ${date} hat der Mieter dem Vermieter die unten aufgef\u00fchrten Schl\u00fcssel zur\u00fcckgegeben.`,
    keysHeading: "Die Schl\u00fcssel",
    keyDescription: "Beschreibung",
    keyCount: "Anzahl",
    keyTotal: (total) => `Gesamtzahl der aufgef\u00fchrten Schl\u00fcssel: ${total}.`,
    metersHeading: "Die Z\u00e4hlerst\u00e4nde",
    meterName: "Z\u00e4hler",
    meterReading: "Stand",
    lockNone: "Es wurde kein Schloss und kein Zylinder ausgetauscht.",
    lockLandlord: "Der Vermieter hat ein Schloss oder einen Zylinder ausgetauscht.",
    lockTenant: "Der Mieter hat ein Schloss oder einen Zylinder ausgetauscht.",
    inventoryNote:
      "Diese Best\u00e4tigung h\u00e4lt fest, dass die Schl\u00fcssel am oben genannten Datum \u00fcbergeben wurden. Sie ist kein Zustandsbericht und ersetzt keinen.",
    brusselsExitTiming:
      "Wird beim Auszug ein gemeinsames Protokoll \u00fcber den Zustand des Mietobjekts erstellt, so geschieht dies, nachdem der Mieter das Objekt ger\u00e4umt hat und bevor die Schl\u00fcssel an den Vermieter zur\u00fcckgegeben werden.",
    signatureIntro: "Von den Parteien unterzeichnet:",
    closing:
      "Die Parteien unterzeichnen diese Best\u00e4tigung elektronisch, mit einer fortgeschrittenen elektronischen Signatur.",
    roleLandlord: "Vermieter",
    roleTenant: "Mieter",
    and: " und ",
  },
  en: {
    title: "Key receipt",
    parties: (landlord, tenants) => `Landlord: ${landlord}. Tenant: ${tenants}.`,
    premises: (address) => `Rented property: ${address}.`,
    drawnUp: (date) => `This receipt was drawn up on ${date}.`,
    handoverIn: (date) =>
      `On ${date} the landlord handed the keys listed below to the tenant.`,
    handoverOut: (date) =>
      `On ${date} the tenant returned the keys listed below to the landlord.`,
    keysHeading: "The keys",
    keyDescription: "Description",
    keyCount: "Number",
    keyTotal: (total) => `Total number of keys listed: ${total}.`,
    metersHeading: "The meter readings",
    meterName: "Meter",
    meterReading: "Reading",
    lockNone: "No lock and no cylinder was changed.",
    lockLandlord: "The landlord changed a lock or a cylinder.",
    lockTenant: "The tenant changed a lock or a cylinder.",
    inventoryNote:
      "This receipt records that the keys changed hands on the date above. It is not an inventory of fixtures and does not take the place of one.",
    brusselsExitTiming:
      "Where a contradictory exit report on the condition of the property is drawn up, it is drawn up after the tenant has vacated and before the keys are handed back to the landlord.",
    signatureIntro: "Signed by the parties:",
    closing:
      "The parties sign this receipt electronically, with an advanced electronic signature.",
    roleLandlord: "Landlord",
    roleTenant: "Tenant",
    and: " and ",
  },
};

/** Landlord free text, capped at the length the route also enforces. */
function capped(value: string, max: number): string {
  return value.slice(0, max);
}

/** A party as the document names it: the company where there is one. */
function partyName(party: LeaseParty): string {
  const company = (party.companyName ?? "").trim();
  if (company !== "") return company;
  return `${party.firstName} ${party.lastName}`.trim();
}

/** "Jonas De Smet, Lotte Claes en Kaat Jacobs" in the reader's language. */
function joinNames(names: string[], copy: KeyReceiptCopy): string {
  if (names.length === 0) return "";
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(", ")}${copy.and}${names[names.length - 1]}`;
}

function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/**
 * The particulars a receipt cannot be written without. The remaining fields
 * are checked by the send route, which owns the stored inputs.
 */
function missingParticulars(params: KeyReceiptParams): string[] {
  const missing: string[] = [];
  if (!isIsoDate(params.handoverDate)) missing.push("handoverDate");
  const keysUsable =
    params.keys.length > 0 &&
    params.keys.every(
      (key) =>
        key.description.trim() !== "" && Number.isInteger(key.count) && key.count >= 1,
    );
  if (!keysUsable) missing.push("keys");
  if (params.tenants.length === 0) missing.push("tenants");
  return missing.sort();
}

/**
 * The key receipt in the signers' language: what changed hands, when, in which
 * direction, whether a lock was changed, and the sentence that says the
 * document records a fact rather than the state of the property.
 */
export function buildKeyReceipt(
  params: KeyReceiptParams,
):
  | { ok: true; document: LetterDocument }
  | { ok: false; code: "MISSING_PARTICULARS"; missing: string[] } {
  const missing = missingParticulars(params);
  if (missing.length > 0) {
    return { ok: false, code: "MISSING_PARTICULARS", missing };
  }

  const language = params.language;
  const copy = KEY_RECEIPT_COPY[language];
  const handover = formatLongDate(params.handoverDate, language);

  const blocks: LetterBlock[] = [
    { kind: "heading", text: copy.title, level: 1 },
    {
      kind: "paragraph",
      text: copy.parties(
        partyName(params.landlord),
        joinNames(params.tenants.map(partyName), copy),
      ),
    },
    {
      kind: "paragraph",
      text: copy.premises(
        params.premisesAddressLines.map((line) => line.trim()).filter((line) => line !== "").join(", "),
      ),
    },
    {
      kind: "paragraph",
      text: params.direction === "in" ? copy.handoverIn(handover) : copy.handoverOut(handover),
    },
    { kind: "heading", text: copy.keysHeading, level: 2 },
    {
      kind: "table",
      columns: [
        { header: copy.keyDescription, align: "left", widthPercent: 75 },
        { header: copy.keyCount, align: "right", widthPercent: 25 },
      ],
      rows: params.keys.map((key) => [capped(key.description, MAX_DESCRIPTION), String(key.count)]),
    },
    {
      kind: "paragraph",
      text: copy.keyTotal(String(params.keys.reduce((sum, key) => sum + key.count, 0))),
    },
  ];

  if (params.meters.length > 0) {
    blocks.push({ kind: "heading", text: copy.metersHeading, level: 2 });
    blocks.push({
      kind: "table",
      columns: [
        { header: copy.meterName, align: "left", widthPercent: 70 },
        { header: copy.meterReading, align: "right", widthPercent: 30 },
      ],
      rows: params.meters.map((meter) => [
        capped(meter.name, MAX_METER_NAME),
        capped(meter.index, MAX_METER_READING),
      ]),
    });
  }

  if (params.lockChange === "landlord") {
    blocks.push({ kind: "paragraph", text: copy.lockLandlord });
  } else if (params.lockChange === "tenant") {
    blocks.push({ kind: "paragraph", text: copy.lockTenant });
  } else {
    blocks.push({ kind: "paragraph", text: copy.lockNone });
  }

  blocks.push({ kind: "paragraph", text: copy.inventoryNote });
  if (params.region === "brussels") {
    blocks.push({ kind: "paragraph", text: copy.brusselsExitTiming });
  }
  blocks.push({ kind: "paragraph", text: copy.drawnUp(formatLongDate(params.documentDate, language)) });
  blocks.push({ kind: "paragraph", text: copy.closing });
  blocks.push({
    kind: "signatureFields",
    intro: copy.signatureIntro,
    // Tenants first, the landlord last: the same order the signing request
    // uses, so a drawn box and a provider field cannot fall out of step.
    signers: [
      ...params.tenants.map((party) => ({
        signerKey: party.signerKey,
        roleLabel: copy.roleTenant,
        name: partyName(party),
      })),
      {
        signerKey: params.landlord.signerKey,
        roleLabel: copy.roleLandlord,
        name: partyName(params.landlord),
      },
    ],
  });

  const document: LetterDocument = {
    language,
    title: copy.title,
    senderLines: [],
    addresseeLines: [],
    placeAndDate: "",
    subject: copy.title,
    layout: "contract",
    blocks,
  };

  return { ok: true, document };
}
