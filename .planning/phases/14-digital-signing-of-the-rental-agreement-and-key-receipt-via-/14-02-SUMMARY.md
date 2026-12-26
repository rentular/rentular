---
phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-
plan: 02
subsystem: api
tags: [holosign, esignature, fetch, idempotency, abortsignal, error-mapping, vitest]

# Dependency graph
requires: []
provides:
  - "HolosignClient: a raw-fetch client for the nine Holosign endpoints this phase uses, with an injectable fetchImpl and no database or queue dependency"
  - "HolosignApiError: status, machine code and retryAfterSeconds, carrying no provider text, no request init and no bearer key"
  - "documentIdempotencyKey(rowId, attempt, step): the deterministic literal `rentular-doc-<row>-<attempt>-<step>`"
  - "safeErrorMessage(err): the only sanctioned logging path for a caught error"
  - "HOLOSIGN_REQUEST_TIMEOUT_MS = 60_000, HOLOSIGN_FILE_MAX = 4_000_000, HOLOSIGN_API_BASE_DEFAULT"
  - "toSigningError(err): code, httpStatus and retryAfterMinutes, decided on status and code only"
  - "SIGNING_ERROR_CODES (25-member tuple) and the SigningErrorCode union"
  - "isReconnectError(err) for a 401, isNotFoundError(err) for a 404 that carries NOT_FOUND"
affects: [14-05, 14-06, 14-11, 14-12, 14-13, 14-15]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Raw fetch client on the EnableBankingClient shape: injectable fetchImpl, one private request, body read as text before anything parses it"
    - "One AbortSignal.timeout per request, raced against the body read as well as the header wait"
    - "Error classification that reads status and code only, with a grep-enforced absence of message reads"

key-files:
  created:
    - apps/api/src/lib/holosign.ts
    - apps/api/src/lib/holosignErrors.ts
    - apps/api/src/lib/__tests__/holosign.test.ts
    - apps/api/src/lib/__tests__/holosignErrors.test.ts
  modified: []

key-decisions:
  - "createDocument refuses an oversize or non-PDF buffer locally as HolosignApiError 413 PAYLOAD_TOO_LARGE and 400 INVALID_UPLOAD, so the local refusal reaches toSigningError on the same codes the provider would have used"
  - "A provider code this module does not recognise maps to INTERNAL_ERROR 502, the same outcome as a bare 404, rather than to failed; failed is reserved for a failure that is not an answer from the provider at all"
  - "RECONNECT_REQUIRED answers HTTP 409, matching plan 11's route contract, not 401, which a web client would misread as its own session expiring"
  - "retryAfterMinutes is 1 whenever the provider sent no usable Retry-After, so the RATE_LIMITED copy always has a number to interpolate"
  - "downloadDocument raises INVALID_UPLOAD with status 502 when the bytes do not start with %PDF-, because a sign-in page served with a 200 is a provider fault, not a bad upload by the landlord"

patterns-established:
  - "Deterministic idempotency keys are template literals of scalars, asserted as literal strings in a test"
  - "A request deadline is asserted twice, once before headers and once on a stalled body"
  - "The bearer key is asserted absent from every error path, including JSON.stringify of a thrown error"

requirements-completed: [SIG-07, SIG-15, SIG-01]

# Metrics
duration: 9min
completed: 2026-12-26
---

# Phase 14 Plan 02: Holosign client and error mapping Summary

**A raw-fetch Holosign client with a literal-string idempotency key, a 60 second deadline on both the header wait and the body read, and a code-to-outcome mapping that tells a missing document apart from a bad gateway answering 404.**

## Performance

- **Duration:** 9 min
- **Started:** 2026-12-26T19:44:00Z
- **Completed:** 2026-12-26T19:53:00Z
- **Tasks:** 2
- **Files modified:** 4 (all created)

## Accomplishments

