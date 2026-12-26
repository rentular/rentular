/**
 * The send, resend, withdraw and discard service.
 *
 * Every provider answer this file exercises is a row of the outcome table in
 * `holosignSend.ts`: a definite refusal, an undecided outcome, a request that
 * was never attempted, and a provider that does not have the document. The
 * point of the file is that each of the four is stored differently, because
 * storing an undecided send as a failure would tell a landlord that nothing
 * went out about a lease a tenant has already been emailed.
 *
 * What is real here: `DocumentInFlightError`, `SEND_CONFIRM_GRACE_SECONDS`,
 * `isReconnectError`, `isNotFoundError`, `toSigningError`, the idempotency key
 * builder and the anchor geometry. What is faked: the document store, the blob
 * columns and the provider client. `withLandlordClient` is faked with the same
 * 401 contract the real one carries (lib/holosignConnections.ts:449-467), so
 * every provider call in the module still goes through that one door.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  HolosignApiError,
  HOLOSIGN_REQUEST_TIMEOUT_MS,
  documentIdempotencyKey,
} from "../../lib/holosign";
import type { SignatureAnchor } from "../../lib/pdfLetter";
import type { DocumentSigner, LeaseDocumentRow } from "../../lib/leaseDocuments";
import type { LeaseDocumentContext } from "../leaseDocumentData";

// ---------------------------------------------------------------------------
// The database, the blob columns and the store
// ---------------------------------------------------------------------------

const writeLeaseDocumentBytes =
  vi.fn<(p: Record<string, unknown>) => Promise<{ bytes: number; sha256: string }>>();
const readLeaseDocumentBytes =
  vi.fn<(p: Record<string, unknown>) => Promise<Buffer | null>>();

vi.mock("@rentular/db", () => ({
  getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }) }),
  leaseDocuments: {},
  leases: {},
  properties: {},
  users: {},
  tenants: {},
  leaseTenants: {},
  writeLeaseDocumentBytes,
  readLeaseDocumentBytes,
}));

const createDocumentRow = vi.fn<(p: Record<string, unknown>) => Promise<LeaseDocumentRow>>();
const markProviderDraft = vi.fn<(id: string, providerId: string) => Promise<void>>();
const markSending = vi.fn<(id: string, now: Date) => Promise<boolean>>();
const returnToDraft = vi.fn<(id: string) => Promise<void>>();
const markSendFailed =
  vi.fn<(id: string, code: string, retryAfterAt: Date | null) => Promise<void>>();
const markVoidedLocally = vi.fn<(id: string) => Promise<void>>();
const markProviderGone = vi.fn<(id: string) => Promise<void>>();
const reopenForResend = vi.fn<(id: string, leaseId: string, kind: string) => Promise<number>>();
const loadOpenDocument =
  vi.fn<(leaseId: string, kind: string) => Promise<LeaseDocumentRow | null>>();
const applyProviderDocument =
  vi.fn<(row: LeaseDocumentRow, doc: { status: string }) => Promise<LeaseDocumentRow>>();

vi.mock("../../lib/leaseDocuments", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, any>;
  return {
    ...actual,
    createDocumentRow,
    markProviderDraft,
    markSending,
    returnToDraft,
    markSendFailed,
    markVoidedLocally,
    markProviderGone,
    reopenForResend,
    loadOpenDocument,
    applyProviderDocument,
  };
});

// ---------------------------------------------------------------------------
// The provider, behind the one door
// ---------------------------------------------------------------------------

const client = {
  createDocument: vi.fn(),
  sendDocument: vi.fn(),
  getDocument: vi.fn(),
  voidDocument: vi.fn(),
};

let connection: "connected" | "not_connected" = "connected";
const withLandlordClient = vi.fn();

vi.mock("../../lib/holosignConnections", async () => {
  const { isReconnectError } = await import("../../lib/holosignErrors");
  return {
    withLandlordClient: (...args: unknown[]) => {
      const [ownerId, fn, deps] = args as [
        string,
        (c: unknown) => Promise<unknown>,
        unknown,
      ];
      withLandlordClient(ownerId, fn, deps);
      if (connection === "not_connected") {
        return Promise.resolve({ ok: false, code: "NOT_CONNECTED" });
      }
      return (async () => {
        try {
          return { ok: true, value: await fn(client) };
        } catch (err) {
          if (isReconnectError(err)) return { ok: false, code: "RECONNECT_REQUIRED" };
          throw err;
        }
      })();
    },
  };
});

const {
  createAndSend,
  resendDocument,
  withdrawDocument,
} = await import("../holosignSend");
const { DocumentInFlightError, SEND_CONFIRM_GRACE_SECONDS } = await import(
  "../../lib/leaseDocuments"
);

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const DOC_NAME = "Huurovereenkomst Hoogstraat 12, 3000 Leuven";

function SOURCE_PDF(): Buffer {
  return Buffer.from("%PDF-1.3 stored lease bytes");
}

function anchor(signerKey: string, page = 2, yPt = 600): SignatureAnchor {
  return {
    signerKey,
    page,
    xPt: 60,
    yPt,
    widthPt: 180,
    heightPt: 60,
    pageWidthPt: 595.28,
    pageHeightPt: 841.89,
  };
}

function signer(signerKey: string, order: number, role: "tenant" | "landlord"): DocumentSigner {
  return {
    signerKey,
    role,
    name: role === "landlord" ? "Els Janssens" : "Jan Peeters",
    email: role === "landlord" ? "els@example.com" : "jan@example.com",
    order,
    signedAt: null,
    deliveredAt: null,
    deliveryAttempts: 0,
    lastDeliveryAttemptAt: null,
  };
}

function makeRow(over: Partial<LeaseDocumentRow> = {}): LeaseDocumentRow {
  return {
    id: "doc-1",
    leaseId: "lease-1",
    ownerId: "owner-1",
    kind: "agreement",
    source: "generated",
    status: "draft",
    attempt: 1,
    providerDocumentId: null,
    language: "nl",
    inputs: { name: DOC_NAME, clauseIds: [], particulars: {} },
    signers: [signer("tenant-0", 0, "tenant"), signer("landlord", 1, "landlord")],
    anchors: [anchor("tenant-0", 2, 600), anchor("landlord", 2, 700)],
    pageCount: 2,
    openSlot: "lease-1:agreement",
    sendRequestedAt: null,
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

function sendInput(over: Record<string, unknown> = {}) {
  return {
    ctx: makeCtx(),
    kind: "agreement" as const,
    source: "generated" as const,
    inputs: { clauseIds: [], particulars: {} },
    name: DOC_NAME,
    pdf: SOURCE_PDF(),
    anchors: [anchor("tenant-0", 2, 600), anchor("landlord", 2, 700)],
    pageCount: 2,
    ...over,
  };
}

function providerDocument(status: string, over: Record<string, unknown> = {}) {
  return {
    id: "hs-doc-1",
    name: DOC_NAME,
    status,
    created_at: "2026-12-20T10:00:00Z",
    sent_at: null,
    completed_at: null,
    expires_at: null,
    signers: [],
    ...over,
  };
}

/** Every provider call made so far, in order, as a list of method names. */
function providerCalls(): string[] {
  const calls: Array<{ order: number; name: string }> = [];
  for (const [name, fn] of Object.entries(client)) {
    fn.mock.invocationCallOrder.forEach((order: number) => calls.push({ order, name }));
  }
  return calls.sort((a, b) => a.order - b.order).map((c) => c.name);
}

