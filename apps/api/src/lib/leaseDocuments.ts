/**
 * The store for signing document rows, and the status logic every part of the
 * signing feature shares.
 *
 * Three rules hold this module together:
 *
 * - **No blob ever leaves through a read here.** `DOCUMENT_COLUMNS` is the
 *   explicit select list of every read, and it names neither `source_pdf` nor
 *   `completed_pdf`. The bytes come out of
 *   `packages/db/src/documentBytes.ts` only, one document at a time, with the
 *   lease id in the WHERE clause. Nothing in this module spells either blob
 *   field, so neither can slip into a column map by autocomplete.
 * - **A row never moves backwards.** `nextStatus` is pure and monotonic. The
 *   one backwards step that exists, a `sending` row the provider still calls a
 *   draft, is a separate pure predicate (`shouldReturnToDraft`) that needs the
 *   provider to say so after a grace period.
 * - **The duplicate guard is the database, not a check.** `open_slot` carries
 *   a unique index (`lease_documents_open_slot_uq`). `createDocumentRow` and
 *   `reopenForResend` write the slot and let MariaDB refuse the second one; a
 *   read-then-write check could not survive a double submit.
 *
 * Database errors are logged with the `[Holosign]` prefix, message only, and
 * rethrown. There is no in-memory fallback: a signing document that is not in
 * the database does not exist.
 */

