/**
 * The Holosign HTTP client.
 *
 * Holosign signs documents over a plain JSON API addressed with a per-landlord
 * bearer key, so this is raw fetch rather than a vendor SDK, built on the same
 * shape as `lib/enableBanking.ts`: an injectable `fetchImpl`, one private
 * `request`, and a body read as text before anything tries to parse it.
 *
 * Every provider fact encoded here comes from the pinned spec in
 * `.planning/phases/14-.../holosign-openapi-2026-12-23.yaml`. The API is in
 * beta and the spec is the provider's own claim, not verified behaviour, so
 * keeping the facts in one file is deliberate: a spec change should be one diff.
 */

/** The one production host. There is no sandbox. */
export const HOLOSIGN_API_BASE_DEFAULT = "https://app.holosign.co";

/** The multipart create transport's ceiling, in bytes, from the spec. */
export const HOLOSIGN_FILE_MAX = 4_000_000;

/**
 * The deadline on one provider call, covering both the wait for headers and
 * the read of the body.
 *
 * This must stay well under `SEND_CONFIRM_GRACE_SECONDS` in
 * `lib/leaseDocuments.ts`, which is 120 seconds. That constant is how long the
 * reconciler waits before it may treat a `sending` row as never having left,
 * hand it back to the landlord as a draft, and let them discard it. If a send
 * call could still be on the wire at that point, a landlord could discard a
 * lease that was about to reach the tenant. Node's own fetch has no deadline
 * short enough to rely on: it will wait roughly five minutes for headers.
 */
export const HOLOSIGN_REQUEST_TIMEOUT_MS = 60_000;

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export type HolosignDocumentStatus =
  | "draft"
  | "sending"
  | "sent"
  | "send_failed"
  | "partially_signed"
  | "completed"
  | "expired"
  | "voided";

export interface HolosignSigner {
  key: string;
  name: string;
  email: string;
  order: number;
}

export interface HolosignField {
  signer_key: string;
  type: "signature";
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  required: boolean;
}

export interface HolosignCreateMetadata {
  name: string;
  signers: HolosignSigner[];
  fields: HolosignField[];
}

export interface HolosignDocument {
  id: string;
  name: string;
  status: HolosignDocumentStatus;
  created_at: string;
  sent_at: string | null;
  completed_at: string | null;
  expires_at: string | null;
  signers: Array<{ id: string; name: string; email: string; signed_at?: string | null }>;
}

export interface HolosignAccountRequest {
  id: string;
  email: string;
  status: "pending" | "approved" | "declined" | "expired";
  expires_at: string;
  key_collected: boolean;
}

export interface HolosignClientOptions {
  baseUrl?: string;
  fetchImpl?: FetchLike;
  now?: () => Date;
  timeoutMs?: number;
}

/**
 * An answer from Holosign that was not a success.
 *
 * It carries the status, the machine code and the retry hint, and nothing else.
 * No request init, no headers, no provider message text. A bearer key sits in a
 * nested request-options object on a GoCardless or a Ponto error, which is
 * exactly how one reaches a log line, so nothing of the sort is ever attached
 * here. Branch on `code`, never on the text: the provider says the text can
 * change and the code is the stable contract.
 */
export class HolosignApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds: number | null;

  constructor(status: number, code: string, retryAfterSeconds: number | null = null) {
    super(`Holosign ${status} ${code}`);
    this.name = "HolosignApiError";
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/**
 * The idempotency key for one mutating document call.
 *
 * A template literal of scalars, on purpose. This repo has already shipped a
 * key that serialised to "[object Object]" against GoCardless, which silently
 * collapsed every create onto a single key. Nothing object-shaped and nothing
 * random may appear here: the key has to be the same string on a retry of the
 * same attempt, or the provider's dedupe does nothing.
 */
export function documentIdempotencyKey(
  documentRowId: string,
  attempt: number,
  step: "create" | "send" | "void",
): string {
  if (typeof documentRowId !== "string" || documentRowId.trim() === "") {
    throw new Error("documentIdempotencyKey needs a document row id");
  }
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new Error("documentIdempotencyKey needs a positive whole attempt number");
  }
  return `rentular-doc-${documentRowId}-${attempt}-${step}`;
}

/**
 * The only thing that may be logged about a caught error.
 *
 * An error object is never logged whole, because a bearer key can sit inside a
 * nested request-options object on it: `routes/stripe.ts` carries the same
 * helper for the same reason, and the GoCardless and Ponto paths have the same
 * exposure. Take the text and nothing else.
 */