let consoleArgs: unknown[] = [];

beforeEach(() => {
  connection = "connected";
  consoleArgs = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    consoleArgs.push(...args);
  });
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    consoleArgs.push(...args);
  });
  for (const fn of Object.values(client)) fn.mockReset();
  client.createDocument.mockResolvedValue(providerDocument("draft"));
  client.sendDocument.mockResolvedValue(providerDocument("sending"));
  client.getDocument.mockResolvedValue(providerDocument("draft"));
  client.voidDocument.mockResolvedValue(providerDocument("voided"));

  withLandlordClient.mockReset();
  createDocumentRow.mockReset().mockImplementation(async (p: Record<string, unknown>) =>
    makeRow({
      anchors: p.anchors as SignatureAnchor[],
      pageCount: p.pageCount as number,
      signers: p.signers as DocumentSigner[],
      inputs: p.inputs,
      kind: p.kind as "agreement" | "key_receipt",
      source: p.source as "generated" | "uploaded",
    }),
  );
  markProviderDraft.mockReset().mockResolvedValue(undefined);
  markSending.mockReset().mockResolvedValue(true);
  returnToDraft.mockReset().mockResolvedValue(undefined);
  markSendFailed.mockReset().mockResolvedValue(undefined);
  markVoidedLocally.mockReset().mockResolvedValue(undefined);
  markProviderGone.mockReset().mockResolvedValue(undefined);
  reopenForResend.mockReset().mockResolvedValue(2);
  loadOpenDocument.mockReset().mockResolvedValue(null);
  applyProviderDocument
    .mockReset()
    .mockImplementation(async (row: LeaseDocumentRow, doc: { status: string }) => ({
      ...row,
      status: doc.status as LeaseDocumentRow["status"],
    }));
  writeLeaseDocumentBytes.mockReset().mockResolvedValue({ bytes: 13, sha256: "sha" });
  readLeaseDocumentBytes.mockReset().mockResolvedValue(SOURCE_PDF());
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------

