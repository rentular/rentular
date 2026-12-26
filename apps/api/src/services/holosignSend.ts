/**
 * Sending a lease document, sending it again unchanged, withdrawing it and
 * discarding it.
 *
 * Every provider call in this module goes through `withLandlordClient`, which
 * is the single door onto a landlord's own key: it loads the credentials by
 * owner id, turns a 401 into `RECONNECT_REQUIRED` and rethrows everything
 * else. No client is constructed here.
 *
 * ## The outcome table
 *
 * Four things can happen to a send, and they are stored four different ways.
 * Every status the provider can answer has exactly one row here.
 *
 * | Answer | What it means | What happens to the row |
 * |---|---|---|
 * | `202` | accepted, status `sending` | stays `sending`, provider id stored |
 * | `400`, `402`, `403`, `413`, `429` | a definite refusal: the provider answered and did not send | `send_failed` with the code, slot freed |
 * | `401` | the key is dead, nothing was attempted on it | back to `draft`, unchanged, no error code |
 * | `404 NOT_FOUND` | the connected account holds no such document | closed with `markProviderGone`, slot freed, stored bytes dropped |
 * | `409`, `5xx`, a timeout or a network error | undecided: Rentular cannot tell whether it went out | left `sending` for the reconciler |
 *
 * A `409 INVALID_STATE` on send sits in the undecided group on purpose. The
 * spec says it means the provider's document is no longer `draft` or
 * `send_failed`, which usually means an earlier send did go through. Writing
 * `send_failed` there would tell a landlord that nothing was sent about a
 * document a tenant has already been emailed, so the reconciler reads the
 * truth from the provider instead.
 *
 * A `403` is stored as `SEND_FORBIDDEN` and never as `FORBIDDEN`. The
 * catalogue's `FORBIDDEN` copy is about Rentular's own platform key and tells
 * the landlord the fault is ours, which would be false for a refusal on their
 * own key. It is a definite refusal rather than a "back to draft" like a 401,
 * because the provider answered on this exact idempotency key and may replay
 * that answer: the next try has to use a new attempt, which is what
 * `send_failed` plus `reopenForResend` gives.
 *
 * ## What is never done here
 *
 * No page count is derived from the anchors. The count travels with the bytes,
 * is stored on the row, and a row without one is refused: a count taken from
 * the fields being checked would make the bounds check a tautology. No error's
 * message decides anything; the provider's code and status do. No error object
 * is logged whole, because a bearer key can sit inside a nested request-options
 * object on one.
 */

import {
  HolosignApiError,
  documentIdempotencyKey,
  safeErrorMessage,
  type HolosignClient,
  type HolosignDocument,
  type HolosignSigner,
} from "../lib/holosign";
import { assertFieldsWithinPage, holosignFieldsFrom } from "../lib/holosignAnchors";
import { isNotFoundError, toSigningError, type SigningErrorCode } from "../lib/holosignErrors";
import { withLandlordClient } from "../lib/holosignConnections";
import {
  DocumentInFlightError,
  applyProviderDocument,
  createDocumentRow,
  loadOpenDocument,
  markProviderDraft,
  markProviderGone,
  markSendFailed,
  markSending,
  markVoidedLocally,
  reopenForResend,
  returnToDraft,
  type DocumentSigner,
  type LeaseDocumentKind,
  type LeaseDocumentRow,
} from "../lib/leaseDocuments";
import { readLeaseDocumentBytes, writeLeaseDocumentBytes } from "@rentular/db";
import type { SignatureAnchor } from "../lib/pdfLetter";
import { buildRecipients, type LeaseDocumentContext } from "./leaseDocumentData";

/** How the provider client is built. Injectable so a test can hand one in. */
export interface SendDeps {
  makeClient?: (apiKey: string) => HolosignClient;
}

/** What a send, resend, withdraw or discard came to. */
export type SendOutcome =
  | { ok: true; document: LeaseDocumentRow }
  | {
      ok: false;
      code: SigningErrorCode;
      retryAfterMinutes?: number | null;
      document?: LeaseDocumentRow;
    };

/**
 * The file name of the multipart part. Fixed ASCII per kind: a property label
 * or a tenant name in a file name would reach a Content-Disposition header at
 * the provider.
 */
const FILE_NAME: Record<LeaseDocumentKind, string> = {
  agreement: "rental-agreement.pdf",
  key_receipt: "key-receipt.pdf",
};