import { randomUUID } from "crypto";
import { and, asc, desc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { getDb, leaseDocuments, writeLeaseDocumentBytes } from "@rentular/db";
import type { LetterLanguage } from "./belgianFormat";
import type { SignatureAnchor } from "./pdfLetter";

/** Which of the two documents a lease can produce. */
export type LeaseDocumentKind = "agreement" | "key_receipt";

type StoredRow = typeof leaseDocuments.$inferSelect;

/**
 * One signer of a document, as the `signers` JSON holds it.
 *
 * The last three fields are that one signer's completed-PDF delivery record,
 * kept per signer so one unreachable address cannot make every other signer
 * receive the email again on the next run.
 */
export interface DocumentSigner {
  signerKey: string;
  role: "tenant" | "landlord";
  name: string;
  email: string;
  order: number;
  signedAt: string | null;
  deliveredAt: string | null;
  deliveryAttempts: number;
  lastDeliveryAttemptAt: string | null;
}

/** A document row as the application sees it: everything but the two blobs. */
export type LeaseDocumentRow = Omit<
  StoredRow,
  "sourcePdf" | "completedPdf" | "signers" | "anchors"
> & {
  signers: DocumentSigner[] | null;
  anchors: SignatureAnchor[] | null;
};

export type LeaseDocumentStatus = LeaseDocumentRow["status"];

/**
 * The select list of every read in this module. Written out rather than taken
 * from `getTableColumns`, because a bare select would name both blob columns
 * and load a signed lease into memory on a list request.
 */
export const DOCUMENT_COLUMNS = {
  id: leaseDocuments.id,
  leaseId: leaseDocuments.leaseId,
  ownerId: leaseDocuments.ownerId,
  kind: leaseDocuments.kind,
  source: leaseDocuments.source,
  status: leaseDocuments.status,
  attempt: leaseDocuments.attempt,
  providerDocumentId: leaseDocuments.providerDocumentId,
  language: leaseDocuments.language,
  inputs: leaseDocuments.inputs,
  signers: leaseDocuments.signers,
  anchors: leaseDocuments.anchors,
  pageCount: leaseDocuments.pageCount,
  openSlot: leaseDocuments.openSlot,
  sendRequestedAt: leaseDocuments.sendRequestedAt,
  errorCode: leaseDocuments.errorCode,
  retryAfterAt: leaseDocuments.retryAfterAt,
  sourcePdfSha256: leaseDocuments.sourcePdfSha256,
  sentAt: leaseDocuments.sentAt,
  expiresAt: leaseDocuments.expiresAt,
  completedAt: leaseDocuments.completedAt,
  completedPdfBytes: leaseDocuments.completedPdfBytes,
  completedPdfSha256: leaseDocuments.completedPdfSha256,
  completedDeliveredAt: leaseDocuments.completedDeliveredAt,
  lastReconciledAt: leaseDocuments.lastReconciledAt,
  createdAt: leaseDocuments.createdAt,
  updatedAt: leaseDocuments.updatedAt,
} as const;

/** Statuses a row never leaves. */
export const TERMINAL_STATUSES = [
  "completed",
  "voided",
  "expired",
  "send_failed",
] as const;

/** Statuses the reconciler still has to ask the provider about. */
export const NON_TERMINAL_STATUSES = ["sending", "sent", "partially_signed"] as const;

/** Statuses that hold the open slot of their lease and kind. */
export const OPEN_STATUSES = ["draft", "sending", "sent", "partially_signed"] as const;

/**
 * How long a `sending` row is given before a provider status of `draft` is
 * believed. A reconciler read can land while the send call is still on the
 * wire; two minutes is twice the 60 second request timeout plan 02 puts on
 * every provider call (`HOLOSIGN_REQUEST_TIMEOUT_MS`), so once the grace has
 * passed the send call has either answered or been aborted. This module does
 * not import plan 02; the test of plan 11, which depends on both, asserts that
 * the timeout in seconds is below this value.
 */
export const SEND_CONFIRM_GRACE_SECONDS = 120;

/**
 * How long a draft whose bytes were never stored keeps the open slot. Far
 * longer than any byte write; the grace exists only so a write in progress is
 * never closed underneath itself.
 */
export const ORPHAN_DRAFT_GRACE_SECONDS = 900;

/** After this, the card explains what Rentular is waiting for. */
export const SENDING_SLOW_SECONDS = 60;

/** Per signer, how many times the completed PDF is offered before giving up. */
export const COMPLETED_DELIVERY_MAX_ATTEMPTS = 5;

/** The wait before retry n + 1, in minutes, indexed by the failed attempt count. */
export const COMPLETED_DELIVERY_BACKOFF_MINUTES = [15, 60, 240, 960] as const;

/** The lease already has an open document of this kind. */
export class DocumentInFlightError extends Error {
  constructor(message = "This lease already has an open document of this kind.") {
    super(message);
    this.name = "DocumentInFlightError";
  }
}

/**
 * Mirrors isDuplicateKeyError in services/gocardlessWebhook.ts (not imported
 * across services for six lines). mysql2 surfaces ER_DUP_ENTRY both as `.code`
 * and in the message; accept either.
 */
function isDuplicateKeyError(err: unknown): boolean {
  if (!err) return false;
  const e = err as { code?: string; message?: string };
  if (e.code === "ER_DUP_ENTRY") return true;
  return typeof e.message === "string" && e.message.includes("Duplicate entry");
}

/**
 * Mirrors affectedRowsOf in packages/shared/src/appHandoff.ts (not imported
 * from an app-handoff module for eight lines). The count is the only thing
 * that can decide a race between two writers; a read followed by a write
 * cannot.
 */
function affectedRowsOf(result: unknown): number {
  const read = (candidate: unknown): number => {
    if (!candidate || typeof candidate !== "object") return 0;
    const header = candidate as { affectedRows?: unknown; rowsAffected?: unknown };
    if (typeof header.affectedRows === "number") return header.affectedRows;
    if (typeof header.rowsAffected === "number") return header.rowsAffected;
    return 0;
  };
  return Array.isArray(result) ? read(result[0]) : read(result);
}

/** Log the message, never the row, and rethrow. */
async function dbCall<T>(operation: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    console.error(
      `[Holosign] ${operation} failed:`,
      err instanceof Error ? err.message : String(err),
    );
    throw err;
  }
}

/** The value of `open_slot` while a document of this kind is open on a lease. */
function openSlotFor(leaseId: string, kind: LeaseDocumentKind): string {
  return `${leaseId}:${kind}`;
}

function isTerminal(status: LeaseDocumentStatus): boolean {
  return (TERMINAL_STATUSES as readonly string[]).includes(status);
}

/** How far through the open statuses a row has come. */
const OPEN_RANK: Record<string, number> = {
  draft: 0,
  sending: 1,
  sent: 2,
  partially_signed: 3,
};

function toSigners(value: unknown): DocumentSigner[] | null {
  return Array.isArray(value) ? (value as DocumentSigner[]) : null;
}

function toAnchors(value: unknown): SignatureAnchor[] | null {
  return Array.isArray(value) ? (value as SignatureAnchor[]) : null;
}

/** A selected row, with the two JSON columns given their real shapes. */
function hydrate(raw: Record<string, unknown>): LeaseDocumentRow {
  return {
    ...(raw as unknown as LeaseDocumentRow),
    signers: toSigners(raw.signers),
    anchors: toAnchors(raw.anchors),
  };
}

