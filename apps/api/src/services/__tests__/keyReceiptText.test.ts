import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import type { LetterLanguage } from "../../lib/belgianFormat";
import { formatLongDate } from "../../lib/belgianFormat";
import type { LetterBlock, LetterDocument } from "../../lib/letterDocument";
import type { KeyReceiptParams, LeaseParty, LeaseRegion } from "../leaseDocumentTypes";
import { buildKeyReceipt } from "../keyReceiptText";

const LANGUAGES: LetterLanguage[] = ["nl", "fr", "de", "en"];
const REGIONS: LeaseRegion[] = ["flanders", "wallonia", "brussels"];

/** U+2014 and U+2013, written as escapes so this file carries neither. */
const DASHES = /[\u2014\u2013]/;

/** The signature level Holosign does not produce, in all four languages. */
const BANNED_WORDING =
  /qualified|gekwalificeerd|qualifi[\u00e9e]e?|qualifizierte[sr]?|qualifiziert|\bQES\b/i;

/** The regional terms for the inventory of fixtures, which this document is not. */
const INVENTORY_TERMS = [
  "plaatsbeschrijving",
  "etat des lieux",
  "\u00e9tat des lieux",
  "Zustandsbericht",
];

function catalogueNote(locale: string): string {
  const raw = readFileSync(
    join(process.cwd(), "../web/messages", locale, "common.json"),
    "utf-8",
  );
  const parsed = JSON.parse(raw) as {
    signing: { send: { inventoryNote: string } };
  };
  return parsed.signing.send.inventoryNote;
}

function landlord(): LeaseParty {
  return {
    role: "landlord",
    signerKey: "landlord",
    firstName: "Anne",
    lastName: "Peeters",
    secondGivenName: null,
    email: "anne@example.com",
    addressLines: ["Bondgenotenlaan 4", "3000 Leuven"],
    domicile: "Bondgenotenlaan 4, 3000 Leuven",
    nationalRegister: "70.01.01-123.45",
    birthDate: null,
    birthPlace: null,
    companyName: null,
    enterpriseNumber: null,
  };
}

function tenant(index: number, firstName: string, lastName: string): LeaseParty {
  return {
    role: "tenant",
    signerKey: `tenant-${index}`,
    firstName,
    lastName,
    secondGivenName: null,
    email: `${firstName.toLowerCase()}@example.com`,
    addressLines: ["Naamsestraat 12", "3000 Leuven"],
    domicile: "Naamsestraat 12, 3000 Leuven",
    nationalRegister: null,
    birthDate: "1995-04-02",
    birthPlace: "Leuven",
    companyName: null,
    enterpriseNumber: null,
  };
}

function params(over: Partial<KeyReceiptParams> = {}): KeyReceiptParams {
  return {
    region: "flanders",
    language: "nl",
    landlord: landlord(),
    tenants: [tenant(0, "Jonas", "De Smet"), tenant(1, "Lotte", "Claes")],
    premisesAddressLines: ["Naamsestraat 12 bus 3", "3000 Leuven"],
    direction: "in",
    handoverDate: "2026-11-18",
    keys: [
      { description: "Voordeur", count: 2 },
      { description: "Garagepoort, afstandsbediening", count: 1 },
      { description: "Brievenbus", count: 2 },
    ],
    meters: [],
    lockChange: "none",
    documentDate: "2026-11-18",
    ...over,
  };
}

/** The document, or a failed assertion naming the refusal. */
function built(over: Partial<KeyReceiptParams> = {}): LetterDocument {
  const result = buildKeyReceipt(params(over));
  if (!result.ok) {
    throw new Error(`expected a document, got ${result.code}: ${result.missing.join(", ")}`);
  }
  return result.document;
}

function blockText(block: LetterBlock): string[] {
  switch (block.kind) {
    case "paragraph":
      return [block.text];
    case "heading":
      return [block.text];
    case "article":
      return [block.number, block.title, ...block.paragraphs];
    case "table":
      return [...block.columns.map((column) => column.header), ...block.rows.flat()];
    case "amounts":
      return block.rows.flatMap((row) => [row.label, row.value]);
    case "signature":
      return [block.closing, block.name];
    case "signatureFields":
      return [
        block.intro ?? "",
        ...block.signers.flatMap((signer) => [signer.roleLabel, signer.name]),
      ];
  }
}

/** Every string the document carries, one per line. */
function documentText(document: LetterDocument): string {
  const parts = [
    document.title,
    document.subject,
    ...document.senderLines,
    ...document.addresseeLines,
    document.placeAndDate,
    ...document.blocks.flatMap(blockText),
  ];
  return parts.filter((part) => part !== "").join("\n");
}

function tables(document: LetterDocument): Array<Extract<LetterBlock, { kind: "table" }>> {
  return document.blocks.filter(
    (block): block is Extract<LetterBlock, { kind: "table" }> => block.kind === "table",
  );
}

