/**
 * The Holosign HTTP client, tested with no network at all.
 *
 * Three things here are worth more than the rest. The idempotency header is
 * asserted as a literal string, because this repo has already shipped a key
 * that serialised to "[object Object]" against GoCardless and silently
 * collapsed every create onto one key. The request deadline is asserted twice,
 * once before headers arrive and once while the body stalls, because Node's
 * fetch will wait about five minutes for headers and the reconciler is allowed
 * to hand a stalled send back to the landlord after two. And the api key is
 * asserted absent from every error path, because a bearer key sitting in a
 * nested request-options object is exactly how it leaks into a log line.
 */

import { describe, it, expect } from "vitest";
import {
  HOLOSIGN_API_BASE_DEFAULT,
  HOLOSIGN_FILE_MAX,
  HOLOSIGN_REQUEST_TIMEOUT_MS,
  HolosignApiError,
  HolosignClient,
  documentIdempotencyKey,
  safeErrorMessage,
  type FetchLike,
  type HolosignCreateMetadata,
} from "../holosign";

const API_KEY = "hsk_live_SECRETKEYDONOTLOG0000000000000000";

const PDF = Buffer.from("%PDF-1.7\nhello holosign\n%%EOF\n", "latin1");

const META: HolosignCreateMetadata = {
  name: "Huurovereenkomst",
  signers: [{ key: "landlord", name: "Jos Themaeker", email: "jos@example.com", order: 0 }],
  fields: [
    {
      signer_key: "landlord",
      type: "signature",
      page: 1,
      x: 10,
      y: 80,
      width: 30,
      height: 6,
      required: true,
    },
  ],
};

const DOC = {
  id: "5f0e9c2a-6b3d-4e11-9a7c-2d4f8b1e3c90",
  name: "Huurovereenkomst",
  status: "draft",
  created_at: "2026-12-26T10:00:00.000Z",
  sent_at: null,
  completed_at: null,
  expires_at: null,
  signers: [
    { id: "8a1b6c3d-4e5f-4a2b-9c7d-1e2f3a4b5c6d", name: "Jos Themaeker", email: "jos@example.com", signed_at: null },
  ],
};

const ACCOUNT_REQUEST = {
  id: "3c2b1a09-8f7e-4d6c-9b5a-4e3d2c1b0a99",
  email: "jos@example.com",
  status: "pending",
  expires_at: "2027-01-02T10:00:00.000Z",
  key_collected: false,
};

