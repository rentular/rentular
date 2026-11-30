/**
 * Classification of GoCardless errors, which decides what happens to money.
 *
 * `isDefiniteFailure` answers one question for the collection code: did
 * GoCardless refuse and create nothing? A wrong "yes" releases a payment row
 * for a second debit that the tenant already paid. A wrong "no" only leaves the
 * row in `processing`, where the deterministic idempotency key makes a resubmit
 * harmless. So every case that cannot be read with confidence must land on
 * "no".
 *
 * The fixtures are built with the SDK's own `ApiError.buildFromResponse`, the
 * exact call the SDK makes on a non-2xx response (gocardless-nodejs 4.8.2,
 * api/api.js:92), so an SDK upgrade that changes the error shape fails here
 * instead of in production.
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import {
  ApiError,
  IdempotentCreationConflictError,
  MalformedResponseError,
  RateLimitError,
} from "gocardless-nodejs/errors";

vi.mock("../gocardlessConnections", () => ({
  loadActiveCredentials: vi.fn(async () => null),
  revokeConnection: vi.fn(async () => undefined),
}));

import {
  conflictingResourceId,
  isCancellationFailed,
  isDefiniteFailure,
  isRetryFailed,
} from "../gocardless";

type GcErrorBody = {
  message: string;
  errors?: Array<Record<string, unknown>>;
  documentation_url?: string;
  type?: string;
  request_id?: string;
  code?: number;
};

/** A got-style response as the SDK receives it, with a GoCardless error body. */
function gcResponse(statusCode: number, error: GcErrorBody) {
  return {
    statusCode,
    headers: { "x-request-id": error.request_id ?? "RQ-1" },
    body: { error: { request_id: "RQ-1", code: statusCode, ...error } },
    // got attaches the outgoing request, whose headers carry the bearer token.
    // Present here so the "never logs the error" assertions are meaningful.
    request: { options: { headers: { Authorization: "Bearer SECRET-TOKEN" } } },
  };
}

function build(statusCode: number, error: GcErrorBody) {
  return ApiError.buildFromResponse(gcResponse(statusCode, error));
}

const conflictWithLink = () =>
  build(409, {
    message: "A resource has already been created with this idempotency key",
    type: "invalid_state",
    errors: [
      {
        reason: "idempotent_creation_conflict",
        message: "A resource has already been created with this idempotency key",
        links: { conflicting_resource_id: "PM123" },
      },
    ],
  });

const conflictWithoutLink = () =>
  build(409, {
    message: "A resource has already been created with this idempotency key",
    type: "invalid_state",
    errors: [{ reason: "idempotent_creation_conflict", message: "already created" }],
  });

const validationFailed = () =>
  build(422, {
    message: "Validation failed",
    type: "validation_failed",
    errors: [{ field: "amount", message: "is not a number", reason: "invalid" }],
  });

const invalidApiUsage = (statusCode: number, reason: string) =>
  build(statusCode, {
    message: "Invalid API usage",
    type: "invalid_api_usage",
    errors: [{ reason, message: reason }],
  });

const invalidState = (statusCode: number, reason: string) =>
  build(statusCode, {
    message: reason,
    type: "invalid_state",
    errors: [{ reason, message: reason }],
  });

const rateLimited = () =>
  build(429, {
    message: "Rate limit exceeded",
    type: "rate_limit_exceeded",
    errors: [{ reason: "rate_limit_exceeded", message: "slow down" }],
  });

const internalError = () =>
  build(500, {
    message: "Internal server error",
    type: "gocardless",
    errors: [{ reason: "internal_server_error", message: "boom" }],
  });

/** A got TimeoutError: no response, and `code` is an errno, not an HTTP status. */
const timeoutError = () => Object.assign(new Error("Timeout awaiting 'request' for 30000ms"), { code: "ETIMEDOUT" });

/** A 404 from a proxy in front of GoCardless: a status, but no GoCardless body. */
const proxyNotFound = () => Object.assign(new Error("Not Found"), { response: { statusCode: 404 } });

/** An object whose inspection throws. Nothing may escape the classifiers. */
const hostileError = () => ({
  get errors(): never {
    throw new Error("do not touch me");
  },
  get code(): never {
    throw new Error("do not touch me");
  },
});

