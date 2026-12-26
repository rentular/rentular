/**
 * The words of the email that delivers a completed document to a signer.
 *
 * This module is pure: no database, no PDF renderer, no filesystem, no clock,
 * and no address. Who receives the mail is decided by the stored signers of
 * the document row, never here.
 *
 * The body is plain text and says only that every party signed and what is
 * attached. It makes no claim about the legal weight of the signature, and no
 * claim about what the signing provider itself sends.
 */

import { formatLongDate, type LetterLanguage } from "../lib/belgianFormat";

/** Which document was completed. */
export type CompletedDocumentKind = "agreement" | "key_receipt";

interface CompletedEmailCopy {
  subjectAgreement: (property: string) => string;
  subjectKeyReceipt: (property: string) => string;
  greeting: (name: string) => string;
  signedAgreement: (property: string) => string;
  signedKeyReceipt: (property: string) => string;
  attached: string;
  completedOn: (date: string) => string;
  /** The agreement only: registration is the landlord's duty, not ours. */
  registration: string;
  keep: string;
  signOff: string;
}

export const COMPLETED_EMAIL_COPY: Record<LetterLanguage, CompletedEmailCopy> = {
  nl: {
    subjectAgreement: (property) => `Ondertekende huurovereenkomst voor ${property}`,
    subjectKeyReceipt: (property) =>
      `Ondertekend bewijs van sleuteloverdracht voor ${property}`,
    greeting: (name) => `Beste ${name},`,
    signedAgreement: (property) =>
      `Alle partijen hebben de huurovereenkomst voor ${property} ondertekend.`,
    signedKeyReceipt: (property) =>
      `Alle partijen hebben het bewijs van sleuteloverdracht voor ${property} ondertekend.`,
    attached: "De ondertekende PDF zit als bijlage bij deze e-mail.",
    completedOn: (date) => `De ondertekening is afgerond op ${date}.`,
    registration: "De verhuurder moet de huurovereenkomst nog laten registreren.",
    keep: "Bewaar dit document, het is jouw exemplaar.",
    signOff: "Rentular",
  },
  fr: {
    subjectAgreement: (property) => `Contrat de bail sign\u00e9 pour ${property}`,
    subjectKeyReceipt: (property) =>
      `Re\u00e7u de remise des cl\u00e9s sign\u00e9 pour ${property}`,
    greeting: (name) => `Bonjour ${name},`,
    signedAgreement: (property) =>
      `Toutes les parties ont sign\u00e9 le contrat de bail relatif \u00e0 ${property}.`,
    signedKeyReceipt: (property) =>
      `Toutes les parties ont sign\u00e9 le re\u00e7u de remise des cl\u00e9s relatif \u00e0 ${property}.`,
    attached: "Le PDF sign\u00e9 est joint \u00e0 cet e-mail.",
    completedOn: (date) => `La signature a \u00e9t\u00e9 finalis\u00e9e le ${date}.`,
    registration: "Le bailleur doit encore faire enregistrer le bail.",
    keep: "Conservez ce document, c'est votre exemplaire.",
    signOff: "Rentular",
  },
  de: {
    subjectAgreement: (property) => `Unterzeichneter Mietvertrag f\u00fcr ${property}`,
    subjectKeyReceipt: (property) =>
      `Unterzeichnete Best\u00e4tigung der Schl\u00fcssel\u00fcbergabe f\u00fcr ${property}`,
    greeting: (name) => `Guten Tag ${name},`,
    signedAgreement: (property) =>
      `Alle Parteien haben den Mietvertrag f\u00fcr ${property} unterzeichnet.`,
    signedKeyReceipt: (property) =>
      `Alle Parteien haben die Best\u00e4tigung der Schl\u00fcssel\u00fcbergabe f\u00fcr ${property} unterzeichnet.`,
    attached: "Das unterzeichnete PDF ist dieser E-Mail beigef\u00fcgt.",
    completedOn: (date) => `Die Unterzeichnung wurde am ${date} abgeschlossen.`,
    registration: "Der Vermieter muss den Mietvertrag noch registrieren lassen.",
    keep: "Bewahren Sie dieses Dokument auf, es ist Ihr Exemplar.",
    signOff: "Rentular",
  },
  en: {
    subjectAgreement: (property) => `Signed rental agreement for ${property}`,
    subjectKeyReceipt: (property) => `Signed key receipt for ${property}`,
    greeting: (name) => `Dear ${name},`,
    signedAgreement: (property) =>
      `Every party has signed the rental agreement for ${property}.`,
    signedKeyReceipt: (property) => `Every party has signed the key receipt for ${property}.`,
    attached: "The signed PDF is attached to this email.",
    completedOn: (date) => `The signing was completed on ${date}.`,
    registration: "The lease still has to be registered by the landlord.",
    keep: "Keep this document, it is your own copy.",
    signOff: "Rentular",
  },
};

/** ASCII, so no mail client has to guess at the file name's encoding. */
const ATTACHMENT_FILE_NAME: Record<CompletedDocumentKind, string> = {
  agreement: "rental-agreement-signed.pdf",
  key_receipt: "key-receipt-signed.pdf",
};

/**
 * One line of text, whatever arrived.
 *
 * A name or a property label is stored data a landlord typed. A CR or an LF in
 * it would split the subject header and let the rest be read as headers of its
 * own, so both are turned into a space before anything is interpolated.
 */
function oneLine(value: string): string {
  return value
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/ {2,}/g, " ")
    .trim();
}

/**
 * The mail that delivers a completed document: what was signed, when, what is
 * attached, and for an agreement the reminder that registering it is still the
 * landlord's job.
 */
export function buildCompletedEmail(p: {
  language: LetterLanguage;
  kind: CompletedDocumentKind;
  recipientName: string;
  propertyLabel: string;
  completedDate: string;
}): { subject: string; body: string; attachmentFileName: string } {
  const copy = COMPLETED_EMAIL_COPY[p.language];
  const name = oneLine(p.recipientName);
  const property = oneLine(p.propertyLabel);
  const isAgreement = p.kind === "agreement";

  const subject = isAgreement
    ? copy.subjectAgreement(property)
    : copy.subjectKeyReceipt(property);

  const paragraphs = [
    copy.greeting(name),
    isAgreement ? copy.signedAgreement(property) : copy.signedKeyReceipt(property),
    copy.attached,
    copy.completedOn(formatLongDate(p.completedDate, p.language)),
  ];
  if (isAgreement) paragraphs.push(copy.registration);
  paragraphs.push(copy.keep, copy.signOff);

  return {
    subject: oneLine(subject),
    body: paragraphs.join("\n\n"),
    attachmentFileName: ATTACHMENT_FILE_NAME[p.kind],
  };
}
