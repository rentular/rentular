/**
 * The Holosign code-to-outcome mapping.
 *
 * One question decides most of this file: what may close a document row. A 404
 * carrying `NOT_FOUND` means the connected account does not hold the document,
 * so the row has to be closed or it is read again every fifteen minutes for
 * ever. A 404 carrying anything else is a proxy page, a provider fault or a
 * wrong HOLOSIGN_API_BASE, and treating that as a missing document would let
 * one reconciler run close every open row at once, drop every stored source
 * PDF and free every slot, after which a landlord could send a second lease to
 * a tenant who already has one. The two cases are asserted apart here.
 *
 * The other rule under test is that the provider's message text plays no part
 * at all. The provider says the text can change and the code is the stable
 * contract, so two errors with one code and different text must map the same,
 * and two with one text and different codes must map differently.
 */

import { describe, it, expect } from "vitest";
import { HolosignApiError } from "../holosign";
import {
  SIGNING_ERROR_CODES,
  isNotFoundError,
  isReconnectError,
  toSigningError,
  type SigningErrorCode,
} from "../holosignErrors";

/** A HolosignApiError with a message that is not derived from its code. */
function withText(status: number, code: string, text: string, retry: number | null = null): HolosignApiError {
  const err = new HolosignApiError(status, code, retry);
  err.message = text;
  return err;
}

describe("SIGNING_ERROR_CODES", () => {
  it("is a tuple with no duplicates, carrying every code the UI can show", () => {
    expect(new Set(SIGNING_ERROR_CODES).size).toBe(SIGNING_ERROR_CODES.length);
    const expected: SigningErrorCode[] = [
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
    ];
    expect([...SIGNING_ERROR_CODES]).toEqual(expected);
  });
});

describe("toSigningError, provider code to outcome", () => {
  const table: Array<[number, string, SigningErrorCode, number]> = [
    [402, "QUOTA_EXCEEDED", "QUOTA_EXCEEDED", 402],
    [403, "FORBIDDEN", "FORBIDDEN", 403],
    [409, "INVALID_STATE", "INVALID_STATE", 409],
    [409, "IDEMPOTENCY_IN_PROGRESS", "IDEMPOTENCY_IN_PROGRESS", 409],
    [400, "VALIDATION_ERROR", "VALIDATION_ERROR", 400],
    [400, "INVALID_UPLOAD", "INVALID_UPLOAD", 400],
    [413, "PAYLOAD_TOO_LARGE", "FILE_TOO_LARGE", 413],
    [500, "INTERNAL_ERROR", "INTERNAL_ERROR", 502],
  ];

  it.each(table)("maps %i %s to %s", (status, providerCode, code, httpStatus) => {
    expect(toSigningError(new HolosignApiError(status, providerCode))).toEqual({
      code,
      httpStatus,
      retryAfterMinutes: null,
    });
  });

  it("maps RATE_LIMITED with the retry hint in whole minutes, never under one", () => {
    expect(toSigningError(new HolosignApiError(429, "RATE_LIMITED", 120))).toEqual({
      code: "RATE_LIMITED",
      httpStatus: 429,
      retryAfterMinutes: 2,
    });
    expect(toSigningError(new HolosignApiError(429, "RATE_LIMITED", 61)).retryAfterMinutes).toBe(2);
    expect(toSigningError(new HolosignApiError(429, "RATE_LIMITED", 1)).retryAfterMinutes).toBe(1);
    expect(toSigningError(new HolosignApiError(429, "RATE_LIMITED", 0)).retryAfterMinutes).toBe(1);
    expect(toSigningError(new HolosignApiError(429, "RATE_LIMITED", null)).retryAfterMinutes).toBe(1);
  });

  it("blames Rentular for a request it built wrong", () => {
    for (const providerCode of ["IDEMPOTENCY_CONFLICT", "IDEMPOTENCY_KEY_REQUIRED", "UNSUPPORTED_MEDIA_TYPE"]) {
      expect(toSigningError(new HolosignApiError(409, providerCode))).toEqual({
        code: "VALIDATION_ERROR",
        httpStatus: 400,
        retryAfterMinutes: null,
      });
    }
  });

  it("never returns a code the send pipeline stores on its own behalf", () => {
    const reachable = new Set<SigningErrorCode>();
    for (const status of [400, 401, 402, 403, 404, 409, 413, 415, 429, 500, 502]) {
      for (const providerCode of [
        "VALIDATION_ERROR",
        "INVALID_UPLOAD",
        "UNSUPPORTED_MEDIA_TYPE",
        "PAYLOAD_TOO_LARGE",
        "UNAUTHORIZED",
        "FORBIDDEN",
        "NOT_FOUND",
        "INVALID_STATE",
        "QUOTA_EXCEEDED",
        "RATE_LIMITED",
        "IDEMPOTENCY_KEY_REQUIRED",
        "IDEMPOTENCY_CONFLICT",
        "IDEMPOTENCY_IN_PROGRESS",
        "INVALID_FILE_URL",
        "FILE_FETCH_FAILED",
        "INVALID_CURSOR",
        "TEMPLATE_ROLE_MISSING",
        "MERGE_VALUE_MISSING",
        "INTERNAL_ERROR",
        "",
      ]) {
        reachable.add(toSigningError(new HolosignApiError(status, providerCode)).code);
      }
    }
    expect(reachable.has("SEND_FORBIDDEN")).toBe(false);
    expect(reachable.has("DOCUMENT_IN_FLIGHT")).toBe(false);
    expect(reachable.has("NOT_CONNECTED")).toBe(false);
    expect(reachable.has("ENCRYPTED_PDF")).toBe(false);
    for (const code of reachable) {
      expect(SIGNING_ERROR_CODES).toContain(code);
    }
  });
});