const oddInputs: unknown[] = [
  null,
  undefined,
  0,
  1,
  NaN,
  "",
  "idempotent_creation_conflict",
  true,
  [],
  {},
  { errors: "not-an-array" },
  { errors: [null, 7, "x"] },
  { code: {} },
  { response: "not-an-object" },
  new Error("plain"),
  hostileError(),
];

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the installed SDK error shape (gocardless-nodejs 4.8.2)", () => {
  it("turns a 409 idempotency conflict into IdempotentCreationConflictError carrying the id", () => {
    const err = conflictWithLink();
    expect(err).toBeInstanceOf(IdempotentCreationConflictError);
    expect((err as IdempotentCreationConflictError).conflictingResourceId).toBe("PM123");
    // The raw errors array survives too, links included.
    expect((err as ApiError).errors[0]).toMatchObject({
      reason: "idempotent_creation_conflict",
      links: { conflicting_resource_id: "PM123" },
    });
    expect((err as ApiError).errorType).toBe("invalid_state");
    expect((err as ApiError).code).toBe(409);
  });

  it("turns a 409 conflict without the link into MalformedResponseError, which carries no errors array", () => {
    const err = conflictWithoutLink();
    expect(err).toBeInstanceOf(MalformedResponseError);
    expect((err as unknown as { errors?: unknown }).errors).toBeUndefined();
    expect((err as unknown as { errorType?: unknown }).errorType).toBeUndefined();
    // The HTTP status is still readable, on the response.
    expect((err as unknown as { response: { statusCode: number } }).response.statusCode).toBe(409);
  });

  it("gives every error class the name Error, so the class name is not a usable signal", () => {
    expect(validationFailed().name).toBe("Error");
    expect(rateLimited()).toBeInstanceOf(RateLimitError);
    expect(rateLimited().name).toBe("Error");
  });
});

describe("conflictingResourceId", () => {
  it("reads the id from the SDK-built conflict error", () => {
    expect(conflictingResourceId(conflictWithLink())).toBe("PM123");
  });

  it("reads the id from the raw errors array when the promoted property is absent", () => {
    expect(
      conflictingResourceId({
        code: 409,
        errors: [{ reason: "idempotent_creation_conflict", links: { conflicting_resource_id: "PM456" } }],
      })
    ).toBe("PM456");
  });

  it("returns null for a 409 conflict whose link the SDK could not find", () => {
    expect(conflictingResourceId(conflictWithoutLink())).toBeNull();
  });

  it("returns null for a 422, a plain Error, null and a string", () => {
    expect(conflictingResourceId(validationFailed())).toBeNull();
    expect(conflictingResourceId(new Error("nope"))).toBeNull();
    expect(conflictingResourceId(null)).toBeNull();
    expect(conflictingResourceId("PM123")).toBeNull();
  });

  it("returns null when the link is present but not a usable id", () => {
    for (const value of ["", "   ", 123, null, {}]) {
      expect(
        conflictingResourceId({
          errors: [{ reason: "idempotent_creation_conflict", links: { conflicting_resource_id: value } }],
        })
      ).toBeNull();
    }
  });
});