/** One log line about one document, codes and identifiers only. */
function log(event: string, row: { id: string; leaseId: string }, code: string): void {
  console.log(`[Holosign] ${event}`, row.id, row.leaseId, code);
}

/** How a caught failure is stored, derived from the status and the code only. */
type Classified =
  | { kind: "gone" }
  | { kind: "definite"; code: SigningErrorCode; retryAfterMinutes: number | null }
  | { kind: "undecided"; code: SigningErrorCode; retryAfterMinutes: number | null };

/**
 * Put a failure in one of the three boxes.
 *
 * `forbiddenAs` is the code a 403 is stored under. On a send it is
 * `SEND_FORBIDDEN`; on a void there is nothing to say about sending, so the
 * mapped `FORBIDDEN` stands.
 */
function classify(err: unknown, forbiddenAs: SigningErrorCode | null): Classified {
  // The only predicate that may close a row. A bare 404 without NOT_FOUND is a
  // proxy page or a wrong API base, and reading that as a missing document
  // would drop the stored bytes of a perfectly good row.
  if (isNotFoundError(err)) return { kind: "gone" };

  const mapped = toSigningError(err);
  const outcome = { code: mapped.code, retryAfterMinutes: mapped.retryAfterMinutes };

  if (!(err instanceof HolosignApiError)) return { kind: "undecided", ...outcome };
  if (err.status === 403 && forbiddenAs !== null) {
    return { kind: "definite", code: forbiddenAs, retryAfterMinutes: null };
  }
  if (err.status === 404 || err.status === 409 || err.status >= 500) {
    return { kind: "undecided", ...outcome };
  }
  if (err.status >= 400) return { kind: "definite", ...outcome };
  return { kind: "undecided", ...outcome };
}

/** The moment a rate-limited document may be tried again, or null. */
function retryAfterFrom(retryAfterMinutes: number | null, now: Date): Date | null {
  if (retryAfterMinutes === null) return null;
  return new Date(now.getTime() + retryAfterMinutes * 60_000);
}

/** The signer list the provider is given, in the stored order. */
function providerSigners(signers: DocumentSigner[]): HolosignSigner[] {
  return [...signers]
    .sort((a, b) => a.order - b.order)
    .map((s) => ({ key: s.signerKey, name: s.name, email: s.email, order: s.order }));
}

/** The provider document name this row's request used, stored with its inputs. */
function storedName(row: LeaseDocumentRow): string {
  const inputs = row.inputs as { name?: unknown } | null;
  if (inputs && typeof inputs.name === "string" && inputs.name.trim() !== "") {
    return inputs.name;
  }
  // A row written before the name was stored, or an upload whose caller left
  // it out. The provider only needs a non-empty name.
  return row.kind === "agreement" ? "Rental agreement" : "Key receipt";
}

/** The signers of a row, as both the store and the provider want them. */
function signersOf(row: LeaseDocumentRow): DocumentSigner[] {
  return row.signers ?? [];
}

/**
 * Create the provider document when the row has none, then send it.
 *
 * Shared by `createAndSend` and `resendDocument`, so the outcome table above
 * exists exactly once. The caller has already made sure the bytes, the anchors
 * and the page count on the row are the ones that belong together.
 */
