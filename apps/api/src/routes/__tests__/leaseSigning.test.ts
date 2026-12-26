/**
 * The lease signing routes: who may send, who may read, and what a caller who
 * may do neither learns.
 *
 * The authorisation chain is the whole file. These endpoints return tenant
 * names, their email addresses and, on one of them, a signed lease carrying
 * national register numbers, so every gate has to run before any document
 * query. The refusal cases therefore assert something stronger than a status
 * code: that the document store and the blob columns were never touched. That
 * is the property commit `431f8c2` added to the bank account routes after an
 * IDOR shipped, and it is the one this router may not regress.
 *
 * The services are mocked: what they do is covered in their own files. The
 * access helpers are the real `hasMinimumRole` and `canAccessDomain`, because
 * the role matrix is the thing under test and a faked predicate would make it
 * vacuous.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { PropertyManagerRole } from "@rentular/shared";
import type { LeaseDocumentRow } from "../../lib/leaseDocuments";
import type { LeaseDocumentContext } from "../../services/leaseDocumentData";

const ROLES: PropertyManagerRole[] = [
  "viewer",
  "accountant",
  "manager",
  "co_owner",
  "owner",
];
const WRITERS: PropertyManagerRole[] = ["manager", "co_owner", "owner"];
const BELOW_MANAGER: PropertyManagerRole[] = ["viewer", "accountant"];

const getUserPropertyRole =
  vi.fn<(u: string, p: string) => Promise<PropertyManagerRole | null>>();

vi.mock("../../lib/propertyAccess", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, any>;
  return { ...actual, getUserPropertyRole };
});

const readLeaseDocumentBytes =
  vi.fn<(p: Record<string, unknown>) => Promise<Buffer | null>>();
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
  readLeaseDocumentBytes,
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

const loadDocumentForLease =
  vi.fn<(l: string, d: string) => Promise<LeaseDocumentRow | null>>();
const listLatestDocuments = vi.fn<
  (l: string) => Promise<{
    agreement: LeaseDocumentRow | null;
    keyReceipt: LeaseDocumentRow | null;
  }>
>();

vi.mock("../../lib/leaseDocuments", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, any>;
  return { ...actual, loadDocumentForLease, listLatestDocuments };
});

const getConnectionStatus = vi.fn(async () => ({ state: "connected" }));
vi.mock("../../lib/holosignConnections", () => ({
  getConnectionStatus: (...a: unknown[]) => getConnectionStatus(...(a as [])),
}));

const loadLeaseDocumentContext =
  vi.fn<(l: string) => Promise<LeaseDocumentContext | null>>();
vi.mock("../../services/leaseDocumentData", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, any>;
  return { ...actual, loadLeaseDocumentContext };
});

const assembleGeneratedDocument = vi.fn();
vi.mock("../../services/leaseDocument", () => ({
  assembleGeneratedDocument: (...a: unknown[]) =>
    assembleGeneratedDocument(...(a as [])),
}));

const createAndSend = vi.fn();
const resendDocument = vi.fn();
const withdrawDocument = vi.fn();
vi.mock("../../services/holosignSend", () => ({
  createAndSend: (...a: unknown[]) => createAndSend(...(a as [])),
  resendDocument: (...a: unknown[]) => resendDocument(...(a as [])),
  withdrawDocument: (...a: unknown[]) => withdrawDocument(...(a as [])),
}));

const { leaseSigningRouter } = await import("../leaseSigning");

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const COMPLETED_PDF = Buffer.from("%PDF-1.3 the signed lease");

function party(
  role: "tenant" | "landlord",
  index: number,
  email: string | null,
) {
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

function makeRow(over: Partial<LeaseDocumentRow> = {}): LeaseDocumentRow {
  return {
    id: "doc-1",
    leaseId: "lease-1",
    ownerId: "owner-1",
    kind: "agreement",
    source: "generated",
    status: "sending",
    attempt: 1,
    providerDocumentId: "hs-doc-1",
    language: "nl",
    inputs: { name: "Huurovereenkomst" },
    signers: [
      {
        signerKey: "tenant-0",
        role: "tenant",
        name: "Jan Peeters",
        email: "jan@example.com",
        order: 0,
        signedAt: null,
        deliveredAt: null,
        deliveryAttempts: 0,
        lastDeliveryAttemptAt: null,
      },
    ],
    anchors: [],
    pageCount: 2,
    openSlot: "lease-1:agreement",
    sendRequestedAt: new Date("2026-12-20T10:00:00Z"),
    errorCode: null,
    retryAfterAt: null,
    sourcePdfSha256: "sha",
    sentAt: null,
    expiresAt: null,
    completedAt: null,
    completedPdfBytes: null,
    completedPdfSha256: null,
    completedDeliveredAt: null,
    lastReconciledAt: null,
    createdAt: new Date("2026-12-20T10:00:00Z"),
    updatedAt: new Date("2026-12-20T10:00:00Z"),
    ...over,
  } as LeaseDocumentRow;
}

function builtDocument() {
  return {
    ok: true,
    pdf: Buffer.from("%PDF-1.3 generated"),
    anchors: [
      {
        signerKey: "tenant-0",
        page: 2,
        xPt: 60,
        yPt: 600,
        widthPt: 180,
        heightPt: 60,
        pageWidthPt: 595.28,
        pageHeightPt: 841.89,
      },
    ],
    fields: [],
    pageCount: 2,
    name: "Huurovereenkomst Hoogstraat 12, 3000 Leuven",
    printedClauseIds: [],
  };
}

function app() {
  const a = new Hono();
  a.use("*", async (c, next) => {
    c.set("userId", userId);
    await next();
  });
  a.route("/leases", leaseSigningRouter);
  return a;
}

let userId: string | null = "user-A";

/** The lease row the authorisation chain reads first. */
function leaseExists(propertyId = "prop-1") {
  selectQueue.push([{ id: "lease-1", ownerId: "owner-1", propertyId }]);
}

