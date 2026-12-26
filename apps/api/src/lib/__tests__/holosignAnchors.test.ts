/**
 * The conversion from drawn points to signing-provider percentages.
 *
 * The first test is the gate for the whole send path: it renders a real
 * document and checks the fields against the pages the same bytes contain. A
 * coordinate in points, or a page that does not exist, has to fail here
 * rather than in a provider's validator with a signed document at stake.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  assertFieldsWithinPage,
  holosignFieldsFrom,
  shiftAnchorPages,
  type SignatureField,
} from "../holosignAnchors";
import type { LetterDocument } from "../letterDocument";
import { PAGE_WIDTH, renderSignableLetterPdf, type SignatureAnchor } from "../pdfLetter";

const A4_HEIGHT = 841.89;

/** The page-dictionary count, which only works on uncompressed bytes. */
function countPages(raw: string): number {
  return (raw.match(/\/Type\s*\/Page(?![s])/g) ?? []).length;
}

function contractDocument(articles = 2): LetterDocument {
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
      ...Array.from({ length: articles }, (_, i) => ({
        kind: "article" as const,
        number: `Artikel ${i + 1}`,
        title: "Duur en opzegging",
        paragraphs: [
          "De huurovereenkomst wordt aangegaan voor de duur die in de bijzondere voorwaarden is vermeld en gaat in op de datum van terbeschikkingstelling van het goed.",
        ],
      })),
      {
        kind: "signatureFields",
        intro: "Opgemaakt in zoveel exemplaren als er partijen zijn.",
        signers: [
          { signerKey: "landlord", roleLabel: "Verhuurder", name: "Jan Peeters" },
          { signerKey: "tenant", roleLabel: "Huurder", name: "Angèle Dubois" },
        ],
      },
    ],
  };
}

function anchor(overrides: Partial<SignatureAnchor> = {}): SignatureAnchor {
  return {
    signerKey: "tenant",
    page: 1,
    xPt: 71,
    yPt: 71,
    widthPt: 200,
    heightPt: 54,
    pageWidthPt: PAGE_WIDTH,
    pageHeightPt: A4_HEIGHT,
    ...overrides,
  };
}

function field(overrides: Partial<SignatureField> = {}): SignatureField {
  return {
    signer_key: "tenant",
    type: "signature",
    page: 1,
    x: 11.93,
    y: 8.43,
    width: 33.6,
    height: 6.41,
    required: true,
    ...overrides,
  };
}

describe("holosignFieldsFrom", () => {
  it("keeps the fields of a real render inside the pages those bytes contain", async () => {
    const { bytes, anchors, pageCount } = await renderSignableLetterPdf(contractDocument(), {
      compress: false,
    });
    const fields = holosignFieldsFrom(anchors);
    expect(fields.length).toBe(2);
    expect(countPages(bytes.toString("latin1"))).toBe(pageCount);
    for (const one of fields) {
      expect(one.x).toBeGreaterThanOrEqual(0);
      expect(one.y).toBeGreaterThanOrEqual(0);
      expect(one.x + one.width).toBeLessThanOrEqual(100);
      expect(one.y + one.height).toBeLessThanOrEqual(100);
      expect(Number.isInteger(one.page)).toBe(true);
      expect(one.page).toBeGreaterThanOrEqual(1);
    }
    expect(Math.max(...fields.map((one) => one.page))).toBeLessThanOrEqual(pageCount);
    expect(() => assertFieldsWithinPage(fields, pageCount)).not.toThrow();
  });

  it("divides by the page the box was drawn on and never flips the y axis", () => {
    const [top] = holosignFieldsFrom([anchor()]);
    expect(top!.x).toBe(11.93);
    expect(top!.type).toBe("signature");
    expect(top!.required).toBe(true);
    expect(top!.page).toBe(1);
    // 71 / 841.89 * 100: near the top of the page is a small y, as the
    // provider measures it from the top too.
    expect(top!.y).toBe(8.43);

    const [bottom] = holosignFieldsFrom([anchor({ yPt: 700 })]);
    expect(bottom!.y).toBeGreaterThan(top!.y);
    expect(bottom!.y).toBe(83.15);
  });
});

describe("assertFieldsWithinPage", () => {
  it("refuses a coordinate that is still in points", () => {
    expect(() => assertFieldsWithinPage([field({ x: 71, width: 200 })], 1)).toThrow(/tenant/);
  });

  it("refuses a box that runs off the bottom of the page", () => {
    expect(() => assertFieldsWithinPage([field({ y: 98, height: 6 })], 1)).toThrow(/tenant/);
  });

  it("refuses page 0, a fractional page and a page the document does not have", () => {
    expect(() => assertFieldsWithinPage([field({ page: 0 })], 1)).toThrow(/tenant/);
    expect(() => assertFieldsWithinPage([field({ page: 1.5 })], 2)).toThrow(/tenant/);
    expect(() => assertFieldsWithinPage([field({ page: 3 })], 2)).toThrow(/tenant/);
  });

  it("refuses two overlapping boxes for one signer on one page, and an empty list", () => {
    const a = field();
    const b = field({ y: a.y + a.height / 2 });
    expect(() => assertFieldsWithinPage([a, b], 1)).toThrow(/tenant/);
    expect(() => assertFieldsWithinPage([a, field({ page: 2 })], 2)).not.toThrow();
    expect(() => assertFieldsWithinPage([a, field({ signer_key: "landlord" })], 1)).not.toThrow();
    expect(() => assertFieldsWithinPage([], 1)).toThrow();
  });
});

describe("shiftAnchorPages", () => {
  it("adds the offset to every page and changes nothing else", () => {
    const before = [anchor(), anchor({ signerKey: "landlord", page: 2, yPt: 200 })];
    const after = shiftAnchorPages(before, 3);
    expect(after.map((one) => one.page)).toEqual([4, 5]);
    expect(after.map((one) => ({ ...one, page: 0 }))).toEqual(before.map((one) => ({ ...one, page: 0 })));
    expect(before.map((one) => one.page)).toEqual([1, 2]);
  });
});

describe("the module itself", () => {
  const source = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "holosignAnchors.ts"),
    "utf8",
  );

  it("carries no page geometry of its own and no dependency on the client", () => {
    expect(source).not.toMatch(/from "\.\/holosign"/);
    expect(source).not.toMatch(/595|841/);
    const literals = source
      .replace(/\/\*\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "")
      .match(/\b\d+(\.\d+)?\b/g);
    expect(literals ?? []).toEqual((literals ?? []).filter((one) => ["0", "1", "100"].includes(one)));
  });
});
