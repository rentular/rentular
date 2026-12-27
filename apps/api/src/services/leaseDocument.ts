/**
 * Parameters to signable bytes: the one place a generated lease or key receipt
 * becomes a PDF together with the signature fields that belong to it.
 *
 * Two rules give this module its shape.
 *
 * **One render, and the geometry comes out of it.** A pdfkit pass places the
 * signature boxes while it draws, so the only anchors that describe where a
 * signature actually sits are the ones that pass returned. They are handed
 * back untouched, the fields are derived from them, and nothing here ever
 * renders a second time to find out how long the document is: a page count
 * taken from a second pass could disagree with the bytes being sent, and a
 * page count taken from the highest anchor page would turn the bounds check
 * into a tautology. The renderer reports the page count of the buffer it
 * produced and that number travels with the bytes.
 *
 * **No database, no provider, no clock.** Everything a document states arrives
 * as a parameter, the document date included, so the same stored inputs always
 * produce the same document. The caller owns the row, the bytes and the send.
 */

import { HOLOSIGN_FILE_MAX } from "../lib/holosign";
import {
  assertFieldsWithinPage,
  holosignFieldsFrom,
  type SignatureField,
} from "../lib/holosignAnchors";
import type { LetterLanguage } from "../lib/belgianFormat";
import { renderSignableLetterPdf, type SignatureAnchor } from "../lib/pdfLetter";
import { buildCommercialLease } from "./commercialLeaseText";
import { buildKeyReceipt } from "./keyReceiptText";
import { buildResidentialLease } from "./leaseText";
import { buildStudentLease } from "./studentLeaseText";
import type { ClauseId } from "./leaseClauses";
import type {
  DocumentBuildResult,
  KeyReceiptParams,
  LeaseDocumentParams,
} from "./leaseDocumentTypes";

/** The longest document name the provider is given. */
export const DOCUMENT_NAME_MAX = 120;

/** What the landlord asked to have written. */
export type AssembleInput =
  | { kind: "agreement"; params: LeaseDocumentParams; propertyLabel: string }
  | { kind: "key_receipt"; params: KeyReceiptParams; propertyLabel: string };

/** A document with its own fields, or the reason there is none. */
export type AssembleResult =
  | {
      ok: true;
      pdf: Buffer;
      anchors: SignatureAnchor[];
      fields: SignatureField[];
      pageCount: number;
      name: string;
      printedClauseIds: ClauseId[];
    }
  | {
      ok: false;
      code: string;
      missing?: string[];
      capMonths?: number;
      clauseIds?: string[];
    };

/**
 * What the document is called at the provider, per language. The signers read
 * this name in the invitation e-mail, so it is written in the language the
 * document itself is written in and not in the landlord's interface language.
 */
const DOCUMENT_NAME: Record<LetterLanguage, { agreement: string; key_receipt: string }> = {
  nl: { agreement: "Huurovereenkomst", key_receipt: "Ontvangstbewijs sleutels" },
  fr: { agreement: "Contrat de bail", key_receipt: "Re\u00e7u de cl\u00e9s" },
  de: { agreement: "Mietvertrag", key_receipt: "Best\u00e4tigung der Schl\u00fcssel\u00fcbergabe" },
  en: { agreement: "Rental agreement", key_receipt: "Key receipt" },
};

/**
 * One line, within the provider's length limit.
 *
 * A property label is landlord-entered text and reaches an e-mail subject and
 * a header at the provider, so every CR and LF goes first: a header split is
 * what a newline in a name buys an attacker. Whitespace runs collapse so the
 * cap counts characters a reader sees.
 *
 * Exported because an uploaded agreement is named the same way, and the upload
 * route must not grow a second copy of this sanitising.
 */
export function documentName(
  kind: "agreement" | "key_receipt",
  language: LetterLanguage,
  propertyLabel: string,
): string {
  const label = propertyLabel.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  const prefix = DOCUMENT_NAME[language][kind];
  return `${prefix} ${label}`.trim().slice(0, DOCUMENT_NAME_MAX).trim();
}

/** The builder for this lease type. One statute, one builder. */
function buildAgreement(params: LeaseDocumentParams): DocumentBuildResult {
  switch (params.leaseType) {
    case "student":
      return buildStudentLease(params);
    case "commercial":
      return buildCommercialLease(params);
    case "residential_short":
    case "residential_long":
    case "residential_lifetime":
      return buildResidentialLease(params);
  }
}

/**
 * Turn parameters into the bytes to be signed and the fields of that very
 * render, or hand back the refusal the builder gave.
 *
 * The order of what happens after a successful build is the order in which a
 * problem is cheapest to discover: the fields are checked against the pages
 * that exist, then the size against what the provider accepts.
 */
export async function assembleGeneratedDocument(input: AssembleInput): Promise<AssembleResult> {
  const language = input.params.language;

  let document;
  let printedClauseIds: ClauseId[] = [];

  if (input.kind === "agreement") {
    const built = buildAgreement(input.params);
    if (!built.ok) {
      // Returned as it came: the route turns a code into copy, and inventing a
      // different code here would make two places decide the same thing.
      return built;
    }
    document = built.document;
    printedClauseIds = built.printedClauseIds;
  } else {
    const built = buildKeyReceipt(input.params);
    if (!built.ok) return built;
    document = built.document;
  }

  const render = await renderSignableLetterPdf(document);
  const fields = holosignFieldsFrom(render.anchors);

  try {
    assertFieldsWithinPage(fields, render.pageCount);
  } catch (err) {
    console.error(
      "[Holosign] signature fields do not fit the render:",
      err instanceof Error ? err.message : String(err),
    );
    return { ok: false, code: "VALIDATION_ERROR" };
  }

  if (render.bytes.byteLength > HOLOSIGN_FILE_MAX) {
    return { ok: false, code: "FILE_TOO_LARGE" };
  }

  return {
    ok: true,
    pdf: render.bytes,
    anchors: render.anchors,
    fields,
    pageCount: render.pageCount,
    name: documentName(input.kind, language, input.propertyLabel),
    printedClauseIds,
  };
}
