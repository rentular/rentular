/**
 * The shape of a printable letter, between the module that writes the words
 * and the module that draws them.
 *
 * The renderer in lib/pdfLetter.ts draws this structure and knows nothing
 * about leases, arrears or tenants: it places blocks on A4 pages and breaks
 * tables across them. Everything legal or linguistic is decided before a
 * LetterDocument exists.
 */

import type { LetterLanguage } from "./belgianFormat";

/** One drawable element of a letter body. */
export type LetterBlock =
  | { kind: "paragraph"; text: string; bold?: boolean }
  | {
      kind: "table";
      columns: Array<{ header: string; align: "left" | "right"; widthPercent: number }>;
      rows: string[][];
    }
  | { kind: "amounts"; rows: Array<{ label: string; value: string; bold?: boolean }> }
  | { kind: "signature"; closing: string; name: string }
  | { kind: "heading"; text: string; level: 1 | 2 }
  | { kind: "article"; number: string; title: string; paragraphs: string[] }
  | {
      kind: "signatureFields";
      intro?: string;
      /**
       * One box per signer. The signerKey is what binds a drawn box to a
       * signature field in the signing request, so it has to survive from
       * here to the provider payload unchanged.
       */
      signers: Array<{ signerKey: string; roleLabel: string; name: string }>;
    };

/** A complete letter: the postal blocks, the subject and the body blocks. */
export type LetterDocument = {
  language: LetterLanguage;
  /** Document title for the PDF metadata, not drawn on the page. */
  title: string;
  senderLines: string[];
  addresseeLines: string[];
  /** "Leuven, 18 november 2026", or empty to leave the line out. */
  placeAndDate: string;
  subject: string;
  /**
   * "letter" (the default when absent) draws the postal blocks, the address
   * window and the subject line. "contract" draws none of them: the body
   * starts at the top margin, because an agreement is not posted in a window
   * envelope.
   */
  layout?: "letter" | "contract";
  blocks: LetterBlock[];
};
