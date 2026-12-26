/**
 * Signature anchors, as a signing provider wants them.
 *
 * A provider field is a percentage of the page, measured from the top left
 * corner, and the page is 1-based. pdfkit already draws from the top of the
 * page, so there is no axis flip here: the conversion is a division by the
 * page the box was actually drawn on, which is why every denominator comes
 * from the anchor itself and this module declares no page size of its own.
 * Hand-tuned or re-derived coordinates are the one thing that must never
 * happen, because they would place a signature over the text of a contract
 * someone is about to be bound by.
 *
 * Two numbering systems meet in a signing request and they do not agree:
 * field pages are 1-based (the spec gives `page` a minimum of 1) while signer
 * order is 0-based (`order` has a minimum of 0). This module handles pages
 * only. The send service handles signer order.
 */

import type { SignatureAnchor } from "./pdfLetter";

/**
 * One signature field of a signing request. Structurally the same shape as
 * the client's own field type, declared here so the geometry does not depend
 * on the client module and can be unit tested without it.
 */
export interface SignatureField {
  signer_key: string;
  type: "signature";
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  required: boolean;
}

/** A provider coordinate is a percentage of the page side, 0 to 100. */
const PERCENT = 100;
/** Two decimals: more precision than that is below a printed hairline. */
const ROUNDING = 100;

function percentOf(valuePt: number, pagePt: number): number {
  return Math.round((valuePt / pagePt) * PERCENT * ROUNDING) / ROUNDING;
}

/**
 * The fields of a render pass, derived from nothing but that pass's anchors.
 * The page number is copied through: it is already 1-based, as the provider
 * counts pages.
 */
export function holosignFieldsFrom(anchors: SignatureAnchor[]): SignatureField[] {
  return anchors.map((anchor) => ({
    signer_key: anchor.signerKey,
    type: "signature" as const,
    page: anchor.page,
    x: percentOf(anchor.xPt, anchor.pageWidthPt),
    y: percentOf(anchor.yPt, anchor.pageHeightPt),
    width: percentOf(anchor.widthPt, anchor.pageWidthPt),
    height: percentOf(anchor.heightPt, anchor.pageHeightPt),
    required: true,
  }));
}

function overlap(a: SignatureField, b: SignatureField): boolean {
  return (
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
  );
}

function refuse(signerKey: string, problem: string): never {
  throw new Error(`[HolosignAnchors] field for signer "${signerKey}" ${problem}`);
}

/**
 * The last check before a request leaves this process. A value still in
 * points, a page the document does not have, or two boxes stacked on one
 * signer all fail here, with the signer named, whatever the provider
 * happens to validate on its side.
 */
export function assertFieldsWithinPage(fields: SignatureField[], pageCount: number): void {
  if (fields.length === 0) {
    throw new Error("[HolosignAnchors] a signing request needs at least one signature field");
  }

  for (const field of fields) {
    if (!Number.isInteger(field.page)) refuse(field.signer_key, `has a fractional page ${field.page}`);
    if (field.page < 1) refuse(field.signer_key, `has page ${field.page}, pages start at 1`);
    if (field.page > pageCount) {
      refuse(field.signer_key, `is on page ${field.page} of a document with ${pageCount}`);
    }
    if (field.width <= 0) refuse(field.signer_key, `has width ${field.width}`);
    if (field.height <= 0) refuse(field.signer_key, `has height ${field.height}`);
    if (field.x < 0) refuse(field.signer_key, `has x ${field.x}, left of the page`);
    if (field.y < 0) refuse(field.signer_key, `has y ${field.y}, above the page`);
    if (field.x + field.width > PERCENT) {
      refuse(field.signer_key, `ends at x ${field.x + field.width}, past the right edge; a value in points?`);
    }
    if (field.y + field.height > PERCENT) {
      refuse(field.signer_key, `ends at y ${field.y + field.height}, past the bottom edge; a value in points?`);
    }
  }

  for (let i = 0; i < fields.length; i++) {
    for (let j = i + 1; j < fields.length; j++) {
      const a = fields[i]!;
      const b = fields[j]!;
      if (a.signer_key === b.signer_key && a.page === b.page && overlap(a, b)) {
        refuse(a.signer_key, `overlaps another of its own boxes on page ${a.page}`);
      }
    }
  }
}

/**
 * The same anchors, moved by whole pages. Used when a rendered signature page
 * is appended behind a document of a known length: the boxes were drawn on
 * page 1 of their own render and land further back in the merged file.
 */
export function shiftAnchorPages(anchors: SignatureAnchor[], by: number): SignatureAnchor[] {
  return anchors.map((anchor) => ({ ...anchor, page: anchor.page + by }));
}
