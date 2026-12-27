/**
 * A stand-in for the Holosign API, for the e2e stack only.
 *
 * Holosign has no sandbox and no test environment: there is one server,
 * labelled Production, and the only way to exercise the account-request flow
 * for real is to send an approval email to a real address. So the browser
 * suite drives this instead, and what it proves is that Rentular behaves
 * correctly against the pinned spec
 * (`.planning/phases/14-.../holosign-openapi-2026-12-23.yaml`), not that the
 * spec describes Holosign. Plan 22 records what stays unverified.
 *
 * Three rules hold the file together:
 *
 * 1. **It binds 127.0.0.1 and nothing else.** The `/__control` paths below are
 *    not Holosign and must never be reachable from anywhere but the test run.
 * 2. **It refuses what the spec says the provider refuses.** A missing or
 *    object-shaped `Idempotency-Key`, a field coordinate outside 0 to 100, a
 *    page below 1 and a signer order that is not a 0-based contiguous sequence
 *    are all 400s here. Those refusals are how the suite proves the SIG-04
 *    unit conversion and the header shape in a real run, rather than asserting
 *    the request looked plausible.
 * 3. **Nothing secret reaches the log.** A log entry carries the method, the
 *    path, the answered status and the `Idempotency-Key`; never a bearer
 *    token, never a request body, never a webhook secret. An idempotency key
 *    is a Rentular document row id plus an attempt number plus a step, and the
 *    row id is already in the browser's own URLs, so it is not a credential;
 *    it is recorded because the suite asserts on its exact value.
 *
 * Known simplifications, all of them deliberate and none of them exercised by
 * the suite: documents are not scoped to the key that created them, the key
 * collection deadline is not enforced, and the `read`, `create`, `mutate` and
 * `send` rate-limit buckets are not counted.
 *
 * Run it on its own with `tsx src/lib/holosignStub.ts` (the port comes from
 * `E2E_HOLOSIGN_PORT`), or call `startHolosignStub(port)`.
 */

import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

/** The platform credential `run-local.sh` hands the API. A fixed fake. */
export const PLATFORM_API_KEY = "hsk_live_e2e_platform";

/** The prefix of every key this stub issues. All of them are test values. */
export const ISSUED_KEY_PREFIX = "hsk_live_e2e_";

/** Both account-request deadlines are 7 days, per the spec. */
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

/** The expiry a sent document gets, matching the spec's `expiry_days` default. */
const SEND_EXPIRY_DAYS = 14;

/** The one value a mis-serialised idempotency key collapses to. */
const OBJECT_KEY = "[object Object]";

/** Paths that must carry an `Idempotency-Key`, per the pinned spec. */
const IDEMPOTENT_PATHS = [/^\/api\/v1\/documents$/, /^\/api\/v1\/documents\/[^/]+\/(send|void)$/];

export type StubDocumentStatus =
  | "draft"
  | "sending"
  | "sent"
  | "send_failed"
  | "partially_signed"
  | "completed"
  | "expired"
  | "voided";

interface StubSigner {
  id: string;
  key: string;
  name: string;
  email: string;
  order: number;
  signed_at: string | null;
}

interface StubDocument {
  id: string;
  name: string;
  status: StubDocumentStatus;
  created_at: string;
  sent_at: string | null;
  completed_at: string | null;
  expires_at: string | null;
  signers: StubSigner[];
}

interface StubAccountRequest {
  id: string;
  email: string;
  status: "pending" | "approved" | "declined" | "expired";
  expires_at: string;
  key_collected: boolean;
}

/** One line of the request log. See rule 3 at the top of this file. */
export interface StubLogEntry {
  method: string;
  path: string;
  status: number;
  /** The header value, or null when it was absent. Never a bearer token. */
  idempotencyKey: string | null;
  /** `typeof` the header value, so a non-string can be told from an absence. */
  idempotencyKeyType: string;
}

/**
 * Where deliveries go, as the provider holds it: on the account, set once, and
 * never a part of the request that triggers an event.
 */
interface WebhookTarget {
  url: string;
  secret: string;
}

