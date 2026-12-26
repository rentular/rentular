/**
 * The reconciler, which is what makes a completed document arrive without any
 * webhook at all.
 *
 * Everything here runs against a fake store that honours the three rules the
 * real one enforces: the batch order (never reconciled first, then oldest
 * reconciled), the unique open slot per lease and kind, and the `%PDF-` guard
 * on the completed bytes. The provider is a pair of mock functions behind a
 * fake `withLandlordClient`, and `sendEmail` is mocked so no transport is ever
 * built.
 *
 * What is pinned:
 *
 * 1. A `sent` row the provider calls `completed` finishes in one run, with the
 *    very Buffer the download returned stored once.
 * 2. Nothing closes a row but a 404 carrying NOT_FOUND. A 403, a 500 and a
 *    timeout leave it exactly where it was.
 * 3. Every row the run looked at is touched, so a backlog larger than the
 *    batch rotates instead of starving its tail.
 * 4. The completed PDF reaches each signer once, with a bounded number of
 *    retries per signer, and one rejected address never makes the others
 *    receive it again.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

vi.mock("../../lib/email", () => ({
  sendEmail: vi.fn(async () => undefined),
}));

import {
  reconcileDocument,
  runReconciliation,
  deliverCompleted,
  propertyLabelFrom,
  RECONCILE_BATCH,
  HOLOSIGN_RECONCILE_CONCURRENCY,
  type ReconcileDeps,
  type ReconcileStore,
  type ProviderDocumentReport,
} from "../../services/holosignReconcile";
import {
  COMPLETED_DELIVERY_MAX_ATTEMPTS,
  DocumentInFlightError,
  NON_TERMINAL_STATUSES,
  ORPHAN_DRAFT_GRACE_SECONDS,
  nextStatus,
  toDocumentView,
  type DocumentSigner,
  type LeaseDocumentRow,
} from "../../lib/leaseDocuments";
import { HolosignApiError } from "../../lib/holosign";
import { LEASE_DOCUMENT_MAX_BYTES } from "@rentular/db";

/** Real enough: the store and the service both check the first five bytes. */
const PDF = Buffer.from("%PDF-1.7 a signed lease", "ascii");

const SERVICE_SOURCE = readFileSync(
  join(__dirname, "..", "..", "services", "holosignReconcile.ts"),
  "utf8",
);

const T0 = new Date("2026-12-10T12:00:00Z");

function signer(over: Partial<DocumentSigner> = {}): DocumentSigner {
  return {
    signerKey: "tenant-0",
    role: "tenant",
    name: "Tenant One",
    email: "tenant1@example.com",
    order: 1,
    signedAt: null,
    deliveredAt: null,
    deliveryAttempts: 0,
    lastDeliveryAttemptAt: null,
    ...over,
  };
}

let seq = 0;

function makeRow(over: Partial<LeaseDocumentRow> = {}): LeaseDocumentRow {
  seq += 1;
  const id = over.id ?? `doc-${seq}`;
  const leaseId = over.leaseId ?? `lease-${seq}`;
  const kind = over.kind ?? "agreement";
  const base: LeaseDocumentRow = {
    id,
    leaseId,
    ownerId: "owner-A",
    kind,
    source: "generated",
    status: "sent",
    attempt: 1,
    providerDocumentId: `prov-${seq}`,
    language: "nl",
    inputs: { premises: { addressLines: ["Kerkstraat 1", "9000 Gent"] } },
    signers: [
      signer(),
      signer({
        signerKey: "landlord",
        role: "landlord",
        name: "Land Lord",
        email: "landlord@example.com",
        order: 2,
      }),
    ],
    anchors: [],
    pageCount: 3,
    openSlot: `${leaseId}:${kind}`,
    sendRequestedAt: null,
    errorCode: null,
    retryAfterAt: null,
    sourcePdfSha256: "a".repeat(64),
    sentAt: new Date("2026-12-01T10:00:00Z"),
    expiresAt: null,
    completedAt: null,
    completedPdfBytes: null,
    completedPdfSha256: null,
    completedDeliveredAt: null,
    lastReconciledAt: null,
    createdAt: new Date("2026-12-01T09:00:00Z"),
    updatedAt: new Date("2026-12-01T09:00:00Z"),
  };
  return { ...base, ...over };
}

function providerDoc(over: Partial<ProviderDocumentReport> = {}): ProviderDocumentReport {
  return {
    id: "prov-1",
    name: "Huurovereenkomst",
    status: "completed",
    created_at: "2026-12-01T09:00:00.000Z",
    sent_at: "2026-12-01T10:00:00.000Z",
    completed_at: "2026-12-10T11:30:00.000Z",
    expires_at: null,
    signers: [
      { id: "s1", name: "Tenant One", email: "tenant1@example.com", signed_at: "2026-12-10T11:00:00.000Z" },
      { id: "s2", name: "Land Lord", email: "landlord@example.com", signed_at: "2026-12-10T11:30:00.000Z" },
    ],
    ...over,
  };
}

const clone = (row: LeaseDocumentRow): LeaseDocumentRow => ({
  ...row,
  signers: row.signers ? row.signers.map((s) => ({ ...s })) : null,
});

