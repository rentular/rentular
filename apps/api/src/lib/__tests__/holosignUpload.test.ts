/**
 * The uploaded-PDF gate: what a landlord's own file has to be before Rentular
 * will put a signature page behind it and send it to a tenant.
 *
 * Two things make this file worth more than its coverage number.
 *
 * **The parser is only reached on purpose.** `pdf-lib` is an unmaintained
 * parser running on a file a user chose, so every refusal that can be decided
 * without it has to be decided without it. The size check and the magic-byte
 * check are therefore asserted by counting `PDFDocument.load` calls, not by
 * reading a code: a future refactor that moves the cheap checks behind the
 * parse would still return the right code and would still be wrong.
 *
 * **The anchors are the appended page's own.** The boxes come out of the
 * pdfkit pass that drew the signature page and are moved by whole pages, so a
 * test that only checked "page 4" would pass on hand-written coordinates too.
 * The size assertions pin the landlord's pages as untouched, which is the
 * property a signature over the text of a contract would break.
 *
 * The real `pdf-lib` does the work; the mock only counts the calls and, for
 * the one size case that cannot be built from a small fixture, enlarges what
 * `save()` hands back.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

import { HOLOSIGN_FILE_MAX } from "../holosign";
import { assertFieldsWithinPage, holosignFieldsFrom } from "../holosignAnchors";
import { renderSignaturePagePdf, type SignatureAnchor } from "../pdfLetter";

/** Every `PDFDocument.load` this module performs, in order. */
const loadCalls: unknown[] = [];
/** When true, every loaded document's `save()` answers past the file ceiling. */
let oversizeSave = false;

vi.mock("pdf-lib", async (importOriginal) => {
  const actual = (await importOriginal()) as typeof import("pdf-lib");
  const Real = actual.PDFDocument;
  return {
    ...actual,
    PDFDocument: {
      async load(bytes: Uint8Array, options?: unknown) {
        loadCalls.push(options);
        const doc = await Real.load(bytes as never, options as never);
        if (oversizeSave) {
          const big = new Uint8Array(HOLOSIGN_FILE_MAX + 1);
          big.set(new TextEncoder().encode("%PDF-"), 0);
          doc.save = async () => big;
        }
        return doc;
      },
      create: () => Real.create(),
    },
  };
});

const { MULTIPART_MAX, appendSignaturePage, inspectUploadedPdf } = await import(
  "../holosignUpload"
);

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const FIXTURES_DIR = join(__dirname, "..", "..", "routes", "__tests__", "fixtures");
const SOURCE_PATH = join(__dirname, "..", "holosignUpload.ts");

const VALID = readFileSync(join(FIXTURES_DIR, "valid-3-pages.pdf"));
const ENCRYPTED = readFileSync(join(FIXTURES_DIR, "encrypted.pdf"));
const NOT_A_PDF = readFileSync(join(FIXTURES_DIR, "not-a-pdf.pdf"));

/** A4 in points, the size the fixture generator drew its three pages at. */
const A4: [number, number] = [595.28, 841.89];

const SIGNERS = [
  { signerKey: "tenant-0", roleLabel: "Huurder", name: "Jan Peeters" },
  { signerKey: "landlord", roleLabel: "Verhuurder", name: "Els Janssens" },
];

/** The real pdfkit signature page, drawn at the uploaded page size. */
async function signaturePage(
  size: [number, number] = A4,
): Promise<{ bytes: Buffer; anchors: SignatureAnchor[] }> {
  return await renderSignaturePagePdf(
    {
      language: "nl",
      title: "Handtekeningenpagina",
      intro: "Pagina 1 tot 3 van dit document zijn de aangeleverde overeenkomst.",
      signers: SIGNERS,
      footer: "Geavanceerde elektronische handtekening.",
    },
    { size },
  );
}

/** The page sizes of a PDF, read back with the unmocked parser. */
async function pageSizesOf(bytes: Buffer): Promise<Array<[number, number]>> {
  const { PDFDocument } = await vi.importActual<typeof import("pdf-lib")>("pdf-lib");
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((page) => {
    const { width, height } = page.getSize();
    return [width, height];
  });
}