describe("createAndSend: what is refused before a row exists", () => {
  it("refuses a recipient without an email address and touches nothing", async () => {
    const ctx = makeCtx({ tenants: [party("tenant", 0, null)] });
    const outcome = await createAndSend(sendInput({ ctx }));
    expect(outcome).toMatchObject({ ok: false, code: "RECIPIENT_MISSING_EMAIL" });
    expect(createDocumentRow).not.toHaveBeenCalled();
    expect(writeLeaseDocumentBytes).not.toHaveBeenCalled();
    expect(providerCalls()).toEqual([]);
  });

  it("refuses a page count that is not a positive whole number", async () => {
    for (const pageCount of [0, -1, 1.5, Number.NaN]) {
      createDocumentRow.mockClear();
      const outcome = await createAndSend(sendInput({ pageCount }));
      expect(outcome).toMatchObject({ ok: false, code: "VALIDATION_ERROR" });
      expect(createDocumentRow).not.toHaveBeenCalled();
    }
    expect(providerCalls()).toEqual([]);
  });

  it("refuses an anchor on a page the document does not have", async () => {
    const outcome = await createAndSend(
      sendInput({ anchors: [anchor("tenant-0", 3)], pageCount: 2 }),
    );
    expect(outcome).toMatchObject({ ok: false, code: "VALIDATION_ERROR" });
    expect(createDocumentRow).not.toHaveBeenCalled();
    expect(providerCalls()).toEqual([]);
  });
});

describe("createAndSend: the open slot is the insert, not a lookup", () => {
  it("returns DOCUMENT_IN_FLIGHT with the row holding the slot", async () => {
    const holder = makeRow({ id: "doc-held", status: "sent" });
    createDocumentRow.mockRejectedValue(new DocumentInFlightError());
    loadOpenDocument.mockResolvedValue(holder);

    const outcome = await createAndSend(sendInput());
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("expected a refusal");
    expect(outcome.code).toBe("DOCUMENT_IN_FLIGHT");
    expect(outcome.document?.id).toBe("doc-held");
    expect(writeLeaseDocumentBytes).not.toHaveBeenCalled();
    expect(providerCalls()).toEqual([]);
  });

  it("makes one createDocument and one sendDocument for a double submit", async () => {
    let first = true;
    createDocumentRow.mockImplementation(async () => {
      if (first) {
        first = false;
        return makeRow();
      }
      throw new DocumentInFlightError();
    });
    loadOpenDocument.mockResolvedValue(makeRow({ status: "sending" }));

    const [a, b] = await Promise.all([
      createAndSend(sendInput()),
      createAndSend(sendInput()),
    ]);

    expect(client.createDocument).toHaveBeenCalledTimes(1);
    expect(client.sendDocument).toHaveBeenCalledTimes(1);
    const codes = [a, b].map((o) => (o.ok ? "ok" : o.code)).sort();
    expect(codes).toEqual(["DOCUMENT_IN_FLIGHT", "ok"]);
  });
});

describe("createAndSend: the happy path the provider sees", () => {
  it("stores the row, then the bytes, then creates and sends", async () => {
    const outcome = await createAndSend(sendInput());
    expect(outcome.ok).toBe(true);

    expect(createDocumentRow).toHaveBeenCalledWith(
      expect.objectContaining({
        leaseId: "lease-1",
        ownerId: "owner-1",
        kind: "agreement",
        source: "generated",
        pageCount: 2,
      }),
    );
    expect(writeLeaseDocumentBytes).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: "doc-1", column: "source" }),
    );
    expect(providerCalls()).toEqual(["createDocument", "sendDocument"]);
  });

  it("uses the deterministic key of the row, the attempt and the step", async () => {
    await createAndSend(sendInput());
    expect(client.createDocument.mock.calls[0]![0].idempotencyKey).toBe(
      documentIdempotencyKey("doc-1", 1, "create"),
    );
    expect(client.createDocument.mock.calls[0]![0].idempotencyKey).toBe(
      "rentular-doc-doc-1-1-create",
    );
    expect(client.sendDocument.mock.calls[0]![0].idempotencyKey).toBe(
      "rentular-doc-doc-1-1-send",
    );
  });

  it("orders the signers from zero, tenants before the landlord, fields on real pages", async () => {
    await createAndSend(sendInput());
    const metadata = client.createDocument.mock.calls[0]![0].metadata;
    expect(metadata.name).toBe(DOC_NAME);
    expect(metadata.signers.map((s: { order: number }) => s.order)).toEqual([0, 1]);
    expect(metadata.signers.map((s: { key: string }) => s.key)).toEqual([
      "tenant-0",
      "landlord",
    ]);
    for (const field of metadata.fields) {
      expect(field.page).toBeGreaterThanOrEqual(1);
      expect(field.page).toBeLessThanOrEqual(2);
    }
  });

  it("marks the row sending before the send call, so the stamp survives a hang", async () => {
    await createAndSend(sendInput());
    expect(markSending).toHaveBeenCalledTimes(1);
    expect(markSending.mock.invocationCallOrder[0]!).toBeLessThan(
      client.sendDocument.mock.invocationCallOrder[0]!,
    );
  });

  it("leaves a 202 sending row as sending with the provider id stored", async () => {
    const outcome = await createAndSend(sendInput());
    if (!outcome.ok) throw new Error(`expected success, got ${outcome.code}`);
    expect(markProviderDraft).toHaveBeenCalledWith("doc-1", "hs-doc-1");
    expect(outcome.document.status).toBe("sending");
    expect(outcome.document.providerDocumentId).toBe("hs-doc-1");
    expect(markSendFailed).not.toHaveBeenCalled();
  });

  it("stops before the send when the row is no longer a draft", async () => {
    markSending.mockResolvedValue(false);
    const outcome = await createAndSend(sendInput());
    expect(outcome).toMatchObject({ ok: false, code: "INVALID_STATE" });
    expect(client.sendDocument).not.toHaveBeenCalled();
  });

  it("closes the row and reports failure when the byte write throws", async () => {
    writeLeaseDocumentBytes.mockRejectedValue(new Error("packet too large"));
    const outcome = await createAndSend(sendInput());
    expect(outcome).toMatchObject({ ok: false, code: "failed" });
    expect(markVoidedLocally).toHaveBeenCalledWith("doc-1");
    expect(providerCalls()).toEqual([]);
  });
});