describe("isDefiniteFailure: true only on positive proof that GoCardless refused", () => {
  it("is true for a 422 validation_failed", () => {
    expect(isDefiniteFailure(validationFailed())).toBe(true);
  });

  it("is true for invalid_api_usage at 400, 401, 403 and 404", () => {
    expect(isDefiniteFailure(invalidApiUsage(400, "invalid_document_structure"))).toBe(true);
    expect(isDefiniteFailure(invalidApiUsage(401, "access_token_not_found"))).toBe(true);
    expect(isDefiniteFailure(invalidApiUsage(403, "insufficient_permissions"))).toBe(true);
    expect(isDefiniteFailure(invalidApiUsage(404, "resource_not_found"))).toBe(true);
  });

  it("is true for an invalid_state that is not an idempotency conflict", () => {
    expect(isDefiniteFailure(invalidState(422, "mandate_is_inactive"))).toBe(true);
    expect(isDefiniteFailure(invalidState(422, "cancellation_failed"))).toBe(true);
    expect(isDefiniteFailure(invalidState(422, "retry_failed"))).toBe(true);
  });

  it("is false for a 409 idempotency conflict, with or without the link", () => {
    expect(isDefiniteFailure(conflictWithLink())).toBe(false);
    expect(isDefiniteFailure(conflictWithoutLink())).toBe(false);
  });

  it("is false for any other 409, because 409 is the status the conflict arrives on", () => {
    expect(isDefiniteFailure(invalidState(409, "mandate_is_inactive"))).toBe(false);
  });

  it("is false for a 429", () => {
    expect(isDefiniteFailure(rateLimited())).toBe(false);
  });

  it("is false for a 500", () => {
    expect(isDefiniteFailure(internalError())).toBe(false);
    expect(isDefiniteFailure({ code: 500, errors: [{ reason: "internal_server_error" }] })).toBe(false);
    expect(isDefiniteFailure({ response: { statusCode: 503 }, errorType: "gocardless" })).toBe(false);
  });

  it("is false for a network or timeout error, which has no HTTP status", () => {
    expect(isDefiniteFailure(timeoutError())).toBe(false);
    expect(isDefiniteFailure(new Error("timeout"))).toBe(false);
    expect(isDefiniteFailure(Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }))).toBe(false);
  });

  it("is false for a 4xx that carries no GoCardless error body, which may come from a proxy", () => {
    expect(isDefiniteFailure(proxyNotFound())).toBe(false);
    expect(isDefiniteFailure({ code: 422 })).toBe(false);
  });

  it("is false for a 4xx status the register does not name", () => {
    expect(isDefiniteFailure({ code: 418, errorType: "invalid_api_usage", errors: [{ reason: "teapot" }] })).toBe(false);
  });

  it("reads a duck-typed error with the documented fields", () => {
    expect(isDefiniteFailure({ response: { statusCode: 422 }, errors: [{ reason: "invalid" }] })).toBe(true);
    expect(isDefiniteFailure({ code: "422", errorType: "validation_failed" })).toBe(true);
  });

  it("is false for null, a string and an object with nothing recognisable", () => {
    expect(isDefiniteFailure(null)).toBe(false);
    expect(isDefiniteFailure("422")).toBe(false);
    expect(isDefiniteFailure({ whatever: true })).toBe(false);
  });
});

describe("isCancellationFailed and isRetryFailed", () => {
  it("are true only for their own reason", () => {
    expect(isCancellationFailed(invalidState(422, "cancellation_failed"))).toBe(true);
    expect(isRetryFailed(invalidState(422, "retry_failed"))).toBe(true);

    expect(isCancellationFailed(invalidState(422, "retry_failed"))).toBe(false);
    expect(isRetryFailed(invalidState(422, "cancellation_failed"))).toBe(false);
  });

  it("read the reason out of a multi-entry errors array", () => {
    const err = { errors: [{ reason: "something_else" }, { reason: "cancellation_failed" }] };
    expect(isCancellationFailed(err)).toBe(true);
    expect(isRetryFailed(err)).toBe(false);
  });

  it("are false for everything else, including a plain Error naming the reason", () => {
    expect(isCancellationFailed(new Error("cancellation_failed"))).toBe(false);
    expect(isRetryFailed(new Error("retry_failed"))).toBe(false);
    expect(isCancellationFailed(validationFailed())).toBe(false);
    expect(isRetryFailed(validationFailed())).toBe(false);
    expect(isCancellationFailed(null)).toBe(false);
    expect(isRetryFailed(undefined)).toBe(false);
  });
});

describe("the classifiers are safe to call on anything", () => {
  it("never throws, whatever it is handed", () => {
    for (const input of oddInputs) {
      expect(() => conflictingResourceId(input)).not.toThrow();
      expect(() => isDefiniteFailure(input)).not.toThrow();
      expect(() => isCancellationFailed(input)).not.toThrow();
      expect(() => isRetryFailed(input)).not.toThrow();
    }
  });

  it("answers the safe default for an error it cannot inspect", () => {
    const hostile = hostileError();
    expect(conflictingResourceId(hostile)).toBeNull();
    expect(isDefiniteFailure(hostile)).toBe(false);
    expect(isCancellationFailed(hostile)).toBe(false);
    expect(isRetryFailed(hostile)).toBe(false);
  });

  it("never logs, because a GoCardless error carries the access token", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const debug = vi.spyOn(console, "debug").mockImplementation(() => undefined);

    for (const input of [...oddInputs, conflictWithLink(), validationFailed(), rateLimited(), internalError()]) {
      conflictingResourceId(input);
      isDefiniteFailure(input);
      isCancellationFailed(input);
      isRetryFailed(input);
    }

    for (const spy of [log, warn, error, info, debug]) {
      expect(spy).not.toHaveBeenCalled();
    }
  });
});
