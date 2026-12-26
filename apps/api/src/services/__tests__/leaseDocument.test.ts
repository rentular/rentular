/**
 * assembleGeneratedDocument: parameters in, bytes plus the fields of that same
 * render out, or a named refusal.
 *
 * Every builder and the renderer are the real ones here. They are wrapped in
 * delegating partial mocks, the pattern `formalNotice.test.ts:51-53` uses, so
 * the test can count the calls and capture exactly what the renderer returned
 * without stubbing out a single line of the real behaviour. That is what makes
 * "the anchors are the very elements that render pass produced" an assertion
 * about identity rather than about shape.
 *
 * No database and no provider is mocked, because the unit touches neither.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type { SignatureAnchor } from "../../lib/pdfLetter";
import { holosignFieldsFrom } from "../../lib/holosignAnchors";
import { CLAUSE_IDS, type ClauseId } from "../leaseClauses";
import type {
  KeyReceiptParams,
  LeaseDocumentParams,
  LeaseParty,
  LeaseType,
} from "../leaseDocumentTypes";
import { completeParams, landlordParty, tenantParty } from "./fixtures/residentialLease";

type Render = { bytes: Buffer; anchors: SignatureAnchor[]; pageCount: number };

const renderCalls: unknown[][] = [];
let lastRender: Render | null = null;
let renderOverride: ((real: Render) => Render) | null = null;

vi.mock("../../lib/pdfLetter", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, any>;
  return {
    ...actual,
    renderSignableLetterPdf: async (...args: unknown[]) => {
      renderCalls.push(args);
      const real = (await actual.renderSignableLetterPdf(...args)) as Render;
      lastRender = real;
      return renderOverride ? renderOverride(real) : real;
    },
  };
});

const residentialSpy = vi.fn();
vi.mock("../leaseText", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, any>;
  return {
    ...actual,
    buildResidentialLease: (...args: unknown[]) => {
      residentialSpy(...args);
      return actual.buildResidentialLease(...args);
    },
  };
});

const studentSpy = vi.fn();
vi.mock("../studentLeaseText", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, any>;
  return {
    ...actual,
    buildStudentLease: (...args: unknown[]) => {
      studentSpy(...args);
      return actual.buildStudentLease(...args);
    },
  };
});

const commercialSpy = vi.fn();
vi.mock("../commercialLeaseText", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, any>;
  return {
    ...actual,
    buildCommercialLease: (...args: unknown[]) => {
      commercialSpy(...args);
      return actual.buildCommercialLease(...args);
    },
  };
});

const keyReceiptSpy = vi.fn();
vi.mock("../keyReceiptText", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, any>;
  return {
    ...actual,
    buildKeyReceipt: (...args: unknown[]) => {
      keyReceiptSpy(...args);
      return actual.buildKeyReceipt(...args);
    },
  };
});

const { assembleGeneratedDocument } = await import("../leaseDocument");

const PROPERTY_LABEL = "Hoogstraat 12, 3000 Leuven";

function agreement(params: LeaseDocumentParams, propertyLabel = PROPERTY_LABEL) {
  return assembleGeneratedDocument({ kind: "agreement", params, propertyLabel });
}

function keyReceiptParams(over: Partial<KeyReceiptParams> = {}): KeyReceiptParams {
  const landlord: LeaseParty = landlordParty();
  const tenant: LeaseParty = tenantParty(0);
  return {
    region: "flanders",
    language: "nl",
    landlord,
    tenants: [tenant],
    premisesAddressLines: ["Hoogstraat 12", "3000 Leuven"],
    direction: "in",
    handoverDate: "2027-01-01",
    keys: [{ description: "voordeursleutel", count: 2 }],
    meters: [{ name: "elektriciteit", index: "12345" }],
    lockChange: "none",
    documentDate: "2026-12-01",
    ...over,
  };
}

beforeEach(() => {
  renderCalls.length = 0;
  lastRender = null;
  renderOverride = null;
  residentialSpy.mockClear();
  studentSpy.mockClear();
  commercialSpy.mockClear();
  keyReceiptSpy.mockClear();
});

describe("assembleGeneratedDocument: which builder writes the document", () => {
  const residentialTypes: LeaseType[] = [
    "residential_short",
    "residential_long",
    "residential_lifetime",
  ];

  for (const leaseType of residentialTypes) {
    it(`sends a ${leaseType} lease to buildResidentialLease`, async () => {
      await agreement(completeParams("flanders", { leaseType }));
      expect(residentialSpy).toHaveBeenCalledTimes(1);
      expect(studentSpy).not.toHaveBeenCalled();
      expect(commercialSpy).not.toHaveBeenCalled();
      expect(keyReceiptSpy).not.toHaveBeenCalled();
    });
  }

  it("sends a student lease to buildStudentLease", async () => {
    await agreement(completeParams("flanders", { leaseType: "student" }));
    expect(studentSpy).toHaveBeenCalledTimes(1);
    expect(residentialSpy).not.toHaveBeenCalled();
    expect(commercialSpy).not.toHaveBeenCalled();
  });

  it("sends a commercial lease to buildCommercialLease", async () => {
    await agreement(completeParams("flanders", { leaseType: "commercial" }));
    expect(commercialSpy).toHaveBeenCalledTimes(1);
    expect(residentialSpy).not.toHaveBeenCalled();
    expect(studentSpy).not.toHaveBeenCalled();
  });

  it("sends a key receipt to buildKeyReceipt", async () => {
    await assembleGeneratedDocument({
      kind: "key_receipt",
      params: keyReceiptParams(),
      propertyLabel: PROPERTY_LABEL,
    });
    expect(keyReceiptSpy).toHaveBeenCalledTimes(1);
    expect(residentialSpy).not.toHaveBeenCalled();
  });
});

describe("assembleGeneratedDocument: a builder refusal comes back unchanged", () => {
  it("returns MISSING_PARTICULARS with the keys and renders nothing", async () => {
    const result = await agreement(
      completeParams("flanders", { premises: { description: null } }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a refusal");
    expect(result.code).toBe("MISSING_PARTICULARS");
    expect(result.missing).toContain("premises.description");
    expect(renderCalls).toHaveLength(0);
  });

  it("returns DEPOSIT_OVER_CAP with the cap and renders nothing", async () => {
    const result = await agreement(
      completeParams("flanders", { money: { deposit: 99_000 } }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a refusal");
    expect(result.code).toBe("DEPOSIT_OVER_CAP");
    expect(result.capMonths).toBeGreaterThan(0);
    expect(renderCalls).toHaveLength(0);
  });

  it("returns CLAUSE_VOID with the refused ids and renders nothing", async () => {
    const result = await agreement(
      completeParams("flanders", {
        selectedClauseIds: ["landlord_year_one_exit"] as ClauseId[],
      }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a refusal");
    expect(result.code).toBe("CLAUSE_VOID");
    expect(result.clauseIds).toEqual(["landlord_year_one_exit"]);
    expect(renderCalls).toHaveLength(0);
  });

  it("returns a key receipt refusal unchanged and renders nothing", async () => {
    const result = await assembleGeneratedDocument({
      kind: "key_receipt",
      params: keyReceiptParams({ keys: [] }),
      propertyLabel: PROPERTY_LABEL,
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a refusal");
    expect(result.code).toBe("MISSING_PARTICULARS");
    expect(result.missing).toContain("keys");
    expect(renderCalls).toHaveLength(0);
  });
});

describe("assembleGeneratedDocument: one render, and the fields of that render", () => {
  it("renders exactly once", async () => {
    const result = await agreement(completeParams("flanders"));
    expect(result.ok).toBe(true);
    expect(renderCalls).toHaveLength(1);
  });

  it("returns the very anchor elements that render pass produced, in order", async () => {
    const result = await agreement(completeParams("flanders"));
    if (!result.ok) throw new Error(`expected a document, got ${result.code}`);
    const real = lastRender;
    if (!real) throw new Error("the renderer was never called");
    expect(result.anchors).toHaveLength(real.anchors.length);
    result.anchors.forEach((anchor, i) => {
      expect(anchor).toBe(real.anchors[i]);
    });
    expect(result.pdf).toBe(real.bytes);
    expect(result.pageCount).toBe(real.pageCount);
  });

  it("derives the fields from those anchors with holosignFieldsFrom", async () => {
    const result = await agreement(completeParams("flanders"));
    if (!result.ok) throw new Error(`expected a document, got ${result.code}`);
    expect(result.fields).toEqual(holosignFieldsFrom(result.anchors));
  });

  it("gives one field to every signer and no key the parties do not carry", async () => {
    const params = completeParams("flanders", {
      tenants: [tenantParty(0), tenantParty(1, { firstName: "Lotte", lastName: "Claes" })],
    });
    const result = await agreement(params);
    if (!result.ok) throw new Error(`expected a document, got ${result.code}`);
    const partyKeys = [...params.tenants.map((t) => t.signerKey), params.landlord.signerKey];
    expect(result.fields).toHaveLength(partyKeys.length);
    expect(result.fields.map((f) => f.signer_key).sort()).toEqual([...partyKeys].sort());
    for (const field of result.fields) {
      expect(partyKeys).toContain(field.signer_key);
      expect(field.page).toBeGreaterThanOrEqual(1);
    }
  });

  it("prints the selected clauses in catalogue order", async () => {
    const selected: ClauseId[] = ["subletting_banned", "pets_conditional"];
    const result = await agreement(completeParams("flanders", { selectedClauseIds: selected }));
    if (!result.ok) throw new Error(`expected a document, got ${result.code}`);
    const catalogueOrder = CLAUSE_IDS.filter((id) => selected.includes(id));
    expect(result.printedClauseIds).toEqual(catalogueOrder);
  });

  it("gives a key receipt no printed clauses", async () => {
    const result = await assembleGeneratedDocument({
      kind: "key_receipt",
      params: keyReceiptParams(),
      propertyLabel: PROPERTY_LABEL,
    });
    if (!result.ok) throw new Error(`expected a document, got ${result.code}`);
    expect(result.printedClauseIds).toEqual([]);
    expect(result.pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  });
});

describe("assembleGeneratedDocument: the checks after the render", () => {
  it("refuses with VALIDATION_ERROR when a field falls outside the rendered pages", async () => {
    // The page count of the render is forced below the page the boxes were
    // drawn on, which is exactly what assertFieldsWithinPage exists to catch.
    renderOverride = (real) => ({ ...real, pageCount: 0 });
    const result = await agreement(completeParams("flanders"));
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a refusal");
    expect(result.code).toBe("VALIDATION_ERROR");
  });

  it("checks the fields against the page count of the same render", async () => {
    renderOverride = (real) => ({
      ...real,
      anchors: real.anchors.map((a) => ({ ...a, page: real.pageCount + 1 })),
    });
    const result = await agreement(completeParams("flanders"));
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a refusal");
    expect(result.code).toBe("VALIDATION_ERROR");
  });

  it("refuses a render over four million bytes with FILE_TOO_LARGE", async () => {
    renderOverride = (real) => ({
      ...real,
      bytes: Buffer.concat([real.bytes, Buffer.alloc(4_000_001)]),
    });
    const result = await agreement(completeParams("flanders"));
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a refusal");
    expect(result.code).toBe("FILE_TOO_LARGE");
  });
});

describe("assembleGeneratedDocument: the name the provider stores", () => {
  it("names an agreement in the document language", async () => {
    const nl = await agreement(completeParams("flanders", { language: "nl" }));
    if (!nl.ok) throw new Error(`expected a document, got ${nl.code}`);
    expect(nl.name).toBe(`Huurovereenkomst ${PROPERTY_LABEL}`);

    const fr = await agreement(completeParams("flanders", { language: "fr" }));
    if (!fr.ok) throw new Error(`expected a document, got ${fr.code}`);
    expect(fr.name.startsWith("Contrat de bail ")).toBe(true);

    const en = await agreement(completeParams("flanders", { language: "en" }));
    if (!en.ok) throw new Error(`expected a document, got ${en.code}`);
    expect(en.name).toBe(`Rental agreement ${PROPERTY_LABEL}`);
  });

  it("names a key receipt in the document language", async () => {
    const result = await assembleGeneratedDocument({
      kind: "key_receipt",
      params: keyReceiptParams({ language: "en" }),
      propertyLabel: PROPERTY_LABEL,
    });
    if (!result.ok) throw new Error(`expected a document, got ${result.code}`);
    expect(result.name).toBe(`Key receipt ${PROPERTY_LABEL}`);
  });

  it("caps the name at 120 characters and carries no line break", async () => {
    const result = await agreement(
      completeParams("flanders"),
      `Lange Straat met een heel\r\nlange naam ${"x".repeat(200)}`,
    );
    if (!result.ok) throw new Error(`expected a document, got ${result.code}`);
    expect(result.name.length).toBeLessThanOrEqual(120);
    expect(result.name).not.toMatch(/[\r\n]/);
  });
});