describe("createAndSend: a dead or absent connection is not a send failure", () => {
  it("leaves the row a draft when there is no connection at the create step", async () => {
    connection = "not_connected";
    const outcome = await createAndSend(sendInput());
    expect(outcome).toMatchObject({ ok: false, code: "NOT_CONNECTED" });
    expect(markSendFailed).not.toHaveBeenCalled();
    expect(returnToDraft).not.toHaveBeenCalled();
    if (outcome.ok) throw new Error("expected a refusal");
    expect(outcome.document?.status).toBe("draft");
    expect(outcome.document?.attempt).toBe(1);
    expect(outcome.document?.errorCode).toBeNull();
  });

  it("hands a sending row back to draft when the key dies at the send step", async () => {
    client.sendDocument.mockRejectedValue(new HolosignApiError(401, "UNAUTHORIZED"));
    const outcome = await createAndSend(sendInput());
    expect(outcome).toMatchObject({ ok: false, code: "RECONNECT_REQUIRED" });
    expect(returnToDraft).toHaveBeenCalledWith("doc-1");
    expect(markSendFailed).not.toHaveBeenCalled();
    if (outcome.ok) throw new Error("expected a refusal");
    expect(outcome.document?.status).toBe("draft");
    expect(outcome.document?.errorCode).toBeNull();
    expect(outcome.document?.attempt).toBe(1);
  });
});

describe("createAndSend: a definite refusal is stored with its own code", () => {
  it("stores a 402 as QUOTA_EXCEEDED", async () => {
    client.sendDocument.mockRejectedValue(new HolosignApiError(402, "QUOTA_EXCEEDED"));
    const outcome = await createAndSend(sendInput());
    expect(outcome).toMatchObject({ ok: false, code: "QUOTA_EXCEEDED" });
    expect(markSendFailed).toHaveBeenCalledWith("doc-1", "QUOTA_EXCEEDED", null);
  });

  it("stores a 429 as RATE_LIMITED with the moment it may be tried again", async () => {
    client.sendDocument.mockRejectedValue(new HolosignApiError(429, "RATE_LIMITED", 300));
    const outcome = await createAndSend(sendInput());
    expect(outcome).toMatchObject({ ok: false, code: "RATE_LIMITED", retryAfterMinutes: 5 });
    const call = markSendFailed.mock.calls[0];
    if (!call) throw new Error("the failure was never stored");
    const [, code, retryAfterAt] = call;
    expect(code).toBe("RATE_LIMITED");
    expect(retryAfterAt).toBeInstanceOf(Date);
  });

  it("stores a 400 under its own code", async () => {
    client.sendDocument.mockRejectedValue(new HolosignApiError(400, "VALIDATION_ERROR"));
    const outcome = await createAndSend(sendInput());
    expect(outcome).toMatchObject({ ok: false, code: "VALIDATION_ERROR" });
    expect(markSendFailed).toHaveBeenCalledWith("doc-1", "VALIDATION_ERROR", null);
  });

  it("stores a 403 at the create step as SEND_FORBIDDEN, never as FORBIDDEN", async () => {
    client.createDocument.mockRejectedValue(new HolosignApiError(403, "FORBIDDEN"));
    const outcome = await createAndSend(sendInput());
    expect(outcome).toMatchObject({ ok: false, code: "SEND_FORBIDDEN" });
    expect(markSendFailed).toHaveBeenCalledWith("doc-1", "SEND_FORBIDDEN", null);
    expect(client.sendDocument).not.toHaveBeenCalled();
  });

  it("stores a 403 at the send step as SEND_FORBIDDEN and lets attempt two go out", async () => {
    client.sendDocument.mockRejectedValue(new HolosignApiError(403, "FORBIDDEN"));
    await createAndSend(sendInput());
    expect(markSendFailed).toHaveBeenCalledWith("doc-1", "SEND_FORBIDDEN", null);

    client.sendDocument.mockResolvedValue(providerDocument("sending"));
    client.createDocument.mockClear();
    reopenForResend.mockResolvedValue(2);
    const failed = makeRow({
      status: "send_failed",
      errorCode: "SEND_FORBIDDEN",
      openSlot: null,
      providerDocumentId: null,
    });
    const again = await resendDocument(failed);
    expect(again.ok).toBe(true);
    expect(client.createDocument.mock.calls[0]![0].idempotencyKey).toBe(
      "rentular-doc-doc-1-2-create",
    );
    expect(client.sendDocument.mock.calls.at(-1)![0].idempotencyKey).toBe(
      "rentular-doc-doc-1-2-send",
    );
  });
});

