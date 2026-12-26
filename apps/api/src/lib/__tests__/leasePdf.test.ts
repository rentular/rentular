/**
 * A generated lease, rendered.
 *
 * The text modules are tested on their blocks; this file is about what
 * survives the draw pass into the bytes a tenant signs: the long date in the
 * reader's own language, the Belgian decimal comma, and a tenant name whose
 * letters are outside Latin-1. The signature boxes are counted on the anchors
 * the same pass returned, not on a recomputation.
 *
 * `pdftotext` is not installed everywhere, so the extraction assertions are
 * guarded the way `pdfLetter.test.ts` guards its own.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  formatEur,
  formatLongDate,
  type LetterLanguage,
} from "../belgianFormat";
import { renderSignableLetterPdf } from "../pdfLetter";
import { buildResidentialLease } from "../../services/leaseText";
import { LEASE_REGIONS } from "../../services/leaseDocumentTypes";
import {
  completeParams,
  tenantParty,
} from "../../services/__tests__/fixtures/residentialLease";

/** Letters outside Latin-1 that Liberation Sans does carry. */
const NON_LATIN1_NAME = "Đorđević";

function hasPdftotext(): boolean {
  try {
    execFileSync("pdftotext", ["-v"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function extractText(bytes: Buffer): string {
  const dir = mkdtempSync(join(tmpdir(), "leasepdf-"));
  const file = join(dir, "lease.pdf");
  writeFileSync(file, bytes);
  return execFileSync("pdftotext", ["-layout", "-enc", "UTF-8", file, "-"], {
    encoding: "utf8",
  });
}

/** Line breaks are a layout decision, so they are not part of the assertion. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ");
}

const LANGUAGES: LetterLanguage[] = ["nl", "fr"];

describe("a rendered residential lease", () => {
  for (const region of LEASE_REGIONS) {
    for (const language of LANGUAGES) {
      it(`renders a ${region} lease in ${language}`, async () => {
        const params = completeParams(region, {
          language,
          tenants: [tenantParty(0, { lastName: NON_LATIN1_NAME })],
        });
        const result = buildResidentialLease(params);
        if (!result.ok) throw new Error(JSON.stringify(result));

        const { bytes, anchors, pageCount } = await renderSignableLetterPdf(
          result.document,
          { compress: false },
        );

        expect(bytes.subarray(0, 4).toString("latin1")).toBe("%PDF");
        expect(pageCount).toBeGreaterThan(0);
        expect(anchors).toHaveLength(params.tenants.length + 1);
        expect(anchors.map((a) => a.signerKey)).toEqual([
          "tenant-0",
          "landlord",
        ]);

        if (!hasPdftotext()) return;
        const text = oneLine(extractText(bytes));
        expect(text).toContain(formatLongDate(params.startDate, language));
        expect(text).toContain("1.150,00");
        expect(text).toContain(NON_LATIN1_NAME);
      });
    }
  }

  it("carries the deposit amount with a Belgian decimal comma", async () => {
    const result = buildResidentialLease(completeParams("flanders"));
    if (!result.ok) throw new Error(JSON.stringify(result));
    const { bytes } = await renderSignableLetterPdf(result.document, {
      compress: false,
    });
    if (!hasPdftotext()) return;
    const text = oneLine(extractText(bytes));
    expect(text).toContain(formatEur(2300).replace("€ ", ""));
  });
});
