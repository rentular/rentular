import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { formatLongDate, type LetterLanguage } from "../../lib/belgianFormat";
import { renderSignaturePagePdf } from "../../lib/pdfLetter";
import {
  SIGNATURE_PAGE_COPY,
  buildSignaturePageContent,
  type SignaturePageSigner,
} from "../signaturePageText";
import { COMPLETED_EMAIL_COPY, buildCompletedEmail } from "../signingEmailText";

const LANGUAGES: LetterLanguage[] = ["nl", "fr", "de", "en"];
const KINDS = ["agreement", "key_receipt"] as const;

/** U+2014 and U+2013, written as escapes so this file carries neither. */
const DASHES = /[\u2014\u2013]/;

/** The signature level Holosign does not produce, in all four languages. */
const BANNED_WORDING =
  /qualified|gekwalificeerd|qualifi[\u00e9e]e?|qualifizierte[sr]?|qualifiziert|\bQES\b/i;

/** The signature level Holosign does not reach, in all four languages. */
const ADVANCED_WORDING = /geavanceerd|avanc[\u00e9e]e|fortgeschritten|\badvanced\b/i;

function catalogueSignatureType(locale: string): string {
  const raw = readFileSync(
    join(process.cwd(), "../web/messages", locale, "common.json"),
    "utf-8",
  );
  const parsed = JSON.parse(raw) as { signing: { signatureType: string } };
  return parsed.signing.signatureType;
}

const SIGNERS: SignaturePageSigner[] = [
  { signerKey: "tenant-0", role: "tenant", name: "Jonas De Smet" },
  { signerKey: "tenant-1", role: "tenant", name: "Lotte Claes" },
  { signerKey: "landlord", role: "landlord", name: "Anne Peeters" },
];

function pageContent(language: LetterLanguage, uploadedPageCount = 7) {
  return buildSignaturePageContent({
    language,
    documentName: "Huurovereenkomst Naamsestraat 12.pdf",
    signers: SIGNERS,
    uploadedPageCount,
  });
}

function countPages(raw: string): number {
  return (raw.match(/\/Type\s*\/Page(?![s])/g) ?? []).length;
}

function email(
  language: LetterLanguage,
  kind: (typeof KINDS)[number],
  over: { recipientName?: string; propertyLabel?: string } = {},
) {
  return buildCompletedEmail({
    language,
    kind,
    recipientName: over.recipientName ?? "Jonas De Smet",
    propertyLabel: over.propertyLabel ?? "Naamsestraat 12 bus 3, 3000 Leuven",
    completedDate: "2026-11-18",
  });
}

describe("buildSignaturePageContent", () => {
  it("names the document and the preceding pages, keeps the signers in order and carries the catalogue footer", () => {
    for (const language of LANGUAGES) {
      const content = pageContent(language);

      expect(content.language, `${language} language`).toBe(language);
      expect(content.title.trim(), `${language} title`).not.toBe("");
      expect(content.intro, `${language} intro should name the document`).toContain(
        "Huurovereenkomst Naamsestraat 12.pdf",
      );
      expect(content.intro, `${language} intro should interpolate the page count`).toContain(
        "7",
      );
      expect(content.intro, `${language} intro should name Rentular`).toContain("Rentular");

      expect(content.signers.map((signer) => signer.signerKey)).toEqual([
        "tenant-0",
        "tenant-1",
        "landlord",
      ]);
      expect(content.signers.map((signer) => signer.name)).toEqual([
        "Jonas De Smet",
        "Lotte Claes",
        "Anne Peeters",
      ]);
      const labels = content.signers.map((signer) => signer.roleLabel);
      expect(labels[0], `${language} tenant label`).toBe(labels[1]);
      expect(labels[2], `${language} landlord label differs from the tenant one`).not.toBe(
        labels[0],
      );

      expect(content.footer, `${language} footer is the catalogue sentence`).toBe(
        catalogueSignatureType(language),
      );
    }

    // The singular case reads as a sentence rather than "the 1 pages".
    const single = pageContent("en", 1);
    expect(single.intro).toContain("1");
    expect(single.intro).not.toContain("1 pages");
  });

  it("renders as one page with one anchor per signer", async () => {
    for (const language of LANGUAGES) {
      const { bytes, anchors } = await renderSignaturePagePdf(pageContent(language), {
        size: [612, 792],
        compress: false,
      });
      expect(bytes.subarray(0, 5).toString("latin1"), `${language} is a PDF`).toBe("%PDF-");
      expect(countPages(bytes.toString("latin1")), `${language} page count`).toBe(1);
      expect(anchors.map((anchor) => anchor.signerKey)).toEqual([
        "tenant-0",
        "tenant-1",
        "landlord",
      ]);
      for (const anchor of anchors) {
        expect(anchor.page).toBe(1);
        expect(anchor.yPt + anchor.heightPt).toBeLessThanOrEqual(792);
      }
    }
  });
});