describe("createAndSend: an undecided outcome is left for the reconciler", () => {
  for (const [label, err] of [
    ["a 409 INVALID_STATE", new HolosignApiError(409, "INVALID_STATE")],
    ["a 409 IDEMPOTENCY_IN_PROGRESS", new HolosignApiError(409, "IDEMPOTENCY_IN_PROGRESS")],
    ["a 500", new HolosignApiError(500, "INTERNAL_ERROR")],
  ] as Array<[string, HolosignApiError]>) {
    it(`leaves the row sending on ${label}`, async () => {
      client.sendDocument.mockRejectedValue(err);
      const outcome = await createAndSend(sendInput());
      expect(outcome.ok).toBe(false);
      if (outcome.ok) throw new Error("expected a refusal");
      expect(outcome.code).toBe(err.status === 500 ? "INTERNAL_ERROR" : err.code);
      expect(markSendFailed).not.toHaveBeenCalled();
      expect(markProviderGone).not.toHaveBeenCalled();
      expect(outcome.document?.status).toBe("sending");
    });
  }

  it("leaves a timed-out send as sending", async () => {
    client.sendDocument.mockRejectedValue(new Error("The operation was aborted due to timeout"));
    const outcome = await createAndSend(sendInput());
    expect(outcome).toMatchObject({ ok: false, code: "failed" });
    expect(markSendFailed).not.toHaveBeenCalled();
    if (outcome.ok) throw new Error("expected a refusal");
    expect(outcome.document?.status).toBe("sending");
  });

  it("leaves a timed-out create as a draft with its bytes and its attempt", async () => {
    client.createDocument.mockRejectedValue(
      new Error("The operation was aborted due to timeout"),
    );
    const outcome = await createAndSend(sendInput());
    expect(outcome).toMatchObject({ ok: false, code: "failed" });
    expect(markSendFailed).not.toHaveBeenCalled();
    expect(markSending).not.toHaveBeenCalled();
    if (outcome.ok) throw new Error("expected a refusal");
    expect(outcome.document?.status).toBe("draft");
    expect(outcome.document?.attempt).toBe(1);
    expect(writeLeaseDocumentBytes).toHaveBeenCalled();
  });

  it("keeps the request timeout under the reconciler's grace", () => {
    expect(HOLOSIGN_REQUEST_TIMEOUT_MS / 1000).toBeLessThan(SEND_CONFIRM_GRACE_SECONDS);
  });
});

