/**
 * The reconciler: how Rentular learns what became of a sent document.
 *
 * The webhook receiver is the fast path, not the only one. Holosign drains its
 * webhook retry queue with a once-daily cron in the deployment we are on, and
 * `expired` and `send_failed` have no webhook event at all, so polling
 * `GET /api/v1/documents/{id}` for every non-terminal row is the only thing
 * that makes "a completed lease always arrives" true. Three rules hold this
 * module together:
 *
 * - **The bytes never travel through the queue.** The download and the write
 *   both happen inside the job, and the job payload is empty. A Buffer in a
 *   BullMQ payload comes back as `{ type: "Buffer", data: [...] }`, which is
 *   not a PDF any more.
 * - **Only a 404 carrying NOT_FOUND closes a row.** A 403, a 500 or a timeout
 *   leaves the row exactly as it was, to be read again on a later run. Reading
 *   a provider outage as "the document is gone" would close every open row at
 *   once and free every lease for a second send.
 * - **Every row the run looked at is stamped**, including the ones whose read
 *   failed, so a backlog larger than the batch rotates through instead of the
 *   same rows being retried at the front of every run for ever.
 *
 * One pass runs at a time. `recordSignerDelivery` in `lib/leaseDocuments.ts`
 * reads, changes and writes the whole `signers` JSON column without a row
 * lock, so two overlapping passes could lose a signer's delivery record to a
 * read-modify-write race. `HOLOSIGN_RECONCILE_CONCURRENCY` is what the worker
 * hands BullMQ, and `runReconciliation` additionally refuses to start while a
 * pass of this process is still running.
 */

import { LEASE_DOCUMENT_MAX_BYTES, readLeaseDocumentBytes } from "@rentular/db";
import { sendEmail as sendEmailDirectly, type EmailOptions } from "../lib/email";
import { safeErrorMessage } from "../lib/holosign";
import {
  withLandlordClient as withLandlordClientForOwner,
  type LandlordClientResult,
} from "../lib/holosignConnections";
import { isNotFoundError, toSigningError } from "../lib/holosignErrors";
import {
  COMPLETED_DELIVERY_MAX_ATTEMPTS,
  applyProviderDocument,
  closeOrphanDrafts,
  deliveryDue,
  listNonTerminalDocuments,
  listUndeliveredCompleted,
  markCompletedDelivered,
  markProviderGone,
  recordReconcileError,
  recordSignerDelivery,
  returnToDraft,
  shouldReturnToDraft,
  storeCompletedPdf,
  touchReconciled,
  type DocumentSigner,
  type LeaseDocumentRow,
} from "../lib/leaseDocuments";
import { buildCompletedEmail } from "./signingEmailText";

/**
 * How many open documents one pass reads. With a fifteen minute interval, a
 * document is finished within one run while fewer than this many are open, and
 * within ceil(open / batch) runs beyond that. Raising it is a constant change.
 */
export const RECONCILE_BATCH = 200;

/** What the worker hands BullMQ. See the note at the top of this file. */
export const HOLOSIGN_RECONCILE_CONCURRENCY = 1;

const PDF_MAGIC = Buffer.from("%PDF-", "ascii");

/** A provider document report, as `GET /api/v1/documents/{id}` returns it. */
export interface ProviderDocumentReport {
  id: string;
  name: string;
  status: string;
  created_at: string;
  sent_at: string | null;
  completed_at: string | null;
  expires_at: string | null;
  signers: Array<{ id?: string; name: string; email: string; signed_at?: string | null }>;
}

/** The two provider calls a reconciliation makes, and nothing else. */
export interface ReconcileClient {
  getDocument(documentId: string): Promise<ProviderDocumentReport>;
  downloadDocument(documentId: string): Promise<Buffer>;
}