describe("a 401 is always a reconnect", () => {
  it("maps to RECONNECT_REQUIRED whatever code it carries, or none", () => {
    for (const providerCode of ["UNAUTHORIZED", "INTERNAL_ERROR", "VALIDATION_ERROR", "NOT_FOUND", ""]) {
      expect(toSigningError(new HolosignApiError(401, providerCode))).toEqual({
        code: "RECONNECT_REQUIRED",
        httpStatus: 409,
        retryAfterMinutes: null,
      });
    }
  });

  it("isReconnectError is true for exactly a 401 from the provider", () => {
    expect(isReconnectError(new HolosignApiError(401, "UNAUTHORIZED"))).toBe(true);
    expect(isReconnectError(new HolosignApiError(401, ""))).toBe(true);
    expect(isReconnectError(new HolosignApiError(403, "FORBIDDEN"))).toBe(false);
    expect(isReconnectError(new HolosignApiError(404, "NOT_FOUND"))).toBe(false);
    expect(isReconnectError(new Error("connect ECONNREFUSED"))).toBe(false);
    expect(isReconnectError({ status: 401, code: "UNAUTHORIZED" })).toBe(false);
    expect(isReconnectError(null)).toBe(false);
  });
});

describe("a 403 is always forbidden", () => {
  it("maps to FORBIDDEN on every endpoint, whatever code it carries", () => {
    for (const providerCode of ["FORBIDDEN", "VALIDATION_ERROR", "INTERNAL_ERROR", ""]) {
      expect(toSigningError(new HolosignApiError(403, providerCode))).toEqual({
        code: "FORBIDDEN",
        httpStatus: 403,
        retryAfterMinutes: null,
      });
    }
  });
});

describe("a 404 and what may close a row", () => {
  it("maps a 404 carrying NOT_FOUND to PROVIDER_DOCUMENT_GONE, not VALIDATION_ERROR", () => {
    expect(toSigningError(new HolosignApiError(404, "NOT_FOUND"))).toEqual({
      code: "PROVIDER_DOCUMENT_GONE",
      httpStatus: 409,
      retryAfterMinutes: null,
    });
  });

  it("maps a bare 404 to INTERNAL_ERROR, so one bad gateway cannot close every open row", () => {
    for (const providerCode of ["INTERNAL_ERROR", "VALIDATION_ERROR", "INVALID_CURSOR", ""]) {
      expect(toSigningError(new HolosignApiError(404, providerCode))).toEqual({
        code: "INTERNAL_ERROR",
        httpStatus: 502,
        retryAfterMinutes: null,
      });
    }
  });

  it("isNotFoundError is true for exactly a 404 carrying NOT_FOUND", () => {
    expect(isNotFoundError(new HolosignApiError(404, "NOT_FOUND"))).toBe(true);
    expect(isNotFoundError(new HolosignApiError(404, "INTERNAL_ERROR"))).toBe(false);
    expect(isNotFoundError(new HolosignApiError(404, "VALIDATION_ERROR"))).toBe(false);
    expect(isNotFoundError(new HolosignApiError(404, ""))).toBe(false);
    expect(isNotFoundError(new HolosignApiError(401, "UNAUTHORIZED"))).toBe(false);
    expect(isNotFoundError(new HolosignApiError(403, "FORBIDDEN"))).toBe(false);
    expect(isNotFoundError(new HolosignApiError(409, "INVALID_STATE"))).toBe(false);
    expect(isNotFoundError(new HolosignApiError(500, "NOT_FOUND"))).toBe(false);
    expect(isNotFoundError(new Error("connect ECONNREFUSED"))).toBe(false);
    expect(isNotFoundError({ status: 404, code: "NOT_FOUND" })).toBe(false);
    expect(isNotFoundError(undefined)).toBe(false);
  });
});

describe("the provider's message text plays no part", () => {
  it("maps two errors with one code and different text identically", () => {
    const a = withText(402, "QUOTA_EXCEEDED", "monthly allowance used up");
    const b = withText(402, "QUOTA_EXCEEDED", "u heeft geen documenten meer over");
    expect(toSigningError(a)).toEqual(toSigningError(b));
  });

  it("maps two errors with one text and different codes differently", () => {
    const a = withText(402, "QUOTA_EXCEEDED", "that did not work");
    const b = withText(409, "INVALID_STATE", "that did not work");
    expect(toSigningError(a).code).toBe("QUOTA_EXCEEDED");
    expect(toSigningError(b).code).toBe("INVALID_STATE");
    expect(toSigningError(a)).not.toEqual(toSigningError(b));
  });
});

describe("anything that is not an answer from the provider", () => {
  it("maps a network failure to failed, never to a code that says nothing was sent", () => {
    const outcome = toSigningError(new Error("connect ECONNREFUSED 185.1.1.1:443"));
    expect(outcome).toEqual({ code: "failed", httpStatus: 502, retryAfterMinutes: null });
    expect(toSigningError("boom")).toEqual({ code: "failed", httpStatus: 502, retryAfterMinutes: null });
    expect(toSigningError(null)).toEqual({ code: "failed", httpStatus: 502, retryAfterMinutes: null });
    expect(toSigningError({ status: 402, code: "QUOTA_EXCEEDED" })).toEqual({
      code: "failed",
      httpStatus: 502,
      retryAfterMinutes: null,
    });
  });

  it("maps the request timeout of the client to failed", async () => {
    const signal = AbortSignal.timeout(1);
    const reason = await new Promise<unknown>((resolve) => {
      signal.addEventListener("abort", () => resolve(signal.reason), { once: true });
    });
    expect((reason as Error).name).toBe("TimeoutError");
    expect(toSigningError(reason)).toEqual({ code: "failed", httpStatus: 502, retryAfterMinutes: null });
  });
});