function hydrateAll(rows: unknown[]): LeaseDocumentRow[] {
  return rows.map((raw) => hydrate(raw as Record<string, unknown>));
}

// ---------------------------------------------------------------------------
// Pure status logic
// ---------------------------------------------------------------------------

/** A provider status Rentular recognises, or null for anything else. */
export function mapProviderStatus(status: string): LeaseDocumentStatus | null {
  const known = [...OPEN_STATUSES, ...TERMINAL_STATUSES] as readonly string[];
  return known.includes(status) ? (status as LeaseDocumentStatus) : null;
}

/**
 * The status a row takes after a provider report. Monotonic: it never leaves a
 * terminal status, never moves back through the open statuses, and keeps the
 * current status for a provider status it does not recognise.
 *
 * `completed` needs `hasCompletedBytes`. A completed row always has a
 * downloadable PDF, so a provider that reports completion before the bytes are
 * stored only moves the row as far as `sent`.
 */
export function nextStatus(
  current: LeaseDocumentStatus,
  provider: string,
  hasCompletedBytes: boolean,
): LeaseDocumentStatus {
  if (isTerminal(current)) return current;

  const mapped = mapProviderStatus(provider);
  if (!mapped) return current;

  if (mapped === "completed") {
    if (hasCompletedBytes) return "completed";
    // Without the bytes the report still says the signing finished, so the row
    // may move up to `sent` but no further.
    const sentRank = OPEN_RANK.sent as number;
    return (OPEN_RANK[current] ?? 0) >= sentRank ? current : "sent";
  }

  if (isTerminal(mapped)) return mapped;

  return (OPEN_RANK[mapped] ?? 0) > (OPEN_RANK[current] ?? 0) ? mapped : current;
}

/**
 * Whether a `sending` row may go back to a resendable draft. True only when
 * the provider still reports the document as a draft and the send call has had
 * `SEND_CONFIRM_GRACE_SECONDS` to answer, so a read that lands mid-flight
 * cannot undo a send that is about to succeed.
 */
export function shouldReturnToDraft(
  row: Pick<LeaseDocumentRow, "status" | "sendRequestedAt">,
  providerStatus: string,
  now: Date,
): boolean {
  if (row.status !== "sending") return false;
  if (providerStatus !== "draft") return false;
  if (!row.sendRequestedAt) return true;
  const elapsed = (now.getTime() - row.sendRequestedAt.getTime()) / 1000;
  return elapsed >= SEND_CONFIRM_GRACE_SECONDS;
}

/**
 * Whether the completed PDF should be offered to this signer now. False once
 * delivered and false once the attempts are used up; otherwise the wait after
 * n failed attempts is `COMPLETED_DELIVERY_BACKOFF_MINUTES[n - 1]`.
 */
export function deliveryDue(signer: DocumentSigner, now: Date): boolean {
  if (signer.deliveredAt) return false;
  const attempts = signer.deliveryAttempts ?? 0;
  if (attempts >= COMPLETED_DELIVERY_MAX_ATTEMPTS) return false;
  if (attempts <= 0) return true;
  if (!signer.lastDeliveryAttemptAt) return true;
  const waitMinutes =
    COMPLETED_DELIVERY_BACKOFF_MINUTES[attempts - 1] ??
    COMPLETED_DELIVERY_BACKOFF_MINUTES[COMPLETED_DELIVERY_BACKOFF_MINUTES.length - 1] ??
    0;
  const since = now.getTime() - new Date(signer.lastDeliveryAttemptAt).getTime();
  return since >= waitMinutes * 60_000;
}

// ---------------------------------------------------------------------------
// The browser projection
// ---------------------------------------------------------------------------

/**
 * The shape apps/web/lib/signingTypes.ts parses as `SigningDocumentView`. The
 * API never imports from the web app, so the two are kept in step by hand, as
 * routes/billing.ts does for the billing status.
 */
export interface SigningDocumentView {
  id: string;
  kind: LeaseDocumentKind;
  source: "generated" | "uploaded";
  status: LeaseDocumentStatus;
  errorCode: string | null;
  retryAfterMinutes: number | null;
  capMonths: number | null;
  sentAt: string | null;
  expiresAt: string | null;
  completedAt: string | null;
  signers: Array<{ name: string; signedAt: string | null }>;
  hasPdf: boolean;
  canResend: boolean;
  sendingSlow: boolean;
  undeliveredTo: string[];
}

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