/** The store functions this service writes through. */
export interface ReconcileStore {
  listNonTerminalDocuments(limit: number): Promise<LeaseDocumentRow[]>;
  listUndeliveredCompleted(limit: number): Promise<LeaseDocumentRow[]>;
  applyProviderDocument(
    row: LeaseDocumentRow,
    doc: ProviderDocumentReport,
  ): Promise<LeaseDocumentRow>;
  returnToDraft(documentId: string): Promise<void>;
  markProviderGone(documentId: string): Promise<void>;
  closeOrphanDrafts(now: Date): Promise<number>;
  storeCompletedPdf(row: LeaseDocumentRow, bytes: Buffer, completedAt: Date): Promise<void>;
  recordSignerDelivery(
    documentId: string,
    signerKey: string,
    outcome: "delivered" | "failed",
    now: Date,
  ): Promise<LeaseDocumentRow>;
  markCompletedDelivered(documentId: string): Promise<void>;
  touchReconciled(documentId: string): Promise<void>;
  recordReconcileError(documentId: string, code: string): Promise<void>;
}

export interface ReconcileDeps {
  now(): Date;
  store: ReconcileStore;
  withLandlordClient<T>(
    ownerId: string,
    fn: (client: ReconcileClient) => Promise<T>,
  ): Promise<LandlordClientResult<T>>;
  readBytes(p: {
    documentId: string;
    leaseId: string;
    column: "completed" | "source";
  }): Promise<Buffer | null>;
  sendEmail(options: EmailOptions): Promise<void>;
}

/** What one row's reconciliation came to. */
export type ReconcileOutcome =
  | { ok: true; row: LeaseDocumentRow }
  | { ok: false; code: "NOT_CONNECTED" | "RECONNECT_REQUIRED" };

export interface ReconciliationSummary {
  /** True when a pass of this process was already running and this one did nothing. */
  skipped: boolean;
  orphansClosed: number;
  reconciled: number;
  delivered: number;
}

function defaultDeps(): ReconcileDeps {
  return {
    now: () => new Date(),
    store: {
      listNonTerminalDocuments,
      listUndeliveredCompleted,
      applyProviderDocument,
      returnToDraft,
      markProviderGone,
      closeOrphanDrafts,
      storeCompletedPdf,
      recordSignerDelivery,
      markCompletedDelivered,
      touchReconciled,
      recordReconcileError,
    },
    withLandlordClient: withLandlordClientForOwner,
    readBytes: (p) => readLeaseDocumentBytes(p),
    sendEmail: (options) => sendEmailDirectly(options),
  };
}

function withDefaults(deps?: Partial<ReconcileDeps>): ReconcileDeps {
  const base = defaultDeps();
  return deps ? { ...base, ...deps } : base;
}

/**
 * The property this document is about, read out of the inputs stored on the
 * row. Pure, and it never reaches for the lease: the document carries its own
 * particulars, and an email about a signed lease should name the property as
 * the signed document names it.
 */
export function propertyLabelFrom(inputs: unknown): string {
  if (!inputs || typeof inputs !== "object") return "";
  const bag = inputs as Record<string, unknown>;

  const premises = bag.premises;
  if (premises && typeof premises === "object") {
    const fromPremises = joinLines((premises as Record<string, unknown>).addressLines);
    if (fromPremises) return fromPremises;
  }

  const fromReceipt = joinLines(bag.premisesAddressLines);
  if (fromReceipt) return fromReceipt;

  if (typeof bag.propertyLabel === "string") return bag.propertyLabel.trim();
  return "";
}

function joinLines(value: unknown): string {
  if (!Array.isArray(value)) return "";
  return value
    .filter((line): line is string => typeof line === "string" && line.trim() !== "")
    .map((line) => line.trim())
    .join(", ");
}

/** Every signer has had the completed PDF, or has used up their attempts. */
function allSignersSettled(signers: DocumentSigner[]): boolean {
  return signers.every(
    (s) => Boolean(s.deliveredAt) || (s.deliveryAttempts ?? 0) >= COMPLETED_DELIVERY_MAX_ATTEMPTS,
  );
}