interface StubState {
  accountRequests: Map<string, StubAccountRequest>;
  documents: Map<string, StubDocument>;
  /** Keys this stub handed out. A bearer token not in here is a 401. */
  issuedKeys: Set<string>;
  webhook: WebhookTarget | null;
  log: StubLogEntry[];
}

function emptyState(): StubState {
  return {
    accountRequests: new Map(),
    documents: new Map(),
    issuedKeys: new Set(),
    webhook: null,
    log: [],
  };
}

/**
 * A one page PDF, so a downloaded "signed" document is a file a human can open
 * and not just five magic bytes. Built once and served byte for byte.
 */
function buildCompletedPdf(): Buffer {
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
  ];
  const stream = "BT /F1 18 Tf 60 760 Td (Holosign e2e stub: signed document) Tj ET\n";
  objects.push(`5 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}endstream\nendobj\n`);

  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const object of objects) {
    offsets.push(body.length);
    body += object;
  }
  const startxref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${startxref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

const COMPLETED_PDF = buildCompletedPdf();

/** A key that looks like one of the provider's and is obviously a test value. */
function newApiKey(): string {
  return `${ISSUED_KEY_PREFIX}${randomBytes(16).toString("hex")}`;
}

function isoIn(ms: number): string {
  return new Date(Date.now() + ms).toISOString();
}

class HttpRefusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`${status} ${code}`);
    this.name = "HttpRefusal";
  }
}

function refuse(status: number, code: string): never {
  throw new HttpRefusal(status, code);
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function parseJson(body: Buffer): Record<string, unknown> {
  if (body.byteLength === 0) return {};
  try {
    const parsed: unknown = JSON.parse(body.toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      refuse(400, "VALIDATION_ERROR");
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof HttpRefusal) throw err;
    return refuse(400, "VALIDATION_ERROR");
  }
}

/**
 * The named parts of a `multipart/form-data` body.
 *
 * Deliberately small: the create transport sends exactly two parts, a `file`
 * and a `metadata` JSON string, and a part's declared content type is never
 * consulted. A body that does not parse is an `INVALID_UPLOAD`, which is what
 * the provider answers for bytes it cannot read.
 */
function parseMultipart(body: Buffer, contentType: string): Map<string, Buffer> {
  const marker = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  const boundary = (marker?.[1] ?? marker?.[2] ?? "").trim();
  if (boundary === "") refuse(415, "UNSUPPORTED_MEDIA_TYPE");

  const parts = new Map<string, Buffer>();
  const separator = Buffer.from(`--${boundary}`, "latin1");
  let cursor = body.indexOf(separator);
  if (cursor < 0) refuse(400, "INVALID_UPLOAD");

  while (cursor >= 0) {
    const start = cursor + separator.byteLength;
    if (body.subarray(start, start + 2).toString("latin1") === "--") break;
    const next = body.indexOf(separator, start);
    if (next < 0) break;

    const chunk = body.subarray(start, next);
    const headerEnd = chunk.indexOf(Buffer.from("\r\n\r\n", "latin1"));
    if (headerEnd < 0) refuse(400, "INVALID_UPLOAD");
    const headers = chunk.subarray(0, headerEnd).toString("latin1");
    // The part keeps its own trailing CRLF, which belongs to the separator.
    const content = chunk.subarray(headerEnd + 4, chunk.byteLength - 2);
    const named = /name="([^"]*)"/i.exec(headers);
    if (named) parts.set(named[1], content);

    cursor = next;
  }

  return parts;
}

function send(
  res: ServerResponse,
  status: number,
  payload: unknown,
  headers: Record<string, string> = {},
): void {
  if (Buffer.isBuffer(payload)) {
    res.writeHead(status, { "Content-Type": "application/pdf", ...headers });
    res.end(payload);
    return;
  }
  const text = JSON.stringify(payload ?? {});
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(text);
}

/** True when these bytes carry the `%PDF-` magic the provider checks. */
function looksLikePdf(bytes: Buffer): boolean {
  return bytes.byteLength >= 5 && bytes.subarray(0, 5).toString("latin1") === "%PDF-";
}