/** What the lease page is told about one document. */
export function toDocumentView(
  row: LeaseDocumentRow | null,
  now: Date,
): SigningDocumentView | null {
  if (!row) return null;

  const signers = row.signers ?? [];

  let retryAfterMinutes: number | null = null;
  if (row.retryAfterAt) {
    const ms = row.retryAfterAt.getTime() - now.getTime();
    retryAfterMinutes = ms <= 0 ? null : Math.max(1, Math.ceil(ms / 60_000));
  }

  const sendingSlow =
    row.status === "sending" &&
    row.sendRequestedAt !== null &&
    (now.getTime() - row.sendRequestedAt.getTime()) / 1000 >= SENDING_SLOW_SECONDS;

  return {
    id: row.id,
    kind: row.kind,
    source: row.source,
    status: row.status,
    errorCode: row.errorCode ?? null,
    retryAfterMinutes,
    // The deposit cap is a property of the lease configuration, computed by
    // services/leaseParticulars.ts when a send is refused. No column holds it.
    capMonths: null,
    sentAt: iso(row.sentAt),
    expiresAt: iso(row.expiresAt),
    completedAt: iso(row.completedAt),
    signers: signers.map((s) => ({ name: s.name, signedAt: s.signedAt ?? null })),
    hasPdf: (row.completedPdfBytes ?? 0) > 0,
    canResend:
      (row.status === "draft" || row.status === "send_failed") &&
      row.sourcePdfSha256 !== null,
    sendingSlow,
    undeliveredTo:
      row.status === "completed"
        ? signers
            .filter(
              (s) =>
                !s.deliveredAt &&
                (s.deliveryAttempts ?? 0) >= COMPLETED_DELIVERY_MAX_ATTEMPTS,
            )
            .map((s) => s.name)
        : [],
  };
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** Internal only: a read by id alone is never exported, so no route can use one. */
async function loadById(documentId: string): Promise<LeaseDocumentRow | null> {
  const rows = await dbCall("document read", () =>
    getDb()
      .select(DOCUMENT_COLUMNS)
      .from(leaseDocuments)
      .where(eq(leaseDocuments.id, documentId))
      .limit(1),
  );
  const raw = (rows as unknown[])[0];
  return raw ? hydrate(raw as Record<string, unknown>) : null;
}

/**
 * One document of one lease. The lease id is in the WHERE clause next to the
 * id, so a document id from another landlord's lease is indistinguishable from
 * an absent row. The route authorises the lease before calling this.
 */
export async function loadDocumentForLease(
  leaseId: string,
  documentId: string,
): Promise<LeaseDocumentRow | null> {
  const rows = await dbCall("document read", () =>
    getDb()
      .select(DOCUMENT_COLUMNS)
      .from(leaseDocuments)
      .where(and(eq(leaseDocuments.id, documentId), eq(leaseDocuments.leaseId, leaseId)))
      .limit(1),
  );
  const raw = (rows as unknown[])[0];
  return raw ? hydrate(raw as Record<string, unknown>) : null;
}

/** The row holding the open slot of this lease and kind, for the refusal response. */
export async function loadOpenDocument(
  leaseId: string,
  kind: LeaseDocumentKind,
): Promise<LeaseDocumentRow | null> {
  const rows = await dbCall("open document read", () =>
    getDb()
      .select(DOCUMENT_COLUMNS)
      .from(leaseDocuments)
      .where(eq(leaseDocuments.openSlot, openSlotFor(leaseId, kind)))
      .limit(1),
  );
  const raw = (rows as unknown[])[0];
  return raw ? hydrate(raw as Record<string, unknown>) : null;
}

/** The newest document of each kind on a lease. */
export async function listLatestDocuments(
  leaseId: string,
): Promise<{ agreement: LeaseDocumentRow | null; keyReceipt: LeaseDocumentRow | null }> {
  const rows = await dbCall("document list", () =>
    getDb()
      .select(DOCUMENT_COLUMNS)
      .from(leaseDocuments)
      .where(eq(leaseDocuments.leaseId, leaseId))
      .orderBy(desc(leaseDocuments.createdAt)),
  );
  // Sorted again here: the newest row per kind is the contract, and it should
  // not depend on the server honouring the ORDER BY of a list this short.
  const newestFirst = hydrateAll(rows as unknown[]).sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
  );
  return {
    agreement: newestFirst.find((r) => r.kind === "agreement") ?? null,
    keyReceipt: newestFirst.find((r) => r.kind === "key_receipt") ?? null,
  };
}