/**
 * The completed PDF, or null when there is nothing to store.
 *
 * Null covers three different things, and the row is left non-terminal in all
 * three so the next run asks again: the provider has not published the file
 * yet, the answer was not a PDF, or it is over what the blob column takes. The
 * last two leave a code on the row so the landlord's view can say why.
 */
async function downloadCompleted(
  client: ReconcileClient,
  providerDocumentId: string,
  row: LeaseDocumentRow,
  d: ReconcileDeps,
): Promise<Buffer | null> {
  let bytes: Buffer;
  try {
    bytes = await client.downloadDocument(providerDocumentId);
  } catch (err) {
    const mapped = toSigningError(err);
    if (mapped.code === "INVALID_STATE" || mapped.code === "IDEMPOTENCY_IN_PROGRESS") {
      // The signing is finished but the file is not published yet. Not an error.
      return null;
    }
    if (mapped.code === "INVALID_UPLOAD" || mapped.code === "FILE_TOO_LARGE") {
      await d.store.recordReconcileError(row.id, mapped.code);
      console.error(
        `[Holosign] completed document ${row.id} was refused on download with ${mapped.code}; nothing stored`,
      );
      return null;
    }
    throw err;
  }

  if (!Buffer.isBuffer(bytes) || !bytes.subarray(0, 5).equals(PDF_MAGIC)) {
    await d.store.recordReconcileError(row.id, "INVALID_UPLOAD");
    console.error(
      `[Holosign] completed document ${row.id} did not come back as a PDF; nothing stored`,
    );
    return null;
  }

  if (bytes.length > LEASE_DOCUMENT_MAX_BYTES) {
    await d.store.recordReconcileError(row.id, "FILE_TOO_LARGE");
    console.error(
      `[Holosign] completed document ${row.id} is ${bytes.length} bytes and over the cap; nothing stored`,
    );
    return null;
  }

  return bytes;
}

/**
 * Bring one row up to date with what the provider says about it.
 *
 * The read, the download and the write all happen inside one
 * `withLandlordClient` call, which is the single path onto a landlord's key.
 */
export async function reconcileDocument(
  row: LeaseDocumentRow,
  deps?: Partial<ReconcileDeps>,
): Promise<ReconcileOutcome> {
  const d = withDefaults(deps);
  const now = d.now();

  // A send that never reached the provider at all. There is no id to read, so
  // the grace period and the absent id are the whole story. The send service
  // should never leave this behind; a process killed mid-send can.
  if (!row.providerDocumentId) {
    if (shouldReturnToDraft(row, "draft", now)) {
      await d.store.returnToDraft(row.id);
      console.log(
        `[Holosign] document ${row.id} of lease ${row.leaseId} never reached the provider; returned to draft`,
      );
      return { ok: true, row: { ...row, status: "draft", errorCode: null, retryAfterAt: null } };
    }
    return { ok: true, row };
  }

  const providerDocumentId = row.providerDocumentId;

  const result = await d.withLandlordClient(row.ownerId, async (client) => {
    let doc: ProviderDocumentReport;
    try {
      doc = await client.getDocument(providerDocumentId);
    } catch (err) {
      if (!isNotFoundError(err)) throw err;
      // The connected account does not hold this document, which is what every
      // later read returns once a landlord has reconnected with a different
      // Holosign account. Close the row here rather than letting it fall into
      // the generic error path, where it would be read every fifteen minutes
      // for ever while its open slot blocked every new send on that lease.
      await d.store.markProviderGone(row.id);
      console.log(
        `[Holosign] document ${row.id} of lease ${row.leaseId} is PROVIDER_DOCUMENT_GONE at the connected account; the row is closed`,
      );
      return {
        ...row,
        status: "send_failed" as const,
        errorCode: "PROVIDER_DOCUMENT_GONE",
        openSlot: null,
      };
    }

    // The provider says the send never happened and the grace has passed, so
    // the row goes back to a draft the landlord can send again with the same
    // bytes and the same idempotency keys. It is not sent again from here: a
    // send spends one of their monthly documents and emails a tenant.
    if (shouldReturnToDraft(row, doc.status, now)) {
      await d.store.returnToDraft(row.id);
      return { ...row, status: "draft" as const, errorCode: null, retryAfterAt: null };
    }

    const applied = await d.store.applyProviderDocument(row, doc);

    if (doc.status !== "completed") return applied;
    if ((applied.completedPdfBytes ?? 0) > 0) return applied;

    const bytes = await downloadCompleted(client, providerDocumentId, applied, d);
    if (!bytes) return applied;

    const completedAt = doc.completed_at ? new Date(doc.completed_at) : now;
    await d.store.storeCompletedPdf(applied, bytes, completedAt);
    return {
      ...applied,
      status: "completed" as const,
      completedAt,
      openSlot: null,
      completedPdfBytes: bytes.length,
    };
  });

  if (!result.ok) {
    console.log(
      `[Holosign] owner ${row.ownerId} answered ${result.code}; document ${row.id} is left as it is`,
    );
    return { ok: false, code: result.code };
  }

  return { ok: true, row: result.value };
}