/**
 * The geometry rules of `ApiField` in the pinned spec, enforced.
 *
 * Every one of these is a plausible failure of a unit conversion: a value in
 * PDF points lands far outside 0 to 100, a y measured from the bottom lands
 * past the page edge once the height is added, and a 1-based page index off by
 * one lands on page 0.
 */
function assertFields(metadata: Record<string, unknown>): void {
  const signers = Array.isArray(metadata.signers) ? metadata.signers : [];
  if (signers.length === 0) refuse(400, "VALIDATION_ERROR");

  const keys = new Set<string>();
  const orders: number[] = [];
  for (const raw of signers) {
    const signer = (raw ?? {}) as Record<string, unknown>;
    if (typeof signer.key !== "string" || signer.key === "") refuse(400, "VALIDATION_ERROR");
    if (typeof signer.name !== "string" || signer.name === "") refuse(400, "VALIDATION_ERROR");
    if (typeof signer.email !== "string" || !signer.email.includes("@")) {
      refuse(400, "VALIDATION_ERROR");
    }
    if (!Number.isInteger(signer.order)) refuse(400, "VALIDATION_ERROR");
    keys.add(signer.key);
    orders.push(signer.order as number);
  }
  if (keys.size !== signers.length) refuse(400, "VALIDATION_ERROR");
  // Zero-based, unique and contiguous, which is what "sequential" means here.
  const sorted = [...orders].sort((a, b) => a - b);
  if (sorted.some((order, index) => order !== index)) refuse(400, "VALIDATION_ERROR");

  const fields = Array.isArray(metadata.fields) ? metadata.fields : [];
  for (const raw of fields) {
    const field = (raw ?? {}) as Record<string, unknown>;
    if (typeof field.signer_key !== "string" || !keys.has(field.signer_key)) {
      refuse(400, "VALIDATION_ERROR");
    }
    if (!Number.isInteger(field.page) || (field.page as number) < 1) {
      refuse(400, "VALIDATION_ERROR");
    }
    const box = ["x", "y", "width", "height"].map((name) => field[name]);
    if (box.some((value) => typeof value !== "number" || !Number.isFinite(value))) {
      refuse(400, "VALIDATION_ERROR");
    }
    const [x, y, width, height] = box as number[];
    if (x < 0 || y < 0 || width <= 0 || height <= 0) refuse(400, "VALIDATION_ERROR");
    if (x > 100 || y > 100 || width > 100 || height > 100) refuse(400, "VALIDATION_ERROR");
    if (x + width > 100 || y + height > 100) refuse(400, "VALIDATION_ERROR");
  }
}

export interface HolosignStub {
  server: Server;
  port: number;
  close(): Promise<void>;
}

