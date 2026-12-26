/**
 * The letter renderer, checked on the things that are invisible in a happy
 * local run: the page really is A4, the font really is embedded, a name
 * outside Latin-1 really survives into the extractable text, and the font
 * path really resolves from the module's own location.
 *
 * Page dictionaries are counted on the uncompressed bytes: with compression
 * on, /Type /Page lives inside a flate stream and cannot be matched.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { LetterBlock, LetterDocument } from "../letterDocument";
import {
  normaliseLetterText,
  PAGE_WIDTH,
  renderLetterPdf,
  renderSignableLetterPdf,
  renderSignaturePagePdf,
  resolveFontDir,
  type SignaturePageContent,
} from "../pdfLetter";
import { arrearsNoticeParams, arrearsRows, letterInterest } from "../../services/__tests__/fixtures/arrearsLease";
import {
  buildFormalNotice,
  computeFormalNoticeTotals,
  type FormalNoticeArrearsRow,
  type FormalNoticeParams,
} from "../../services/formalNoticeText";

function noticeDocument(overrides: Partial<FormalNoticeParams> = {}): LetterDocument {
  return buildFormalNotice(arrearsNoticeParams(overrides)).document;
}

/** The totals a letter over these months claims, with the fixture's rate. */
function totalsFor(rows: FormalNoticeArrearsRow[]): FormalNoticeParams["totals"] {
  const rentOwed = rows.reduce((sum, row) => sum + row.shortfall, 0);
  return computeFormalNoticeTotals(
    {
      rows,
      rentOwed,
      interestEnabled: true,
      annualInterestRate: 3.75,
      feeEnabled: true,
      feeAmount: 15,
    },
    letterInterest,
  );
}

async function renderPlain(document: LetterDocument): Promise<{ bytes: Buffer; raw: string }> {
  const bytes = await renderLetterPdf(document, { compress: false });
  return { bytes, raw: bytes.toString("latin1") };
}

function countPages(raw: string): number {
  return (raw.match(/\/Type\s*\/Page(?![s])/g) ?? []).length;
}

