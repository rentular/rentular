/**
 * Fixture generator for the signable-upload tests. Not production code.
 *
 *   pnpm --filter @rentular/api exec tsx src/scripts/makeSigningFixtures.ts [outDir]
 *
 * Writes the three files the upload route's tests read:
 *
 *   valid-3-pages.pdf  three A4 pages, one short line of text each
 *   encrypted.pdf      one page, password protected, so a parser refuses it
 *   not-a-pdf.pdf      a .pdf name over bytes that are not a PDF
 *
 * The password on encrypted.pdf is the literal string "fixture". It is a test
 * value, not a secret: the file exists so the upload path can be shown to
 * reject a document it cannot read, and the test asserts the rejection, never
 * the password.
 *
 * Run once and commit the outputs. Re-run only when a fixture needs to change;
 * the tests read the committed files, not this script. It needs no database,
 * no network and no .env file. Exit code 0 means every file was written and
 * passed its own size and header check.
 *
 * This is the only file outside lib/pdfLetter.ts that imports pdfkit, and it
 * uses it directly rather than through the letter renderer because a fixture
 * must stay a plain, boring document: no letterhead, no fonts to embed, and
 * nothing that moves when the renderer changes.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import PDFDocument from "pdfkit";

/** A4 in PostScript points, the same page size the letter renderer uses. */
const A4: [number, number] = [595.28, 841.89];

/** No fixture may grow past this; the tests keep them in git. */
const MAX_FIXTURE_BYTES = 50_000;

/** Test value, not a credential. See the header comment. */
const FIXTURE_PASSWORD = "fixture";

const PAGE_LINES = [
  "Rentular fixture page 1 of 3.",
  "Rentular fixture page 2 of 3.",
  "Rentular fixture page 3 of 3.",
];

const NOT_A_PDF_BYTES = "PK this is not a PDF";

type PdfOptions = ConstructorParameters<typeof PDFDocument>[0];

/** Collects a pdfkit stream into one buffer. */
function renderPdf(
  options: PdfOptions,
  draw: (doc: PDFKit.PDFDocument) => void,
): Promise<Buffer> {
  return new Promise((resolvePdf, rejectPdf) => {
    const doc = new PDFDocument(options);
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolvePdf(Buffer.concat(chunks)));
    doc.on("error", rejectPdf);
    try {
      draw(doc);
      doc.end();
    } catch (err) {
      rejectPdf(err);
    }
  });
}

/** Three A4 pages, one line of Helvetica each. */
function renderThreePages(): Promise<Buffer> {
  return renderPdf({ size: A4, margin: 56, autoFirstPage: false }, (doc) => {
    for (const line of PAGE_LINES) {
      doc.addPage({ size: A4, margin: 56 });
      doc.font("Helvetica").fontSize(12).text(line, 56, 56);
    }
  });
}

/** One A4 page behind a user password, so a reader cannot open it. */
function renderEncrypted(): Promise<Buffer> {
  return renderPdf(
    {
      size: A4,
      margin: 56,
      userPassword: FIXTURE_PASSWORD,
      ownerPassword: FIXTURE_PASSWORD,
      pdfVersion: "1.7",
    },
    (doc) => {
      doc
        .font("Helvetica")
        .fontSize(12)
        .text("Rentular fixture: this document is password protected.", 56, 56);
    },
  );
}

function assertUnderSizeLimit(name: string, bytes: Buffer): void {
  if (bytes.byteLength > MAX_FIXTURE_BYTES) {
    throw new Error(
      `[MakeSigningFixtures] ${name} is ${bytes.byteLength} bytes, over the ${MAX_FIXTURE_BYTES} byte limit`,
    );
  }
}

function assertPdfHeader(name: string, path: string, expected: boolean): void {
  const head = readFileSync(path).subarray(0, 5).toString("latin1");
  const isPdf = head === "%PDF-";
  if (isPdf !== expected) {
    throw new Error(
      `[MakeSigningFixtures] ${name} header is ${JSON.stringify(head)}, expected ${
        expected ? "a PDF header" : "no PDF header"
      }`,
    );
  }
}

function assertEncrypted(name: string, path: string): void {
  if (!readFileSync(path).includes(Buffer.from("/Encrypt", "latin1"))) {
    throw new Error(
      `[MakeSigningFixtures] ${name} has no /Encrypt entry, so it is not password protected`,
    );
  }
}

async function main(): Promise<void> {
  const here = dirname(fileURLToPath(import.meta.url));
  const outDir = process.argv[2]
    ? resolve(process.argv[2])
    : join(here, "..", "routes", "__tests__", "fixtures");
  mkdirSync(outDir, { recursive: true });

  const threePages = await renderThreePages();
  assertUnderSizeLimit("valid-3-pages.pdf", threePages);
  const threePagesPath = join(outDir, "valid-3-pages.pdf");
  writeFileSync(threePagesPath, threePages);
  assertPdfHeader("valid-3-pages.pdf", threePagesPath, true);

  const encrypted = await renderEncrypted();
  assertUnderSizeLimit("encrypted.pdf", encrypted);
  const encryptedPath = join(outDir, "encrypted.pdf");
  writeFileSync(encryptedPath, encrypted);
  assertPdfHeader("encrypted.pdf", encryptedPath, true);
  assertEncrypted("encrypted.pdf", encryptedPath);

  const notAPdfPath = join(outDir, "not-a-pdf.pdf");
  writeFileSync(notAPdfPath, Buffer.from(NOT_A_PDF_BYTES, "ascii"));
  assertPdfHeader("not-a-pdf.pdf", notAPdfPath, false);

  console.log(
    `[MakeSigningFixtures] Wrote valid-3-pages.pdf (${threePages.byteLength} bytes), encrypted.pdf (${encrypted.byteLength} bytes) and not-a-pdf.pdf (${NOT_A_PDF_BYTES.length} bytes) to ${outDir}`,
  );
}

main().catch((err) => {
  console.error("[MakeSigningFixtures] Failed:", err);
  process.exit(1);
});