const isTerminalStatus = (status: string): boolean =>
  ["completed", "voided", "expired", "send_failed"].includes(status);

/** A store with the real one's ordering, slot uniqueness and byte guard. */
function makeStore(seed: LeaseDocumentRow[] = []) {
  const rows = new Map<string, LeaseDocumentRow>();
  for (const row of seed) rows.set(row.id, clone(row));
  const completedBytes = new Map<string, Buffer>();
  const sourceDigests = new Map<string, string | null>();
  for (const row of seed) sourceDigests.set(row.id, row.sourcePdfSha256);

  const slotTaken = (slot: string): boolean =>
    [...rows.values()].some((r) => r.openSlot === slot);

  const patch = (id: string, change: Partial<LeaseDocumentRow>): LeaseDocumentRow => {
    const row = rows.get(id);
    if (!row) throw new Error(`no such row ${id}`);
    const next = { ...row, ...change };
    rows.set(id, next);
    return clone(next);
  };

  return {
    rows,
    completedBytes,
    get: (id: string): LeaseDocumentRow => {
      const row = rows.get(id);
      if (!row) throw new Error(`no such row ${id}`);
      return clone(row);
    },
    /** Test-only, to prove a closed row frees its lease for a new send. */
    createDocumentRow: (p: { leaseId: string; kind: "agreement" | "key_receipt" }) => {
      const slot = `${p.leaseId}:${p.kind}`;
      if (slotTaken(slot)) throw new DocumentInFlightError();
      const row = makeRow({ leaseId: p.leaseId, kind: p.kind, status: "draft", openSlot: slot });
      rows.set(row.id, row);
      return clone(row);
    },

    listNonTerminalDocuments: vi.fn(async (limit: number) =>
      [...rows.values()]
        .filter((r) => (NON_TERMINAL_STATUSES as readonly string[]).includes(r.status))
        .sort((a, b) => {
          const at = a.lastReconciledAt ? a.lastReconciledAt.getTime() : -1;
          const bt = b.lastReconciledAt ? b.lastReconciledAt.getTime() : -1;
          if (at !== bt) return at - bt;
          return a.createdAt.getTime() - b.createdAt.getTime();
        })
        .slice(0, limit)
        .map(clone),
    ),

    listUndeliveredCompleted: vi.fn(async (limit: number) =>
      [...rows.values()]
        .filter((r) => r.status === "completed" && r.completedDeliveredAt === null)
        .sort((a, b) => (a.completedAt?.getTime() ?? 0) - (b.completedAt?.getTime() ?? 0))
        .slice(0, limit)
        .map(clone),
    ),

    applyProviderDocument: vi.fn(async (row: LeaseDocumentRow, doc: ProviderDocumentReport) => {
      const stored = row.signers ?? [];
      const byEmail = new Map(doc.signers.map((s) => [s.email.trim().toLowerCase(), s] as const));
      const signers = stored.map((s) => {
        const match = byEmail.get(s.email.trim().toLowerCase());
        return match ? { ...s, signedAt: match.signed_at ?? s.signedAt ?? null } : s;
      });
      const status = nextStatus(row.status, doc.status, (row.completedPdfBytes ?? 0) > 0);
      return patch(row.id, {
        status,
        signers,
        sentAt: doc.sent_at ? new Date(doc.sent_at) : row.sentAt,
        expiresAt: doc.expires_at ? new Date(doc.expires_at) : row.expiresAt,
        openSlot: isTerminalStatus(status) ? null : row.openSlot,
      });
    }),

    returnToDraft: vi.fn(async (id: string) => {
      const row = rows.get(id);
      if (row && row.status === "sending") {
        patch(id, { status: "draft", errorCode: null, retryAfterAt: null });
      }
    }),

    markProviderGone: vi.fn(async (id: string) => {
      const row = rows.get(id);
      if (!row) return;
      if (!["draft", "sending", "sent", "partially_signed"].includes(row.status)) return;
      sourceDigests.set(id, null);
      patch(id, {
        status: "send_failed",
        errorCode: "PROVIDER_DOCUMENT_GONE",
        openSlot: null,
        retryAfterAt: null,
        sourcePdfSha256: null,
      });
    }),

    closeOrphanDrafts: vi.fn(async (now: Date) => {
      const cutoff = now.getTime() - ORPHAN_DRAFT_GRACE_SECONDS * 1000;
      let closed = 0;
      for (const row of [...rows.values()]) {
        if (row.status !== "draft") continue;
        if (row.sourcePdfSha256 !== null) continue;
        if (row.createdAt.getTime() > cutoff) continue;
        patch(row.id, { status: "voided", openSlot: null });
        closed += 1;
      }
      return closed;
    }),

    storeCompletedPdf: vi.fn(
      async (row: LeaseDocumentRow, bytes: Buffer, completedAt: Date) => {
        if (!Buffer.isBuffer(bytes) || !bytes.subarray(0, 5).equals(Buffer.from("%PDF-", "ascii"))) {
          throw new Error("A completed signing document must start with %PDF-.");
        }
        completedBytes.set(row.id, bytes);
        patch(row.id, {
          status: "completed",
          completedAt,
          openSlot: null,
          completedPdfBytes: bytes.length,
          completedPdfSha256: "b".repeat(64),
          sourcePdfSha256: null,
        });
      },
    ),

    recordSignerDelivery: vi.fn(
      async (id: string, signerKey: string, outcome: "delivered" | "failed", now: Date) => {
        const row = rows.get(id);
        if (!row) throw new Error(`no such row ${id}`);
        const stored = row.signers ?? [];
        if (!stored.some((s) => s.signerKey === signerKey)) return clone(row);
        const signers = stored.map((s) => {
          if (s.signerKey !== signerKey) return s;
          if (outcome === "delivered") return { ...s, deliveredAt: now.toISOString() };
          return {
            ...s,
            deliveryAttempts: (s.deliveryAttempts ?? 0) + 1,
            lastDeliveryAttemptAt: now.toISOString(),
          };
        });
        return patch(id, { signers });
      },
    ),

    markCompletedDelivered: vi.fn(async (id: string) => {
      patch(id, { completedDeliveredAt: new Date() });
    }),

    touchReconciled: vi.fn(async (id: string) => {
      patch(id, { lastReconciledAt: harnessClock.at });
    }),

    recordReconcileError: vi.fn(async (id: string, code: string) => {
      const row = rows.get(id);
      if (!row) return;
      if (!(NON_TERMINAL_STATUSES as readonly string[]).includes(row.status)) return;
      patch(id, { errorCode: code });
    }),
  };
}