async function sendStoredDocument(
  row: LeaseDocumentRow,
  pdf: Buffer,
  deps: SendDeps,
): Promise<SendOutcome> {
  const signers = signersOf(row);
  if (signers.length === 0) {
    await markSendFailed(row.id, "VALIDATION_ERROR", null);
    log("send refused, no signers", row, "VALIDATION_ERROR");
    return { ok: false, code: "VALIDATION_ERROR", document: { ...row, status: "send_failed" } };
  }

  if (row.pageCount === null) {
    // Never recoverable by a retry, and no page count may be invented from the
    // anchors, so the row is closed rather than left holding the slot.
    await markSendFailed(row.id, "VALIDATION_ERROR", null);
    log("send refused, no page count", row, "VALIDATION_ERROR");
    return { ok: false, code: "VALIDATION_ERROR", document: { ...row, status: "send_failed" } };
  }

  const fields = holosignFieldsFrom(row.anchors ?? []);
  try {
    assertFieldsWithinPage(fields, row.pageCount);
  } catch (err) {
    console.error("[Holosign] stored fields do not fit the stored pages:", safeErrorMessage(err));
    await markSendFailed(row.id, "VALIDATION_ERROR", null);
    return { ok: false, code: "VALIDATION_ERROR", document: { ...row, status: "send_failed" } };
  }

  let current = row;

  if (current.providerDocumentId === null) {
    const created = await callProvider(
      current,
      (client) =>
        client.createDocument({
          pdf,
          fileName: FILE_NAME[current.kind],
          metadata: {
            name: storedName(current),
            signers: providerSigners(signers),
            fields,
          },
          idempotencyKey: documentIdempotencyKey(current.id, current.attempt, "create"),
        }),
      deps,
      "create",
    );

    if (!created.ok) {
      // Nothing is in flight yet: a definite refusal closes the row, a dead key
      // leaves the draft exactly as it was, and anything undecided leaves it a
      // draft with its bytes and its attempt for the landlord to send again.
      return await settleCreateFailure(current, created);
    }

    await markProviderDraft(current.id, created.document.id);
    current = { ...current, providerDocumentId: created.document.id };
  }

  const providerDocumentId = current.providerDocumentId;
  if (providerDocumentId === null) {
    return { ok: false, code: "failed", document: current };
  }

  const now = new Date();
  // Stamped before the call, so the reconciler can see how long a send that
  // never answered has been on the wire.
  const taken = await markSending(current.id, now);
  if (!taken) {
    log("send stopped, row is no longer a draft", current, "INVALID_STATE");
    return { ok: false, code: "INVALID_STATE", document: current };
  }
  current = { ...current, status: "sending", sendRequestedAt: now };

  const sent = await callProvider(
    current,
    (client) =>
      client.sendDocument({
        documentId: providerDocumentId,
        idempotencyKey: documentIdempotencyKey(current.id, current.attempt, "send"),
      }),
    deps,
    "send",
  );

  if (!sent.ok) return await settleSendFailure(current, sent, now);

  log("sent", current, sent.document.status);
  return { ok: true, document: current };
}

/** One provider call on the landlord's key, with its failure already sorted. */
type ProviderCall =
  | { ok: true; document: HolosignDocument }
  | { ok: false; connection: "NOT_CONNECTED" | "RECONNECT_REQUIRED" }
  | { ok: false; classified: Classified };

async function callProvider(
  row: LeaseDocumentRow,
  fn: (client: HolosignClient) => Promise<HolosignDocument>,
  deps: SendDeps,
  step: "create" | "send" | "void" | "read",
): Promise<ProviderCall> {
  try {
    const result = await withLandlordClient(row.ownerId, fn, deps);
    if (!result.ok) {
      log(`${step} not attempted`, row, result.code);
      return { ok: false, connection: result.code };
    }
    return { ok: true, document: result.value };
  } catch (err) {
    const forbiddenAs: SigningErrorCode | null =
      step === "create" || step === "send" ? "SEND_FORBIDDEN" : null;
    const classified = classify(err, forbiddenAs);
    console.error(
      `[Holosign] ${step} failed for document ${row.id} on lease ${row.leaseId}:`,
      safeErrorMessage(err),
    );
    return { ok: false, classified };
  }
}

/** What a failed create does to a row that has no provider document yet. */
async function settleCreateFailure(
  row: LeaseDocumentRow,
  call: Extract<ProviderCall, { ok: false }>,
): Promise<SendOutcome> {
  if ("connection" in call) {
    // The draft never left. It keeps its bytes, its attempt and its slot, so
    // the same request goes out on the same key once the key is replaced.
    return { ok: false, code: call.connection, document: row };
  }

  const { classified } = call;
  if (classified.kind === "gone") {
    await markProviderGone(row.id);
    return {
      ok: false,
      code: "PROVIDER_DOCUMENT_GONE",
      document: goneRow(row),
    };
  }

  if (classified.kind === "definite") {
    const now = new Date();
    await markSendFailed(
      row.id,
      classified.code,
      retryAfterFrom(classified.retryAfterMinutes, now),
    );
    log("create refused", row, classified.code);
    return {
      ok: false,
      code: classified.code,
      retryAfterMinutes: classified.retryAfterMinutes,
      document: { ...row, status: "send_failed", errorCode: classified.code, openSlot: null },
    };
  }

  log("create undecided", row, classified.code);
  return { ok: false, code: classified.code, document: row };
}