type Captured = {
  url: string;
  method: string;
  headers: Record<string, string>;
  init: RequestInit;
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Routes every endpoint this phase uses to a plausible success response. */
function defaultResponder(c: Captured): Response {
  const path = new URL(c.url).pathname;
  if (path === "/api/v1/documents" && c.method === "POST") return json(201, DOC);
  if (path === "/api/v1/documents" && c.method === "GET") {
    return json(200, { data: [DOC], has_more: false, next_cursor: null });
  }
  if (/\/send$/.test(path)) return json(202, { ...DOC, status: "sending" });
  if (/\/void$/.test(path)) return json(200, { ...DOC, status: "voided" });
  if (/\/download$/.test(path)) {
    return new Response(new Uint8Array(PDF), {
      status: 200,
      headers: { "Content-Type": "application/pdf" },
    });
  }
  if (path === "/api/v1/account-requests" && c.method === "POST") return json(201, ACCOUNT_REQUEST);
  if (/^\/api\/v1\/account-requests\/[^/]+\/key$/.test(path)) {
    return json(201, { api_key: "hsk_live_collected0000000000000000000" });
  }
  if (/^\/api\/v1\/account-requests\/[^/]+$/.test(path)) return json(200, ACCOUNT_REQUEST);
  if (/^\/api\/v1\/documents\/[^/]+$/.test(path)) return json(200, DOC);
  return json(404, { error: "no such route in the fake", code: "NOT_FOUND" });
}

function recorder(responder: (c: Captured) => Response | Promise<Response> = defaultResponder) {
  const calls: Captured[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const captured: Captured = {
      url,
      method: String(init.method ?? "GET"),
      headers: { ...((init.headers as Record<string, string> | undefined) ?? {}) },
      init,
    };
    calls.push(captured);
    return responder(captured);
  };
  return { calls, fetchImpl };
}

/** One closure per method on the client, in the order the plan lists them. */
function everyMethod(c: HolosignClient): Array<[string, () => Promise<unknown>]> {
  return [
    [
      "createDocument",
      () => c.createDocument({ pdf: PDF, fileName: "lease.pdf", metadata: META, idempotencyKey: "k-create" }),
    ],
    ["sendDocument", () => c.sendDocument({ documentId: DOC.id, idempotencyKey: "k-send" })],
    ["getDocument", () => c.getDocument(DOC.id)],
    ["voidDocument", () => c.voidDocument({ documentId: DOC.id, idempotencyKey: "k-void" })],
    ["downloadDocument", () => c.downloadDocument(DOC.id)],
    ["verifyKey", () => c.verifyKey()],
    ["createAccountRequest", () => c.createAccountRequest({ name: "Rentular", email: "jos@example.com" })],
    ["getAccountRequest", () => c.getAccountRequest(ACCOUNT_REQUEST.id)],
    ["collectAccountRequestKey", () => c.collectAccountRequestKey(ACCOUNT_REQUEST.id)],
  ];
}

describe("documentIdempotencyKey", () => {
  it("is a literal string of scalars", () => {
    expect(documentIdempotencyKey("abc", 2, "send")).toBe("rentular-doc-abc-2-send");
    expect(documentIdempotencyKey("abc", 1, "create")).toBe("rentular-doc-abc-1-create");
    expect(documentIdempotencyKey("abc", 7, "void")).toBe("rentular-doc-abc-7-void");
  });

  it("refuses an empty row id or an attempt that is not a positive whole number", () => {
    expect(() => documentIdempotencyKey("", 1, "send")).toThrow();
    expect(() => documentIdempotencyKey("   ", 1, "send")).toThrow();
    expect(() => documentIdempotencyKey("abc", 0, "send")).toThrow();
    expect(() => documentIdempotencyKey("abc", -1, "send")).toThrow();
    expect(() => documentIdempotencyKey("abc", 1.5, "send")).toThrow();
    expect(() => documentIdempotencyKey("abc", Number.NaN, "send")).toThrow();
  });
});

describe("the Idempotency-Key header", () => {
  it("reaches create, send and void as the exact string it was given", async () => {
    const { calls, fetchImpl } = recorder();
    const client = new HolosignClient(API_KEY, { fetchImpl });
    await client.createDocument({ pdf: PDF, fileName: "lease.pdf", metadata: META, idempotencyKey: "rentular-doc-r1-1-create" });
    await client.sendDocument({ documentId: DOC.id, idempotencyKey: "rentular-doc-r1-1-send" });
    await client.voidDocument({ documentId: DOC.id, idempotencyKey: "rentular-doc-r1-1-void" });

    const expected = ["rentular-doc-r1-1-create", "rentular-doc-r1-1-send", "rentular-doc-r1-1-void"];
    expect(calls).toHaveLength(3);
    calls.forEach((c, i) => {
      const value = c.headers["Idempotency-Key"];
      expect(typeof value === "string").toBe(true);
      expect(value).toBe(expected[i]);
      expect(value).not.toContain("[object Object]");
      expect(value).not.toContain("[object");
    });
  });

  it("is not sent on the account-request endpoints, which do not accept one", async () => {
    const { calls, fetchImpl } = recorder();
    const client = new HolosignClient(API_KEY, { fetchImpl });
    await client.createAccountRequest({ name: "Rentular", email: "jos@example.com" });
    await client.collectAccountRequestKey(ACCOUNT_REQUEST.id);
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      expect("Idempotency-Key" in c.headers).toBe(false);
    }
  });
});

describe("createDocument", () => {
  it("posts the file bytes and a metadata JSON string, not a nested part", async () => {
    const { calls, fetchImpl } = recorder();
    const client = new HolosignClient(API_KEY, { fetchImpl });
    await client.createDocument({ pdf: PDF, fileName: "lease.pdf", metadata: META, idempotencyKey: "k" });

    const body = calls[0]!.init.body;
    expect(body).toBeInstanceOf(FormData);
    const form = body as FormData;

    const filePart = form.get("file") as unknown as { arrayBuffer(): Promise<ArrayBuffer> };
    const bytes = Buffer.from(await filePart.arrayBuffer());
    expect(bytes.equals(PDF)).toBe(true);

    const metadataPart = form.get("metadata");
    expect(typeof metadataPart).toBe("string");
    expect(JSON.parse(metadataPart as string)).toEqual(META);

    // The boundary is fetch's to write, so we must not have set one ourselves.
    expect(calls[0]!.headers["Content-Type"]).toBeUndefined();
    expect(calls[0]!.url).toBe(`${HOLOSIGN_API_BASE_DEFAULT}/api/v1/documents`);
  });

  it("refuses an oversize buffer before any network call", async () => {
    const { calls, fetchImpl } = recorder();
    const client = new HolosignClient(API_KEY, { fetchImpl });
    const huge = Buffer.concat([PDF, Buffer.alloc(HOLOSIGN_FILE_MAX)]);
    const err = await client
      .createDocument({ pdf: huge, fileName: "lease.pdf", metadata: META, idempotencyKey: "k" })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HolosignApiError);
    expect((err as HolosignApiError).code).toBe("PAYLOAD_TOO_LARGE");
    expect(calls).toHaveLength(0);
  });

  it("refuses bytes that are not a PDF before any network call", async () => {
    const { calls, fetchImpl } = recorder();
    const client = new HolosignClient(API_KEY, { fetchImpl });
    const notPdf = Buffer.from("PK\u0003\u0004 this is a docx", "latin1");
    const err = await client
      .createDocument({ pdf: notPdf, fileName: "lease.pdf", metadata: META, idempotencyKey: "k" })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HolosignApiError);
    expect((err as HolosignApiError).code).toBe("INVALID_UPLOAD");
    expect(calls).toHaveLength(0);
  });
});