/** The row carrying a provider document id, within one landlord's documents. */
export async function loadDocumentByProviderId(
  ownerId: string,
  providerDocumentId: string,
): Promise<LeaseDocumentRow | null> {
  const rows = await dbCall("provider document read", () =>
    getDb()
      .select(DOCUMENT_COLUMNS)
      .from(leaseDocuments)
      .where(
        and(
          eq(leaseDocuments.ownerId, ownerId),
          eq(leaseDocuments.providerDocumentId, providerDocumentId),
        ),
      )
      .limit(1),
  );
  const raw = (rows as unknown[])[0];
  return raw ? hydrate(raw as Record<string, unknown>) : null;
}

/**
 * The reconciler batch: rows the provider still has to be asked about, oldest
 * reconciled first with never-reconciled rows ahead of them (MySQL sorts NULL
 * first on an ascending order), so a backlog larger than the batch rotates
 * instead of starving its tail.
 */
export async function listNonTerminalDocuments(limit: number): Promise<LeaseDocumentRow[]> {
  const rows = await dbCall("reconciler batch read", () =>
    getDb()
      .select(DOCUMENT_COLUMNS)
      .from(leaseDocuments)
      .where(inArray(leaseDocuments.status, [...NON_TERMINAL_STATUSES]))
      .orderBy(asc(leaseDocuments.lastReconciledAt), asc(leaseDocuments.createdAt))
      .limit(limit),
  );
  return hydrateAll(rows as unknown[]);
}

/** Completed documents whose PDF has not reached every signer yet. */
export async function listUndeliveredCompleted(limit: number): Promise<LeaseDocumentRow[]> {
  const rows = await dbCall("delivery batch read", () =>
    getDb()
      .select(DOCUMENT_COLUMNS)
      .from(leaseDocuments)
      .where(
        and(
          eq(leaseDocuments.status, "completed"),
          isNull(leaseDocuments.completedDeliveredAt),
        ),
      )
      .orderBy(asc(leaseDocuments.completedAt))
      .limit(limit),
  );
  return hydrateAll(rows as unknown[]);
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

/**
 * Insert a draft and take the open slot of the lease and kind. The slot is
 * written, not checked: a second open document of the same kind fails on
 * `lease_documents_open_slot_uq` and comes back as DocumentInFlightError.
 *
 * The row id is not an idempotency key; plan 02 derives that from this id and
 * the attempt.
 */
export async function createDocumentRow(p: {
  leaseId: string;
  ownerId: string;
  kind: LeaseDocumentKind;
  source: "generated" | "uploaded";
  language: LetterLanguage;
  inputs: unknown;
  signers: DocumentSigner[];
  anchors: SignatureAnchor[];
  pageCount: number;
}): Promise<LeaseDocumentRow> {
  if (!Number.isInteger(p.pageCount) || p.pageCount < 1) {
    throw new Error(
      `A signing document needs a page count of at least 1; got ${p.pageCount}.`,
    );
  }

  const now = new Date();
  const values = {
    id: randomUUID(),
    leaseId: p.leaseId,
    ownerId: p.ownerId,
    kind: p.kind,
    source: p.source,
    status: "draft" as const,
    attempt: 1,
    providerDocumentId: null,
    language: p.language,
    inputs: p.inputs,
    signers: p.signers,
    anchors: p.anchors,
    pageCount: p.pageCount,
    openSlot: openSlotFor(p.leaseId, p.kind),
    sendRequestedAt: null,
    errorCode: null,
    retryAfterAt: null,
    sentAt: null,
    expiresAt: null,
    completedAt: null,
    completedPdfBytes: null,
    completedPdfSha256: null,
    completedDeliveredAt: null,
    lastReconciledAt: null,
    createdAt: now,
    updatedAt: now,
  };

  try {
    await getDb().insert(leaseDocuments).values(values);
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      throw new DocumentInFlightError();
    }
    console.error(
      "[Holosign] document insert failed:",
      err instanceof Error ? err.message : String(err),
    );
    throw err;
  }

  return { ...values, sourcePdfSha256: null } as LeaseDocumentRow;
}