/** What a failed send does to a row that is already `sending`. */
async function settleSendFailure(
  row: LeaseDocumentRow,
  call: Extract<ProviderCall, { ok: false }>,
  now: Date,
): Promise<SendOutcome> {
  if ("connection" in call) {
    await returnToDraft(row.id);
    return {
      ok: false,
      code: call.connection,
      document: { ...row, status: "draft", errorCode: null, retryAfterAt: null },
    };
  }

  const { classified } = call;
  if (classified.kind === "gone") {
    await markProviderGone(row.id);
    return { ok: false, code: "PROVIDER_DOCUMENT_GONE", document: goneRow(row) };
  }

  if (classified.kind === "definite") {
    await markSendFailed(
      row.id,
      classified.code,
      retryAfterFrom(classified.retryAfterMinutes, now),
    );
    log("send refused", row, classified.code);
    return {
      ok: false,
      code: classified.code,
      retryAfterMinutes: classified.retryAfterMinutes,
      document: { ...row, status: "send_failed", errorCode: classified.code, openSlot: null },
    };
  }

  // Undecided: the row stays `sending` and the reconciler reads the provider.
  log("send undecided, left for the reconciler", row, classified.code);
  return { ok: false, code: classified.code, document: row };
}

/** The row as `markProviderGone` leaves it. */
function goneRow(row: LeaseDocumentRow): LeaseDocumentRow {
  return {
    ...row,
    status: "send_failed",
    errorCode: "PROVIDER_DOCUMENT_GONE",
    openSlot: null,
    retryAfterAt: null,
    sourcePdfSha256: null,
  };
}

/**
 * Store a new document and send it.
 *
 * The duplicate guard is the insert itself: `createDocumentRow` writes the
 * lease's open slot and a second open document of the same kind fails on the
 * unique index. There is deliberately no lookup in front of it, which would
 * only move the race.
 */
export async function createAndSend(p: {
  ctx: LeaseDocumentContext;
  kind: LeaseDocumentKind;
  source: "generated" | "uploaded";
  inputs: Record<string, unknown>;
  /** What the document is called at the provider, stored with the inputs. */
  name: string;
  pdf: Buffer;
  anchors: SignatureAnchor[];
  /** The page count of `pdf`, as reported by the code that produced the bytes. */
  pageCount: number;
  deps?: SendDeps;
}): Promise<SendOutcome> {
  const deps = p.deps ?? {};
  const recipients = buildRecipients(p.ctx);

  const missingEmail = recipients.filter((r) => r.email === null);
  if (missingEmail.length > 0) {
    // Refused before a row exists: a document nobody can be invited to is not
    // a draft worth keeping, and it would hold the lease's open slot.
    return { ok: false, code: "RECIPIENT_MISSING_EMAIL" };
  }

  if (!Number.isInteger(p.pageCount) || p.pageCount < 1) {
    return { ok: false, code: "VALIDATION_ERROR" };
  }
  if (p.anchors.length === 0 || p.anchors.some((a) => a.page > p.pageCount)) {
    return { ok: false, code: "VALIDATION_ERROR" };
  }

  const signers: DocumentSigner[] = recipients.map((r) => ({
    signerKey: r.signerKey,
    role: r.role,
    name: r.name,
    email: r.email as string,
    order: r.order,
    signedAt: null,
    deliveredAt: null,
    deliveryAttempts: 0,
    lastDeliveryAttemptAt: null,
  }));

  let row: LeaseDocumentRow;
  try {
    row = await createDocumentRow({
      leaseId: p.ctx.leaseId,
      ownerId: p.ctx.ownerId,
      kind: p.kind,
      source: p.source,
      language: p.ctx.language,
      inputs: { ...p.inputs, name: p.name },
      signers,
      anchors: p.anchors,
      pageCount: p.pageCount,
    });
  } catch (err) {
    if (err instanceof DocumentInFlightError) {
      const holder = await loadOpenDocument(p.ctx.leaseId, p.kind);
      return {
        ok: false,
        code: "DOCUMENT_IN_FLIGHT",
        ...(holder ? { document: holder } : {}),
      };
    }
    console.error("[Holosign] document row insert failed:", safeErrorMessage(err));
    return { ok: false, code: "failed" };
  }

  try {
    await writeLeaseDocumentBytes({ documentId: row.id, column: "source", bytes: p.pdf });
  } catch (err) {
    // A draft without bytes can never be sent, so it must not keep the slot.
    console.error("[Holosign] source bytes write failed:", safeErrorMessage(err));
    await markVoidedLocally(row.id);
    return { ok: false, code: "failed", document: { ...row, status: "voided", openSlot: null } };
  }

  return await sendStoredDocument({ ...row, sourcePdfSha256: "stored" }, p.pdf, deps);
}