function signatureBlock(
  document: LetterDocument,
): Extract<LetterBlock, { kind: "signatureFields" }> {
  const block = document.blocks.find(
    (b): b is Extract<LetterBlock, { kind: "signatureFields" }> =>
      b.kind === "signatureFields",
  );
  if (!block) throw new Error("the receipt has no signatureFields block");
  return block;
}

/** The word for a key in each language, so the title can be checked. */
const KEY_WORD: Record<LetterLanguage, string> = {
  nl: "sleutel",
  fr: "cl\u00e9",
  de: "schl\u00fcssel",
  en: "key",
};

describe("buildKeyReceipt", () => {
  it("builds a receipt in every language and both directions with the parties, the premises, the date, a key table and the signature fields", () => {
    for (const language of LANGUAGES) {
      for (const direction of ["in", "out"] as const) {
        const document = built({ language, direction });
        const text = documentText(document);

        expect(document.language, `${language} language`).toBe(language);
        expect(document.layout, `${language} layout`).toBe("contract");
        expect(
          document.title.toLowerCase(),
          `${language} ${direction} title should name a key receipt`,
        ).toContain(KEY_WORD[language]);

        expect(text, `${language} ${direction} landlord`).toContain("Anne Peeters");
        expect(text, `${language} ${direction} first tenant`).toContain("Jonas De Smet");
        expect(text, `${language} ${direction} second tenant`).toContain("Lotte Claes");
        expect(text, `${language} ${direction} premises`).toContain("Naamsestraat 12 bus 3");
        expect(text, `${language} ${direction} premises postal code`).toContain("3000 Leuven");
        expect(text, `${language} ${direction} handover date`).toContain(
          formatLongDate("2026-11-18", language),
        );

        const keyTables = tables(document);
        expect(keyTables.length, `${language} ${direction} should have one table`).toBe(1);
        expect(keyTables[0].rows).toEqual([
          ["Voordeur", "2"],
          ["Garagepoort, afstandsbediening", "1"],
          ["Brievenbus", "2"],
        ]);

        const signers = signatureBlock(document).signers;
        expect(signers.map((s) => s.signerKey)).toEqual([
          "tenant-0",
          "tenant-1",
          "landlord",
        ]);
        expect(signers.map((s) => s.name)).toEqual([
          "Jonas De Smet",
          "Lotte Claes",
          "Anne Peeters",
        ]);
      }
    }
  });

  it("says the landlord handed the keys over for in and the tenant returned them for out, in different words in every language", () => {
    const inTexts = new Set<string>();
    for (const language of LANGUAGES) {
      const handedOver = documentText(built({ language, direction: "in" }));
      const returned = documentText(built({ language, direction: "out" }));
      expect(handedOver, `${language} in and out should differ`).not.toBe(returned);

      const inSentence = built({ language, direction: "in" })
        .blocks.flatMap(blockText)
        .find((line) => line.includes(formatLongDate("2026-11-18", language)));
      const outSentence = built({ language, direction: "out" })
        .blocks.flatMap(blockText)
        .find((line) => line.includes(formatLongDate("2026-11-18", language)));
      expect(inSentence, `${language} should state the handover`).toBeTruthy();
      expect(outSentence, `${language} should state the return`).toBeTruthy();
      expect(inSentence).not.toBe(outSentence);
      inTexts.add(inSentence as string);
    }
    expect(inTexts.size, "the handover sentence is translated in all four languages").toBe(4);
  });

  it("states the sum of the key counts as a number beside the table", () => {
    for (const language of LANGUAGES) {
      const document = built({ language });
      const index = document.blocks.findIndex((block) => block.kind === "table");
      const after = document.blocks.slice(index + 1).flatMap(blockText);
      const totalLine = after.find((line) => line.includes("5"));
      expect(totalLine, `${language} should state the total of 5 keys after the table`).toBeTruthy();
      expect(totalLine, `${language} should not spell the number out`).not.toMatch(
        /five|vijf|cinq|f\u00fcnf/i,
      );
    }
  });

  it("adds a meter table only when meters are given, and no empty meter heading otherwise", () => {
    for (const language of LANGUAGES) {
      const without = built({ language });
      expect(tables(without).length, `${language} without meters`).toBe(1);

      const withMeters = built({
        language,
        meters: [
          { name: "Elektriciteit dag", index: "41281" },
          { name: "Water", index: "907" },
        ],
      });
      const meterTables = tables(withMeters);
      expect(meterTables.length, `${language} with meters`).toBe(2);
      expect(meterTables[1].rows).toEqual([
        ["Elektriciteit dag", "41281"],
        ["Water", "907"],
      ]);

      const headings = without.blocks.filter((block) => block.kind === "heading").length;
      const headingsWith = withMeters.blocks.filter((block) => block.kind === "heading").length;
      expect(headingsWith, `${language} the meter heading only exists with meters`).toBe(
        headings + 1,
      );
    }
  });

  it("states each lock change option in its own explicit sentence", () => {
    for (const language of LANGUAGES) {
      const sentences = (["none", "landlord", "tenant"] as const).map((lockChange) => {
        const lines = built({ language, lockChange }).blocks.flatMap(blockText);
        const other = built({ language, lockChange: lockChange === "none" ? "landlord" : "none" })
          .blocks.flatMap(blockText);
        const only = lines.filter((line) => !other.includes(line));
        expect(only.length, `${language} ${lockChange} should add exactly one sentence`).toBe(1);
        return only[0];
      });
      expect(new Set(sentences).size, `${language} the three lock sentences differ`).toBe(3);
    }
  });

  it("prints the catalogue inventory note verbatim for the language", () => {
    for (const language of LANGUAGES) {
      const note = catalogueNote(language);
      const lines = built({ language }).blocks.flatMap(blockText);
      expect(lines, `${language} should carry signing.send.inventoryNote verbatim`).toContain(
        note,
      );
    }
  });

  it("claims nowhere to be an inventory: the regional terms appear only in the disclaiming sentence", () => {
    for (const language of LANGUAGES) {
      const note = catalogueNote(language);
      const lines = built({
        language,
        region: "brussels",
        meters: [{ name: "Water", index: "907" }],
      })
        .blocks.flatMap(blockText)
        .filter((line) => line !== note);
      for (const line of lines) {
        for (const term of INVENTORY_TERMS) {
          expect(
            line.toLowerCase().includes(term.toLowerCase()),
            `${language} says "${term}" outside the disclaiming sentence: ${line}`,
          ).toBe(false);
        }
      }
    }
  });

  it("refuses empty keys, a count below one and a missing handover date", () => {
    const empty = buildKeyReceipt(params({ keys: [] }));
    expect(empty.ok).toBe(false);
    if (empty.ok) throw new Error("unreachable");
    expect(empty.code).toBe("MISSING_PARTICULARS");
    expect(empty.missing).toContain("keys");

    const zero = buildKeyReceipt(params({ keys: [{ description: "Voordeur", count: 0 }] }));
    expect(zero.ok).toBe(false);
    if (zero.ok) throw new Error("unreachable");
    expect(zero.missing).toContain("keys");

    const fractional = buildKeyReceipt(
      params({ keys: [{ description: "Voordeur", count: 1.5 }] }),
    );
    expect(fractional.ok).toBe(false);

    const noDate = buildKeyReceipt(params({ handoverDate: "" }));
    expect(noDate.ok).toBe(false);
    if (noDate.ok) throw new Error("unreachable");
    expect(noDate.missing).toContain("handoverDate");

    const both = buildKeyReceipt(params({ keys: [], handoverDate: "not a date" }));
    expect(both.ok).toBe(false);
    if (both.ok) throw new Error("unreachable");
    expect(both.missing.sort()).toEqual(["handoverDate", "keys"]);
  });

  it("carries the Brussels exit timing sentence in Brussels and in no other region", () => {
    for (const language of LANGUAGES) {
      const byRegion = new Map<LeaseRegion, string[]>();
      for (const region of REGIONS) {
        byRegion.set(region, built({ language, region, direction: "out" }).blocks.flatMap(blockText));
      }
      const brussels = byRegion.get("brussels") as string[];
      const flanders = byRegion.get("flanders") as string[];
      const wallonia = byRegion.get("wallonia") as string[];

      const extra = brussels.filter((line) => !flanders.includes(line));
      expect(extra.length, `${language} Brussels should add exactly one sentence`).toBe(1);
      expect(wallonia, `${language} Wallonia should not carry it`).not.toContain(extra[0]);
      expect(flanders.length, `${language} Flanders and Wallonia should match`).toBe(
        wallonia.length,
      );
    }
  });

  it("uses no dash characters, claims no signature level Holosign does not produce, and is deterministic", () => {
    for (const language of LANGUAGES) {
      for (const region of REGIONS) {
        for (const direction of ["in", "out"] as const) {
          const over: Partial<KeyReceiptParams> = {
            language,
            region,
            direction,
            meters: [{ name: "Elektriciteit", index: "41281" }],
            lockChange: "landlord",
          };
          const text = documentText(built(over));
          expect(DASHES.test(text), `${language} ${region} ${direction} contains a dash`).toBe(
            false,
          );
          expect(
            BANNED_WORDING.test(text),
            `${language} ${region} ${direction} claims the wrong signature level`,
          ).toBe(false);
          expect(buildKeyReceipt(params(over))).toEqual(buildKeyReceipt(params(over)));
        }
      }
    }
  });

  it("caps landlord free text at the lengths the route enforces", () => {
    const document = built({
      keys: [{ description: "A".repeat(300), count: 1 }],
      meters: [{ name: "B".repeat(300), index: "C".repeat(200) }],
    });
    const [keyTable, meterTable] = tables(document);
    expect(keyTable.rows[0][0].length).toBe(120);
    expect(meterTable.rows[0][0].length).toBe(120);
    expect(meterTable.rows[0][1].length).toBe(60);
  });
});