/** Store the provider's own document id on a row. */
export async function markProviderDraft(
  documentId: string,
  providerDocumentId: string,
): Promise<void> {
  await dbCall("provider draft write", () =>
    getDb()
      .update(leaseDocuments)
      .set({ providerDocumentId, updatedAt: new Date() })
      .where(eq(leaseDocuments.id, documentId)),
  );
}

/**
 * Take a draft into `sending` before the provider call. The draft status is in
 * the WHERE, so a row that was discarded, closed or already marked sending in
 * the meantime is not changed and false comes back: the send service stops
 * before it calls the provider.
 */
export async function markSending(documentId: string, now: Date): Promise<boolean> {
  const result = await dbCall("sending write", () =>
    getDb()
      .update(leaseDocuments)
      .set({ status: "sending", sendRequestedAt: now, updatedAt: now })
      .where(and(eq(leaseDocuments.id, documentId), eq(leaseDocuments.status, "draft"))),
  );
  return affectedRowsOf(result) > 0;
}

/**
 * Put a `sending` row back to a resendable draft. The attempt, the provider
 * document id, the open slot, the page count, the anchors and the stored source
 * bytes are all left alone, so the same idempotency key and the same bytes go
 * out when it is sent again. The caller decides with `shouldReturnToDraft`.
 */
export async function returnToDraft(documentId: string): Promise<void> {
  await dbCall("return to draft write", () =>
    getDb()
      .update(leaseDocuments)
      .set({ status: "draft", errorCode: null, retryAfterAt: null, updatedAt: new Date() })
      .where(and(eq(leaseDocuments.id, documentId), eq(leaseDocuments.status, "sending"))),
  );
}

/**
 * Record a failed send and release the slot. Only a row that is still `draft`
 * or `sending` is touched, so a provider call answering 402 or 429 after the
 * landlord discarded the draft cannot rewrite `voided` back to `send_failed`.
 */
export async function markSendFailed(
  documentId: string,
  code: string,
  retryAfterAt: Date | null,
): Promise<void> {
  await dbCall("send failure write", () =>
    getDb()
      .update(leaseDocuments)
      .set({
        status: "send_failed",
        errorCode: code,
        retryAfterAt,
        openSlot: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(leaseDocuments.id, documentId),
          inArray(leaseDocuments.status, ["draft", "sending"]),
        ),
      ),
  );
}

/** Withdraw a document on Rentular's side and release the slot. */
export async function markVoidedLocally(documentId: string): Promise<void> {
  await dbCall("void write", () =>
    getDb()
      .update(leaseDocuments)
      .set({ status: "voided", openSlot: null, updatedAt: new Date() })
      .where(
        and(
          eq(leaseDocuments.id, documentId),
          inArray(leaseDocuments.status, [...OPEN_STATUSES]),
        ),
      ),
  );
}

/**
 * Close a document the connected Holosign account does not hold: a 404 on
 * read, send or void, which is what a landlord who reconnected with a
 * different account gets back.
 *
 * `send_failed` with its own code, not `voided`, because Rentular withdrew
 * nothing at the provider and must not say it did. The source bytes go in the
 * same statement: they belong to a provider document that no longer exists for
 * this account, and keeping them would offer a "send again" that could only
 * hit the same 404. With the digest gone, `canResend` is false.
 *
 * Raw SQL, because this one statement has to null `source_pdf` itself, and the
 * Drizzle field name of a blob column is deliberately absent from this module
 * so it cannot reach a select. The four open statuses are in the WHERE, so a
 * completed, voided or expired row is not touched.
 */
export async function markProviderGone(documentId: string): Promise<void> {
  const now = new Date();
  await dbCall("provider gone write", () =>
    getDb().execute(sql`
      UPDATE lease_documents
         SET status = 'send_failed',
             error_code = 'PROVIDER_DOCUMENT_GONE',
             open_slot = NULL,
             retry_after_at = NULL,
             source_pdf = NULL,
             source_pdf_sha256 = NULL,
             updated_at = ${now}
       WHERE id = ${documentId}
         AND status IN ('draft', 'sending', 'sent', 'partially_signed')
    `),
  );
}

/**
 * Close every draft whose bytes were never stored and release its slot.
 *
 * The bytes are written after the insert that takes the slot (the blob goes
 * over the binary protocol in its own statement), so a process that dies in
 * between, a deploy landing during a 4 MB write for instance, leaves a draft
 * with no digest that can never be sent. The reconciler calls this on every
 * run; the landlord can also discard such a draft by hand from the lease page.
 *
 * A draft with stored bytes is never matched, however old: `source_pdf_sha256
 * IS NULL` is what distinguishes the two.
 */