describe("buildCompletedEmail", () => {
  it("names the document and the property in the subject and tells the recipient what is attached", () => {
    for (const language of LANGUAGES) {
      for (const kind of KINDS) {
        const message = email(language, kind);
        const where = `${language} ${kind}`;

        expect(message.subject, `${where} subject names the property`).toContain(
          "Naamsestraat 12 bus 3, 3000 Leuven",
        );
        expect(message.subject.split("\n").length, `${where} subject is one line`).toBe(1);

        expect(message.body, `${where} body greets the recipient`).toContain("Jonas De Smet");
        expect(message.body, `${where} body names the property`).toContain(
          "Naamsestraat 12 bus 3, 3000 Leuven",
        );
        expect(message.body, `${where} body states the completion date`).toContain(
          formatLongDate("2026-11-18", language),
        );
        expect(message.body, `${where} body mentions the attachment`).toMatch(/pdf/i);
        expect(message.body.includes("<"), `${where} body is plain text`).toBe(false);

        expect(message.attachmentFileName, `${where} file name ends in .pdf`).toMatch(
          /\.pdf$/,
        );
        expect(
          /^[\x20-\x7E]+$/.test(message.attachmentFileName),
          `${where} file name is ASCII`,
        ).toBe(true);
      }

      const agreement = email(language, "agreement");
      const receipt = email(language, "key_receipt");
      expect(
        agreement.attachmentFileName,
        `${language} the two kinds differ by file name`,
      ).not.toBe(receipt.attachmentFileName);
      expect(agreement.subject, `${language} the two kinds differ by subject`).not.toBe(
        receipt.subject,
      );
    }
  });

  it("adds the registration sentence for an agreement and not for a key receipt", () => {
    const sentences = new Set<string>();
    for (const language of LANGUAGES) {
      const registration = COMPLETED_EMAIL_COPY[language].registration;
      const agreement = email(language, "agreement").body;
      const receipt = email(language, "key_receipt").body;

      expect(agreement, `${language} the agreement names the registration duty`).toContain(
        registration,
      );
      expect(receipt, `${language} the key receipt does not`).not.toContain(registration);

      const lines = (body: string) =>
        body.split("\n").filter((line) => line.trim() !== "");
      const strippedCount = lines(agreement).filter(
        (line) => line !== registration,
      ).length;
      expect(
        strippedCount,
        `${language} the agreement adds exactly that one sentence`,
      ).toBe(lines(receipt).length);
      sentences.add(registration);
    }
    expect(sentences.size, "the registration sentence is translated").toBe(4);
  });

  it("strips CR and LF from the recipient name and the property label", () => {
    for (const language of LANGUAGES) {
      const message = email(language, "agreement", {
        recipientName: "Jonas\r\nBcc: attacker@example.com",
        propertyLabel: "Naamsestraat 12\nSubject: injected",
      });
      expect(message.subject.split("\n").length, `${language} subject is one line`).toBe(1);
      expect(message.subject.includes("\r"), `${language} subject has no CR`).toBe(false);
      expect(message.subject, `${language} the label text survives`).toContain(
        "Naamsestraat 12",
      );
      expect(message.subject, `${language} the injected header is on the same line`).toContain(
        "Subject: injected",
      );
      expect(
        message.body.split("\n").some((line) => line.includes("Bcc: attacker@example.com")),
        `${language} the name is interpolated on one line`,
      ).toBe(true);
    }
  });
});

describe("the signing dictionaries", () => {
  it("has all four languages for both functions", () => {
    expect(Object.keys(SIGNATURE_PAGE_COPY).sort()).toEqual(["de", "en", "fr", "nl"]);
    expect(Object.keys(COMPLETED_EMAIL_COPY).sort()).toEqual(["de", "en", "fr", "nl"]);

    const intros = new Set(LANGUAGES.map((language) => pageContent(language).intro));
    expect(intros.size, "the intro is translated in every language").toBe(4);
    const subjects = new Set(LANGUAGES.map((language) => email(language, "agreement").subject));
    expect(subjects.size, "the subject is translated in every language").toBe(4);
  });

  it("uses no dash characters, claims no signature level Holosign does not produce, and keeps the SHA-256 descriptor in the footer", () => {
    for (const language of LANGUAGES) {
      const content = pageContent(language);
      const strings = [
        content.title,
        content.intro,
        content.footer ?? "",
        ...content.signers.map((signer) => signer.roleLabel),
        ...KINDS.flatMap((kind) => {
          const message = email(language, kind);
          return [message.subject, message.body, message.attachmentFileName];
        }),
      ];
      for (const value of strings) {
        expect(DASHES.test(value), `${language} contains a dash: ${value}`).toBe(false);
        expect(
          BANNED_WORDING.test(value),
          `${language} claims the wrong signature level: ${value}`,
        ).toBe(false);
        expect(
          ADVANCED_WORDING.test(value),
          `${language} claims a signature level Holosign does not reach: ${value}`,
        ).toBe(false);
      }
      expect(content.footer, `${language} footer keeps the SHA-256 descriptor`).toContain(
        "SHA-256",
      );
    }
  });
});