- `apps/api/src/lib/holosign.ts` covers all nine endpoints this phase uses (create, send, get, void, download, verify key, and the three account-request calls) with the exact signatures the plan's interfaces block names. One private `request` reads the body as text before parsing, so a non-JSON error page cannot throw inside the error path.
- The `Idempotency-Key` header is proven to arrive as the intended string. `documentIdempotencyKey("abc", 2, "send")` is exactly `rentular-doc-abc-2-send`, and the test asserts `typeof value === "string"` and the absence of `[object Object]` on the captured create, send and void headers. `crypto.randomUUID` does not appear in the file (grep: 0).
- Every request carries one `AbortSignal.timeout(60_000)`, and the body read is raced against the same signal. Both halves are tested: a provider that never answers at all, and one that sends headers and then stalls `text()`. Both reject within the test's own one second limit with a `TimeoutError` that is not a `HolosignApiError` and carries no key. A request that answers in time produces no late rejection and no unhandled rejection after the signal fires.
- `apps/api/src/lib/holosignErrors.ts` maps provider codes one to one, with 401 always a reconnect and 403 always forbidden whatever code they carry, and `grep -c "\.message"` is 0: the mapping cannot read the provider's text even by accident.
- The 404 split is in place. `isNotFoundError` is true only for status 404 **and** code `NOT_FOUND`; a 404 carrying any other code or none maps to `INTERNAL_ERROR` and leaves the row alone, which is what stops one bad gateway response from closing every open document row, dropping every stored source PDF and freeing every lease slot.
- The bearer key cannot reach a log line: `HolosignApiError` holds only status, code and retry, its message is `Holosign <status> <code>`, and the test asserts the key is absent from `JSON.stringify(err)`, from `JSON.stringify(err, Object.getOwnPropertyNames(err))` and from `safeErrorMessage` on an error with the key in a nested request-options object.

## Task Commits

Each task was committed atomically, RED then GREEN:

1. **Task 1: HolosignClient with a literal-string idempotency header** - `e305566` (test), `3347a35` (feat)
2. **Task 2: Error code mapping that branches on code only** - `4225d38` (test), `e7af67b` (feat)

## Files Created/Modified

- `apps/api/src/lib/holosign.ts` (created) - the client, `HolosignApiError`, `documentIdempotencyKey`, `safeErrorMessage`, `HOLOSIGN_REQUEST_TIMEOUT_MS`, `HOLOSIGN_FILE_MAX`, `HOLOSIGN_API_BASE_DEFAULT` and the provider response types
- `apps/api/src/lib/holosignErrors.ts` (created) - `SIGNING_ERROR_CODES`, `SigningErrorCode`, `toSigningError`, `isReconnectError`, `isNotFoundError`
- `apps/api/src/lib/__tests__/holosign.test.ts` (created) - 22 tests, one per behavior bullet, with a recording `fetchImpl` and no network
- `apps/api/src/lib/__tests__/holosignErrors.test.ts` (created) - 22 tests over the whole provider code set

## Verification (observed, not assumed)

- `pnpm --filter @rentular/api exec vitest run src/lib/__tests__/holosign.test.ts src/lib/__tests__/holosignErrors.test.ts` - **2 files passed, 44 tests passed**, 461 ms, no network.
- `pnpm --filter @rentular/api lint` (`tsc --noEmit`) - **clean, no output**.
- Full package suite `pnpm --filter @rentular/api test` - **122 files passed, 1966 tests passed**, 15.53 s. No regression anywhere else in the API.
- Task 1 acceptance greps, observed: `randomUUID` 0, `require(` 0, `AbortSignal.timeout` 1, `HOLOSIGN_REQUEST_TIMEOUT_MS = 60_000` 1, `timeoutMs` in the test 3, `object Object` in the test 2, em/en dashes 0.
- Task 2 acceptance greps, observed: `.message` 0, `RECONNECT_REQUIRED` 2, `isNotFoundError` 1, `PROVIDER_DOCUMENT_GONE` in the test 3, em/en dashes 0.

## Decisions Made

- **Local file refusals reuse the provider's codes.** `createDocument` throws `HolosignApiError(413, "PAYLOAD_TOO_LARGE")` and `HolosignApiError(400, "INVALID_UPLOAD")` before any network call. Using the provider's own codes means the local refusal and the remote one reach `toSigningError` on the same path, so plan 11 needs no second branch for a file Rentular rejected itself.
- **An unrecognised provider code maps to `INTERNAL_ERROR` 502, not `failed`.** The plan pins `failed` to a failure that is not an answer from the provider (a network error, the request timeout). A code the provider sent that this module does not know, `INVALID_CURSOR` or `TEMPLATE_ROLE_MISSING` for instance, is still an answer, and it lands on the same outcome as a bare 404 for consistency. Asserted in the test: no status-and-code pair over the whole 19-code enum reaches `SEND_FORBIDDEN`, `DOCUMENT_IN_FLIGHT`, `NOT_CONNECTED` or `ENCRYPTED_PDF`.
- **`RECONNECT_REQUIRED` answers HTTP 409.** Taken from plan 11's route contract (line 225: "RECONNECT_REQUIRED as 409 with that code"). A 401 from Rentular's own API would be read by the web client as its own session expiring.
- **`retryAfterMinutes` is never null on `RATE_LIMITED`.** A missing, unparseable or zero `Retry-After` becomes 1 minute, so the copy's `{minutes}` placeholder always has a number.
- **`downloadDocument` raises status 502 with code `INVALID_UPLOAD`.** The code is what the UI keys on and matches the "that is not a PDF" copy, while 502 records that the fault is the provider's, not a file the landlord picked.
- **The `now` option is a public readonly field rather than a private one.** The interfaces block requires `now?: () => Date` in the options, and this client has no internal use for a clock yet. Exposing the resolved function keeps the injected clock reachable instead of leaving a dead private field.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] Dropped the `node:buffer` Blob import in favour of the global**