describe("sendDocument", () => {
  it("returns the body of the 202, whose status is the non-terminal sending", async () => {
    const { calls, fetchImpl } = recorder();
    const client = new HolosignClient(API_KEY, { fetchImpl });
    const doc = await client.sendDocument({ documentId: DOC.id, idempotencyKey: "k", expiryDays: 14 });
    expect(doc.status).toBe("sending");
    expect(doc.id).toBe(DOC.id);
    expect(calls[0]!.url).toBe(`${HOLOSIGN_API_BASE_DEFAULT}/api/v1/documents/${DOC.id}/send`);
    expect(calls[0]!.init.body).toBe(JSON.stringify({ expiry_days: 14 }));
  });
});

describe("error responses", () => {
  it("turns the envelope into a status and a machine code", async () => {
    const { fetchImpl } = recorder(() => json(402, { error: "monthly allowance used up", code: "QUOTA_EXCEEDED" }));
    const client = new HolosignClient(API_KEY, { fetchImpl });
    const err = await client.sendDocument({ documentId: DOC.id, idempotencyKey: "k" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HolosignApiError);
    expect((err as HolosignApiError).status).toBe(402);
    expect((err as HolosignApiError).code).toBe("QUOTA_EXCEEDED");
    expect((err as HolosignApiError).retryAfterSeconds).toBeNull();
    // The provider's own message text is never carried onto the error.
    expect((err as Error).message).not.toContain("monthly allowance");
  });

  it("does not throw inside the error path when the body is not JSON", async () => {
    const { fetchImpl } = recorder(
      () => new Response("<html><body>502 Bad Gateway</body></html>", { status: 500, headers: { "Content-Type": "text/html" } }),
    );
    const client = new HolosignClient(API_KEY, { fetchImpl });
    const err = await client.getDocument(DOC.id).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HolosignApiError);
    expect((err as HolosignApiError).status).toBe(500);
    expect((err as HolosignApiError).code).toBe("INTERNAL_ERROR");
  });

  it("reads Retry-After in seconds off a 429", async () => {
    const { fetchImpl } = recorder(
      () =>
        new Response(JSON.stringify({ error: "slow down", code: "RATE_LIMITED" }), {
          status: 429,
          headers: { "Content-Type": "application/json", "Retry-After": "120" },
        }),
    );
    const client = new HolosignClient(API_KEY, { fetchImpl });
    const err = await client.sendDocument({ documentId: DOC.id, idempotencyKey: "k" }).catch((e: unknown) => e);
    expect((err as HolosignApiError).status).toBe(429);
    expect((err as HolosignApiError).code).toBe("RATE_LIMITED");
    expect((err as HolosignApiError).retryAfterSeconds).toBe(120);
  });
});