function noLease() {
  selectQueue.push([]);
}

function state() {
  return app().request("/leases/lease-1/signing");
}

function post(path: string, body: unknown = {}) {
  return app().request(`/leases/lease-1/signing${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const AGREEMENT_BODY = {
  clauseIds: [],
  particulars: { "premises.description": "een appartement" },
};
const RECEIPT_BODY = {
  direction: "in",
  handoverDate: "2027-01-01",
  keys: [{ description: "voordeursleutel", count: 2 }],
  meters: [{ name: "elektriciteit", index: "12345" }],
  lockChange: "none",
};

beforeEach(() => {
  userId = "user-A";
  selectQueue.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  getUserPropertyRole.mockReset().mockResolvedValue("manager");
  loadDocumentForLease.mockReset().mockResolvedValue(makeRow());
  listLatestDocuments
    .mockReset()
    .mockResolvedValue({ agreement: null, keyReceipt: null });
  getConnectionStatus.mockReset().mockResolvedValue({ state: "connected" });
  loadLeaseDocumentContext.mockReset().mockResolvedValue(makeCtx());
  assembleGeneratedDocument.mockReset().mockResolvedValue(builtDocument());
  createAndSend
    .mockReset()
    .mockResolvedValue({ ok: true, document: makeRow() });
  resendDocument
    .mockReset()
    .mockResolvedValue({ ok: true, document: makeRow() });
  withdrawDocument.mockReset().mockResolvedValue({
    ok: true,
    document: makeRow({ status: "voided", openSlot: null }),
  });
  readLeaseDocumentBytes.mockReset().mockResolvedValue(COMPLETED_PDF);
});

// ---------------------------------------------------------------------------

describe("authoriseLease: a caller who may not be here learns nothing", () => {
  it("refuses a request with no user", async () => {
    userId = null;
    leaseExists();
    const res = await state();
    expect(res.status).toBe(401);
    expect(loadLeaseDocumentContext).not.toHaveBeenCalled();
  });

  it("gives the identical 404 for a missing lease and a lease it cannot reach", async () => {
    noLease();
    const missing = await state();
    expect(missing.status).toBe(404);
    const missingBody = await missing.json();

    leaseExists("prop-of-someone-else");
    getUserPropertyRole.mockResolvedValue(null);
    const foreign = await state();
    expect(foreign.status).toBe(404);
    expect(await foreign.json()).toEqual(missingBody);
  });

  it("makes no document query and reads no bytes on a 404", async () => {
    noLease();
    await state();
    noLease();
    await post("/agreement", AGREEMENT_BODY);
    noLease();
    await app().request("/leases/lease-1/signing/doc-1/pdf");
    expect(loadDocumentForLease).not.toHaveBeenCalled();
    expect(listLatestDocuments).not.toHaveBeenCalled();
    expect(loadLeaseDocumentContext).not.toHaveBeenCalled();
    expect(readLeaseDocumentBytes).not.toHaveBeenCalled();
  });

  it("makes no document query and reads no bytes on a 403", async () => {
    getUserPropertyRole.mockResolvedValue("viewer");
    leaseExists();
    expect((await post("/agreement", AGREEMENT_BODY)).status).toBe(403);
    leaseExists();
    expect(
      (await app().request("/leases/lease-1/signing/doc-1/pdf")).status,
    ).toBe(403);
    getUserPropertyRole.mockResolvedValue("accountant");
    leaseExists();
    expect((await state()).status).toBe(403);
    expect(loadDocumentForLease).not.toHaveBeenCalled();
    expect(loadLeaseDocumentContext).not.toHaveBeenCalled();
    expect(readLeaseDocumentBytes).not.toHaveBeenCalled();
  });
});

describe("the role matrix, every role against every route", () => {
  const mutations: Array<
    [string, () => Response | Promise<Response>, () => unknown]
  > = [
    [
      "POST /agreement",
      () => post("/agreement", AGREEMENT_BODY),
      () => createAndSend,
    ],
    [
      "POST /key-receipt",
      () => post("/key-receipt", RECEIPT_BODY),
      () => createAndSend,
    ],
    ["POST /:documentId/send", () => post("/doc-1/send"), () => resendDocument],
    [
      "POST /:documentId/withdraw",
      () => post("/doc-1/withdraw"),
      () => withdrawDocument,
    ],
  ];

  for (const [label, call, service] of mutations) {
    for (const role of BELOW_MANAGER) {
      it(`refuses ${label} for a ${role}`, async () => {
        getUserPropertyRole.mockResolvedValue(role);
        leaseExists();
        const res = await call();
        expect(res.status).toBe(403);
        expect(service()).not.toHaveBeenCalled();
      });
    }
    for (const role of WRITERS) {
      it(`lets a ${role} use ${label}`, async () => {
        getUserPropertyRole.mockResolvedValue(role);
        leaseExists();
        const res = await call();
        expect(res.status).toBe(200);
        expect(service()).toHaveBeenCalled();
      });
    }
  }

  for (const role of BELOW_MANAGER) {
    it(`refuses the pdf stream for a ${role}`, async () => {
      getUserPropertyRole.mockResolvedValue(role);
      leaseExists();
      loadDocumentForLease.mockResolvedValue(
        makeRow({
          status: "completed",
          completedPdfBytes: COMPLETED_PDF.length,
        }),
      );
      const res = await app().request("/leases/lease-1/signing/doc-1/pdf");
      expect(res.status).toBe(403);
      expect(readLeaseDocumentBytes).not.toHaveBeenCalled();
    });
  }

  for (const role of WRITERS) {
    it(`lets a ${role} stream the completed pdf`, async () => {
      getUserPropertyRole.mockResolvedValue(role);
      leaseExists();
      loadDocumentForLease.mockResolvedValue(
        makeRow({
          status: "completed",
          completedPdfBytes: COMPLETED_PDF.length,
        }),
      );
      const res = await app().request("/leases/lease-1/signing/doc-1/pdf");
      expect(res.status).toBe(200);
    });
  }

  for (const role of ROLES) {
    it(`answers the state route for a ${role} according to the leases domain`, async () => {
      getUserPropertyRole.mockResolvedValue(role);
      leaseExists();
      const res = await state();
      expect(res.status).toBe(role === "accountant" ? 403 : 200);
    });
  }
});

describe("GET /:id/signing: what the lease page is told", () => {
  it("returns the connection state, the lease facts and the recipients", async () => {
    leaseExists();
    const res = await state();
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data.connectionState).toBe("connected");
    expect(getConnectionStatus).toHaveBeenCalledWith("owner-1");
    expect(data.region).toBe("flanders");
    expect(data.leaseType).toBe("residential_long");
    expect(data.language).toBe("nl");
    expect(
      data.recipients.map((r: { signerKey: string }) => r.signerKey),
    ).toEqual(["tenant-0", "landlord"]);
    expect(data.recipients.map((r: { order: number }) => r.order)).toEqual([
      0, 1,
    ]);
  });

  it("lists a tenant with no email address, with a null email", async () => {
    loadLeaseDocumentContext.mockResolvedValue(
      makeCtx({ tenants: [party("tenant", 0, null)] }),
    );
    leaseExists();
    const { data } = await (await state()).json();
    expect(data.recipients[0].email).toBeNull();
  });

  it("returns both latest documents as views", async () => {
    listLatestDocuments.mockResolvedValue({
      agreement: makeRow({
        status: "send_failed",
        errorCode: "QUOTA_EXCEEDED",
        openSlot: null,
      }),
      keyReceipt: makeRow({
        id: "doc-2",
        kind: "key_receipt",
        status: "draft",
      }),
    });
    leaseExists();
    const { data } = await (await state()).json();
    expect(data.documents.agreement).toMatchObject({
      id: "doc-1",
      status: "send_failed",
      errorCode: "QUOTA_EXCEEDED",
      canResend: true,
    });
    expect(data.documents.agreement).toHaveProperty("sendingSlow");
    expect(data.documents.agreement).toHaveProperty("undeliveredTo");
    expect(data.documents.keyReceipt).toMatchObject({
      id: "doc-2",
      kind: "key_receipt",
    });
  });

  it("returns the clauses on offer and the outstanding particulars", async () => {
    leaseExists();
    const { data } = await (await state()).json();
    expect(data.clauses.length).toBeGreaterThan(0);
    expect(data.clauses[0]).toHaveProperty("verdict");
    const keys = data.particulars.map((p: { key: string }) => p.key);
    expect(keys).toContain("premises.description");
    for (const particular of data.particulars) {
      expect(particular).toHaveProperty("options");
      expect(particular).toHaveProperty("suggestion");
      expect(particular).toHaveProperty("requiredWhen");
      expect(particular).toHaveProperty("requiredUnless");
    }
  });

  it("asks for the charges billing method on a lease that has charges", async () => {
    leaseExists();
    const { data } = await (await state()).json();
    const chargesType = data.particulars.find(
      (p: { key: string }) => p.key === "money.chargesType",
    );
    expect(chargesType).toBeDefined();
    expect(chargesType.required).toBe(true);
    expect(chargesType.suggestion).toBeNull();
  });

  it("marks the annex required for Walloon and Brussels residential and student leases", async () => {
    const cases: Array<[string, string, boolean]> = [
      ["flanders", "residential_long", false],
      ["wallonia", "residential_long", true],
      ["brussels", "residential_long", true],
      ["wallonia", "student", true],
      ["brussels", "commercial", false],
    ];
    for (const [region, leaseType, expected] of cases) {
      loadLeaseDocumentContext.mockResolvedValue(
        makeCtx({ region, leaseType }),
      );
      leaseExists();
      const { data } = await (await state()).json();
      expect(data.annexRequired).toBe(expected);
    }
  });

  it("tells the browser whether this caller may send", async () => {
    getUserPropertyRole.mockResolvedValue("manager");
    leaseExists();
    expect((await (await state()).json()).data.canSend).toBe(true);

    getUserPropertyRole.mockResolvedValue("viewer");
    leaseExists();
    expect((await (await state()).json()).data.canSend).toBe(false);
  });

  it("carries no key, no blob and no provider id", async () => {
    listLatestDocuments.mockResolvedValue({
      agreement: makeRow(),
      keyReceipt: null,
    });
    leaseExists();
    const body = await (await state()).text();
    expect(body).not.toContain("hsk_live_");
    expect(body).not.toContain("sourcePdf");
    expect(body).not.toContain("completedPdf");
    expect(body).not.toContain("providerDocumentId");
    expect(body).not.toContain("hs-doc-1");
  });
});

describe("POST /:id/signing/agreement", () => {
  it("rejects an unknown clause id with a 400 from the schema", async () => {
    leaseExists();
    const res = await post("/agreement", {
      clauseIds: ["not_a_clause"],
      particulars: {},
    });
    expect(res.status).toBe(400);
    expect(assembleGeneratedDocument).not.toHaveBeenCalled();
  });

  it("passes the clause ids and the particulars to the builder and the store", async () => {
    leaseExists();
    const res = await post("/agreement", {
      clauseIds: ["pets_conditional"],
      particulars: { "premises.description": "een appartement" },
    });
    expect(res.status).toBe(200);
    expect(assembleGeneratedDocument.mock.calls[0]![0]).toMatchObject({
      kind: "agreement",
      params: expect.objectContaining({
        selectedClauseIds: ["pets_conditional"],
        premises: expect.objectContaining({ description: "een appartement" }),
      }),
    });
    expect(createAndSend.mock.calls[0]![0]).toMatchObject({
      kind: "agreement",
      source: "generated",
      pageCount: 2,
      inputs: expect.objectContaining({
        clauseIds: ["pets_conditional"],
        particulars: { "premises.description": "een appartement" },
      }),
    });
  });

  it("returns a void clause as a 400 CLAUSE_VOID", async () => {
    assembleGeneratedDocument.mockResolvedValue({
      ok: false,
      code: "CLAUSE_VOID",
      clauseIds: ["landlord_year_one_exit"],
    });
    leaseExists();
    const res = await post("/agreement", AGREEMENT_BODY);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "CLAUSE_VOID" });
    expect(createAndSend).not.toHaveBeenCalled();
  });

  it("returns the missing particulars as a 400 MISSING_PARTICULARS", async () => {
    assembleGeneratedDocument.mockResolvedValue({
      ok: false,
      code: "MISSING_PARTICULARS",
      missing: ["premises.description"],
    });
    leaseExists();
    const res = await post("/agreement", AGREEMENT_BODY);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "MISSING_PARTICULARS",
      missing: ["premises.description"],
    });
  });

  it("returns an over-cap deposit as a 400 DEPOSIT_OVER_CAP with the cap", async () => {
    assembleGeneratedDocument.mockResolvedValue({
      ok: false,
      code: "DEPOSIT_OVER_CAP",
      capMonths: 3,
    });
    leaseExists();
    const res = await post("/agreement", AGREEMENT_BODY);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "DEPOSIT_OVER_CAP",
      capMonths: 3,
    });
  });

  it("returns the document view on success", async () => {
    leaseExists();
    const res = await post("/agreement", AGREEMENT_BODY);
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data.document).toMatchObject({ id: "doc-1", status: "sending" });
  });
});

describe("POST /:id/signing/key-receipt", () => {
  it("validates the body", async () => {
    const bad: Array<Record<string, unknown>> = [
      { ...RECEIPT_BODY, direction: "sideways" },
      { ...RECEIPT_BODY, handoverDate: "01/01/2027" },
      { ...RECEIPT_BODY, keys: [] },
      { ...RECEIPT_BODY, keys: [{ description: "", count: 1 }] },
      { ...RECEIPT_BODY, keys: [{ description: "sleutel", count: 0 }] },
      { ...RECEIPT_BODY, keys: [{ description: "sleutel", count: 1.5 }] },
      { ...RECEIPT_BODY, keys: [{ description: "sleutel", count: 100 }] },
      {
        ...RECEIPT_BODY,
        keys: new Array(31).fill({ description: "sleutel", count: 1 }),
      },
      {
        ...RECEIPT_BODY,
        meters: new Array(21).fill({ name: "meter", index: "1" }),
      },
      { ...RECEIPT_BODY, meters: [{ name: "", index: "1" }] },
      { ...RECEIPT_BODY, meters: [{ name: "meter", index: "x".repeat(61) }] },
      { ...RECEIPT_BODY, lockChange: "maybe" },
    ];
    for (const body of bad) {
      leaseExists();
      const res = await post("/key-receipt", body);
      expect(res.status).toBe(400);
    }
    expect(assembleGeneratedDocument).not.toHaveBeenCalled();
  });

  it("accepts a receipt with no meters", async () => {
    leaseExists();
    const res = await post("/key-receipt", { ...RECEIPT_BODY, meters: [] });
    expect(res.status).toBe(200);
  });

  it("succeeds whether or not an agreement row exists", async () => {
    listLatestDocuments.mockResolvedValue({
      agreement: makeRow({ status: "sent" }),
      keyReceipt: null,
    });
    leaseExists();
    const res = await post("/key-receipt", RECEIPT_BODY);
    expect(res.status).toBe(200);
    expect(createAndSend.mock.calls[0]![0]).toMatchObject({
      kind: "key_receipt",
      inputs: expect.objectContaining({ direction: "in", lockChange: "none" }),
    });
  });
});

describe("how a provider refusal reaches the browser", () => {
  const cases: Array<[string, number, Record<string, unknown>]> = [
    ["QUOTA_EXCEEDED", 402, {}],
    ["RATE_LIMITED", 429, { retryAfterMinutes: 5 }],
    ["RECONNECT_REQUIRED", 409, {}],
    ["NOT_CONNECTED", 409, {}],
    ["INVALID_STATE", 409, {}],
    ["IDEMPOTENCY_IN_PROGRESS", 409, {}],
    ["SEND_FORBIDDEN", 409, {}],
    ["FILE_TOO_LARGE", 413, {}],
    ["INTERNAL_ERROR", 502, {}],
    ["failed", 502, {}],
    ["RECIPIENT_MISSING_EMAIL", 400, {}],
  ];

  for (const [code, status, extra] of cases) {
    it(`surfaces ${code} as HTTP ${status}`, async () => {
      createAndSend.mockResolvedValue({ ok: false, code, ...extra });
      leaseExists();
      const res = await post("/agreement", AGREEMENT_BODY);
      expect(res.status).toBe(status);
      const body = await res.json();
      expect(body.code).toBe(code);
      if (code === "RATE_LIMITED") expect(body.retryAfterMinutes).toBe(5);
    });
  }

  it("never turns SEND_FORBIDDEN into a 403, which means the role is too low", async () => {
    createAndSend.mockResolvedValue({
      ok: false,
      code: "SEND_FORBIDDEN",
      document: makeRow(),
    });
    leaseExists();
    const res = await post("/agreement", AGREEMENT_BODY);
    expect(res.status).not.toBe(403);
    expect(res.status).toBe(409);
  });

  it("returns DOCUMENT_IN_FLIGHT with the view of the row holding the slot", async () => {
    createAndSend.mockResolvedValue({
      ok: false,
      code: "DOCUMENT_IN_FLIGHT",
      document: makeRow({ id: "doc-held", status: "sent" }),
    });
    leaseExists();
    const res = await post("/agreement", AGREEMENT_BODY);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe("DOCUMENT_IN_FLIGHT");
    expect(body.document).toMatchObject({ id: "doc-held", status: "sent" });
  });

  it("refuses a second key receipt the same way, and an open agreement blocks neither", async () => {
    createAndSend.mockResolvedValue({
      ok: false,
      code: "DOCUMENT_IN_FLIGHT",
      document: makeRow({
        id: "doc-receipt",
        kind: "key_receipt",
        status: "sent",
      }),
    });
    leaseExists();
    const blocked = await post("/key-receipt", RECEIPT_BODY);
    expect(blocked.status).toBe(409);
    expect((await blocked.json()).document.kind).toBe("key_receipt");

    createAndSend.mockResolvedValue({
      ok: true,
      document: makeRow({ kind: "key_receipt" }),
    });
    listLatestDocuments.mockResolvedValue({
      agreement: makeRow({ status: "sent" }),
      keyReceipt: null,
    });
    leaseExists();
    expect((await post("/key-receipt", RECEIPT_BODY)).status).toBe(200);
  });

  it("returns PROVIDER_DOCUMENT_GONE from a resend and a withdraw as a 409", async () => {
    resendDocument.mockResolvedValue({
      ok: false,
      code: "PROVIDER_DOCUMENT_GONE",
      document: makeRow({
        status: "send_failed",
        errorCode: "PROVIDER_DOCUMENT_GONE",
      }),
    });
    leaseExists();
    const resend = await post("/doc-1/send");
    expect(resend.status).toBe(409);
    expect((await resend.json()).document.errorCode).toBe(
      "PROVIDER_DOCUMENT_GONE",
    );

    withdrawDocument.mockResolvedValue({
      ok: false,
      code: "PROVIDER_DOCUMENT_GONE",
      document: makeRow({
        status: "send_failed",
        errorCode: "PROVIDER_DOCUMENT_GONE",
      }),
    });
    leaseExists();
    expect((await post("/doc-1/withdraw")).status).toBe(409);
  });
});

describe("send, withdraw and the stored draft", () => {
  it("sends a stored draft and reports it as sending", async () => {
    loadDocumentForLease.mockResolvedValue(
      makeRow({ status: "draft", providerDocumentId: null }),
    );
    resendDocument.mockResolvedValue({
      ok: true,
      document: makeRow({ status: "sending" }),
    });
    leaseExists();
    const res = await post("/doc-1/send");
    expect(res.status).toBe(200);
    expect((await res.json()).data.document.status).toBe("sending");
    expect(resendDocument).toHaveBeenCalledWith(
      expect.objectContaining({ id: "doc-1" }),
    );
  });

  it("discards a stored draft and reports it as voided", async () => {
    loadDocumentForLease.mockResolvedValue(
      makeRow({ status: "draft", providerDocumentId: null }),
    );
    leaseExists();
    const res = await post("/doc-1/withdraw");
    expect(res.status).toBe(200);
    expect((await res.json()).data.document.status).toBe("voided");
  });

  it("gives the identical 404 for an unknown document and one on another lease", async () => {
    loadDocumentForLease.mockResolvedValue(null);
    leaseExists();
    const send = await post("/doc-unknown/send");
    expect(send.status).toBe(404);
    const sendBody = await send.json();

    leaseExists();
    const withdraw = await post("/doc-elsewhere/withdraw");
    expect(withdraw.status).toBe(404);
    expect(await withdraw.json()).toEqual(sendBody);
    expect(
      loadDocumentForLease.mock.calls.every((call) => call[0] === "lease-1"),
    ).toBe(true);
  });
});

describe("GET /:id/signing/:documentId/pdf", () => {
  function completedRow() {
    return makeRow({
      status: "completed",
      completedPdfBytes: COMPLETED_PDF.length,
      completedPdfSha256: "sha",
      completedAt: new Date("2026-12-21T10:00:00Z"),
    });
  }

  it("streams the stored bytes with the four headers", async () => {
    loadDocumentForLease.mockResolvedValue(completedRow());
    leaseExists();
    const res = await app().request("/leases/lease-1/signing/doc-1/pdf");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/pdf");
    expect(res.headers.get("Content-Disposition")).toBe(
      'attachment; filename="rental-agreement.pdf"',
    );
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(Buffer.from(await res.arrayBuffer()).equals(COMPLETED_PDF)).toBe(
      true,
    );
    expect(readLeaseDocumentBytes).toHaveBeenCalledWith({
      documentId: "doc-1",
      leaseId: "lease-1",
      column: "completed",
    });
  });

  it("names a key receipt file after the key receipt", async () => {
    loadDocumentForLease.mockResolvedValue({
      ...completedRow(),
      kind: "key_receipt",
    });
    leaseExists();
    const res = await app().request("/leases/lease-1/signing/doc-1/pdf");
    expect(res.headers.get("Content-Disposition")).toBe(
      'attachment; filename="key-receipt.pdf"',
    );
  });

  it("gives a 404 for a document that is not completed, has no bytes or is not there", async () => {
    loadDocumentForLease.mockResolvedValue(makeRow({ status: "sent" }));
    leaseExists();
    expect(
      (await app().request("/leases/lease-1/signing/doc-1/pdf")).status,
    ).toBe(404);

    loadDocumentForLease.mockResolvedValue(
      makeRow({ status: "completed", completedPdfBytes: 0 }),
    );
    leaseExists();
    expect(
      (await app().request("/leases/lease-1/signing/doc-1/pdf")).status,
    ).toBe(404);

    loadDocumentForLease.mockResolvedValue(null);
    leaseExists();
    expect(
      (await app().request("/leases/lease-1/signing/doc-1/pdf")).status,
    ).toBe(404);

    expect(readLeaseDocumentBytes).not.toHaveBeenCalled();
  });

  it("gives a 404 when the bytes are gone from under the row", async () => {
    loadDocumentForLease.mockResolvedValue(completedRow());
    readLeaseDocumentBytes.mockResolvedValue(null);
    leaseExists();
    expect(
      (await app().request("/leases/lease-1/signing/doc-1/pdf")).status,
    ).toBe(404);
  });
});

describe("stored inputs carry a property label the reconciler can read", () => {
  // Cross-plan contract. The reconciler (14-13) names the property in the
  // completion email from the row's inputs alone, deliberately never reaching
  // for the lease. It accepts premises.addressLines, premisesAddressLines or
  // propertyLabel. This route stores the lease address nested under
  // particulars.premises, and the key receipt stores only the request body, so
  // without an explicit propertyLabel both kinds produced an unnamed property.
  // Asserted through the real reader rather than by shape, so a change to
  // either side fails here.
  beforeEach(() => {
    leaseExists();
  });

  it.each([
    ["agreement", () => post("/agreement", AGREEMENT_BODY)],
    ["key receipt", () => post("/key-receipt", RECEIPT_BODY)],
  ])("%s names the property", async (_label, send) => {
    // Imported here rather than at the top: this file's vi.mock factories are
    // hoisted, and the reconciler's own @rentular/db import would run before
    // they initialise.
    const { propertyLabelFrom } = await import(
      "../../services/holosignReconcile"
    );
    await send();
    const stored = (createAndSend.mock.calls[0]![0] as { inputs: unknown })
      .inputs;
    expect(propertyLabelFrom(stored)).not.toBe("");
  });
});