describe("the provider does not have the document", () => {
  const notFound = () => new HolosignApiError(404, "NOT_FOUND");

  it("closes the row on a 404 from sendDocument and frees the slot", async () => {
    client.sendDocument.mockRejectedValue(notFound());
    const outcome = await createAndSend(sendInput());
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("expected a refusal");
    expect(outcome.code).toBe("PROVIDER_DOCUMENT_GONE");
    expect(markProviderGone).toHaveBeenCalledWith("doc-1");
    expect(markSendFailed).not.toHaveBeenCalled();
    expect(outcome.document?.status).toBe("send_failed");
    expect(outcome.document?.errorCode).toBe("PROVIDER_DOCUMENT_GONE");
    expect(outcome.document?.openSlot).toBeNull();
    expect(providerCalls()).toEqual(["createDocument", "sendDocument"]);
  });

  it("lets the lease be sent again once the gone row is closed", async () => {
    client.sendDocument.mockRejectedValueOnce(notFound());
    await createAndSend(sendInput());
    client.sendDocument.mockResolvedValue(providerDocument("sending"));
    const second = await createAndSend(sendInput());
    expect(second.ok).toBe(true);
  });

  it("closes the row on a 404 from a resend of a stored draft", async () => {
    client.sendDocument.mockRejectedValue(notFound());
    const row = makeRow({ providerDocumentId: "hs-old-account" });
    const outcome = await resendDocument(row);
    expect(outcome).toMatchObject({ ok: false, code: "PROVIDER_DOCUMENT_GONE" });
    expect(markProviderGone).toHaveBeenCalledWith("doc-1");
    expect(markSendFailed).not.toHaveBeenCalled();
  });

  it("closes the row on a 404 from voidDocument and claims no withdrawal", async () => {
    client.voidDocument.mockRejectedValue(notFound());
    const row = makeRow({ status: "sent", providerDocumentId: "hs-doc-1" });
    const outcome = await withdrawDocument(row);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("expected a refusal");
    expect(outcome.code).toBe("PROVIDER_DOCUMENT_GONE");
    expect(markProviderGone).toHaveBeenCalledWith("doc-1");
    expect(markVoidedLocally).not.toHaveBeenCalled();
    expect(outcome.document?.openSlot).toBeNull();
  });
});

describe("resendDocument: the same bytes, the same keys", () => {
  it("keeps the attempt on a draft and never rebuilds the document", async () => {
    const outcome = await resendDocument(makeRow());
    expect(outcome.ok).toBe(true);
    expect(reopenForResend).not.toHaveBeenCalled();
    expect(readLeaseDocumentBytes).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: "doc-1", leaseId: "lease-1", column: "source" }),
    );
    expect(client.createDocument.mock.calls[0]![0].idempotencyKey).toBe(
      "rentular-doc-doc-1-1-create",
    );
    expect(client.sendDocument.mock.calls[0]![0].idempotencyKey).toBe(
      "rentular-doc-doc-1-1-send",
    );
    expect(client.createDocument.mock.calls[0]![0].pdf.equals(SOURCE_PDF())).toBe(true);
  });

  it("skips the create when the row already carries a provider document id", async () => {
    await resendDocument(makeRow({ providerDocumentId: "hs-doc-1" }));
    expect(client.createDocument).not.toHaveBeenCalled();
    expect(client.sendDocument).toHaveBeenCalledTimes(1);
  });

  it("checks the stored anchors against the row's own page count", async () => {
    const tooFar = makeRow({ anchors: [anchor("tenant-0", 3)], pageCount: 2 });
    const refused = await resendDocument(tooFar);
    expect(refused).toMatchObject({ ok: false, code: "VALIDATION_ERROR" });
    expect(providerCalls()).toEqual([]);

    const fits = makeRow({ anchors: [anchor("tenant-0", 3)], pageCount: 3 });
    const accepted = await resendDocument(fits);
    expect(accepted.ok).toBe(true);
  });

  it("refuses a row whose page count is missing", async () => {
    const outcome = await resendDocument(makeRow({ pageCount: null } as never));
    expect(outcome).toMatchObject({ ok: false, code: "VALIDATION_ERROR" });
    expect(providerCalls()).toEqual([]);
  });

  it("refuses a draft with no stored bytes before it touches the slot", async () => {
    const outcome = await resendDocument(makeRow({ sourcePdfSha256: null }));
    expect(outcome).toMatchObject({ ok: false, code: "INVALID_STATE" });
    expect(reopenForResend).not.toHaveBeenCalled();
    expect(providerCalls()).toEqual([]);
  });

  it("refuses a send_failed row whose bytes markProviderGone dropped", async () => {
    const gone = makeRow({
      status: "send_failed",
      errorCode: "PROVIDER_DOCUMENT_GONE",
      openSlot: null,
      sourcePdfSha256: null,
      providerDocumentId: "hs-doc-1",
    });
    const outcome = await resendDocument(gone);
    expect(outcome).toMatchObject({ ok: false, code: "INVALID_STATE" });
    expect(reopenForResend).not.toHaveBeenCalled();
    expect(providerCalls()).toEqual([]);
  });

  it("takes the slot again and counts the attempt up for a stored send_failed row", async () => {
    reopenForResend.mockResolvedValue(2);
    const outcome = await resendDocument(
      makeRow({ status: "send_failed", errorCode: "QUOTA_EXCEEDED", openSlot: null }),
    );
    expect(outcome.ok).toBe(true);
    expect(reopenForResend).toHaveBeenCalledWith("doc-1", "lease-1", "agreement");
    expect(reopenForResend.mock.invocationCallOrder[0]!).toBeLessThan(
      client.createDocument.mock.invocationCallOrder[0]!,
    );
    expect(client.createDocument.mock.calls[0]![0].idempotencyKey).toBe(
      "rentular-doc-doc-1-2-create",
    );
    expect(client.sendDocument.mock.calls[0]![0].idempotencyKey).toBe(
      "rentular-doc-doc-1-2-send",
    );
  });

  it("returns DOCUMENT_IN_FLIGHT when the slot was taken in the meantime", async () => {
    reopenForResend.mockRejectedValue(new DocumentInFlightError());
    loadOpenDocument.mockResolvedValue(makeRow({ id: "doc-other", status: "sent" }));
    const outcome = await resendDocument(makeRow({ status: "send_failed", openSlot: null }));
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("expected a refusal");
    expect(outcome.code).toBe("DOCUMENT_IN_FLIGHT");
    expect(outcome.document?.id).toBe("doc-other");
    expect(providerCalls()).toEqual([]);
  });

  it("returns INVALID_STATE when the reopen matched no row", async () => {
    reopenForResend.mockResolvedValue(0);
    const outcome = await resendDocument(makeRow({ status: "send_failed", openSlot: null }));
    expect(outcome).toMatchObject({ ok: false, code: "INVALID_STATE" });
    expect(providerCalls()).toEqual([]);
  });

  for (const status of [
    "completed",
    "voided",
    "expired",
    "sending",
    "sent",
    "partially_signed",
  ] as const) {
    it(`refuses a resend of a ${status} row without a provider call`, async () => {
      const outcome = await resendDocument(makeRow({ status }));
      expect(outcome).toMatchObject({ ok: false, code: "INVALID_STATE" });
      expect(providerCalls()).toEqual([]);
      expect(reopenForResend).not.toHaveBeenCalled();
    });
  }
});