export function safeErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** True when these bytes begin with the `%PDF-` magic the provider checks. */
function looksLikePdf(bytes: Buffer): boolean {
  return bytes.byteLength >= 5 && bytes.subarray(0, 5).toString("latin1") === "%PDF-";
}

/**
 * Refuse a file the provider would refuse, before spending a request on it.
 * An oversize body is also a denial-of-service shape we should not forward.
 */
function assertSendablePdf(pdf: Buffer): void {
  if (pdf.byteLength > HOLOSIGN_FILE_MAX) {
    throw new HolosignApiError(413, "PAYLOAD_TOO_LARGE");
  }
  if (!looksLikePdf(pdf)) {
    throw new HolosignApiError(400, "INVALID_UPLOAD");
  }
}

/** `Retry-After` in whole seconds, or null when there is no usable value. */
function retryAfterSeconds(res: Response): number | null {
  let raw: string | null = null;
  try {
    raw = res.headers.get("Retry-After");
  } catch {
    raw = null;
  }
  if (raw === null || raw.trim() === "") return null;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return Math.floor(seconds);
}

/**
 * Settle with `promise`, or reject with the signal's reason as soon as it
 * aborts, whichever happens first.
 *
 * This is what stops a provider that answers with headers and then stalls the
 * body from holding a request open: `fetch` honours the signal while it waits
 * for headers, but a body read started after that would otherwise wait for
 * ever. The listener is removed as soon as the promise settles, so a signal
 * that times out after a successful read produces no late rejection.
 */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

interface RequestOptions {
  /** Query parameters; empty and undefined values are dropped. */
  query?: Record<string, string | undefined>;
  /** A JSON request body. Sets `Content-Type: application/json`. */
  body?: unknown;
  /** A multipart body. The Content-Type and boundary are fetch's to write. */
  form?: FormData;
  /** Sent as `Idempotency-Key`. Omitted entirely when undefined. */
  idempotencyKey?: string;
  /** Read a successful response as bytes rather than JSON. */
  binary?: boolean;
}