export async function closeOrphanDrafts(now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - ORPHAN_DRAFT_GRACE_SECONDS * 1000);
  const result = await dbCall("orphan draft sweep", () =>
    getDb()
      .update(leaseDocuments)
      .set({ status: "voided", openSlot: null, updatedAt: now })
      .where(
        and(
          eq(leaseDocuments.status, "draft"),
          isNull(leaseDocuments.sourcePdfSha256),
          lte(leaseDocuments.createdAt, cutoff),
        ),
      ),
  );
  return affectedRowsOf(result);
}

/**
 * Take the slot again for a failed send and count the attempt up, in one
 * UPDATE, so the slot and the attempt can never disagree. The new attempt is
 * read back afterwards, because MySQL does not return an updated row.
 */
export async function reopenForResend(
  documentId: string,
  leaseId: string,
  kind: LeaseDocumentKind,
): Promise<number> {
  const now = new Date();
  let result: unknown;
  try {
    result = await getDb()
      .update(leaseDocuments)
      .set({
        status: "draft",
        openSlot: openSlotFor(leaseId, kind),
        attempt: sql`${leaseDocuments.attempt} + 1`,
        errorCode: null,
        retryAfterAt: null,
        sendRequestedAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(leaseDocuments.id, documentId),
          eq(leaseDocuments.leaseId, leaseId),
          eq(leaseDocuments.status, "send_failed"),
        ),
      );
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      throw new DocumentInFlightError();
    }
    console.error(
      "[Holosign] resend reopen failed:",
      err instanceof Error ? err.message : String(err),
    );
    throw err;
  }
  if (affectedRowsOf(result) === 0) return 0;
  const row = await loadById(documentId);
  return row?.attempt ?? 0;
}

/** Count the send attempt up by one and report the new value. */
export async function bumpAttempt(documentId: string): Promise<number> {
  const result = await dbCall("attempt write", () =>
    getDb()
      .update(leaseDocuments)
      .set({ attempt: sql`${leaseDocuments.attempt} + 1`, updatedAt: new Date() })
      .where(eq(leaseDocuments.id, documentId)),
  );
  if (affectedRowsOf(result) === 0) return 0;
  const row = await loadById(documentId);
  return row?.attempt ?? 0;
}

/**
 * Apply a provider document report to a row: the signer signing times, the
 * sent and expiry stamps, and the status from `nextStatus`.
 *
 * Signers are matched by email, case-insensitively, and every other field of
 * each stored signer survives, the three delivery fields included. Nothing is
 * downloaded here, and the row is never returned to draft from here: the
 * reconciler decides that with `shouldReturnToDraft`. The provider's
 * `completed_at` is part of the payload but is written by `storeCompletedPdf`,
 * which is the only place a row becomes completed.
 */
export async function applyProviderDocument(
  row: LeaseDocumentRow,
  doc: {
    status: string;
    sent_at: string | null;
    completed_at: string | null;
    expires_at: string | null;
    signers: Array<{ name: string; email: string; signed_at?: string | null }>;
  },
): Promise<LeaseDocumentRow> {
  const stored = row.signers ?? [];
  const byEmail = new Map(
    doc.signers.map((s) => [(s.email ?? "").trim().toLowerCase(), s] as const),
  );
  const signers: DocumentSigner[] = stored.map((s) => {
    const match = byEmail.get((s.email ?? "").trim().toLowerCase());
    if (!match) return s;
    return { ...s, signedAt: match.signed_at ?? s.signedAt ?? null };
  });

  const status = nextStatus(row.status, doc.status, (row.completedPdfBytes ?? 0) > 0);
  const sentAt = doc.sent_at ? new Date(doc.sent_at) : row.sentAt;
  const expiresAt = doc.expires_at ? new Date(doc.expires_at) : row.expiresAt;
  // Every terminal status gives the slot back, so a lease is never locked out
  // of sending by a document the provider has finished with.
  const openSlot = isTerminal(status) ? null : row.openSlot;
  const now = new Date();

  await dbCall("provider document write", () =>
    getDb()
      .update(leaseDocuments)
      .set({ status, signers, sentAt, expiresAt, openSlot, updatedAt: now })
      .where(eq(leaseDocuments.id, row.id)),
  );

  return { ...row, status, signers, sentAt, expiresAt, openSlot, updatedAt: now };
}