describe("withdrawDocument: a document that is out for signature", () => {
  for (const status of ["sending", "sent", "partially_signed"] as const) {
    it(`voids a ${status} document with the void key and applies the answer`, async () => {
      const row = makeRow({ status, providerDocumentId: "hs-doc-1", attempt: 2 });
      const outcome = await withdrawDocument(row);
      expect(outcome.ok).toBe(true);
      expect(client.voidDocument).toHaveBeenCalledWith({
        documentId: "hs-doc-1",
        idempotencyKey: "rentular-doc-doc-1-2-void",
      });
      expect(applyProviderDocument).toHaveBeenCalled();
      if (!outcome.ok) throw new Error("expected success");
      expect(outcome.document.status).toBe("voided");
    });
  }

  for (const [label, err] of [
    ["a 403", new HolosignApiError(403, "FORBIDDEN")],
    ["a 409", new HolosignApiError(409, "INVALID_STATE")],
    ["a 500", new HolosignApiError(500, "INTERNAL_ERROR")],
    ["a timeout", new Error("aborted")],
  ] as Array<[string, Error]>) {
    it(`leaves the row alone on ${label} from the void`, async () => {
      client.voidDocument.mockRejectedValue(err);
      const row = makeRow({ status: "sent", providerDocumentId: "hs-doc-1" });
      const outcome = await withdrawDocument(row);
      expect(outcome.ok).toBe(false);
      expect(markVoidedLocally).not.toHaveBeenCalled();
      expect(markProviderGone).not.toHaveBeenCalled();
      expect(applyProviderDocument).not.toHaveBeenCalled();
    });
  }

  it("returns the connection code and leaves the row when the key is dead", async () => {
    client.voidDocument.mockRejectedValue(new HolosignApiError(401, "UNAUTHORIZED"));
    const outcome = await withdrawDocument(
      makeRow({ status: "sent", providerDocumentId: "hs-doc-1" }),
    );
    expect(outcome).toMatchObject({ ok: false, code: "RECONNECT_REQUIRED" });
    expect(markVoidedLocally).not.toHaveBeenCalled();
  });
});

