/**
 * The one place Rentular reads a PDF somebody else wrote.
 *
 * A landlord may send their own rental agreement instead of one Rentular
 * drew. Those bytes arrive from a browser, so this module treats them as
 * hostile: it classifies them, and if they pass it copies their pages behind a
 * signature page Rentular rendered itself. It never draws, never embeds a
 * font, and never reads form fields, scripts, links, attachments or text out
 * of the upload. Pages in, pages out.
 *
 * ## Why the cheap checks come first
 *
 * `pdf-lib` is a parser that has not shipped since 2022, running inside the
 * API process on a file a user chose. Every refusal that can be decided
 * without it is decided without it: the size, then the five magic bytes, then
 * the parse. A crafted file still reaches the parser, which is the accepted
 * residual risk (T-14-98), but an oversized one and an obvious non-PDF do not.
 *
 * ## Why the parse runs on the defaults
 *
 * `PDFDocument.load` throws on a password-protected file by default, and that
 * throw is the feature. The option that suppresses it yields a document whose
 * page content streams are still encrypted, so the copied pages would come out
 * as garbage: a lease a tenant signed without being able to read it. The
 * landlord is told their file is password protected instead. A test greps this
 * file for the option, which is why it may not appear even in a comment that
 * argues against it.
 *
 * ## Why the anchors are shifted rather than computed
 *
 * The signature boxes come out of the pdfkit pass that drew the page, on page
 * 1 of its own render. Appending that page behind an upload of N pages moves
 * them to page N+1 and changes nothing else, which is exactly what
 * `shiftAnchorPages` does. No coordinate is derived, re-measured or guessed
 * here, because a wrong one puts a signature over the text of a contract
 * somebody is about to be bound by.
 */

import { PDFDocument } from "pdf-lib";

import { HOLOSIGN_FILE_MAX } from "./holosign";
import { shiftAnchorPages } from "./holosignAnchors";
import type { SignatureAnchor } from "./pdfLetter";

/**
 * The ceiling on the whole multipart envelope, which is what `bodyLimit`
 * measures. It sits above the provider's 4,000,000 byte file ceiling because
 * the boundary, the part headers and the trailer all count towards it, and a
 * 3.99 MB agreement must not be refused for a few hundred bytes of envelope.
 * The file itself is checked against `HOLOSIGN_FILE_MAX` after parsing.
 */
export const MULTIPART_MAX = 4_200_000;

/** The five bytes every PDF starts with, whatever the part's declared type. */
const PDF_MAGIC = "%PDF-";
const PDF_MAGIC_LENGTH = PDF_MAGIC.length;

/** Why an upload was refused, or what it turned out to be. */
export type UploadInspection =
  | { ok: true; pageCount: number; lastPageSize: [number, number] }
  | { ok: false; code: "INVALID_UPLOAD" | "ENCRYPTED_PDF" | "FILE_TOO_LARGE" };

/** The merged document, or why there is none. */
export type AppendResult =
  | { ok: true; pdf: Buffer; anchors: SignatureAnchor[]; pageCount: number }
  | { ok: false; code: "FILE_TOO_LARGE_AFTER_SIGNATURE_PAGE" | "INVALID_UPLOAD" };

/**
 * Whether a parse failure was about a password.
 *
 * The constructor name is the primary signal; the message is a fallback for a
 * wrapped or re-thrown error. Nothing else about the error is consulted, and
 * the error itself never reaches a log: a parser error can carry a slice of
 * the document in its message, and that document is a lease.
 */
function isEncryptedError(err: unknown): boolean {
  if (err === null || typeof err !== "object") return false;
  if (err.constructor?.name === "EncryptedPDFError") return true;
  const message = err instanceof Error ? err.message : "";
  return /encrypt/i.test(message);
}

/** One line per refusal: the code, and nothing out of the file. */
function refuse(code: string): void {
  console.error("[Holosign] uploaded document refused:", code);
}

/**
 * Classify an uploaded file: too big, not a PDF, locked, unreadable, or a
 * document of a known length and page size.
 *
 * The last page's size is what the appended signature page will be drawn at,
 * so the page the tenant signs looks like the pages above it rather than an
 * A4 sheet stapled onto a US Letter contract.
 */
export async function inspectUploadedPdf(bytes: Buffer): Promise<UploadInspection> {
  if (bytes.byteLength > HOLOSIGN_FILE_MAX) {
    refuse("FILE_TOO_LARGE");
    return { ok: false, code: "FILE_TOO_LARGE" };
  }

  if (bytes.subarray(0, PDF_MAGIC_LENGTH).toString("latin1") !== PDF_MAGIC) {
    // The part's declared MIME type is never consulted, here or at the route:
    // a browser will call a text file application/pdf if the landlord renamed it.
    refuse("INVALID_UPLOAD");
    return { ok: false, code: "INVALID_UPLOAD" };
  }

  try {
    // No options. The defaults are what make a password-protected file throw.
    const doc = await PDFDocument.load(bytes);
    const pages = doc.getPages();
    if (pages.length === 0) {
      refuse("INVALID_UPLOAD");
      return { ok: false, code: "INVALID_UPLOAD" };
    }
    const { width, height } = pages[pages.length - 1]!.getSize();
    return { ok: true, pageCount: doc.getPageCount(), lastPageSize: [width, height] };
  } catch (err) {
    const code = isEncryptedError(err) ? "ENCRYPTED_PDF" : "INVALID_UPLOAD";
    refuse(code);
    return { ok: false, code };
  }
}

/**
 * Put the rendered signature page behind the upload and move its anchors onto
 * the page it landed on.
 *
 * The page count that comes back is read off the merged document, not computed
 * as "the upload plus one" and not taken from the highest anchor page. Both
 * shortcuts would make the bounds check in front of the send a tautology: the
 * count has to come from the same bytes the fields will be checked against.
 */
export async function appendSignaturePage(p: {
  uploaded: Buffer;
  signaturePage: Buffer;
  anchors: SignatureAnchor[];
}): Promise<AppendResult> {
  let merged: Buffer;
  let uploadedPageCount: number;
  let mergedPageCount: number;

  try {
    const target = await PDFDocument.load(p.uploaded);
    uploadedPageCount = target.getPageCount();

    const addition = await PDFDocument.load(p.signaturePage);
    // copyPages rebuilds the object numbering and the page tree, which is the
    // reason this is a library call and not a byte concatenation.
    const [copied] = await target.copyPages(addition, [0]);
    if (!copied) {
      refuse("INVALID_UPLOAD");
      return { ok: false, code: "INVALID_UPLOAD" };
    }
    target.addPage(copied);

    merged = Buffer.from(await target.save());
    mergedPageCount = target.getPageCount();
  } catch (err) {
    // The code is the whole log line; see isEncryptedError on why.
    void err;
    refuse("INVALID_UPLOAD");
    return { ok: false, code: "INVALID_UPLOAD" };
  }

  if (merged.byteLength > HOLOSIGN_FILE_MAX) {
    // Its own code: the landlord's file was acceptable and the page Rentular
    // added is what pushed it over, which is a different sentence to read.
    refuse("FILE_TOO_LARGE_AFTER_SIGNATURE_PAGE");
    return { ok: false, code: "FILE_TOO_LARGE_AFTER_SIGNATURE_PAGE" };
  }

  return {
    ok: true,
    pdf: merged,
    anchors: shiftAnchorPages(p.anchors, uploadedPageCount),
    pageCount: mergedPageCount,
  };
}