describe("the request deadline", () => {
  it("is 60 seconds, well under the 120 second send grace the reconciler waits", () => {
    expect(HOLOSIGN_REQUEST_TIMEOUT_MS).toBe(60000);
    expect(HOLOSIGN_REQUEST_TIMEOUT_MS).toBeLessThan(120000);
  });

  it("puts an AbortSignal on every one of the nine methods", async () => {
    const { calls, fetchImpl } = recorder();
    const client = new HolosignClient(API_KEY, { fetchImpl });
    const methods = everyMethod(client);
    expect(methods).toHaveLength(9);
    for (const [name, run] of methods) {
      await run();
      const last = calls[calls.length - 1]!;
      expect(`${name}:${last.init.signal instanceof AbortSignal}`).toBe(`${name}:true`);
    }
    expect(calls).toHaveLength(9);
  });

  it("cuts off a provider that never answers at all", async () => {
    const fetchImpl: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        const signal = init.signal as AbortSignal;
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    const client = new HolosignClient(API_KEY, { fetchImpl, timeoutMs: 20 });
    const started = Date.now();
    const err = await Promise.race([
      client.sendDocument({ documentId: DOC.id, idempotencyKey: "k" }).then(() => "resolved" as const, (e: unknown) => e),
      new Promise((_resolve, reject) => setTimeout(() => reject(new Error("did not settle within one second")), 1000)),
    ]);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(HolosignApiError);
    expect((err as Error).name).toBe("TimeoutError");
    expect(JSON.stringify(err, Object.getOwnPropertyNames(err))).not.toContain(API_KEY);
  });

  it("cuts off a provider that sends headers and then stalls the body", async () => {
    const stalled = {
      ok: true,
      status: 200,
      statusText: "OK",
      headers: new Headers(),
      text: () => new Promise<string>(() => {}),
      arrayBuffer: () => new Promise<ArrayBuffer>(() => {}),
    } as unknown as Response;
    const fetchImpl: FetchLike = async () => stalled;
    const client = new HolosignClient(API_KEY, { fetchImpl, timeoutMs: 20 });
    const started = Date.now();
    const err = await Promise.race([
      client.getDocument(DOC.id).then(() => "resolved" as const, (e: unknown) => e),
      new Promise((_resolve, reject) => setTimeout(() => reject(new Error("did not settle within one second")), 1000)),
    ]);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(HolosignApiError);
    expect((err as Error).name).toBe("TimeoutError");
    expect(JSON.stringify(err, Object.getOwnPropertyNames(err))).not.toContain(API_KEY);
  });

  it("leaves a request that answered in time alone, with no late rejection", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const { fetchImpl } = recorder();
      const client = new HolosignClient(API_KEY, { fetchImpl, timeoutMs: 20 });
      const doc = await client.getDocument(DOC.id);
      expect(doc.id).toBe(DOC.id);
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(doc.status).toBe("draft");
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});

describe("downloadDocument", () => {
  it("returns the PDF bytes", async () => {
    const { fetchImpl } = recorder();
    const client = new HolosignClient(API_KEY, { fetchImpl });
    const bytes = await client.downloadDocument(DOC.id);
    expect(Buffer.isBuffer(bytes)).toBe(true);
    expect(bytes.equals(PDF)).toBe(true);
  });

  it("refuses bytes that are not a PDF", async () => {
    const { fetchImpl } = recorder(
      () => new Response(new Uint8Array(Buffer.from("<html>sign in</html>", "latin1")), { status: 200 }),
    );
    const client = new HolosignClient(API_KEY, { fetchImpl });
    const err = await client.downloadDocument(DOC.id).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HolosignApiError);
    expect((err as HolosignApiError).code).toBe("INVALID_UPLOAD");
  });
});

describe("keeping the key out of the logs", () => {
  it("safeErrorMessage returns only the message, never a nested headers object", () => {
    const leaky = Object.assign(new Error("connect ECONNREFUSED"), {
      request: { options: { headers: { Authorization: `Bearer ${API_KEY}` } } },
    });
    expect(safeErrorMessage(leaky)).toBe("connect ECONNREFUSED");
    expect(safeErrorMessage(leaky)).not.toContain(API_KEY);
    expect(safeErrorMessage("plain string")).toBe("plain string");
    expect(safeErrorMessage({ nope: 1 })).not.toContain(API_KEY);
  });

  it("a thrown HolosignApiError can be stringified without leaking the key", async () => {
    const { fetchImpl } = recorder(() => json(401, { error: "unauthorized", code: "UNAUTHORIZED" }));
    const client = new HolosignClient(API_KEY, { fetchImpl });
    const err = await client.getDocument(DOC.id).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HolosignApiError);
    expect(JSON.stringify(err)).not.toContain(API_KEY);
    expect(JSON.stringify(err, Object.getOwnPropertyNames(err))).not.toContain(API_KEY);
    expect(String(err)).not.toContain(API_KEY);
    expect((err as Error).message).toBe("Holosign 401 UNAUTHORIZED");
  });
});

describe("the base url", () => {
  it("refuses a non-https base in production", () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      expect(() => new HolosignClient(API_KEY, { baseUrl: "http://app.holosign.co" })).toThrow(/https/i);
      expect(() => new HolosignClient(API_KEY, { baseUrl: "https://app.holosign.co" })).not.toThrow();
    } finally {
      process.env.NODE_ENV = previous;
    }
  });

  it("allows a plain http base outside production, so a local fake can be pointed at", () => {
    expect(() => new HolosignClient(API_KEY, { baseUrl: "http://127.0.0.1:4010" })).not.toThrow();
  });
});
