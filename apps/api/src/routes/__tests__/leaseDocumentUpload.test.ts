/**
 * `POST /:id/signing/agreement/upload`: the one route that accepts a file from
 * a browser.
 *
 * What this file is really testing is the order of events, not the status
 * codes. A landlord's own PDF is the first user-supplied file this API parses,
 * so the sequence has to be: the caller's role, then the envelope size, then
 * the magic bytes, then the parser, and only then anything that costs a
 * provider call. Several tests therefore assert a **zero call count** rather
 * than a response body: a refusal that returns the right code after reading
 * and parsing the file would pass a status assertion and still be the bug.
 *
 * `formData()` is counted by patching `Request.prototype`, because
 * `bodyLimit` swaps `c.req.raw` for a counting stream on a chunked body and a
 * spy on one Request object would miss the replacement.
 *
 * The upload library and the PDF renderer are real: whether a signature page
 * actually lands on page 4 of the merged bytes is the point of the route, and
 * a stubbed merge would make every geometry assertion vacuous. Only the lease
 * look-up, the send and the role are mocked.
 */

import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { Hono } from "hono";
import { readFileSync } from "fs";
import { join } from "path";
import type { Context } from "hono";
import type { PropertyManagerRole } from "@rentular/shared";
import type { LeaseDocumentContext } from "../../services/leaseDocumentData";
import { shouldSkipCsrf } from "../../lib/csrfPolicy";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const getUserPropertyRole =
  vi.fn<(u: string, p: string) => Promise<PropertyManagerRole | null>>();

vi.mock("../../lib/propertyAccess", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, getUserPropertyRole };
});

const selectQueue: unknown[][] = [];

function chain(): unknown {
  const target = function () {};
  return new Proxy(target, {
    get(_t, prop: string) {
      if (prop === "then") {
        const r = Promise.resolve(selectQueue.shift() ?? []);
        return r.then.bind(r);
      }
      return () => chain();
    },
  });
}

vi.mock("@rentular/db", () => ({
  getDb: () => ({ select: () => chain() }),
  leases: { id: "id", ownerId: "ownerId", propertyId: "propertyId" },
  leaseDocuments: {},
  properties: {},
  users: {},
  tenants: {},
  leaseTenants: {},
  propertyManagers: {},
  readLeaseDocumentBytes: vi.fn(),
  writeLeaseDocumentBytes: vi.fn(),
}));

vi.mock("drizzle-orm", () => {
  const f = vi.fn((...a: unknown[]) => ({ a }));
  return {
    eq: f,
    and: f,
    desc: f,
    asc: f,
    lt: f,
    gte: f,
    lte: f,
    inArray: f,
    like: f,
    sql: f,
    isNotNull: f,
    isNull: f,
  };
});

vi.mock("../../lib/leaseDocuments", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    loadDocumentForLease: vi.fn(async () => null),
    listLatestDocuments: vi.fn(async () => ({ agreement: null, keyReceipt: null })),
  };
});

vi.mock("../../lib/holosignConnections", () => ({
  getConnectionStatus: vi.fn(async () => ({ state: "connected" })),
  withLandlordClient: vi.fn(),
}));

const loadLeaseDocumentContext =
  vi.fn<(l: string) => Promise<LeaseDocumentContext | null>>();
vi.mock("../../services/leaseDocumentData", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, loadLeaseDocumentContext };
});

vi.mock("../../services/leaseDocument", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, assembleGeneratedDocument: vi.fn() };
});

const createAndSend = vi.fn();
vi.mock("../../services/holosignSend", () => ({
  createAndSend: (...a: unknown[]) => createAndSend(...(a as [])),
  resendDocument: vi.fn(),
  withdrawDocument: vi.fn(),
}));

/** The real inspector, with a call counter in front of it. */
const inspectUploadedPdf = vi.fn();
vi.mock("../../lib/holosignUpload", async (importOriginal) => {
  const actual = (await importOriginal()) as typeof import("../../lib/holosignUpload");
  inspectUploadedPdf.mockImplementation(actual.inspectUploadedPdf);
  return { ...actual, inspectUploadedPdf: (...a: unknown[]) => inspectUploadedPdf(...(a as [])) };
});

const { leaseSigningRouter } = await import("../leaseSigning");

// ---------------------------------------------------------------------------
// Counting formData() across the Request bodyLimit may have replaced
// ---------------------------------------------------------------------------