/** One clock the fake store and the deps share, so touches are ordered. */
const harnessClock = { at: T0 };

/** The slice of the mail options these tests look at. */
interface SentMail {
  to: string;
  subject: string;
  body: string;
  ownerId?: string;
  attachments?: Array<{
    filename: string;
    content: Buffer | string;
    encoding?: "base64";
    contentType: string;
  }>;
}

function harness(seed: LeaseDocumentRow[] = []) {
  const store = makeStore(seed);
  harnessClock.at = T0;

  const docs = new Map<string, ProviderDocumentReport>();
  const getDocument = vi.fn(async (providerId: string) => {
    const doc = docs.get(providerId);
    return doc ?? providerDoc({ id: providerId, status: "sent", completed_at: null });
  });
  const downloadDocument = vi.fn(async () => PDF);
  const sendEmail = vi.fn(async (_options: SentMail) => undefined);
  const readBytes = vi.fn(
    async (p: { documentId: string }) => store.completedBytes.get(p.documentId) ?? null,
  );
  const ownerFailure = new Map<string, "NOT_CONNECTED" | "RECONNECT_REQUIRED">();

  const withLandlordClient = vi.fn(async (ownerId: string, fn: (c: unknown) => Promise<unknown>) => {
    const failure = ownerFailure.get(ownerId);
    if (failure) return { ok: false as const, code: failure };
    return { ok: true as const, value: await fn({ getDocument, downloadDocument }) };
  });

  const deps = {
    now: () => harnessClock.at,
    store: store as unknown as ReconcileStore,
    readBytes,
    sendEmail,
    withLandlordClient,
  } as unknown as ReconcileDeps;

  return {
    store,
    deps,
    docs,
    getDocument,
    downloadDocument,
    sendEmail,
    readBytes,
    ownerFailure,
    withLandlordClient,
    setNow: (at: Date) => {
      harnessClock.at = at;
    },
    advanceMinutes: (minutes: number) => {
      harnessClock.at = new Date(harnessClock.at.getTime() + minutes * 60_000);
    },
  };
}

function notFound(): HolosignApiError {
  return new HolosignApiError(404, "NOT_FOUND");
}