/**
 * Store the signed PDF and complete the row.
 *
 * The bytes go first, through `writeLeaseDocumentBytes`, which stores the byte
 * length and the sha256 with them and refuses anything that does not start with
 * `%PDF-`. The prefix is checked here too, before anything is written, so a
 * provider that hands back an error page does not reach the database at all.
 *
 * The second statement is raw SQL because it nulls `source_pdf` in the same
 * breath as the status: the signed copy has arrived, so the bytes that were
 * handed to the provider have nothing left to do, and the Drizzle field name of
 * a blob column is deliberately absent from this module.
 */
export async function storeCompletedPdf(
  row: LeaseDocumentRow,
  bytes: Buffer,
  completedAt: Date,
): Promise<void> {
  if (!Buffer.isBuffer(bytes) || !bytes.subarray(0, 5).equals(Buffer.from("%PDF-", "ascii"))) {
    throw new Error("A completed signing document must start with %PDF-.");
  }

  await writeLeaseDocumentBytes({ documentId: row.id, column: "completed", bytes });

  const now = new Date();
  await dbCall("completed document write", () =>
    getDb().execute(sql`
      UPDATE lease_documents
         SET status = 'completed',
             completed_at = ${completedAt},
             open_slot = NULL,
             source_pdf = NULL,
             source_pdf_sha256 = NULL,
             updated_at = ${now}
       WHERE id = ${row.id}
    `),
  );
}

/**
 * Record one signer's completed-PDF delivery.
 *
 * The signers are read, one entry is changed and the whole array is written
 * back. Only the reconciler job writes this, and that job runs at concurrency
 * one, so no row lock is needed. An unknown signer key changes nothing.
 */
export async function recordSignerDelivery(
  documentId: string,
  signerKey: string,
  outcome: "delivered" | "failed",
  now: Date,
): Promise<LeaseDocumentRow> {
  const row = await loadById(documentId);
  if (!row) {
    throw new Error(`Signing document ${documentId} is missing; no delivery was recorded.`);
  }

  const stored = row.signers ?? [];
  if (!stored.some((s) => s.signerKey === signerKey)) return row;

  const signers: DocumentSigner[] = stored.map((s) => {
    if (s.signerKey !== signerKey) return s;
    if (outcome === "delivered") {
      return { ...s, deliveredAt: now.toISOString() };
    }
    return {
      ...s,
      deliveryAttempts: (s.deliveryAttempts ?? 0) + 1,
      lastDeliveryAttemptAt: now.toISOString(),
    };
  });

  await dbCall("signer delivery write", () =>
    getDb()
      .update(leaseDocuments)
      .set({ signers, updatedAt: now })
      .where(eq(leaseDocuments.id, documentId)),
  );

  return { ...row, signers };
}

/** Every signer has had the completed PDF, or has used up their attempts. */
export async function markCompletedDelivered(documentId: string): Promise<void> {
  const now = new Date();
  await dbCall("delivery complete write", () =>
    getDb()
      .update(leaseDocuments)
      .set({ completedDeliveredAt: now, updatedAt: now })
      .where(eq(leaseDocuments.id, documentId)),
  );
}

/**
 * Leave a reason on an open row without moving its status.
 *
 * The reconciler needs this for the two failures that are neither a status
 * change nor a close: a completed document whose bytes came back as something
 * other than a PDF, and one that is over the blob cap. The row stays where it
 * is so the next run asks again, and the code is what the landlord's view
 * shows in the meantime. The four open statuses are in the WHERE, so a row
 * that completed or was closed in the meantime is not touched.
 */
export async function recordReconcileError(documentId: string, code: string): Promise<void> {
  await dbCall("reconcile error write", () =>
    getDb()
      .update(leaseDocuments)
      .set({ errorCode: code, updatedAt: new Date() })
      .where(
        and(
          eq(leaseDocuments.id, documentId),
          inArray(leaseDocuments.status, [...NON_TERMINAL_STATUSES]),
        ),
      ),
  );
}

/** Move a row to the back of the reconciler batch. */
export async function touchReconciled(documentId: string): Promise<void> {
  const now = new Date();
  await dbCall("reconciled stamp write", () =>
    getDb()
      .update(leaseDocuments)
      .set({ lastReconciledAt: now, updatedAt: now })
      .where(eq(leaseDocuments.id, documentId)),
  );
}