function hasPdftotext(): boolean {
  try {
    execFileSync("pdftotext", ["-v"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function extractText(bytes: Buffer): string {
  const dir = mkdtempSync(join(tmpdir(), "pdfletter-"));
  const file = join(dir, "letter.pdf");
  writeFileSync(file, bytes);
  return execFileSync("pdftotext", ["-layout", "-enc", "UTF-8", file, "-"], { encoding: "utf8" });
}

describe("renderLetterPdf", () => {
  it("produces real PDF bytes", async () => {
    const bytes = await renderLetterPdf(noticeDocument());
    expect(bytes.subarray(0, 4).toString("latin1")).toBe("%PDF");
    expect(bytes.length).toBeGreaterThan(5000);
  });

  it("draws on A4, 595.28 by 841.89 points", async () => {
    const { raw } = await renderPlain(noticeDocument());
    expect(raw).toContain("/MediaBox [0 0 595.28 841.89]");
  });

  it("fits the three-month notice on one page", async () => {
    const { raw } = await renderPlain(noticeDocument());
    expect(countPages(raw)).toBe(1);
  });

  it("breaks a sixty-month table across pages and stays a valid PDF", async () => {
    const rows = arrearsRows(60);
    const document = noticeDocument({ rows, totals: totalsFor(rows) });
    const { bytes, raw } = await renderPlain(document);
    expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(countPages(raw)).toBeGreaterThanOrEqual(2);
  });

  it("embeds a font program and never falls back to the built-in Helvetica", async () => {
    const { raw } = await renderPlain(noticeDocument());
    expect(raw).toContain("FontFile2");
    expect(raw).not.toContain("/BaseFont /Helvetica");
  });

  it.each(["nl", "fr", "de", "en"] as const)("renders the %s letter", async (language) => {
    const document = noticeDocument({ tenantLanguage: language });
    const bytes = await renderLetterPdf(document);
    expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(bytes.length).toBeGreaterThan(5000);
  });

  it("carries the French and German accents into the drawn copy", async () => {
    const fr = noticeDocument({ tenantLanguage: "fr" });
    const de = noticeDocument({ tenantLanguage: "de" });
    // The accented words have to be in the copy, otherwise the renders above
    // prove nothing about accents.
    expect(JSON.stringify(fr.blocks)).toContain("arriérés");
    expect(JSON.stringify(de.blocks)).toContain("Mietrückstände");
    for (const document of [fr, de]) {
      const bytes = await renderLetterPdf(document);
      expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    }
  });

  describe("names outside Latin-1", () => {
    const document: LetterDocument = {
      ...noticeDocument(),
      addresseeLines: [
        "Łukasz Wójcik",
        "Ayşegül Yılmaz",
        "Ștefan Ionescu",
        "Dvořák",
        "Иванов",
        "arriérés",
        "Mietrückstände",
        "€ 1.150,00",
      ],
    };

    it("renders without throwing", async () => {
      const bytes = await renderLetterPdf(document);
      expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    });

    it.skipIf(!hasPdftotext())("keeps the glyphs extractable", async () => {
      const bytes = await renderLetterPdf(document);
      const text = extractText(bytes);
      expect(text).toContain("Łukasz Wójcik");
      expect(text).toContain("Ayşegül");
      expect(text).toContain("Иванов");
    });
  });

  it("renders the late-payment overview shape: no date line, no signature", async () => {
    const base = noticeDocument();
    const document: LetterDocument = {
      ...base,
      placeAndDate: "",
      blocks: base.blocks.filter((block) => block.kind !== "signature"),
    };
    const bytes = await renderLetterPdf(document);
    expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  });
});

describe("normaliseLetterText", () => {
  it("precomposes a decomposed accent", () => {
    const decomposed = "Angèle";
    expect(decomposed.length).toBe(7);
    const normalised = normaliseLetterText(decomposed);
    expect(normalised).toBe("Angèle");
    expect(normalised.length).toBe(6);
  });

  it("leaves an already precomposed string alone", () => {
    expect(normaliseLetterText("Angèle")).toBe("Angèle");
  });
});

describe("resolveFontDir", () => {
  it("finds the committed fonts from the module's own location", () => {
    const dir = resolveFontDir();
    expect(existsSync(join(dir, "LiberationSans-Regular.ttf"))).toBe(true);
    expect(existsSync(join(dir, "LiberationSans-Bold.ttf"))).toBe(true);
  });

  it("ignores a FORMAL_NOTICE_FONT_DIR that does not exist", () => {
    const before = process.env.FORMAL_NOTICE_FONT_DIR;
    process.env.FORMAL_NOTICE_FONT_DIR = "/nonexistent/rentular/fonts";
    try {
      const dir = resolveFontDir();
      expect(existsSync(join(dir, "LiberationSans-Regular.ttf"))).toBe(true);
    } finally {
      if (before === undefined) delete process.env.FORMAL_NOTICE_FONT_DIR;
      else process.env.FORMAL_NOTICE_FONT_DIR = before;
    }
  });

  it("throws a message naming every path it tried", () => {
    expect(() => resolveFontDir(["/no/such/dir-a", "/no/such/dir-b"])).toThrow(
      /^\[FormalNotice\] letter font not found\./,
    );
    expect(() => resolveFontDir(["/no/such/dir-a", "/no/such/dir-b"])).toThrow(/\/no\/such\/dir-a/);
    expect(() => resolveFontDir(["/no/such/dir-a", "/no/such/dir-b"])).toThrow(/\/no\/such\/dir-b/);
  });

  it("throws when there is no candidate at all", () => {
    expect(() => resolveFontDir([])).toThrow(/^\[FormalNotice\] letter font not found\./);
  });
});

/** A4 height in points, the denominator the anchors have to report. */
const A4_HEIGHT = 841.89;

const CONTRACT_SIGNERS = [
  { signerKey: "landlord", roleLabel: "Verhuurder", name: "Jan Peeters" },
  { signerKey: "tenant", roleLabel: "Huurder", name: "Angèle Dubois" },
];

function articleBlock(index: number): LetterBlock {
  return {
    kind: "article",
    number: `Artikel ${index}`,
    title: "Duur en opzegging van de overeenkomst",
    paragraphs: [
      "De huurovereenkomst wordt aangegaan voor de duur die in de bijzondere voorwaarden is vermeld en gaat in op de datum van terbeschikkingstelling van het goed, zoals vastgesteld in de plaatsbeschrijving die beide partijen ondertekenen.",
      "De huurder kan de overeenkomst op elk ogenblik beëindigen met een opzeggingstermijn van drie maanden, die ingaat op de eerste dag van de maand die volgt op de maand waarin de opzegging werd betekend.",
    ],
  };
}

function contractDocument(
  options: { articles?: number; signers?: typeof CONTRACT_SIGNERS } = {},
): LetterDocument {
  const articles = options.articles ?? 2;
  return {
    language: "nl",
    title: "Huurovereenkomst",
    senderLines: [],
    addresseeLines: [],
    placeAndDate: "",
    subject: "",
    layout: "contract",
    blocks: [
      { kind: "heading", text: "Huurovereenkomst woning", level: 1 },
      ...Array.from({ length: articles }, (_, i) => articleBlock(i + 1)),
      {
        kind: "signatureFields",
        intro: "Opgemaakt in zoveel exemplaren als er partijen zijn.",
        signers: options.signers ?? CONTRACT_SIGNERS,
      },
    ],
  };
}

describe("renderSignableLetterPdf", () => {
  it("returns PDF bytes and one anchor per signer of a contract layout", async () => {
    const { bytes, anchors } = await renderSignableLetterPdf(contractDocument());
    expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(anchors.map((anchor) => anchor.signerKey)).toEqual(["landlord", "tenant"]);
  });

  it("keeps every anchor inside the A4 text area", async () => {
    const { anchors } = await renderSignableLetterPdf(contractDocument());
    expect(anchors.length).toBe(2);
    for (const anchor of anchors) {
      expect(anchor.xPt).toBeGreaterThanOrEqual(71);
      expect(anchor.xPt + anchor.widthPt).toBeLessThanOrEqual(71 + 453);
      expect(anchor.yPt).toBeGreaterThanOrEqual(57);
      expect(anchor.yPt + anchor.heightPt).toBeLessThanOrEqual(A4_HEIGHT - 57);
      expect(anchor.widthPt).toBeGreaterThan(0);
      expect(anchor.heightPt).toBeGreaterThan(0);
      expect(anchor.pageWidthPt).toBe(PAGE_WIDTH);
      expect(anchor.pageHeightPt).toBe(A4_HEIGHT);
    }
  });

  it("numbers anchor pages against the pages the same bytes contain", async () => {
    const { bytes, anchors, pageCount } = await renderSignableLetterPdf(contractDocument(), {
      compress: false,
    });
    expect(pageCount).toBe(countPages(bytes.toString("latin1")));
    for (const anchor of anchors) {
      expect(Number.isInteger(anchor.page)).toBe(true);
      expect(anchor.page).toBeGreaterThanOrEqual(1);
      expect(anchor.page).toBeLessThanOrEqual(pageCount);
    }
  });

  it("moves a signature block that no longer fits to the next page as a whole", async () => {
    const { bytes, anchors, pageCount } = await renderSignableLetterPdf(
      contractDocument({ articles: 6 }),
      { compress: false },
    );
    expect(pageCount).toBe(2);
    expect(countPages(bytes.toString("latin1"))).toBe(2);
    expect(anchors.map((anchor) => anchor.page)).toEqual([2, 2]);
  });

  it.skipIf(!hasPdftotext())("draws a signer name outside Latin-1 precomposed", async () => {
    const decomposed = "Ayşegül Łukasz".normalize("NFD");
    expect(decomposed).not.toBe("Ayşegül Łukasz".normalize("NFC"));
    const { bytes } = await renderSignableLetterPdf(
      contractDocument({
        signers: [{ signerKey: "tenant", roleLabel: "Huurder", name: decomposed }],
      }),
    );
    expect(extractText(bytes)).toContain("Ayşegül Łukasz".normalize("NFC"));
  });

  it("leaves renderLetterPdf returning a bare buffer", async () => {
    const bytes = await renderLetterPdf(noticeDocument());
    expect(Buffer.isBuffer(bytes)).toBe(true);
    expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  });
});

describe("renderSignaturePagePdf", () => {
  const content: SignaturePageContent = {
    language: "nl",
    title: "Handtekeningen",
    intro: "De partijen ondertekenen de bijgevoegde overeenkomst op deze pagina.",
    signers: CONTRACT_SIGNERS,
    footer: "Deze pagina hoort bij het bijgevoegde document.",
  };

  it("draws one page at the given size and reports that size in the anchors", async () => {
    const { bytes, anchors } = await renderSignaturePagePdf(content, {
      size: [612, 792],
      compress: false,
    });
    expect(countPages(bytes.toString("latin1"))).toBe(1);
    expect(anchors.map((anchor) => anchor.signerKey)).toEqual(["landlord", "tenant"]);
    for (const anchor of anchors) {
      expect(anchor.page).toBe(1);
      expect(anchor.pageWidthPt).toBe(612);
      expect(anchor.pageHeightPt).toBe(792);
      expect(anchor.xPt).toBeGreaterThanOrEqual(0);
      expect(anchor.yPt).toBeGreaterThanOrEqual(0);
      expect(anchor.xPt + anchor.widthPt).toBeLessThanOrEqual(612);
      expect(anchor.yPt + anchor.heightPt).toBeLessThanOrEqual(792);
    }
  });

  it("defaults to A4 when no size is given", async () => {
    const { bytes, anchors } = await renderSignaturePagePdf(content, { compress: false });
    expect(countPages(bytes.toString("latin1"))).toBe(1);
    for (const anchor of anchors) {
      expect(anchor.pageWidthPt).toBe(PAGE_WIDTH);
      expect(anchor.pageHeightPt).toBe(A4_HEIGHT);
      expect(anchor.yPt + anchor.heightPt).toBeLessThanOrEqual(A4_HEIGHT);
    }
  });

  it("falls back to A4 when the given size is absurdly small", async () => {
    const { anchors } = await renderSignaturePagePdf(content, { size: [40, 40] });
    for (const anchor of anchors) {
      expect(anchor.pageWidthPt).toBe(PAGE_WIDTH);
      expect(anchor.pageHeightPt).toBe(A4_HEIGHT);
    }
  });
});