/**
 * Get the completed PDF to each of the document's own signers.
 *
 * Recipients come from the row's stored signers and from nowhere else: no
 * address is ever taken from a request or a webhook payload. The mail goes
 * through `sendEmail` directly rather than the queue, because a 4 MB base64
 * attachment does not belong in Redis and importing the queue worker would
 * start it.
 *
 * Each signer's result is written before the next one is tried, so a crash in
 * the middle of the loop cannot make a signer who was already emailed receive
 * the lease again. That per-signer record, with the attempt cap, is what stops
 * one rejected address from resending the signed lease to everybody on every
 * run for ever.
 */
export async function deliverCompleted(
  row: LeaseDocumentRow,
  deps?: Partial<ReconcileDeps>,
): Promise<void> {
  const d = withDefaults(deps);
  if (row.completedDeliveredAt) return;

  const signers = row.signers ?? [];
  if (signers.length === 0 || allSignersSettled(signers)) {
    await d.store.markCompletedDelivered(row.id);
    return;
  }

  // The bytes are read only when somebody is actually due, so a row waiting
  // out a backoff costs no blob read at all.
  const due = signers.filter((s) => deliveryDue(s, d.now()));
  if (due.length === 0) return;

  const bytes = await d.readBytes({
    documentId: row.id,
    leaseId: row.leaseId,
    column: "completed",
  });
  if (!bytes) {
    console.error(
      `[Holosign] completed document ${row.id} has no stored bytes; nothing was delivered`,
    );
    return;
  }

  const content = bytes.toString("base64");
  const completedDate = (row.completedAt ?? d.now()).toISOString().slice(0, 10);
  const propertyLabel = propertyLabelFrom(row.inputs);
  let current = signers;

  for (const signer of due) {
    const mail = buildCompletedEmail({
      language: row.language,
      kind: row.kind,
      recipientName: signer.name,
      propertyLabel,
      completedDate,
    });

    try {
      await d.sendEmail({
        to: signer.email,
        subject: mail.subject,
        body: mail.body,
        ownerId: row.ownerId,
        attachments: [
          {
            filename: mail.attachmentFileName,
            content,
            encoding: "base64",
            contentType: "application/pdf",
          },
        ],
      });
      const after = await d.store.recordSignerDelivery(
        row.id,
        signer.signerKey,
        "delivered",
        d.now(),
      );
      current = after.signers ?? current;
    } catch (err) {
      console.error(
        `[Holosign] completed document ${row.id} did not reach signer ${signer.signerKey}: ${safeErrorMessage(err)}`,
      );
      const after = await d.store.recordSignerDelivery(
        row.id,
        signer.signerKey,
        "failed",
        d.now(),
      );
      current = after.signers ?? current;
      const attempts =
        current.find((s) => s.signerKey === signer.signerKey)?.deliveryAttempts ?? 0;
      if (attempts >= COMPLETED_DELIVERY_MAX_ATTEMPTS) {
        console.error(
          `[Holosign] completed document ${row.id} gave up on signer ${signer.signerKey} after ${attempts} attempts; the landlord has to pass the PDF on`,
        );
      }
    }
  }

  if (allSignersSettled(current)) await d.store.markCompletedDelivered(row.id);
}