- **Found during:** Task 1 (GREEN step, first `tsc --noEmit` run)
- **Issue:** `import { Blob } from "node:buffer"` made `FormData.append` fail to typecheck: `Argument of type 'import("buffer").Blob' is not assignable to parameter of type 'Blob'`. The API package pulls DOM lib types in transitively through playwright and puppeteer-extra, so the ambient `Blob` and `FormData` resolve to the DOM declarations, whose `append` is typed `(name, value: string | Blob)` rather than undici's `value: unknown`.
- **Fix:** Removed the import and used the global `Blob`, which is the same class at runtime in Node (`globalThis.Blob` is `require("buffer").Blob`). The multipart body is unchanged and the file-bytes assertion still passes.
- **Cost if wrong:** None at runtime; the two `Blob` identifiers are the same object in Node 20. If a future Node drops the global, the create call would throw a ReferenceError on the first upload, caught immediately by this plan's own test.
- **Files modified:** apps/api/src/lib/holosign.ts
- **Verification:** `pnpm --filter @rentular/api lint` clean; the "posts the file bytes and a metadata JSON string" test still passes.
- **Committed in:** `3347a35` (Task 1 GREEN commit)

---

**Total deviations:** 1 auto-fixed (1 blocking)
**Impact on plan:** No scope change. The plan's instruction was "a `Blob` made from the Buffer"; which `Blob` binding is used is a typing detail, and the global is the one the package's own type graph accepts.

## Assumption Drift (advisory)

**1. The plan assumed the API package typechecks against Node's web globals only**

- **Found during:** Task 1, GREEN step
- **Planned:** `lib/holosign.ts` would build the multipart body with "the runtime `FormData` and a `Blob` made from the Buffer", implicitly Node's own.
- **Actual:** `apps/api`'s ambient `Blob`, `FormData`, `Response` and `RequestInit` resolve to the **DOM** declarations, because playwright and puppeteer-extra bring DOM lib types into the package's type graph even though `apps/api/tsconfig.json` sets no `lib`. `skipLibCheck` does not stop global augmentation.
- **Why it matters:** anyone adding a second binary or multipart call in this package (plan 11's upload route, plan 13's download) will hit the same mismatch if they import the Node-namespaced class. Use the globals.
- **Cost if wrong:** one typecheck failure per new call site, caught by `pnpm --filter @rentular/api lint` before any commit. No runtime exposure.

## Issues Encountered

None beyond the Blob typing above. No fix-attempt limit was approached: the client and the mapping each went green on their first implementation pass.

## TDD Gate Compliance

Both tasks ran the full gate. Task 1: `e305566` (test, 22 failing on a missing module) then `3347a35` (feat, 22 passing). Task 2: `4225d38` (test, failing on a missing module) then `e7af67b` (feat, 22 passing). No REFACTOR commit was needed on either; neither implementation had anything left to clean up once green.

## Known Stubs

None. Every exported symbol in both files is fully implemented and exercised by a test. The two functions that return a fixed outcome by design, `UNRECOGNISED` and `UNDECIDED` in `holosignErrors.ts`, are the specified behaviour, not placeholders.

## Threat Flags

None. The files created here introduce no network endpoint, no auth path and no schema change. The outbound surface they add is the Holosign API itself, which is already in this plan's threat register as T-14-07 through T-14-12d, and each `mitigate` disposition there has an assertion in one of the two test files.

## Next Phase Readiness

Ready for plans 06, 11, 12, 13 and 15, which consume these exports. Two notes for those plans:

- Plan 11 asserts the relation between `HOLOSIGN_REQUEST_TIMEOUT_MS` (60_000 here) and its own `SEND_CONFIRM_GRACE_SECONDS` (120). The constant is in place with that relation spelled out in its doc comment; `lib/leaseDocuments.ts` does not exist yet, so the relation is asserted here only against the literal 120000.
- Plan 05's web catalogue needs one `signing.errors.<code>` string per member of `SIGNING_ERROR_CODES`. The tuple has 25 members in the plan's stated order, and a test asserts that order and the absence of duplicates, so a catalogue drift is a one-line diff to reconcile.

---
*Phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-*
*Completed: 2026-12-26*

## Self-Check: PASSED

All four created source files exist on disk and all five commits (`e305566`, `3347a35`, `4225d38`, `e7af67b`, `e134ec2`) are present in the branch history.