beforeEach(() => {
  loadCalls.length = 0;
  oversizeSave = false;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

// ---------------------------------------------------------------------------
// inspectUploadedPdf
// ---------------------------------------------------------------------------

describe("inspectUploadedPdf", () => {
  it("reports the page count and the last page's size in points", async () => {
    const result = await inspectUploadedPdf(VALID);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.pageCount).toBe(3);
    expect(result.lastPageSize[0]).toBeCloseTo(A4[0], 1);
    expect(result.lastPageSize[1]).toBeCloseTo(A4[1], 1);
  });

  it("refuses bytes that do not start with %PDF- without calling pdf-lib", async () => {
    const result = await inspectUploadedPdf(NOT_A_PDF);

    expect(result).toEqual({ ok: false, code: "INVALID_UPLOAD" });
    expect(loadCalls).toHaveLength(0);
  });

  it("refuses a password protected document as ENCRYPTED_PDF", async () => {
    const result = await inspectUploadedPdf(ENCRYPTED);

    expect(result).toEqual({ ok: false, code: "ENCRYPTED_PDF" });
  });

  it("refuses anything over the file ceiling before it parses", async () => {
    const tooBig = Buffer.alloc(HOLOSIGN_FILE_MAX + 1);
    tooBig.write("%PDF-", 0, "latin1");

    const result = await inspectUploadedPdf(tooBig);

    expect(result).toEqual({ ok: false, code: "FILE_TOO_LARGE" });
    expect(loadCalls).toHaveLength(0);
  });

  it("refuses a PDF header over garbage without letting an exception escape", async () => {
    const garbage = Buffer.concat([
      Buffer.from("%PDF-1.7\n", "latin1"),
      Buffer.from("not an object, not an xref, not a page tree", "latin1"),
    ]);

    const result = await inspectUploadedPdf(garbage);

    expect(result).toEqual({ ok: false, code: "INVALID_UPLOAD" });
    expect(loadCalls).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// appendSignaturePage
// ---------------------------------------------------------------------------

describe("appendSignaturePage", () => {
  it("returns a four page PDF whose anchors all sit on page 4", async () => {
    const page = await signaturePage();

    const result = await appendSignaturePage({
      uploaded: VALID,
      signaturePage: page.bytes,
      anchors: page.anchors,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.pageCount).toBe(4);
    expect(result.pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(result.anchors).toHaveLength(SIGNERS.length);
    expect(result.anchors.map((a) => a.page)).toEqual([4, 4]);
  });

  it("leaves the landlord's own pages at their original size", async () => {
    const page = await signaturePage();
    const uploadedSizes = await pageSizesOf(VALID);

    const result = await appendSignaturePage({
      uploaded: VALID,
      signaturePage: page.bytes,
      anchors: page.anchors,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const mergedSizes = await pageSizesOf(result.pdf);
    expect(mergedSizes).toHaveLength(4);
    expect(mergedSizes.slice(0, 3)).toEqual(uploadedSizes);
  });

  it("produces anchors whose fields fit the merged document", async () => {
    const page = await signaturePage();

    const result = await appendSignaturePage({
      uploaded: VALID,
      signaturePage: page.bytes,
      anchors: page.anchors,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const fields = holosignFieldsFrom(result.anchors);
    expect(() => assertFieldsWithinPage(fields, result.pageCount)).not.toThrow();
  });

  it("refuses a merged document that grew past the file ceiling", async () => {
    const page = await signaturePage();
    expect(VALID.byteLength).toBeLessThan(HOLOSIGN_FILE_MAX);
    oversizeSave = true;

    const result = await appendSignaturePage({
      uploaded: VALID,
      signaturePage: page.bytes,
      anchors: page.anchors,
    });

    expect(result).toEqual({
      ok: false,
      code: "FILE_TOO_LARGE_AFTER_SIGNATURE_PAGE",
    });
  });

  it("refuses an upload the parser cannot read", async () => {
    const page = await signaturePage();

    const result = await appendSignaturePage({
      uploaded: ENCRYPTED,
      signaturePage: page.bytes,
      anchors: page.anchors,
    });

    expect(result).toEqual({ ok: false, code: "INVALID_UPLOAD" });
  });
});

// ---------------------------------------------------------------------------
// The module's own shape
// ---------------------------------------------------------------------------

describe("the upload module", () => {
  it("leaves the multipart envelope headroom over the file ceiling", () => {
    expect(MULTIPART_MAX).toBe(4_200_000);
    expect(MULTIPART_MAX).toBeGreaterThan(HOLOSIGN_FILE_MAX);
  });

  it("never asks pdf-lib to ignore encryption", () => {
    const source = readFileSync(SOURCE_PATH, "utf8");

    expect(source).not.toContain("ignoreEncryption");
    // The parse runs on the defaults, which is what makes an encrypted file throw.
    for (const options of loadCalls) expect(options).toBeUndefined();
  });
});