export function startHolosignStub(port: number): Promise<HolosignStub> {
  let state = emptyState();

  /** The bearer token, or a 401 exactly as the spec describes it. */
  const requireKey = (req: IncomingMessage): string => {
    const header = req.headers.authorization ?? "";
    const presented = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    // A missing header, a malformed header and a revoked key are one answer.
    if (presented === "") refuse(401, "UNAUTHORIZED");
    if (presented !== PLATFORM_API_KEY && !state.issuedKeys.has(presented)) {
      refuse(401, "UNAUTHORIZED");
    }
    return presented;
  };

  /** Rentular's own platform credential, which alone may ask for an account. */
  const requirePlatformKey = (req: IncomingMessage): void => {
    if (requireKey(req) !== PLATFORM_API_KEY) refuse(403, "FORBIDDEN");
  };

  /** A collected key. The platform key may not touch a document (spec: 403). */
  const requireLandlordKey = (req: IncomingMessage): void => {
    if (requireKey(req) === PLATFORM_API_KEY) refuse(403, "FORBIDDEN");
  };

  const requireIdempotencyKey = (req: IncomingMessage): void => {
    const value = req.headers["idempotency-key"];
    // `IDEMPOTENCY_KEY_REQUIRED` for an absence, which is what the spec says,
    // and `VALIDATION_ERROR` for the one value a mis-serialised object becomes.
    if (value === undefined) refuse(400, "IDEMPOTENCY_KEY_REQUIRED");
    if (typeof value !== "string" || value.trim() === "") refuse(400, "VALIDATION_ERROR");
    if (value === OBJECT_KEY) refuse(400, "VALIDATION_ERROR");
  };

  const documentOr404 = (id: string): StubDocument => {
    const document = state.documents.get(id);
    // A document that never existed and one belonging to another owner are the
    // same answer, so a 404 is never proof that an id was never issued.
    if (!document) refuse(404, "NOT_FOUND");
    return document;
  };

  const requestOr404 = (id: string): StubAccountRequest => {
    const request = state.accountRequests.get(id);
    if (!request) refuse(404, "NOT_FOUND");
    return request;
  };

  /** The `data` an account request answers with, and nothing more. */
  const requestBody = (request: StubAccountRequest) => ({
    id: request.id,
    email: request.email,
    status: request.status,
    expires_at: request.expires_at,
    key_collected: request.key_collected,
  });

  const documentBody = (document: StubDocument, statusOverride?: StubDocumentStatus) => ({
    id: document.id,
    name: document.name,
    status: statusOverride ?? document.status,
    created_at: document.created_at,
    sent_at: document.sent_at,
    completed_at: document.completed_at,
    expires_at: document.expires_at,
    signers: document.signers.map((signer) => ({
      id: signer.id,
      name: signer.name,
      email: signer.email,
      order: signer.order,
      signed_at: signer.signed_at,
    })),
  });

  /**
   * Deliver one event, signed the way the provider signs it:
   * `HMAC-SHA256(secret, "<t>.<raw body>")`, hex, over exactly the bytes that
   * go on the wire. Re-serialising a parsed body would never match, so the
   * string that is signed is the string that is sent.
   *
   * The spec requires an HTTPS receiver. A loopback stack has no certificate
   * and no way to get one, so this delivers over http. That relaxation is the
   * stub's, never Rentular's: the receiver does not care which scheme carried
   * a delivery, it cares about the signature.
   */
  const deliver = async (
    target: WebhookTarget,
    type: "sent" | "completed",
    data: Record<string, unknown>,
  ): Promise<{ delivered: boolean; status: number | null }> => {
    const raw = JSON.stringify({
      id: `evt_${randomUUID()}`,
      type,
      created: Math.floor(Date.now() / 1000),
      data,
    });
    const t = String(Math.floor(Date.now() / 1000));
    const v1 = createHmac("sha256", target.secret).update(`${t}.${raw}`).digest("hex");

    try {
      const res = await fetch(target.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Holosign-Signature": `t=${t},v1=${v1}`,
        },
        body: raw,
      });
      return { delivered: res.ok, status: res.status };
    } catch {
      // A receiver that is down is the provider's problem to retry, and this
      // stub does not retry. The caller reports it and the suite fails.
      return { delivered: false, status: null };
    }
  };

  /** Mark a document completed, every signer signed, and say so. */
  const completeDocument = async (
    document: StubDocument,
    target: WebhookTarget,
  ): Promise<{ delivered: boolean; status: number | null }> => {
    const at = new Date().toISOString();
    document.status = "completed";
    document.completed_at = at;
    for (const signer of document.signers) signer.signed_at = at;

    return deliver(target, "completed", {
      document_id: document.id,
      document_name: document.name,
      status: "completed",
      completed_at: at,
      document_hash: randomBytes(32).toString("hex"),
      signers: document.signers.map((signer) => ({
        id: signer.id,
        name: signer.name,
        email: signer.email,
        signed_at: at,
      })),
    });
  };

  const handleProvider = async (
    req: IncomingMessage,
    res: ServerResponse,
    method: string,
    path: string,
  ): Promise<boolean> => {
    // POST /api/v1/account-requests
    if (method === "POST" && path === "/api/v1/account-requests") {
      requirePlatformKey(req);
      const body = parseJson(await readBody(req));
      const name = typeof body.name === "string" ? body.name.trim() : "";
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      if (name === "" || name.length > 200 || /holosign/i.test(name)) {
        refuse(400, "VALIDATION_ERROR");
      }
      if (!email.includes("@")) refuse(400, "VALIDATION_ERROR");
      if (body.return_url !== undefined) {
        const url = String(body.return_url);
        if (!url.startsWith("https://") || url.length > 2048) refuse(400, "VALIDATION_ERROR");
      }

      // A 200 returns an earlier request for this address: an open one, or one
      // declined in the last thirty days. Only a new address makes a 201.
      const existing = [...state.accountRequests.values()].find(
        (candidate) =>
          candidate.email === email &&
          (candidate.status === "pending" ||
            candidate.status === "approved" ||
            candidate.status === "declined"),
      );
      if (existing) {
        send(res, 200, requestBody(existing));
        return true;
      }

      const fresh: StubAccountRequest = {
        id: randomUUID(),
        email,
        status: "pending",
        expires_at: isoIn(SEVEN_DAYS_MS),
        key_collected: false,
      };
      state.accountRequests.set(fresh.id, fresh);
      send(res, 201, requestBody(fresh));
      return true;
    }

    // GET /api/v1/account-requests/{id}
    const readRequest = /^\/api\/v1\/account-requests\/([^/]+)$/.exec(path);
    if (method === "GET" && readRequest) {
      requirePlatformKey(req);
      send(res, 200, requestBody(requestOr404(decodeURIComponent(readRequest[1]))));
      return true;
    }

    // POST /api/v1/account-requests/{id}/key
    const collect = /^\/api\/v1\/account-requests\/([^/]+)\/key$/.exec(path);
    if (method === "POST" && collect) {
      requirePlatformKey(req);
      const request = requestOr404(decodeURIComponent(collect[1]));
      // One 409 for four causes, and the body never says which: not approved,
      // already collected, deadline passed, or the connection is dead.
      if (request.status !== "approved" || request.key_collected) refuse(409, "INVALID_STATE");
      const apiKey = newApiKey();
      state.issuedKeys.add(apiKey);
      request.key_collected = true;
      send(res, 201, { api_key: apiKey });
      return true;
    }

    // GET /api/v1/documents  (the read verifyKey() makes)
    if (method === "GET" && path === "/api/v1/documents") {
      requireLandlordKey(req);
      send(res, 200, { data: [], has_more: false, next_cursor: null });
      return true;
    }

    // POST /api/v1/documents
    if (method === "POST" && path === "/api/v1/documents") {
      requireLandlordKey(req);
      requireIdempotencyKey(req);
      const contentType = req.headers["content-type"] ?? "";
      if (!contentType.toLowerCase().includes("multipart/form-data")) {
        // The JSON `file_url` transport exists at the provider; Rentular never
        // uses it, so anything but multipart is refused here.
        refuse(415, "UNSUPPORTED_MEDIA_TYPE");
      }
      const parts = parseMultipart(await readBody(req), contentType);
      const file = parts.get("file");
      const metadataPart = parts.get("metadata");
      if (!file || !metadataPart) refuse(400, "VALIDATION_ERROR");
      if (!looksLikePdf(file)) refuse(400, "INVALID_UPLOAD");
      if (file.byteLength > 4_000_000) refuse(413, "PAYLOAD_TOO_LARGE");

      const metadata = parseJson(metadataPart);
      if (typeof metadata.name !== "string" || metadata.name === "") {
        refuse(400, "VALIDATION_ERROR");
      }
      assertFields(metadata);

      const document: StubDocument = {
        id: randomUUID(),
        name: metadata.name,
        status: "draft",
        created_at: new Date().toISOString(),
        sent_at: null,
        completed_at: null,
        expires_at: null,
        signers: (metadata.signers as Array<Record<string, unknown>>).map((signer) => ({
          id: randomUUID(),
          key: String(signer.key),
          name: String(signer.name),
          email: String(signer.email),
          order: Number(signer.order),
          signed_at: null,
        })),
      };
      state.documents.set(document.id, document);
      send(res, 201, documentBody(document));
      return true;
    }

    // POST /api/v1/documents/{id}/send
    const sendDocument = /^\/api\/v1\/documents\/([^/]+)\/send$/.exec(path);
    if (method === "POST" && sendDocument) {
      requireLandlordKey(req);
      requireIdempotencyKey(req);
      await readBody(req);
      const document = documentOr404(decodeURIComponent(sendDocument[1]));
      // The guard on the document's own state, independent of the header, is
      // what stops a second send.
      if (document.status !== "draft" && document.status !== "send_failed") {
        refuse(409, "INVALID_STATE");
      }
      document.sent_at = new Date().toISOString();
      document.expires_at = isoIn(SEND_EXPIRY_DAYS * 24 * 60 * 60 * 1000);
      // Asynchronous: this answer carries the non-terminal `sending`, and the
      // next read reports `sent`. The stored status is already `sent` because
      // nothing here actually queues anything.
      document.status = "sent";
      send(res, 202, documentBody(document, "sending"));

      // The `sent` event, which is what the spec says lets a caller stop
      // polling after a 202. Fired after the answer, so a receiver that reads
      // the document back always finds the send already recorded.
      const target = state.webhook;
      if (target) {
        setImmediate(() => {
          void deliver(target, "sent", {
            document_id: document.id,
            document_name: document.name,
            status: "sent",
            sent_at: document.sent_at,
            expires_at: document.expires_at,
            signer_count: document.signers.length,
          });
        });
      }
      return true;
    }

    // POST /api/v1/documents/{id}/void
    const voidDocument = /^\/api\/v1\/documents\/([^/]+)\/void$/.exec(path);
    if (method === "POST" && voidDocument) {
      requireLandlordKey(req);
      requireIdempotencyKey(req);
      await readBody(req);
      const document = documentOr404(decodeURIComponent(voidDocument[1]));
      if (document.status === "completed") refuse(409, "INVALID_STATE");
      document.status = "voided";
      send(res, 200, documentBody(document));
      return true;
    }

    // GET /api/v1/documents/{id}/download
    const download = /^\/api\/v1\/documents\/([^/]+)\/download$/.exec(path);
    if (method === "GET" && download) {
      requireLandlordKey(req);
      const document = documentOr404(decodeURIComponent(download[1]));
      if (document.status !== "completed") refuse(409, "INVALID_STATE");
      send(res, 200, COMPLETED_PDF);
      return true;
    }

    // GET /api/v1/documents/{id}
    const readDocument = /^\/api\/v1\/documents\/([^/]+)$/.exec(path);
    if (method === "GET" && readDocument) {
      requireLandlordKey(req);
      send(res, 200, documentBody(documentOr404(decodeURIComponent(readDocument[1]))));
      return true;
    }

    return false;
  };

  /**
   * The control surface. None of this is Holosign: it is how the suite plays
   * the landlord clicking Approve in an email and the signers signing.
   */
  const handleControl = async (
    req: IncomingMessage,
    res: ServerResponse,
    method: string,
    path: string,
  ): Promise<boolean> => {
    if (method === "POST" && path === "/__control/reset") {
      state = emptyState();
      send(res, 200, { reset: true });
      return true;
    }

    // A key the suite can paste, which is the only way to reach the connected
    // state with a webhook secret stored: the provider's own collect call
    // returns a key and no secret, and Holosign cannot provision either.
    if (method === "POST" && path === "/__control/keys") {
      const apiKey = newApiKey();
      state.issuedKeys.add(apiKey);
      send(res, 201, { api_key: apiKey });
      return true;
    }

    if (method === "GET" && path === "/__control/log") {
      send(res, 200, { log: state.log });
      return true;
    }

    // The provider ids the suite needs to drive approve, decline and complete.
    // Rentular's own API exposes its row ids and never these.
    if (method === "GET" && path === "/__control/state") {
      send(res, 200, {
        accountRequests: [...state.accountRequests.values()].map(requestBody),
        documents: [...state.documents.values()].map((document) => documentBody(document)),
      });
      return true;
    }

    const approve = /^\/__control\/account-requests\/([^/]+)\/approve$/.exec(path);
    if (method === "POST" && approve) {
      const request = requestOr404(decodeURIComponent(approve[1]));
      request.status = "approved";
      // `expires_at` means the key collection deadline from here on.
      request.expires_at = isoIn(SEVEN_DAYS_MS);
      send(res, 200, requestBody(request));
      return true;
    }

    const decline = /^\/__control\/account-requests\/([^/]+)\/decline$/.exec(path);
    if (method === "POST" && decline) {
      const request = requestOr404(decodeURIComponent(decline[1]));
      request.status = "declined";
      send(res, 200, requestBody(request));
      return true;
    }

    // Where this account's deliveries go. At the provider a landlord sets this
    // once in their own account and no request carries it; here the suite does
    // the same, so a `sent` event can fire from a send that knows nothing
    // about a receiver.
    if (method === "POST" && path === "/__control/webhook") {
      const body = parseJson(await readBody(req));
      const url = typeof body.webhookUrl === "string" ? body.webhookUrl : "";
      const secret = typeof body.webhookSecret === "string" ? body.webhookSecret : "";
      if (url === "" || secret === "") refuse(400, "VALIDATION_ERROR");
      state.webhook = { url, secret };
      send(res, 200, { configured: true });
      return true;
    }

    const complete = /^\/__control\/documents\/([^/]+)\/complete$/.exec(path);
    if (method === "POST" && complete) {
      const document = documentOr404(decodeURIComponent(complete[1]));
      const body = parseJson(await readBody(req));
      const url = typeof body.webhookUrl === "string" ? body.webhookUrl : state.webhook?.url ?? "";
      const secret =
        typeof body.webhookSecret === "string" ? body.webhookSecret : state.webhook?.secret ?? "";
      if (url === "" || secret === "") refuse(400, "VALIDATION_ERROR");
      const delivery = await completeDocument(document, { url, secret });
      send(res, 200, { ...delivery, document: documentBody(document) });
      return true;
    }

    return false;
  };

  const server = createServer((req, res) => {
    const method = req.method ?? "GET";
    const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    const rawKey = req.headers["idempotency-key"];

    void (async () => {
      let status = 200;
      try {
        const handled =
          (await handleControl(req, res, method, path)) ||
          (await handleProvider(req, res, method, path));
        if (!handled) {
          status = 404;
          send(res, 404, { error: "No such endpoint", code: "NOT_FOUND" });
        } else {
          status = res.statusCode;
        }
      } catch (err) {
        if (err instanceof HttpRefusal) {
          status = err.status;
          send(res, err.status, { error: err.message, code: err.code });
        } else {
          status = 500;
          console.error("[HolosignStub] handler failed:", err);
          send(res, 500, { error: "Stub failure", code: "INTERNAL_ERROR" });
        }
      }

      // Logged after the answer, and only for the provider surface: the suite
      // asserts on what Rentular sent, not on its own control calls.
      if (!path.startsWith("/__control")) {
        state.log.push({
          method,
          path,
          status,
          idempotencyKey: typeof rawKey === "string" ? rawKey : null,
          idempotencyKeyType: rawKey === undefined ? "undefined" : typeof rawKey,
        });
      }
    })();
  });

  return new Promise<HolosignStub>((resolve, reject) => {
    server.once("error", reject);
    // 127.0.0.1 only. The control surface must never be reachable off the box.
    server.listen(port, "127.0.0.1", () => {
      console.log(`[HolosignStub] listening on http://127.0.0.1:${port}`);
      resolve({
        server,
        port,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}

/**
 * Whether the spec requires an `Idempotency-Key` on this call, for the suite
 * to assert on. The method matters: `POST /api/v1/documents` creates and must
 * carry one, `GET /api/v1/documents` lists and must not.
 */
export function requiresIdempotencyKey(method: string, path: string): boolean {
  if (method !== "POST") return false;
  return IDEMPOTENT_PATHS.some((pattern) => pattern.test(path));
}

const isMain = process.argv[1]?.endsWith("holosignStub.ts");
if (isMain) {
  const port = Number(process.env.E2E_HOLOSIGN_PORT || 4899);
  if (!Number.isInteger(port) || port <= 0) {
    console.error("[HolosignStub] E2E_HOLOSIGN_PORT is not a port number");
    process.exit(2);
  }
  startHolosignStub(port).catch((err: unknown) => {
    console.error("[HolosignStub] could not start:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