export class HolosignClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;
  /** Kept injectable so a caller can hold the clock still in a test. */
  readonly now: () => Date;
  private readonly timeoutMs: number;

  constructor(apiKey: string, opts: HolosignClientOptions = {}) {
    this.apiKey = apiKey;
    this.baseUrl = (opts.baseUrl || process.env.HOLOSIGN_API_BASE || HOLOSIGN_API_BASE_DEFAULT).replace(/\/$/, "");
    if (process.env.NODE_ENV === "production" && !this.baseUrl.startsWith("https://")) {
      // A landlord's tenant lease and a bearer key would otherwise travel in
      // the clear to whatever HOLOSIGN_API_BASE happens to point at.
      throw new Error("HOLOSIGN_API_BASE must be an https url in production");
    }
    this.fetchImpl = opts.fetchImpl || ((url, init) => fetch(url, init));
    this.now = opts.now || (() => new Date());
    this.timeoutMs = opts.timeoutMs ?? HOLOSIGN_REQUEST_TIMEOUT_MS;
  }

  private async request<T>(method: "GET" | "POST", path: string, opts: RequestOptions = {}): Promise<T> {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(opts.query || {})) {
      if (v !== undefined && v !== "") qs.set(k, v);
    }
    const url = `${this.baseUrl}${path}${qs.toString() ? `?${qs.toString()}` : ""}`;

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: opts.binary ? "application/pdf" : "application/json",
    };
    if (opts.idempotencyKey !== undefined) {
      if (typeof opts.idempotencyKey !== "string" || opts.idempotencyKey.trim() === "") {
        throw new HolosignApiError(400, "IDEMPOTENCY_KEY_REQUIRED");
      }
      headers["Idempotency-Key"] = opts.idempotencyKey;
    }
    if (opts.form === undefined && opts.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }

    // One deadline per request, covering the wait for headers and the body read.
    const signal = AbortSignal.timeout(this.timeoutMs);
    let body: FormData | string | undefined;
    if (opts.form !== undefined) {
      body = opts.form;
    } else if (opts.body !== undefined) {
      body = JSON.stringify(opts.body);
    }

    // A timeout is rethrown exactly as the runtime raised it, a DOMException
    // named TimeoutError, never wrapped in HolosignApiError: it is not an
    // answer from the provider, and toSigningError reads it as undecided.
    const res = await this.fetchImpl(url, { method, headers, body, signal });

    if (opts.binary && res.ok) {
      const bytes = await raceAbort(res.arrayBuffer(), signal);
      return Buffer.from(bytes) as unknown as T;
    }

    const text = await raceAbort(res.text(), signal);
    let json: unknown = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }

    if (!res.ok) {
      const envelope = (json || {}) as { code?: unknown };
      const code =
        typeof envelope.code === "string" && envelope.code !== "" ? envelope.code : "INTERNAL_ERROR";
      throw new HolosignApiError(res.status, code, retryAfterSeconds(res));
    }

    return json as T;
  }

  /** Create a draft. This never sends; call sendDocument separately. */
  async createDocument(p: {
    pdf: Buffer;
    fileName: string;
    metadata: HolosignCreateMetadata;
    idempotencyKey: string;
  }): Promise<HolosignDocument> {
    assertSendablePdf(p.pdf);
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(p.pdf)], { type: "application/pdf" }), p.fileName);
    // A JSON string, not a nested multipart part. The geometry inside is passed
    // through unchanged; this module does not convert coordinates.
    form.append("metadata", JSON.stringify(p.metadata));
    return this.request<HolosignDocument>("POST", "/api/v1/documents", {
      form,
      idempotencyKey: p.idempotencyKey,
    });
  }

  /**
   * Send a draft. Asynchronous: the 202 body carries the non-terminal
   * `sending` status, never a finished one.
   */
  async sendDocument(p: {
    documentId: string;
    idempotencyKey: string;
    expiryDays?: number;
  }): Promise<HolosignDocument> {
    return this.request<HolosignDocument>(
      "POST",
      `/api/v1/documents/${encodeURIComponent(p.documentId)}/send`,
      {
        idempotencyKey: p.idempotencyKey,
        body: p.expiryDays === undefined ? undefined : { expiry_days: p.expiryDays },
      },
    );
  }

  /** The canonical read, and the documented polling fallback for a send. */
  async getDocument(documentId: string): Promise<HolosignDocument> {
    return this.request<HolosignDocument>("GET", `/api/v1/documents/${encodeURIComponent(documentId)}`);
  }

  /** Cancel a document. Synchronous: the 200 body is already the final state. */
  async voidDocument(p: { documentId: string; idempotencyKey: string }): Promise<HolosignDocument> {
    return this.request<HolosignDocument>(
      "POST",
      `/api/v1/documents/${encodeURIComponent(p.documentId)}/void`,
      { idempotencyKey: p.idempotencyKey },
    );
  }

  /** The completed PDF. Only valid once the document is `completed`. */
  async downloadDocument(documentId: string): Promise<Buffer> {
    const bytes = await this.request<Buffer>(
      "GET",
      `/api/v1/documents/${encodeURIComponent(documentId)}/download`,
      { binary: true },
    );
    if (!looksLikePdf(bytes)) {
      // A proxy sign-in page or an error body served with a 200. Not a PDF, so
      // it must not be stored as the signed lease.
      throw new HolosignApiError(502, "INVALID_UPLOAD");
    }
    return bytes;
  }

  /** The cheapest call that proves a key still works. Throws 401 when it does not. */
  async verifyKey(): Promise<void> {
    await this.request<unknown>("GET", "/api/v1/documents", { query: { limit: "1" } });
  }

  /**
   * Ask the owner of an email address to let Rentular use their Holosign
   * account. Takes no Idempotency-Key: the provider does not accept one here.
   */
  async createAccountRequest(p: {
    name: string;
    email: string;
    returnUrl?: string;
  }): Promise<HolosignAccountRequest> {
    return this.request<HolosignAccountRequest>("POST", "/api/v1/account-requests", {
      body: {
        name: p.name,
        email: p.email,
        ...(p.returnUrl === undefined ? {} : { return_url: p.returnUrl }),
      },
    });
  }

  /** Poll one request. There is no webhook for approvals. */
  async getAccountRequest(id: string): Promise<HolosignAccountRequest> {
    return this.request<HolosignAccountRequest>(
      "GET",
      `/api/v1/account-requests/${encodeURIComponent(id)}`,
    );
  }

  /**
   * Collect the key of an approved request. It is in this response and nowhere
   * else, so the caller must store it before doing anything else. Takes no
   * body and no Idempotency-Key.
   */
  async collectAccountRequestKey(id: string): Promise<{ apiKey: string }> {
    const r = await this.request<{ api_key: string }>(
      "POST",
      `/api/v1/account-requests/${encodeURIComponent(id)}/key`,
    );
    return { apiKey: r.api_key };
  }
}
