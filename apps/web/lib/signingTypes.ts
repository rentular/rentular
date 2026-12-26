/**
 * The shapes the signing API returns to the browser, shared by the settings
 * panel and the lease page so both read one definition.
 *
 * The connection projection carries no credential of any kind, following
 * `toConnectionStatus(row)` in `apps/api/src/lib/gocardlessConnections.ts`.
 */

export type SigningConnectionState =
  | "not_connected"
  | "pending"
  | "approved"
  | "connected"
  | "declined"
  | "expired"
  | "reconnect_required";

export interface SigningConnectionStatus {
  state: SigningConnectionState;
  email: string | null;
  requestId: string | null;
  connectedAt: string | null;
  expiresAt: string | null;
  declinedAt: string | null;
  lockedUntil: string | null;
  askAgainFrom: string | null;
}

export type SigningDocumentStatus =
  | "draft"
  | "sending"
  | "sent"
  | "partially_signed"
  | "completed"
  | "send_failed"
  | "expired"
  | "voided";

export interface SigningDocumentView {
  id: string;
  kind: "agreement" | "key_receipt";
  source: "generated" | "uploaded";
  status: SigningDocumentStatus;
  errorCode: string | null;
  retryAfterMinutes: number | null;
  capMonths: number | null;
  sentAt: string | null;
  expiresAt: string | null;
  completedAt: string | null;
  signers: Array<{ name: string; signedAt: string | null }>;
  hasPdf: boolean;
  /** True for a stored document in `draft` or `send_failed` whose bytes Rentular still holds. */
  canResend: boolean;
  /**
   * True once a document has been `sending` for more than a minute, which is
   * when the card explains what Rentular is waiting for.
   */
  sendingSlow: boolean;
  /** Signers the completed PDF could not be emailed to. */
  undeliveredTo: string[];
}

export type ClauseVerdict = "enforceable" | "permitted_unenforceable" | "void";

export interface SigningParticular {
  key: string;
  labelKey: string;
  kind: "text" | "date" | "choice" | "text_or_none";
  required: boolean;
  subjectName: string | null;
  options: string[] | null;
  suggestion: string | null;
  requiredWhen: { key: string; values: string[] } | null;
  /**
   * Keys that, once all answered, make this particular no longer required.
   * This is the Flemish choice between the national register number and the
   * date and place of birth.
   */
  requiredUnless: string[] | null;
}

export interface LeaseSigningState {
  connectionState: SigningConnectionState;
  region: "flanders" | "wallonia" | "brussels";
  leaseType: string;
  language: "nl" | "fr" | "de" | "en";
  recipients: Array<{
    signerKey: string;
    role: "tenant" | "landlord";
    name: string;
    email: string | null;
    order: number;
    tenantId: string | null;
  }>;
  documents: {
    agreement: SigningDocumentView | null;
    keyReceipt: SigningDocumentView | null;
  };
  clauses: Array<{ clauseId: string; verdict: ClauseVerdict }>;
  particulars: SigningParticular[];
  annexRequired: boolean;
  /**
   * Computed by the API from the caller's role on the lease's property. This
   * is the only edit flag the signing surfaces use, because the lease page has
   * none of its own.
   */
  canSend: boolean;
}

/** The codes that have their own `signing.errors.*` entry in the catalogues. */
const KNOWN_ERROR_CODES = [
  "QUOTA_EXCEEDED",
  "RATE_LIMITED",
  "FORBIDDEN",
  "SEND_FORBIDDEN",
  "INVALID_STATE",
  "IDEMPOTENCY_IN_PROGRESS",
  "VALIDATION_ERROR",
  "INVALID_UPLOAD",
  "ENCRYPTED_PDF",
  "FILE_TOO_LARGE",
  "FILE_TOO_LARGE_AFTER_SIGNATURE_PAGE",
  "NO_FILE",
  "MISSING_PARTICULARS",
  "DEPOSIT_OVER_CAP",
  "CLAUSE_VOID",
  "RECIPIENT_MISSING_EMAIL",
  "DOCUMENT_IN_FLIGHT",
  "NOT_CONNECTED",
  "PROVIDER_DOCUMENT_GONE",
  "INTERNAL_ERROR",
] as const;

/**
 * The message key for a stored code, branching on the code and never on the
 * provider's own message text. A 401 is deliberately absent: it flips the
 * connection to `reconnect_required` and shows the reconnect copy instead.
 */
export function signingErrorKey(code: string | null | undefined): string {
  if (code && (KNOWN_ERROR_CODES as readonly string[]).includes(code)) {
    return `errors.${code}`;
  }
  return "errors.failed";
}

/** The most Holosign accepts, in bytes, checked before an upload starts. */
export const SIGNING_FILE_MAX = 4_000_000;