beforeEach(() => {
  seq = 0;
  vi.clearAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("reconcileDocument: the completed path", () => {
  it("finishes a sent row the provider calls completed, with no webhook involved", async () => {
    const row = makeRow({ status: "sent" });
    const h = harness([row]);
    h.docs.set("prov-1", providerDoc({ id: "prov-1" }));

    const outcome = await reconcileDocument(row, h.deps);

    expect(outcome).toMatchObject({ ok: true });
    expect(h.store.get(row.id).status).toBe("completed");
    expect(h.store.storeCompletedPdf).toHaveBeenCalledTimes(1);
    expect(h.store.completedBytes.get(row.id)).toEqual(PDF);
  });

  it("stores the very Buffer the download returned, %PDF- and all", async () => {
    const row = makeRow({ status: "sent" });
    const h = harness([row]);
    h.docs.set("prov-1", providerDoc({ id: "prov-1" }));
    const bytes = Buffer.from("%PDF-1.7 fresh bytes", "ascii");
    h.downloadDocument.mockResolvedValueOnce(bytes);

    await reconcileDocument(row, h.deps);

    const [, stored] = h.store.storeCompletedPdf.mock.calls[0];
    expect(Buffer.isBuffer(stored)).toBe(true);
    expect(stored).toBe(bytes);
    expect(stored.subarray(0, 5).toString("ascii")).toBe("%PDF-");
  });

  it("does not store bytes that are not a PDF, and leaves INVALID_UPLOAD behind", async () => {
    const row = makeRow({ status: "sent" });
    const h = harness([row]);
    h.docs.set("prov-1", providerDoc({ id: "prov-1" }));
    h.downloadDocument.mockResolvedValueOnce(Buffer.from("<html>sign in</html>", "ascii"));

    await reconcileDocument(row, h.deps);

    expect(h.store.storeCompletedPdf).not.toHaveBeenCalled();
    const after = h.store.get(row.id);
    expect(after.status).toBe("sent");
    expect(after.errorCode).toBe("INVALID_UPLOAD");
  });

  it("does not store bytes over the blob cap, and leaves FILE_TOO_LARGE behind", async () => {
    const row = makeRow({ status: "sent" });
    const h = harness([row]);
    h.docs.set("prov-1", providerDoc({ id: "prov-1" }));
    const huge = Buffer.concat([PDF, Buffer.alloc(LEASE_DOCUMENT_MAX_BYTES + 1 - PDF.length)]);
    h.downloadDocument.mockResolvedValueOnce(huge);

    await reconcileDocument(row, h.deps);

    expect(h.store.storeCompletedPdf).not.toHaveBeenCalled();
    const after = h.store.get(row.id);
    expect(after.status).toBe("sent");
    expect(after.errorCode).toBe("FILE_TOO_LARGE");
  });

  it("leaves a row untouched when the download says the file is not ready yet", async () => {
    const row = makeRow({ status: "sent" });
    const h = harness([row]);
    h.docs.set("prov-1", providerDoc({ id: "prov-1" }));
    h.downloadDocument.mockRejectedValueOnce(new HolosignApiError(409, "INVALID_STATE"));

    const outcome = await reconcileDocument(row, h.deps);

    expect(outcome).toMatchObject({ ok: true });
    expect(h.store.storeCompletedPdf).not.toHaveBeenCalled();
    expect(h.store.get(row.id).errorCode).toBeNull();
  });
});

describe("reconcileDocument: the other provider statuses", () => {
  it.each(["expired", "voided", "send_failed"] as const)("applies %s to the row", async (status) => {
    const row = makeRow({ status: "sent" });
    const h = harness([row]);
    h.docs.set("prov-1", providerDoc({ id: "prov-1", status, completed_at: null }));

    await reconcileDocument(row, h.deps);

    expect(h.store.get(row.id).status).toBe(status);
    expect(h.store.get(row.id).openSlot).toBeNull();
  });

  it("writes the signers' signing times on a partially signed document", async () => {
    const row = makeRow({ status: "sent" });
    const h = harness([row]);
    h.docs.set(
      "prov-1",
      providerDoc({
        id: "prov-1",
        status: "partially_signed",
        completed_at: null,
        signers: [
          { id: "s1", name: "Tenant One", email: "tenant1@example.com", signed_at: "2026-12-10T11:00:00.000Z" },
          { id: "s2", name: "Land Lord", email: "landlord@example.com", signed_at: null },
        ],
      }),
    );

    await reconcileDocument(row, h.deps);

    const after = h.store.get(row.id);
    expect(after.status).toBe("partially_signed");
    expect(after.signers?.[0].signedAt).toBe("2026-12-10T11:00:00.000Z");
    expect(after.signers?.[1].signedAt).toBeNull();
  });
});

describe("reconcileDocument: a send that never arrived", () => {
  it("returns a sending row the provider still calls a draft, keeping its bytes and attempt", async () => {
    const row = makeRow({
      status: "sending",
      attempt: 2,
      sendRequestedAt: new Date(T0.getTime() - 3 * 60_000),
    });
    const h = harness([row]);
    h.docs.set("prov-1", providerDoc({ id: "prov-1", status: "draft", completed_at: null, sent_at: null }));

    await reconcileDocument(row, h.deps);

    const after = h.store.get(row.id);
    expect(h.store.returnToDraft).toHaveBeenCalledWith(row.id);
    expect(after.status).toBe("draft");
    expect(after.attempt).toBe(2);
    expect(after.providerDocumentId).toBe("prov-1");
    expect(after.sourcePdfSha256).toBe("a".repeat(64));
  });

  it("leaves a sending row alone while the send call may still be on the wire", async () => {
    const row = makeRow({
      status: "sending",
      sendRequestedAt: new Date(T0.getTime() - 30_000),
    });
    const h = harness([row]);
    h.docs.set("prov-1", providerDoc({ id: "prov-1", status: "draft", completed_at: null, sent_at: null }));

    await reconcileDocument(row, h.deps);

    expect(h.store.returnToDraft).not.toHaveBeenCalled();
    expect(h.store.get(row.id).status).toBe("sending");
  });

  it("leaves a sending row alone when the provider also says sending", async () => {
    const row = makeRow({
      status: "sending",
      sendRequestedAt: new Date(T0.getTime() - 10 * 60_000),
    });
    const h = harness([row]);
    h.docs.set("prov-1", providerDoc({ id: "prov-1", status: "sending", completed_at: null, sent_at: null }));

    await reconcileDocument(row, h.deps);

    expect(h.store.returnToDraft).not.toHaveBeenCalled();
    expect(h.store.get(row.id).status).toBe("sending");
  });

  it("returns a sending row that never reached the provider at all, without a provider call", async () => {
    const row = makeRow({
      status: "sending",
      providerDocumentId: null,
      sendRequestedAt: new Date(T0.getTime() - 5 * 60_000),
    });
    const h = harness([row]);

    await reconcileDocument(row, h.deps);

    expect(h.getDocument).not.toHaveBeenCalled();
    expect(h.store.returnToDraft).toHaveBeenCalledWith(row.id);
    expect(h.store.get(row.id).status).toBe("draft");
    const logged = (console.log as unknown as { mock: { calls: unknown[][] } }).mock.calls
      .map((args) => String(args[0]))
      .filter((line) => line.includes("[Holosign]"));
    expect(logged).toHaveLength(1);
  });

  it("decides a return to draft only through shouldReturnToDraft", () => {
    expect(SERVICE_SOURCE).toContain("shouldReturnToDraft(");
    expect(SERVICE_SOURCE).not.toMatch(/status\s*===\s*"draft"/);
  });
});

describe("reconcileDocument: a document the connected account does not hold", () => {
  it.each(["sending", "sent", "partially_signed"] as const)(
    "closes a %s row on a 404 and frees the lease for a new send",
    async (status) => {
      const row = makeRow({ status, sendRequestedAt: new Date(T0.getTime() - 10 * 60_000) });
      const h = harness([row]);
      h.getDocument.mockRejectedValueOnce(notFound());

      await reconcileDocument(row, h.deps);

      expect(h.store.markProviderGone).toHaveBeenCalledWith(row.id);
      expect(h.downloadDocument).not.toHaveBeenCalled();
      const after = h.store.get(row.id);
      expect(after.status).toBe("send_failed");
      expect(after.errorCode).toBe("PROVIDER_DOCUMENT_GONE");
      expect(after.openSlot).toBeNull();
      expect(() => h.store.createDocumentRow({ leaseId: row.leaseId, kind: row.kind })).not.toThrow();
    },
  );

  it("logs the row, the lease and the code, and nothing else", async () => {
    const row = makeRow({ status: "sent" });
    const h = harness([row]);
    h.getDocument.mockRejectedValueOnce(notFound());

    await reconcileDocument(row, h.deps);

    const lines = (console.log as unknown as { mock: { calls: unknown[][] } }).mock.calls
      .map((args) => args.map(String).join(" "))
      .filter((line) => line.includes("PROVIDER_DOCUMENT_GONE"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(row.id);
    expect(lines[0]).toContain(row.leaseId);
  });

  it.each([
    ["a 403", new HolosignApiError(403, "FORBIDDEN")],
    ["a 500", new HolosignApiError(500, "INTERNAL_ERROR")],
    ["a timeout", Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" })],
  ])("leaves the row exactly as it was on %s", async (_label, err) => {
    const row = makeRow({ status: "sent" });
    const h = harness([row]);
    h.getDocument.mockRejectedValueOnce(err);

    await expect(reconcileDocument(row, h.deps)).rejects.toBeTruthy();

    expect(h.store.markProviderGone).not.toHaveBeenCalled();
    const after = h.store.get(row.id);
    expect(after.status).toBe("sent");
    expect(after.errorCode).toBeNull();
    expect(after.openSlot).toBe(row.openSlot);
  });
});

describe("runReconciliation: the batch", () => {
  it("sweeps orphan drafts once, before it takes its batch, and logs the count", async () => {
    const orphan = makeRow({
      status: "draft",
      providerDocumentId: null,
      sourcePdfSha256: null,
      createdAt: new Date(T0.getTime() - 20 * 60_000),
      openSlot: "lease-orphan:agreement",
      leaseId: "lease-orphan",
    });
    const h = harness([orphan]);

    await runReconciliation(h.deps);

    expect(h.store.closeOrphanDrafts).toHaveBeenCalledTimes(1);
    expect(h.store.get(orphan.id).status).toBe("voided");
    expect(() => h.store.createDocumentRow({ leaseId: "lease-orphan", kind: "agreement" })).not.toThrow();
    const lines = (console.log as unknown as { mock: { calls: unknown[][] } }).mock.calls
      .map((args) => args.map(String).join(" "))
      .filter((line) => line.includes("[HolosignReconcile]"));
    expect(lines.some((line) => line.includes("1"))).toBe(true);
  });

  it("leaves a fresh byte-less draft and an old draft that has bytes alone", async () => {
    const fresh = makeRow({
      status: "draft",
      providerDocumentId: null,
      sourcePdfSha256: null,
      createdAt: new Date(T0.getTime() - 60_000),
    });
    const old = makeRow({
      status: "draft",
      providerDocumentId: null,
      createdAt: new Date(T0.getTime() - 7 * 24 * 3600_000),
    });
    const h = harness([fresh, old]);

    await runReconciliation(h.deps);

    expect(h.store.get(fresh.id).status).toBe("draft");
    expect(h.store.get(old.id).status).toBe("draft");
  });

  it("still works through the batch when the orphan sweep throws", async () => {
    const row = makeRow({ status: "sent" });
    const h = harness([row]);
    h.docs.set("prov-1", providerDoc({ id: "prov-1" }));
    h.store.closeOrphanDrafts.mockRejectedValueOnce(new Error("sweep exploded"));

    await runReconciliation(h.deps);

    expect(h.store.get(row.id).status).toBe("completed");
    const logged = (console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    expect(logged.some((args) => args.map(String).join(" ").includes("sweep exploded"))).toBe(true);
  });

  it("takes at most the batch size, in the order the store returned", async () => {
    const rows = Array.from({ length: RECONCILE_BATCH + 10 }, (_, i) =>
      makeRow({ status: "sent", createdAt: new Date(T0.getTime() - (1000 - i) * 60_000) }),
    );
    const h = harness(rows);
    for (const row of rows) {
      h.docs.set(row.providerDocumentId!, providerDoc({ id: row.providerDocumentId!, status: "sent", completed_at: null }));
    }

    await runReconciliation(h.deps);

    expect(h.store.listNonTerminalDocuments).toHaveBeenCalledWith(RECONCILE_BATCH);
    expect(h.getDocument).toHaveBeenCalledTimes(RECONCILE_BATCH);
  });

  it("keeps going when one row throws", async () => {
    const bad = makeRow({ status: "sent", createdAt: new Date(T0.getTime() - 3600_000) });
    const good = makeRow({ status: "sent", createdAt: new Date(T0.getTime() - 1800_000) });
    const h = harness([bad, good]);
    h.docs.set(good.providerDocumentId!, providerDoc({ id: good.providerDocumentId! }));
    h.getDocument.mockImplementation(async (providerId: string) => {
      if (providerId === bad.providerDocumentId) throw new HolosignApiError(500, "INTERNAL_ERROR");
      return providerDoc({ id: providerId });
    });

    await runReconciliation(h.deps);

    expect(h.store.get(good.id).status).toBe("completed");
    expect(h.store.get(bad.id).status).toBe("sent");
  });

  it("skips the rest of an owner's rows when their connection needs reconnecting", async () => {
    const a1 = makeRow({ ownerId: "owner-A", status: "sent", createdAt: new Date(T0.getTime() - 4000_000) });
    const a2 = makeRow({ ownerId: "owner-A", status: "sent", createdAt: new Date(T0.getTime() - 3000_000) });
    const b1 = makeRow({ ownerId: "owner-B", status: "sent", createdAt: new Date(T0.getTime() - 2000_000) });
    const h = harness([a1, a2, b1]);
    h.ownerFailure.set("owner-A", "RECONNECT_REQUIRED");
    h.docs.set(b1.providerDocumentId!, providerDoc({ id: b1.providerDocumentId! }));

    await runReconciliation(h.deps);

    expect(h.store.get(a1.id).status).toBe("sent");
    expect(h.store.get(a2.id).status).toBe("sent");
    expect(h.store.get(b1.id).status).toBe("completed");
    const ownersAsked = h.withLandlordClient.mock.calls.map((args) => args[0]);
    expect(ownersAsked.filter((owner) => owner === "owner-A")).toHaveLength(1);
  });

  it("touches every row it looked at, including the failed, the skipped and the not ready", async () => {
    const failed = makeRow({ ownerId: "owner-A", status: "sent", createdAt: new Date(T0.getTime() - 5000_000) });
    const skipped = makeRow({ ownerId: "owner-B", status: "sent", createdAt: new Date(T0.getTime() - 4000_000) });
    const notReady = makeRow({ ownerId: "owner-C", status: "sent", createdAt: new Date(T0.getTime() - 3000_000) });
    const h = harness([failed, skipped, notReady]);
    h.ownerFailure.set("owner-B", "RECONNECT_REQUIRED");
    h.getDocument.mockImplementation(async (providerId: string) => {
      if (providerId === failed.providerDocumentId) throw new HolosignApiError(500, "INTERNAL_ERROR");
      return providerDoc({ id: providerId });
    });
    h.downloadDocument.mockRejectedValue(new HolosignApiError(409, "INVALID_STATE"));

    await runReconciliation(h.deps);

    const touched = h.store.touchReconciled.mock.calls.map((args) => args[0]);
    expect(touched).toContain(failed.id);
    expect(touched).toContain(skipped.id);
    expect(touched).toContain(notReady.id);
  });

  it("works through a backlog larger than the batch in turn, visiting each row once", async () => {
    const total = RECONCILE_BATCH * 2 + 50;
    const rows = Array.from({ length: total }, (_, i) =>
      makeRow({ status: "sent", createdAt: new Date(T0.getTime() - (total - i) * 60_000) }),
    );
    const h = harness(rows);
    h.getDocument.mockImplementation(async (providerId: string) =>
      providerDoc({ id: providerId, status: "sent", completed_at: null }),
    );

    const visits: string[][] = [];
    for (let run = 0; run < 3; run += 1) {
      h.store.touchReconciled.mockClear();
      h.advanceMinutes(15);
      await runReconciliation(h.deps);
      visits.push(h.store.touchReconciled.mock.calls.map((args) => String(args[0])));
    }

    const flat = visits.flat();
    // No row is visited twice before every row has been visited once.
    const firstPass = flat.slice(0, total);
    expect(new Set(firstPass).size).toBe(total);
    expect(new Set(flat).size).toBe(total);
  });

  it("runs one reconciliation at a time", async () => {
    const h = harness([makeRow({ status: "sent" })]);
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.store.closeOrphanDrafts.mockImplementationOnce(async () => {
      await gate;
      return 0;
    });

    const first = runReconciliation(h.deps);
    const second = await runReconciliation(h.deps);
    release();
    await first;

    expect(second.skipped).toBe(true);
    expect(h.store.closeOrphanDrafts).toHaveBeenCalledTimes(1);
    expect(HOLOSIGN_RECONCILE_CONCURRENCY).toBe(1);
  });
});

describe("deliverCompleted", () => {
  function completedRow(signers: DocumentSigner[], over: Partial<LeaseDocumentRow> = {}) {
    return makeRow({
      status: "completed",
      completedAt: new Date("2026-12-10T11:30:00Z"),
      completedPdfBytes: PDF.length,
      completedPdfSha256: "b".repeat(64),
      openSlot: null,
      sourcePdfSha256: null,
      signers,
      ...over,
    });
  }

  it("emails every signer once, with the completed PDF attached as base64", async () => {
    const row = completedRow([
      signer({ signerKey: "tenant-0", email: "tenant1@example.com", name: "Tenant One" }),
      signer({ signerKey: "landlord", role: "landlord", email: "landlord@example.com", name: "Land Lord", order: 2 }),
    ]);
    const h = harness([row]);
    h.store.completedBytes.set(row.id, PDF);

    await deliverCompleted(row, h.deps);

    expect(h.sendEmail).toHaveBeenCalledTimes(2);
    const first = h.sendEmail.mock.calls[0][0];
    expect(first.to).toBe("tenant1@example.com");
    expect(first.ownerId).toBe("owner-A");
    expect(first.subject).toContain("Kerkstraat 1");
    expect(first.body).toContain("Rentular");
    const attachments = first.attachments ?? [];
    expect(attachments).toHaveLength(1);
    expect(attachments[0].encoding).toBe("base64");
    expect(attachments[0].content).toBe(PDF.toString("base64"));
    expect(attachments[0].contentType).toBe("application/pdf");
  });

  it("writes each signer's result before the next signer is tried", async () => {
    const row = completedRow([
      signer({ signerKey: "tenant-0", email: "tenant1@example.com" }),
      signer({ signerKey: "landlord", role: "landlord", email: "landlord@example.com", order: 2 }),
    ]);
    const h = harness([row]);
    h.store.completedBytes.set(row.id, PDF);
    const order: string[] = [];
    h.sendEmail.mockImplementation(async (options: SentMail) => {
      order.push(`send:${options.to}`);
    });
    h.store.recordSignerDelivery.mockImplementation(async (id: string, key: string) => {
      order.push(`record:${key}`);
      return h.store.get(id);
    });

    await deliverCompleted(row, h.deps);

    expect(order).toEqual([
      "send:tenant1@example.com",
      "record:tenant-0",
      "send:landlord@example.com",
      "record:landlord",
    ]);
  });

  it("gives up on one rejected address without ever re-emailing the others", async () => {
    const row = completedRow([
      signer({ signerKey: "tenant-0", email: "tenant1@example.com" }),
      signer({ signerKey: "tenant-1", email: "bounces@example.com", name: "Tenant Two", order: 2 }),
      signer({ signerKey: "landlord", role: "landlord", email: "landlord@example.com", name: "Land Lord", order: 3 }),
    ]);
    const h = harness([row]);
    h.store.completedBytes.set(row.id, PDF);
    h.sendEmail.mockImplementation(async (options: SentMail) => {
      if (options.to === "bounces@example.com") throw new Error("550 mailbox unavailable");
    });

    await runReconciliation(h.deps);

    const afterFirst = h.store.get(row.id);
    expect(afterFirst.signers?.[0].deliveredAt).not.toBeNull();
    expect(afterFirst.signers?.[2].deliveredAt).not.toBeNull();
    expect(afterFirst.signers?.[1].deliveredAt).toBeNull();
    expect(afterFirst.signers?.[1].deliveryAttempts).toBe(1);
    expect(h.sendEmail).toHaveBeenCalledTimes(3);

    // Twenty quarter-hourly runs, then far enough ahead to clear the last gap.
    for (let i = 0; i < 20; i += 1) {
      h.advanceMinutes(15);
      await runReconciliation(h.deps);
    }
    for (let i = 0; i < 4; i += 1) {
      h.advanceMinutes(1000);
      await runReconciliation(h.deps);
    }

    const final = h.store.get(row.id);
    expect(final.signers?.[1].deliveryAttempts).toBe(COMPLETED_DELIVERY_MAX_ATTEMPTS);
    const toBouncer = h.sendEmail.mock.calls.filter(
      (args) => args[0].to === "bounces@example.com",
    );
    expect(toBouncer).toHaveLength(COMPLETED_DELIVERY_MAX_ATTEMPTS);
    expect(h.sendEmail).toHaveBeenCalledTimes(2 + COMPLETED_DELIVERY_MAX_ATTEMPTS);
    expect(final.completedDeliveredAt).not.toBeNull();
  });

  it("marks the row delivered once every signer is settled, and stops selecting it", async () => {
    const row = completedRow([signer({ signerKey: "tenant-0", email: "tenant1@example.com" })]);
    const h = harness([row]);
    h.store.completedBytes.set(row.id, PDF);

    await deliverCompleted(row, h.deps);

    expect(h.store.markCompletedDelivered).toHaveBeenCalledWith(row.id);
    expect(await h.store.listUndeliveredCompleted(RECONCILE_BATCH)).toHaveLength(0);
  });

  it("names an unreachable signer once, by key and never by address, and shows it to the landlord", async () => {
    const row = completedRow([
      signer({
        signerKey: "tenant-0",
        email: "bounces@example.com",
        name: "Tenant One",
        deliveryAttempts: COMPLETED_DELIVERY_MAX_ATTEMPTS - 1,
        lastDeliveryAttemptAt: new Date(T0.getTime() - 5 * 24 * 3600_000).toISOString(),
      }),
    ]);
    const h = harness([row]);
    h.store.completedBytes.set(row.id, PDF);
    h.sendEmail.mockRejectedValue(new Error("550 mailbox unavailable"));

    await deliverCompleted(row, h.deps);

    const lines = (console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls
      .map((args) => args.map(String).join(" "))
      .filter((line) => line.includes("gave up") || line.includes("no further attempt"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(row.id);
    expect(lines[0]).toContain("tenant-0");
    expect(lines[0]).not.toContain("bounces@example.com");

    const view = toDocumentView(h.store.get(row.id), T0);
    expect(view?.undeliveredTo).toEqual(["Tenant One"]);
  });

  it("never emails a row whose delivery is already closed", async () => {
    const row = completedRow([signer({ signerKey: "tenant-0", email: "tenant1@example.com" })], {
      completedDeliveredAt: new Date(T0.getTime() - 3600_000),
    });
    const h = harness([row]);
    h.store.completedBytes.set(row.id, PDF);

    await deliverCompleted(row, h.deps);

    expect(h.sendEmail).not.toHaveBeenCalled();
    expect(h.readBytes).not.toHaveBeenCalled();
  });

  it("picks a completed row up on a later run, from the stored bytes", async () => {
    const row = completedRow([
      signer({
        signerKey: "tenant-0",
        email: "tenant1@example.com",
        deliveryAttempts: 1,
        lastDeliveryAttemptAt: new Date(T0.getTime() - 60 * 60_000).toISOString(),
      }),
    ]);
    const h = harness([row]);
    h.store.completedBytes.set(row.id, PDF);

    await runReconciliation(h.deps);

    expect(h.readBytes).toHaveBeenCalledWith({
      documentId: row.id,
      leaseId: row.leaseId,
      column: "completed",
    });
    expect(h.sendEmail).toHaveBeenCalledTimes(1);
  });

  it("does not read the bytes at all when no signer is due", async () => {
    const row = completedRow([
      signer({
        signerKey: "tenant-0",
        email: "tenant1@example.com",
        deliveryAttempts: 1,
        lastDeliveryAttemptAt: T0.toISOString(),
      }),
    ]);
    const h = harness([row]);
    h.store.completedBytes.set(row.id, PDF);

    await deliverCompleted(row, h.deps);

    expect(h.readBytes).not.toHaveBeenCalled();
    expect(h.sendEmail).not.toHaveBeenCalled();
  });
});

describe("the module's own shape", () => {
  it("sends mail directly and queues nothing", () => {
    expect(SERVICE_SOURCE).not.toMatch(/emailQueue/);
    expect(SERVICE_SOURCE).not.toMatch(/\.add\(/);
  });

  it("builds no Holosign client of its own", () => {
    expect(SERVICE_SOURCE).not.toMatch(/new HolosignClient\(/);
  });

  it("never hands an error object to console", () => {
    expect(SERVICE_SOURCE).not.toMatch(/console\.(error|log)\([^)]*,\s*err\s*\)/);
  });

  it("is driven by a worker that passes BullMQ a concurrency of one", () => {
    // Found by the queue it owns rather than imported: importing a worker
    // module starts the worker and opens a Redis connection.
    const jobsDir = join(__dirname, "..");
    const workerFile = readdirSync(jobsDir)
      .filter((name) => name.endsWith("Worker.ts"))
      .map((name) => ({ name, text: readFileSync(join(jobsDir, name), "utf8") }))
      .find((file) => file.text.includes("holosign-reconcile"));

    expect(workerFile, "no worker owns the holosign-reconcile queue").toBeDefined();
    expect(workerFile!.text).toContain("concurrency: HOLOSIGN_RECONCILE_CONCURRENCY");
    expect(workerFile!.text).not.toMatch(/concurrency:\s*[2-9]/);
    expect(HOLOSIGN_RECONCILE_CONCURRENCY).toBe(1);
  });

  it("reads the property label out of the stored inputs", () => {
    expect(propertyLabelFrom({ premises: { addressLines: ["Kerkstraat 1", "9000 Gent"] } })).toBe(
      "Kerkstraat 1, 9000 Gent",
    );
    expect(propertyLabelFrom({ premisesAddressLines: ["Rue Haute 4"] })).toBe("Rue Haute 4");
    expect(propertyLabelFrom(null)).toBe("");
  });

});