/**
 * Send a stored document again, byte for byte.
 *
 * The stored bytes and the stored anchors are used, never a fresh render: a
 * pdfkit pass is not byte-identical across runs, and the same idempotency key
 * with a different body is a `409 IDEMPOTENCY_CONFLICT`.
 */
export async function resendDocument(
  row: LeaseDocumentRow,
  deps: SendDeps = {},
): Promise<SendOutcome> {
  if (row.status !== "draft" && row.status !== "send_failed") {
    log("resend refused", row, "INVALID_STATE");
    return { ok: false, code: "INVALID_STATE", document: row };
  }

  // Checked before anything touches the slot, whatever the status. Reopening a
  // row whose bytes `markProviderGone` dropped would leave a byte-less draft
  // holding the lease's slot while its card claims nothing was sent about a
  // document that may still be open at the provider.
  if (row.sourcePdfSha256 === null) {
    log("resend refused, no stored bytes", row, "INVALID_STATE");
    return { ok: false, code: "INVALID_STATE", document: row };
  }

  if (row.pageCount === null) {
    log("resend refused, no page count", row, "VALIDATION_ERROR");
    return { ok: false, code: "VALIDATION_ERROR", document: row };
  }

  const fields = holosignFieldsFrom(row.anchors ?? []);
  try {
    assertFieldsWithinPage(fields, row.pageCount);
  } catch (err) {
    console.error("[Holosign] stored fields do not fit the stored pages:", safeErrorMessage(err));
    return { ok: false, code: "VALIDATION_ERROR", document: row };
  }

  let pdf: Buffer | null;
  try {
    pdf = await readLeaseDocumentBytes({
      documentId: row.id,
      leaseId: row.leaseId,
      column: "source",
    });
  } catch (err) {
    console.error("[Holosign] source bytes read failed:", safeErrorMessage(err));
    return { ok: false, code: "failed", document: row };
  }
  if (pdf === null) {
    log("resend refused, bytes are gone", row, "INVALID_STATE");
    return { ok: false, code: "INVALID_STATE", document: row };
  }

  let current = row;
  if (row.status === "send_failed") {
    let attempt: number;
    try {
      attempt = await reopenForResend(row.id, row.leaseId, row.kind);
    } catch (err) {
      if (err instanceof DocumentInFlightError) {
        const holder = await loadOpenDocument(row.leaseId, row.kind);
        return {
          ok: false,
          code: "DOCUMENT_IN_FLIGHT",
          ...(holder ? { document: holder } : {}),
        };
      }
      console.error("[Holosign] resend reopen failed:", safeErrorMessage(err));
      return { ok: false, code: "failed", document: row };
    }
    if (attempt === 0) {
      log("resend refused, reopen matched no row", row, "INVALID_STATE");
      return { ok: false, code: "INVALID_STATE", document: row };
    }
    current = {
      ...row,
      status: "draft",
      attempt,
      errorCode: null,
      retryAfterAt: null,
      sendRequestedAt: null,
    };
  }

  return await sendStoredDocument(current, pdf, deps);
}

/**
 * Withdraw a document that is out for signature, or discard a stored draft.
 *
 * Discarding a draft never depends on the provider accepting a void. The
 * pinned spec documents `INVALID_STATE` on a void of a completed document and
 * says nothing about a draft, so the provider is read first (the read is what
 * proves nothing went out) and the void is tidying. Whatever the void answers,
 * the row is closed here, and that answer is logged as a code so plan 14-22 can
 * write down what the provider actually does.
 */
export async function withdrawDocument(
  row: LeaseDocumentRow,
  deps: SendDeps = {},
): Promise<SendOutcome> {
  if (row.status === "sending" || row.status === "sent" || row.status === "partially_signed") {
    return await withdrawOpenDocument(row, deps);
  }

  if (row.status === "draft") {
    return await discardDraft(row, deps);
  }

  log("withdraw refused", row, "INVALID_STATE");
  return { ok: false, code: "INVALID_STATE", document: row };
}