describe("withdrawDocument: discarding a stored draft", () => {
  it("closes a draft that never reached the provider, with no provider call", async () => {
    const outcome = await withdrawDocument(makeRow());
    expect(outcome.ok).toBe(true);
    expect(providerCalls()).toEqual([]);
    expect(markVoidedLocally).toHaveBeenCalledWith("doc-1");
  });

  it("closes a draft whose bytes were never stored", async () => {
    const outcome = await withdrawDocument(makeRow({ sourcePdfSha256: null }));
    expect(outcome.ok).toBe(true);
    expect(providerCalls()).toEqual([]);
    expect(markVoidedLocally).toHaveBeenCalledWith("doc-1");
    if (!outcome.ok) throw new Error("expected success");
    expect(outcome.document.openSlot).toBeNull();
  });

  it("reads the provider first, then voids a provider draft and closes locally", async () => {
    client.getDocument.mockResolvedValue(providerDocument("draft"));
    const outcome = await withdrawDocument(makeRow({ providerDocumentId: "hs-doc-1" }));
    expect(outcome.ok).toBe(true);
    expect(providerCalls()).toEqual(["getDocument", "voidDocument"]);
    expect(markVoidedLocally).toHaveBeenCalledWith("doc-1");
  });

  it("closes locally even when the provider refuses to void a draft", async () => {
    client.getDocument.mockResolvedValue(providerDocument("send_failed"));
    client.voidDocument.mockRejectedValue(new HolosignApiError(409, "INVALID_STATE"));
    const outcome = await withdrawDocument(makeRow({ providerDocumentId: "hs-doc-1" }));
    expect(outcome.ok).toBe(true);
    expect(markVoidedLocally).toHaveBeenCalledWith("doc-1");
  });

  it("closes locally when the void call times out", async () => {
    client.voidDocument.mockRejectedValue(new Error("aborted"));
    const outcome = await withdrawDocument(makeRow({ providerDocumentId: "hs-doc-1" }));
    expect(outcome.ok).toBe(true);
    expect(markVoidedLocally).toHaveBeenCalledWith("doc-1");
  });

  it("applies the provider status and refuses when the document already went out", async () => {
    client.getDocument.mockResolvedValue(providerDocument("sent"));
    const outcome = await withdrawDocument(makeRow({ providerDocumentId: "hs-doc-1" }));
    expect(outcome).toMatchObject({ ok: false, code: "INVALID_STATE" });
    expect(client.voidDocument).not.toHaveBeenCalled();
    expect(applyProviderDocument).toHaveBeenCalled();
    expect(markVoidedLocally).not.toHaveBeenCalled();
  });

  it("closes locally when the connected account has no such document", async () => {
    client.getDocument.mockRejectedValue(new HolosignApiError(404, "NOT_FOUND"));
    const outcome = await withdrawDocument(makeRow({ providerDocumentId: "hs-doc-1" }));
    expect(outcome.ok).toBe(true);
    expect(client.voidDocument).not.toHaveBeenCalled();
    expect(markVoidedLocally).toHaveBeenCalledWith("doc-1");
    expect(markProviderGone).not.toHaveBeenCalled();
  });

  it("leaves the draft untouched when the read cannot be made", async () => {
    connection = "not_connected";
    const outcome = await withdrawDocument(makeRow({ providerDocumentId: "hs-doc-1" }));
    expect(outcome).toMatchObject({ ok: false, code: "NOT_CONNECTED" });
    expect(markVoidedLocally).not.toHaveBeenCalled();

    connection = "connected";
    client.getDocument.mockRejectedValue(new HolosignApiError(500, "INTERNAL_ERROR"));
    const second = await withdrawDocument(makeRow({ providerDocumentId: "hs-doc-1" }));
    expect(second).toMatchObject({ ok: false, code: "INTERNAL_ERROR" });
    expect(markVoidedLocally).not.toHaveBeenCalled();
  });

  for (const status of ["completed", "voided", "expired", "send_failed"] as const) {
    it(`refuses to withdraw a ${status} row`, async () => {
      const outcome = await withdrawDocument(makeRow({ status }));
      expect(outcome).toMatchObject({ ok: false, code: "INVALID_STATE" });
      expect(providerCalls()).toEqual([]);
    });
  }

  it("lets the lease be sent again after a discard", async () => {
    await withdrawDocument(makeRow());
    const outcome = await createAndSend(sendInput());
    expect(outcome.ok).toBe(true);
  });
});

describe("the hard rules this module shares with the rest of the phase", () => {
  it("routes every provider call through withLandlordClient", async () => {
    await createAndSend(sendInput());
    expect(withLandlordClient).toHaveBeenCalledTimes(2);
    for (const call of withLandlordClient.mock.calls) {
      expect(call[0]).toBe("owner-1");
    }
  });

  it("forwards the client seam it was given", async () => {
    const makeClient = vi.fn();
    await createAndSend({ ...sendInput(), deps: { makeClient } } as never);
    expect(withLandlordClient.mock.calls[0]![2]).toMatchObject({ makeClient });
  });

  it("never hands an error object to a console call", async () => {
    client.sendDocument.mockRejectedValue(new HolosignApiError(402, "QUOTA_EXCEEDED"));
    await createAndSend(sendInput());
    client.createDocument.mockRejectedValue(new Error("boom"));
    await createAndSend(sendInput());
    expect(consoleArgs.length).toBeGreaterThan(0);
    for (const arg of consoleArgs) {
      expect(arg).not.toBeInstanceOf(Error);
    }
  });
});
