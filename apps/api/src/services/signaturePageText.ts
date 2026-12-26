/**
 * The words of the signature page Rentular appends to an agreement it did not
 * draw.
 *
 * This module is pure: no database, no PDF renderer, no filesystem, no clock.
 * It hands a `SignaturePageContent` to lib/pdfLetter.ts, which draws the page
 * at the size of the uploaded document and reports the boxes it placed.
 *
 * The footer is the one sentence this phase is allowed to say about the
 * signature type, copied word for word from the catalogue key
 * `signing.signatureType`. Nothing else here describes the signature, because
 * nothing else may.
 */

import type { LetterLanguage } from "../lib/belgianFormat";
import type { SignaturePageContent } from "../lib/pdfLetter";

/** One signer, in the order the signing request will use. */
export interface SignaturePageSigner {
  signerKey: string;
  role: "tenant" | "landlord";
  name: string;
}

interface SignaturePageCopy {
  title: string;
  /** Names the document and the pages that come before this one. */
  intro: (documentName: string, pageCount: number) => string;
  roleTenant: string;
  roleLandlord: string;
  /** signing.signatureType, verbatim. */
  footer: string;
}

export const SIGNATURE_PAGE_COPY: Record<LetterLanguage, SignaturePageCopy> = {
  nl: {
    title: "Handtekeningenpagina",
    intro: (documentName, pageCount) =>
      pageCount === 1
        ? `Pagina 1 van dit document is "${documentName}", de overeenkomst zoals de partijen die hebben aangeleverd. Rentular heeft deze pagina toegevoegd zodat de partijen kunnen ondertekenen; aan die pagina is niets gewijzigd.`
        : `Pagina 1 tot ${pageCount} van dit document zijn "${documentName}", de overeenkomst zoals de partijen die hebben aangeleverd. Rentular heeft deze pagina toegevoegd zodat de partijen kunnen ondertekenen; aan die pagina's is niets gewijzigd.`,
    roleTenant: "Huurder",
    roleLandlord: "Verhuurder",
    footer:
      "Geavanceerde elektronische handtekening, met een SHA-256-voltooiingscertificaat en een audittrail.",
  },
  fr: {
    title: "Page de signatures",
    intro: (documentName, pageCount) =>
      pageCount === 1
        ? `La page 1 de ce document constitue "${documentName}", le contrat tel que les parties l'ont fourni. Rentular a ajout\u00e9 la pr\u00e9sente page pour que les parties puissent signer ; rien n'y a \u00e9t\u00e9 modifi\u00e9.`
        : `Les pages 1 \u00e0 ${pageCount} de ce document constituent "${documentName}", le contrat tel que les parties l'ont fourni. Rentular a ajout\u00e9 la pr\u00e9sente page pour que les parties puissent signer ; rien n'y a \u00e9t\u00e9 modifi\u00e9.`,
    roleTenant: "Preneur",
    roleLandlord: "Bailleur",
    footer:
      "Signature \u00e9lectronique avanc\u00e9e, avec un certificat de finalisation SHA-256 et une piste d'audit.",
  },
  de: {
    title: "Unterschriftenseite",
    intro: (documentName, pageCount) =>
      pageCount === 1
        ? `Seite 1 dieses Dokuments ist "${documentName}", der Vertrag so, wie die Parteien ihn eingereicht haben. Rentular hat diese Seite hinzugef\u00fcgt, damit die Parteien unterschreiben k\u00f6nnen; an jener Seite wurde nichts ge\u00e4ndert.`
        : `Die Seiten 1 bis ${pageCount} dieses Dokuments sind "${documentName}", der Vertrag so, wie die Parteien ihn eingereicht haben. Rentular hat diese Seite hinzugef\u00fcgt, damit die Parteien unterschreiben k\u00f6nnen; an jenen Seiten wurde nichts ge\u00e4ndert.`,
    roleTenant: "Mieter",
    roleLandlord: "Vermieter",
    footer:
      "Fortgeschrittene elektronische Signatur, mit einem SHA-256-Abschlusszertifikat und einem Pr\u00fcfpfad.",
  },
  en: {
    title: "Signature page",
    intro: (documentName, pageCount) =>
      pageCount === 1
        ? `Page 1 of this document is "${documentName}", the agreement as the parties supplied it. Rentular added this page so the parties can sign; nothing in that page was changed.`
        : `Pages 1 to ${pageCount} of this document are "${documentName}", the agreement as the parties supplied it. Rentular added this page so the parties can sign; nothing in those pages was changed.`,
    roleTenant: "Tenant",
    roleLandlord: "Landlord",
    footer:
      "Advanced electronic signature, with a SHA-256 certificate of completion and an audit trail.",
  },
};

/**
 * The signature page for an uploaded agreement: what the page is, which pages
 * it belongs to, and a box per signer in the order the caller gave them.
 */
export function buildSignaturePageContent(p: {
  language: LetterLanguage;
  documentName: string;
  signers: SignaturePageSigner[];
  uploadedPageCount: number;
}): SignaturePageContent {
  const copy = SIGNATURE_PAGE_COPY[p.language];
  // A page count of zero would make the intro claim pages that are not there.
  const pageCount = Math.max(1, Math.floor(p.uploadedPageCount));
  return {
    language: p.language,
    title: copy.title,
    intro: copy.intro(p.documentName, pageCount),
    signers: p.signers.map((signer) => ({
      signerKey: signer.signerKey,
      roleLabel: signer.role === "landlord" ? copy.roleLandlord : copy.roleTenant,
      name: signer.name,
    })),
    footer: copy.footer,
  };
}
