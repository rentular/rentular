/**
 * Provider codes to Rentular outcomes.
 *
 * Holosign answers one envelope from every endpoint, `{ error, code }`, and
 * says in its own spec that the text can change while the code is the stable
 * contract. So this module reads `code` and `status` and nothing else. Nothing
 * here looks at the text of an error, and a test asserts that two errors with
 * one code and different text map the same way.
 *
 * `SIGNING_ERROR_CODES` and the web catalogue of `signing.errors.<code>`
 * strings are two halves of one list. A code added here without its four
 * locale strings shows the landlord the fallback copy instead of the real
 * reason, so keep this tuple and that catalogue in step.
 */

import { HolosignApiError } from "./holosign";

export const SIGNING_ERROR_CODES = [
  "QUOTA_EXCEEDED",
  "RATE_LIMITED",
  "FORBIDDEN",
  "INVALID_STATE",
  "IDEMPOTENCY_IN_PROGRESS",
  "VALIDATION_ERROR",
  "INVALID_UPLOAD",
  "ENCRYPTED_PDF",
  "FILE_TOO_LARGE",
  "FILE_TOO_LARGE_AFTER_SIGNATURE_PAGE",
  "NO_FILE",
  "INTERNAL_ERROR",
  "RECONNECT_REQUIRED",
  "NOT_CONNECTED",
  "DOCUMENT_IN_FLIGHT",
  "PROVIDER_DOCUMENT_GONE",
  "SEND_FORBIDDEN",
  "RECIPIENT_MISSING_EMAIL",
  "MISSING_PARTICULARS",
  "DEPOSIT_OVER_CAP",
  "CLAUSE_VOID",
  "ASK_AGAIN_TOMORROW",
  "EMAIL_LOCKED",
  "BAD_KEY",
  "failed",
] as const;

export type SigningErrorCode = (typeof SIGNING_ERROR_CODES)[number];

export interface SigningError {
  code: SigningErrorCode;
  httpStatus: number;
  retryAfterMinutes: number | null;
}

/**
 * Provider code to outcome, one to one.
 *
 * Several of these are Rentular building the request wrong rather than
 * anything a landlord did: an idempotency key reused with a different body, a
 * key omitted, a content type the provider does not take. They all land on
 * VALIDATION_ERROR, whose copy says so and points at support.
 */
const BY_PROVIDER_CODE: Record<string, { code: SigningErrorCode; httpStatus: number }> = {
  QUOTA_EXCEEDED: { code: "QUOTA_EXCEEDED", httpStatus: 402 },
  RATE_LIMITED: { code: "RATE_LIMITED", httpStatus: 429 },
  FORBIDDEN: { code: "FORBIDDEN", httpStatus: 403 },
  INVALID_STATE: { code: "INVALID_STATE", httpStatus: 409 },
  IDEMPOTENCY_IN_PROGRESS: { code: "IDEMPOTENCY_IN_PROGRESS", httpStatus: 409 },
  VALIDATION_ERROR: { code: "VALIDATION_ERROR", httpStatus: 400 },
  INVALID_UPLOAD: { code: "INVALID_UPLOAD", httpStatus: 400 },
  PAYLOAD_TOO_LARGE: { code: "FILE_TOO_LARGE", httpStatus: 413 },
  IDEMPOTENCY_CONFLICT: { code: "VALIDATION_ERROR", httpStatus: 400 },
  IDEMPOTENCY_KEY_REQUIRED: { code: "VALIDATION_ERROR", httpStatus: 400 },
  UNSUPPORTED_MEDIA_TYPE: { code: "VALIDATION_ERROR", httpStatus: 400 },
  INTERNAL_ERROR: { code: "INTERNAL_ERROR", httpStatus: 502 },
};

/** The provider answered, but with something this module does not recognise. */
const UNRECOGNISED: SigningError = { code: "INTERNAL_ERROR", httpStatus: 502, retryAfterMinutes: null };

/** Rentular did not get an answer at all, so it cannot say what happened. */
const UNDECIDED: SigningError = { code: "failed", httpStatus: 502, retryAfterMinutes: null };

/** Whole minutes to wait, rounded up, never less than one. */
function toMinutes(seconds: number | null): number {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 60) return 1;
  return Math.ceil(seconds / 60);
}

/**
 * What one failure means for a document.
 *
 * Reads `status` first for the three cases where the status settles the
 * question on every endpoint, then the code. A failure that is not an answer
 * from the provider at all, a network error or the client's own request
 * timeout, is undecided: its copy tells the landlord to reload and check,
 * because from here Rentular cannot tell whether the document went out.
 */
export function toSigningError(err: unknown): SigningError {
  if (!(err instanceof HolosignApiError)) return UNDECIDED;

  // A 401 is a dead connection and never a send failure. The provider returns
  // the same body for a missing header, a malformed one and a revoked key, so
  // there is nothing to tell apart: the recovery is a fresh account request.
  if (err.status === 401) {
    return { code: "RECONNECT_REQUIRED", httpStatus: 409, retryAfterMinutes: null };
  }

  // A 403 is a valid key that may not do this: a collected landlord key used on
  // an account-request endpoint, or Rentular's own account address unconfirmed.
  if (err.status === 403) {
    return { code: "FORBIDDEN", httpStatus: 403, retryAfterMinutes: null };
  }

  // A 404 is two different things, and the difference is what may close a row.
  // Carrying NOT_FOUND it means the connected account does not hold the
  // document, which is what a landlord who reconnected with a different
  // Holosign account gets on every later read. Carrying anything else, or
  // nothing, it is a proxy page, a provider fault or a wrong HOLOSIGN_API_BASE,
  // and reading that as a missing document would close every open row at once.
  if (err.status === 404) {
    return err.code === "NOT_FOUND"
      ? { code: "PROVIDER_DOCUMENT_GONE", httpStatus: 409, retryAfterMinutes: null }
      : UNRECOGNISED;
  }

  const mapped = BY_PROVIDER_CODE[err.code];
  if (mapped === undefined) return UNRECOGNISED;

  return {
    code: mapped.code,
    httpStatus: mapped.httpStatus,
    retryAfterMinutes: mapped.code === "RATE_LIMITED" ? toMinutes(err.retryAfterSeconds) : null,
  };
}

/** The landlord's key no longer works and the connection has to be made again. */
export function isReconnectError(err: unknown): boolean {
  return err instanceof HolosignApiError && err.status === 401;
}

/**
 * The connected Holosign account holds no such document, so a row pointing at
 * it can be closed.
 *
 * Status 404 is not enough on its own: a bad gateway or a wrong API base
 * answers 404 too, and closing a row on that would drop the stored source PDF
 * and free the lease's slot for a second document to the same tenant. The
 * callers that close a row branch on this predicate and never compare codes
 * themselves.
 */
export function isNotFoundError(err: unknown): boolean {
  return err instanceof HolosignApiError && err.status === 404 && err.code === "NOT_FOUND";
}