const formDataCalls = vi.fn();
const realFormData = Request.prototype.formData;
Request.prototype.formData = function (this: Request) {
  formDataCalls();
  return realFormData.call(this);
};
afterAll(() => {
  Request.prototype.formData = realFormData;
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const FIXTURES_DIR = join(__dirname, "fixtures");
const VALID = readFileSync(join(FIXTURES_DIR, "valid-3-pages.pdf"));
const ENCRYPTED = readFileSync(join(FIXTURES_DIR, "encrypted.pdf"));
const NOT_A_PDF = readFileSync(join(FIXTURES_DIR, "not-a-pdf.pdf"));

/** Holosign's own ceiling; the envelope gets headroom above it. */
const FILE_MAX = 4_000_000;
const MULTIPART_MAX = 4_200_000;

const UPLOAD_PATH = "/leases/lease-1/signing/agreement/upload";

/** Exactly the shape a path traversal and a header split would both want. */
const HOSTILE_FILE_NAME = "../../etc/passwd\r\nX-Injected: yes.pdf";

const EXPECTED_NAME = "Huurovereenkomst Hoogstraat 12, 3000 Leuven";

function party(role: "tenant" | "landlord", index: number, email: string | null) {
  return {
    role,
    signerKey: role === "landlord" ? "landlord" : `tenant-${index}`,
    firstName: role === "landlord" ? "Els" : "Jan",
    lastName: role === "landlord" ? "Janssens" : "Peeters",
    secondGivenName: null,
    email,
    addressLines: ["Hoogstraat 12", "3000 Leuven"],
    domicile: null,
    nationalRegister: null,
    birthDate: null,
    birthPlace: null,
    companyName: null,
    enterpriseNumber: null,
  };
}

function makeCtx(over: Record<string, unknown> = {}): LeaseDocumentContext {
  return {
    leaseId: "lease-1",
    ownerId: "owner-1",
    propertyId: "prop-1",
    region: "flanders",
    leaseType: "residential_long",
    language: "nl",
    landlord: party("landlord", 0, "els@example.com"),
    tenants: [party("tenant", 0, "jan@example.com")],
    tenantIds: { "tenant-0": "tenant-row-1" },
    premises: {
      addressLines: ["Hoogstraat 12", "3000 Leuven"],
      description: null,
      permittedActivity: null,
      epcCertificateDate: null,
      epcIndex: null,
      metersKind: null,
      meters: null,
    },
    money: {
      monthlyRent: 1150,
      monthlyCharges: 100,
      chargesType: null,
      chargesBreakdown: null,
      chargesAllocation: null,
      chargesCommon: null,
      chargesPrivate: null,
      quotities: null,
      deposit: 2300,
      depositAccount: null,
      paymentDay: 5,
      referenceRent: null,
    },
    signingDate: "2026-12-01",
    startDate: "2027-01-01",
    endDate: "2035-12-31",
    ...over,
  } as unknown as LeaseDocumentContext;
}

let userId: string | null = "user-A";

function app() {
  const a = new Hono();
  a.use("*", async (c, next) => {
    c.set("userId", userId);
    await next();
  });
  a.route("/leases", leaseSigningRouter);
  return a;
}

/** The lease row the authorisation chain reads first. */
function leaseExists(propertyId = "prop-1") {
  selectQueue.push([{ id: "lease-1", ownerId: "owner-1", propertyId }]);
}

function noLease() {
  selectQueue.push([]);
}

function pdfFile(
  bytes: Buffer = VALID,
  name = "my-agreement.pdf",
  type = "application/pdf",
): File {
  return new File([new Uint8Array(bytes)], name, { type });
}

function formWith(value: File | string | null, field = "file"): FormData {
  const form = new FormData();
  if (value !== null) form.append(field, value as never);
  return form;
}

function upload(body: BodyInit, headers: Record<string, string> = {}) {
  return app().request(UPLOAD_PATH, { method: "POST", body, headers });
}

beforeEach(() => {
  userId = "user-A";
  selectQueue.length = 0;
  formDataCalls.mockReset();
  inspectUploadedPdf.mockClear();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  getUserPropertyRole.mockReset().mockResolvedValue("manager");
  loadLeaseDocumentContext.mockReset().mockResolvedValue(makeCtx());
  createAndSend.mockReset().mockImplementation(async () => ({
    ok: true,
    document: {
      id: "doc-1",
      leaseId: "lease-1",
      kind: "agreement",
      source: "uploaded",
      status: "sending",
      language: "nl",
      signers: [],
      attempt: 1,
      errorCode: null,
      retryAfterAt: null,
      sentAt: null,
      expiresAt: null,
      completedAt: null,
      completedPdfBytes: null,
      sendRequestedAt: new Date("2026-12-27T10:00:00Z"),
      createdAt: new Date("2026-12-27T10:00:00Z"),
      updatedAt: new Date("2026-12-27T10:00:00Z"),
    },
  }));
});

// ---------------------------------------------------------------------------
// The envelope
// ---------------------------------------------------------------------------

describe("the multipart envelope", () => {
  it("refuses a body over the envelope ceiling with 413 before it is read", async () => {
    leaseExists();

    const res = await upload("x", {
      "content-type": "multipart/form-data; boundary=zzz",
      "content-length": String(MULTIPART_MAX + 1),
    });

    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ code: "FILE_TOO_LARGE" });
    expect(formDataCalls).not.toHaveBeenCalled();
    expect(inspectUploadedPdf).not.toHaveBeenCalled();
    expect(createAndSend).not.toHaveBeenCalled();
  });

  it("refuses a file over the provider's ceiling with 413", async () => {
    leaseExists();
    const tooBig = Buffer.alloc(FILE_MAX + 1);
    tooBig.write("%PDF-", 0, "latin1");

    const res = await upload(formWith(pdfFile(tooBig)));

    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ code: "FILE_TOO_LARGE" });
    expect(createAndSend).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

describe("the access gate", () => {
  it("answers a lease the caller has no role on with the identical 404, reading nothing", async () => {
    leaseExists();
    getUserPropertyRole.mockResolvedValue(null);

    const res = await upload(formWith(pdfFile()));

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Not found" });
    expect(formDataCalls).not.toHaveBeenCalled();
    expect(inspectUploadedPdf).not.toHaveBeenCalled();
    expect(createAndSend).not.toHaveBeenCalled();
  });

  it("answers a lease that does not exist with the same 404", async () => {
    noLease();

    const res = await upload(formWith(pdfFile()));

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Not found" });
    expect(formDataCalls).not.toHaveBeenCalled();
  });

  it.each(["viewer", "accountant"] as PropertyManagerRole[])(
    "refuses %s with 403 before the file is read",
    async (role) => {
      leaseExists();
      getUserPropertyRole.mockResolvedValue(role);

      const res = await upload(formWith(pdfFile()));

      expect(res.status).toBe(403);
      expect(formDataCalls).not.toHaveBeenCalled();
      expect(inspectUploadedPdf).not.toHaveBeenCalled();
      expect(createAndSend).not.toHaveBeenCalled();
    },
  );

  it("stays inside the CSRF check", () => {
    expect(
      shouldSkipCsrf({
        req: { path: "/api/v1/leases/abc/signing/agreement/upload", header: () => undefined },
      } as unknown as Context),
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The part
// ---------------------------------------------------------------------------

describe("the file part", () => {
  it("refuses a request with no file part", async () => {
    leaseExists();

    const res = await upload(formWith(null));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "INVALID_UPLOAD" });
    expect(inspectUploadedPdf).not.toHaveBeenCalled();
    expect(createAndSend).not.toHaveBeenCalled();
  });

  it("refuses a file part that is a string", async () => {
    leaseExists();

    const res = await upload(formWith("not a file at all"));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "INVALID_UPLOAD" });
    expect(createAndSend).not.toHaveBeenCalled();
  });

  it("refuses bytes that are not a PDF", async () => {
    leaseExists();

    const res = await upload(formWith(pdfFile(NOT_A_PDF)));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "INVALID_UPLOAD" });
    expect(createAndSend).not.toHaveBeenCalled();
  });

  it("refuses a password protected PDF by name", async () => {
    leaseExists();

    const res = await upload(formWith(pdfFile(ENCRYPTED)));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "ENCRYPTED_PDF" });
    expect(createAndSend).not.toHaveBeenCalled();
  });

  it("accepts a real PDF declared as text/plain", async () => {
    leaseExists();

    const res = await upload(formWith(pdfFile(VALID, "a.pdf", "text/plain")));

    expect(res.status).toBe(200);
    expect(createAndSend).toHaveBeenCalledTimes(1);
  });

  it("refuses a text file declared as application/pdf", async () => {
    leaseExists();

    const res = await upload(
      formWith(pdfFile(Buffer.from("just some text", "ascii"), "a.pdf", "application/pdf")),
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "INVALID_UPLOAD" });
    expect(createAndSend).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// The send
// ---------------------------------------------------------------------------

describe("a valid upload", () => {
  it("sends the merged document with its anchors on the appended page", async () => {
    leaseExists();

    const res = await upload(formWith(pdfFile()));

    expect(res.status).toBe(200);
    expect(createAndSend).toHaveBeenCalledTimes(1);
    const sent = createAndSend.mock.calls[0]![0] as {
      kind: string;
      source: string;
      pageCount: number;
      pdf: Buffer;
      anchors: Array<{ page: number }>;
      inputs: Record<string, unknown>;
      name: string;
    };
    expect(sent.kind).toBe("agreement");
    expect(sent.source).toBe("uploaded");
    expect(sent.pageCount).toBe(4);
    expect(sent.pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(sent.anchors.length).toBeGreaterThan(0);
    expect(sent.anchors.every((a) => a.page === 4)).toBe(true);
    expect(sent.inputs).toMatchObject({ uploaded: true, uploadedPageCount: 3 });
  });

  it("stores the property label flat in the inputs, as the reconciler reads it", async () => {
    leaseExists();

    await upload(formWith(pdfFile()));

    const sent = createAndSend.mock.calls[0]![0] as { inputs: Record<string, unknown> };
    expect(sent.inputs.propertyLabel).toBe("Hoogstraat 12, 3000 Leuven");
  });

  it("returns the document view", async () => {
    leaseExists();

    const res = await upload(formWith(pdfFile()));

    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { document: { id: string } } };
    expect(body.data.document.id).toBe("doc-1");
  });

  it("names the document from the lease, never from the client's name for it", async () => {
    leaseExists();
    const errors = vi.mocked(console.error);
    const logs = vi.mocked(console.log);

    const res = await upload(formWith(pdfFile(VALID, HOSTILE_FILE_NAME)));

    expect(res.status).toBe(200);
    const sent = createAndSend.mock.calls[0]![0] as {
      name: string;
      inputs: Record<string, unknown>;
    };
    expect(sent.name).toBe(EXPECTED_NAME);
    expect(JSON.stringify(sent.inputs)).not.toContain("etc/passwd");
    expect(JSON.stringify(sent.inputs)).not.toContain("X-Injected");
    const written = [...errors.mock.calls, ...logs.mock.calls].flat().join(" ");
    expect(written).not.toContain("etc/passwd");
    expect(written).not.toContain("X-Injected");
  });

  it("names the document in the language the document is written in", async () => {
    leaseExists();
    loadLeaseDocumentContext.mockResolvedValue(makeCtx({ language: "en" }));

    await upload(formWith(pdfFile()));

    const sent = createAndSend.mock.calls[0]![0] as { name: string };
    expect(sent.name).toBe("Rental agreement Hoogstraat 12, 3000 Leuven");
  });
});

// ---------------------------------------------------------------------------
// Refusals that come back from the send
// ---------------------------------------------------------------------------

describe("refusals from the send", () => {
  it("answers DOCUMENT_IN_FLIGHT with 409, so nothing is sent over an open agreement", async () => {
    leaseExists();
    createAndSend.mockResolvedValue({ ok: false, code: "DOCUMENT_IN_FLIGHT" });

    const res = await upload(formWith(pdfFile()));

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "DOCUMENT_IN_FLIGHT" });
  });

  it("answers a tenant without an email address with 400 and sends nothing", async () => {
    leaseExists();
    createAndSend.mockResolvedValue({ ok: false, code: "RECIPIENT_MISSING_EMAIL" });

    const res = await upload(formWith(pdfFile()));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "RECIPIENT_MISSING_EMAIL" });
  });

  it("answers a merged document over the ceiling with 413 under its own code", async () => {
    leaseExists();
    const appendModule = await import("../../lib/holosignUpload");
    const spy = vi
      .spyOn(appendModule, "appendSignaturePage")
      .mockResolvedValue({ ok: false, code: "FILE_TOO_LARGE_AFTER_SIGNATURE_PAGE" });

    try {
      const res = await upload(formWith(pdfFile()));

      expect(res.status).toBe(413);
      expect(await res.json()).toMatchObject({
        code: "FILE_TOO_LARGE_AFTER_SIGNATURE_PAGE",
      });
      expect(createAndSend).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("answers a lease whose context cannot be loaded with 404", async () => {
    leaseExists();
    loadLeaseDocumentContext.mockResolvedValue(null);

    const res = await upload(formWith(pdfFile()));

    expect(res.status).toBe(404);
    expect(createAndSend).not.toHaveBeenCalled();
  });
});