/** A document the tenant may already have seen: void it at the provider. */
async function withdrawOpenDocument(
  row: LeaseDocumentRow,
  deps: SendDeps,
): Promise<SendOutcome> {
  const providerDocumentId = row.providerDocumentId;
  if (providerDocumentId === null) {
    // Nothing can have gone out from an account that never got the document.
    await markVoidedLocally(row.id);
    log("withdrawn locally, no provider document", row, "voided");
    return { ok: true, document: { ...row, status: "voided", openSlot: null } };
  }

  const voided = await callProvider(
    row,
    (client) =>
      client.voidDocument({
        documentId: providerDocumentId,
        idempotencyKey: documentIdempotencyKey(row.id, row.attempt, "void"),
      }),
    deps,
    "void",
  );

  if (!voided.ok) {
    if ("connection" in voided) {
      return { ok: false, code: voided.connection, document: row };
    }
    if (voided.classified.kind === "gone") {
      // Nothing was withdrawn at the provider, so this is not reported as a
      // successful withdrawal: the row is closed under its own code.
      await markProviderGone(row.id);
      return { ok: false, code: "PROVIDER_DOCUMENT_GONE", document: goneRow(row) };
    }
    log("withdraw failed", row, voided.classified.code);
    return {
      ok: false,
      code: voided.classified.code,
      retryAfterMinutes: voided.classified.retryAfterMinutes,
      document: row,
    };
  }

  const updated = await applyProviderDocument(row, voided.document);
  log("withdrawn", row, voided.document.status);
  return { ok: true, document: updated };
}

/**
 * What the provider really answered a void with, as one word for the log.
 * Whether a draft can be voided at all is undocumented, so this is the line
 * plan 14-22 reads to find out.
 */
function voidAnswer(call: ProviderCall): string {
  if (call.ok) return call.document.status;
  if ("connection" in call) return call.connection;
  return call.classified.kind === "gone" ? "PROVIDER_DOCUMENT_GONE" : call.classified.code;
}

/** A draft: release it here, whatever the provider thinks of a draft void. */
async function discardDraft(row: LeaseDocumentRow, deps: SendDeps): Promise<SendOutcome> {
  const providerDocumentId = row.providerDocumentId;
  if (providerDocumentId === null) {
    // Holds for a draft whose bytes were never stored too: that row can never
    // be sent, so the landlord has to be able to get rid of it.
    await markVoidedLocally(row.id);
    log("draft discarded", row, "voided");
    return { ok: true, document: { ...row, status: "voided", openSlot: null } };
  }

  const read = await callProvider(
    row,
    (client) => client.getDocument(providerDocumentId),
    deps,
    "read",
  );

  if (!read.ok) {
    if ("connection" in read) {
      return { ok: false, code: read.connection, document: row };
    }
    if (read.classified.kind === "gone") {
      // The connected account has no such document, so nothing went out from
      // it. Closing locally is correct and no void is possible.
      await markVoidedLocally(row.id);
      log("draft discarded, provider has no such document", row, "voided");
      return { ok: true, document: { ...row, status: "voided", openSlot: null } };
    }
    log("draft discard blocked by a failed read", row, read.classified.code);
    return { ok: false, code: read.classified.code, document: row };
  }

  const providerStatus = read.document.status;
  if (providerStatus !== "draft" && providerStatus !== "send_failed") {
    // It did go out. The row takes the provider's truth and nothing is voided:
    // withdrawing a sent document is the other branch, which the landlord has
    // to choose knowing the tenant has been emailed.
    const updated = await applyProviderDocument(row, read.document);
    log("draft discard refused, document already left", row, providerStatus);
    return { ok: false, code: "INVALID_STATE", document: updated };
  }

  const voided = await callProvider(
    row,
    (client) =>
      client.voidDocument({
        documentId: providerDocumentId,
        idempotencyKey: documentIdempotencyKey(row.id, row.attempt, "void"),
      }),
    deps,
    "void",
  );
  log("draft void attempted", row, voidAnswer(voided));

  await markVoidedLocally(row.id);
  return { ok: true, document: { ...row, status: "voided", openSlot: null } };
}