/** A pass of this process, while one is running. */
let passInFlight: Promise<ReconciliationSummary> | null = null;

/**
 * One reconciliation pass: close the orphan drafts, read the oldest reconciled
 * open documents, then deliver whatever has completed.
 *
 * A second call while a pass is running does nothing and says so, because two
 * passes writing the same `signers` column can lose a delivery record.
 */
export async function runReconciliation(
  deps?: Partial<ReconcileDeps>,
): Promise<ReconciliationSummary> {
  if (passInFlight) {
    console.log("[HolosignReconcile] a pass is already running; this one does nothing");
    return { skipped: true, orphansClosed: 0, reconciled: 0, delivered: 0 };
  }

  const pass = runPass(withDefaults(deps));
  passInFlight = pass;
  try {
    return await pass;
  } finally {
    passInFlight = null;
  }
}

async function runPass(d: ReconcileDeps): Promise<ReconciliationSummary> {
  let orphansClosed = 0;
  try {
    orphansClosed = await d.store.closeOrphanDrafts(d.now());
    if (orphansClosed > 0) {
      console.log(
        `[HolosignReconcile] closed ${orphansClosed} draft(s) whose bytes were never stored`,
      );
    }
  } catch (err) {
    console.error(`[HolosignReconcile] the orphan draft sweep failed: ${safeErrorMessage(err)}`);
  }

  const rows = await d.store.listNonTerminalDocuments(RECONCILE_BATCH);
  if (rows.length >= RECONCILE_BATCH) {
    console.log(
      `[HolosignReconcile] at least ${rows.length} open documents; anything beyond the batch waits for a later run`,
    );
  }

  // Grouped by owner so one dead connection costs one provider call, not one
  // per document.
  const byOwner = new Map<string, LeaseDocumentRow[]>();
  for (const row of rows) {
    const existing = byOwner.get(row.ownerId);
    if (existing) existing.push(row);
    else byOwner.set(row.ownerId, [row]);
  }

  let reconciled = 0;
  for (const [ownerId, ownerRows] of byOwner) {
    let ownerUnreachable = false;
    for (const row of ownerRows) {
      try {
        if (ownerUnreachable) continue;
        const outcome = await reconcileDocument(row, d);
        if (!outcome.ok) {
          ownerUnreachable = true;
          continue;
        }
        reconciled += 1;
      } catch (err) {
        console.error(
          `[HolosignReconcile] document ${row.id} could not be reconciled: ${safeErrorMessage(err)}`,
        );
      } finally {
        // In a finally, so a row that keeps failing moves to the back of the
        // order instead of blocking the front of every batch.
        await stampReconciled(d, row.id);
      }
    }
    if (ownerUnreachable) {
      console.log(
        `[HolosignReconcile] owner ${ownerId} is left alone for the rest of this pass`,
      );
    }
  }

  const completed = await d.store.listUndeliveredCompleted(RECONCILE_BATCH);
  let delivered = 0;
  for (const row of completed) {
    try {
      await deliverCompleted(row, d);
      delivered += 1;
    } catch (err) {
      console.error(
        `[HolosignReconcile] completed document ${row.id} could not be delivered: ${safeErrorMessage(err)}`,
      );
    }
  }

  return { skipped: false, orphansClosed, reconciled, delivered };
}

async function stampReconciled(d: ReconcileDeps, documentId: string): Promise<void> {
  try {
    await d.store.touchReconciled(documentId);
  } catch (err) {
    console.error(
      `[HolosignReconcile] document ${documentId} could not be stamped: ${safeErrorMessage(err)}`,
    );
  }
}
