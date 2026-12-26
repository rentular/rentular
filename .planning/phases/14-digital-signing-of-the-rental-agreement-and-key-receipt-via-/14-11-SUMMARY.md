---
phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-
plan: 11
subsystem: api
tags: [holosign, signing, idempotency, idor, hono, zod, vitest, tdd]

# Dependency graph
requires:
  - phase: 14-01
    provides: lease_documents with its open-slot unique index, writeLeaseDocumentBytes and readLeaseDocumentBytes
  - phase: 14-02
    provides: HolosignClient, HolosignApiError, documentIdempotencyKey, safeErrorMessage, HOLOSIGN_FILE_MAX, HOLOSIGN_REQUEST_TIMEOUT_MS
  - phase: 14-02
    provides: toSigningError, isNotFoundError, isReconnectError, SIGNING_ERROR_CODES
  - phase: 14-03
    provides: renderSignableLetterPdf, holosignFieldsFrom, assertFieldsWithinPage
  - phase: 14-04
    provides: CLAUSE_IDS, listClauses, listParticulars, applyParticulars
  - phase: 14-06
    provides: withLandlordClient and getConnectionStatus
  - phase: 14-07
    provides: the document store (createDocumentRow, markSending, returnToDraft, markSendFailed, markVoidedLocally, markProviderGone, reopenForResend, loadDocumentForLease, loadOpenDocument, listLatestDocuments, toDocumentView, applyProviderDocument, SEND_CONFIRM_GRACE_SECONDS) and loadLeaseDocumentContext, buildRecipients
  - phase: 14-08
    provides: buildResidentialLease
  - phase: 14-09
    provides: buildStudentLease and buildCommercialLease
  - phase: 14-10
    provides: buildKeyReceipt
provides:
  - "assembleGeneratedDocument(input): parameters to signable bytes plus the signature fields of that very render, or a named refusal; no database, no provider, one render"
  - "createAndSend, resendDocument, withdrawDocument and the SendOutcome type: the only place a lease document reaches Holosign"
  - "The outcome table: every status the provider can answer on create, send, read and void has exactly one stored result"
  - "leaseSigningRouter with GET /:id/signing, POST /:id/signing/agreement, POST /:id/signing/key-receipt, POST /:id/signing/:documentId/send, POST /:id/signing/:documentId/withdraw and GET /:id/signing/:documentId/pdf"
  - "authoriseLease(c, leaseId, need): the four-gate chain these routes and plan 15's upload route share"
  - "The asserted relation between HOLOSIGN_REQUEST_TIMEOUT_MS and SEND_CONFIRM_GRACE_SECONDS"
affects: [14-12, 14-13, 14-15, 14-16, 14-18, 14-19, 14-22]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "One outcome table for a third-party mutation: definite refusal, undecided, never attempted, and resource gone, each stored differently, written as a table in the module comment and as one it per row in the test"
    - "Geometry travels with the bytes: the page count comes from the render that produced the buffer, is stored on the row, and a null count is refused rather than derived from the fields being checked"
    - "Delegating partial module mocks (formalNotice.test.ts:51-53) used to assert identity, not shape: the returned anchors are the very elements the real render pass produced"
    - "A route gate that returns either a Response or the authorised subject, so the handler cannot forget to stop"

key-files:
  created:
    - apps/api/src/services/leaseDocument.ts
    - apps/api/src/services/holosignSend.ts
    - apps/api/src/routes/leaseSigning.ts
    - apps/api/src/services/__tests__/leaseDocument.test.ts
    - apps/api/src/services/__tests__/holosignSend.test.ts
    - apps/api/src/routes/__tests__/leaseSigning.test.ts
  modified: []

key-decisions:
  - "createAndSend takes the provider document name and stores it with the row's inputs, because a resend of a draft that never recorded a provider id replays the same create key and the provider answers 409 IDEMPOTENCY_CONFLICT when the body differs"
  - "A bare 404 without the NOT_FOUND code is undecided, not a definite refusal: only isNotFoundError may close a row, because a proxy page or a wrong HOLOSIGN_API_BASE also answers 404 and closing on that would drop the stored bytes of every open row"
  - "A row whose stored page count or signer list cannot produce a request is closed with markSendFailed rather than left holding the lease's open slot: no retry can fix it and a landlord must not be locked out of sending"
  - "withdrawOpenDocument on a row carrying no provider document id closes locally without a provider call, because nothing can have gone out from an account that never received the document"
  - "The route recomputes nothing the builder already decided: the pdf, anchors, page count and name handed to createAndSend all come from the one assembleGeneratedDocument call"

patterns-established:
  - "Provider failure classification by status and code only, never by message text, with a 403 renamed per step so copy never blames the wrong party"
  - "The duplicate guard is the insert: createDocumentRow is called and DocumentInFlightError caught, and loadOpenDocument runs only to name the holder in the refusal"
  - "Identical 404 for absent and foreign, asserted by comparing the two response bodies rather than two status codes"

requirements-completed: [SIG-01, SIG-02, SIG-04, SIG-05, SIG-07, SIG-15, SIG-09]

# Metrics
duration: 27min
completed: 2026-12-26
---

# Phase 14 Plan 11: The send pipeline and the lease signing routes Summary

**A lease can now be turned into a signed agreement or key receipt through the API: one render produces both the bytes and their signature fields, every provider answer on create, send, read and void has exactly one stored outcome, and no route touches a document row before the manager gate has passed.**

## Performance

- **Duration:** 27 min
- **Started:** 2026-12-26T22:11Z
- **Completed:** 2026-12-26T22:38Z
- **Tasks:** 3 of 3
- **Files created:** 6
- **Tests added:** 163 (22 + 68 + 73)

## Accomplishments

### Task 1: `assembleGeneratedDocument`

`apps/api/src/services/leaseDocument.ts` dispatches an agreement to the builder of
its statute (the three residential types, student, commercial) and a key receipt to
`buildKeyReceipt`, returns a builder refusal untouched without drawing anything, and
on success renders once. The anchors it hands back are the very array elements that
render pass returned (asserted by identity, not by shape), the fields are
`holosignFieldsFrom` of those anchors, and `assertFieldsWithinPage` is given the page
count the same pass reported. A render over 4,000,000 bytes is `FILE_TOO_LARGE`. The
document name is written in the document's own language, stripped of CR and LF
(a newline in a name buys a header split at the provider) and capped at 120
characters.

There is no database access and no provider access in the module, asserted by grep.

### Task 2: `createAndSend`, `resendDocument`, `withdrawDocument`

`apps/api/src/services/holosignSend.ts` carries the outcome table as a table in its
module comment and as one `it` per row in its test:

| Answer | Row |
|---|---|
| 202 | stays `sending`, provider id stored |
| 400, 402, 403, 413, 429 | `send_failed` with the code, slot freed |
| 401 | back to `draft`, unchanged, no error code |
| 404 `NOT_FOUND` | closed with `markProviderGone`, slot freed, bytes dropped |
| 409, 5xx, timeout, network error | left `sending` for the reconciler |

A 403 is stored as `SEND_FORBIDDEN`, never as `FORBIDDEN`, at both the create and the
send step, and a following resend goes through `reopenForResend` and uses attempt 2
in both keys. A 409 `INVALID_STATE` is deliberately undecided, because it usually
means an earlier send did go through and writing `send_failed` would deny a document
a tenant was already emailed about.

The duplicate guard is the insert itself: a double submit started with `Promise.all`
makes exactly one `createDocument` and one `sendDocument`. `markSending` is called
before the send call and refuses a row that is no longer a draft. A resend reads the
stored bytes and the stored anchors and never rebuilds, and it refuses with
`INVALID_STATE` before it touches the slot when the bytes are gone, both for a draft
and for a `send_failed` row whose bytes `markProviderGone` dropped. Discarding a draft
reads the provider first (the read is what proves nothing went out) and then closes
locally whatever the void answers, because the pinned spec does not say whether a
draft can be voided at all; the void's real answer is logged as a code for plan 14-22.

Every provider call goes through `withLandlordClient(row.ownerId, fn, deps)`;
`grep -c "new HolosignClient(" apps/api/src/services/holosignSend.ts` is 0, and across
`apps/api/src` outside tests the only construction site is still
`lib/holosignConnections.ts:457`.

### Task 3: `leaseSigningRouter`

`apps/api/src/routes/leaseSigning.ts` exports `leaseSigningRouter` and
`authoriseLease`. The gate runs authenticated, lease exists, role on its property,
role high enough, in that order, and a missing lease and a lease on another
landlord's property give the byte-identical 404 (the test compares the two bodies,
not the two statuses). Nothing reads a document row, the lease context or a blob
column before it passes: the 404 and 403 tests assert zero calls on all three.

A parameterised test runs all five `PropertyManagerRole` values against all four
mutating routes, the pdf stream and the state route. Mutations and the download need
`manager` or above; the state route needs `canAccessDomain(role, "leases")`, which an
accountant fails; `canSend` reports the caller's own level to a browser that has no
role information of its own.

The pdf route reads `readLeaseDocumentBytes({ documentId, leaseId, column:
"completed" })` after the gate, answers the same 404 for absent, foreign, unfinished
and byte-less, and returns `application/pdf` with a fixed ASCII attachment name,
`private, no-store` and `nosniff`. No response body in any test contains `hsk_live_`,
`sourcePdf`, `completedPdf`, `providerDocumentId` or a provider document id.

## The assertion this plan owed (from 14-07)

`apps/api/src/services/__tests__/holosignSend.test.ts` asserts
`HOLOSIGN_REQUEST_TIMEOUT_MS / 1000 < SEND_CONFIRM_GRACE_SECONDS` on the two imported
constants (60 and 120 today). `lib/leaseDocuments.ts` does not import plan 02, so
until now nothing checked that relation. It is the reason a `sending` row may only be
handed back as a discardable draft once its send call can no longer be on the wire,
so neither constant can be moved past the other without a red test.

## Verification

Run from this worktree's root, not the `cd /home/rob/src/rentular/source` the plan's
`<verify>` blocks hardcode: that path is the main checkout and would have verified
code this plan never touched.

| Check | Observed |
|---|---|
| `pnpm exec vitest run src/services/__tests__/leaseDocument.test.ts` | 22 passed |
| `pnpm exec vitest run src/services/__tests__/holosignSend.test.ts` | 68 passed |
| `pnpm exec vitest run src/routes/__tests__/leaseSigning.test.ts` | 73 passed |
| `pnpm --filter @rentular/api lint` (`tsc --noEmit`) | exit 0, no output |
| whole api suite, `pnpm exec vitest run` | 139 files, 2503 tests passed |
| `grep -rn "new HolosignClient(" apps/api/src --include=*.ts \| grep -v __tests__` | only `lib/holosignConnections.ts:457` |

Every acceptance grep in the plan was run and met: `renderSignableLetterPdf(` 1 and
`@rentular/db` 0 in `leaseDocument.ts`; `new HolosignClient(` 0, `randomUUID` 0,
`.message` 0, `Math.max` 0, the `console(..., err)` pattern empty,
`DocumentInFlightError` 3, `markProviderGone` 7, `isNotFoundError` 2, `SEND_FORBIDDEN`
3, `.pageCount` 7 in `holosignSend.ts`; `loadDocumentForLease(` 4,
`eq(leaseDocuments.id` 0, `holosign.co` 0, `no-store` 1, `canAccessDomain` 2,
`canSend` 3, `getAccessiblePropertyIds` 0 in `leaseSigning.ts`.

Two mutation checks were run to prove the tests bite rather than merely pass:
neutralising the pre-row anchor bound and the `SEND_FORBIDDEN` rename failed 3 tests;
turning the no-role 404 into a 403 and dropping the completed-bytes condition on the
pdf route failed 2. Both were restored and the suites re-run green.

No em-dashes or en-dashes in any file this plan created.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] `createAndSend` needs the provider document name, and a resend needs the same one**

- **Found during:** Task 2
- **Issue:** The plan's `<interfaces>` block lists `createAndSend(p: { ctx, kind, source, inputs, pdf, anchors, pageCount })`, but `createDocument` requires `metadata.name`, and task 1 is the thing that composes the name. Worse, a resend of a draft that never recorded a provider id replays the same create idempotency key, and the provider answers `409 IDEMPOTENCY_CONFLICT` when the body differs, so a name recomputed differently on the resend would break the one recovery path that exists for a crash between `createDocument` and `markProviderDraft`.
- **Fix:** `createAndSend` takes `name: string` and stores the row with `inputs: { ...p.inputs, name: p.name }`; `resendDocument` reads the name back from the row's inputs, with a kind-based fallback for a row written without one. `inputs` is typed `Record<string, unknown>` rather than `unknown` so the merge is type-safe.
- **Cost if wrong:** plan 15's upload route must pass `name`; if it forgets, `tsc --noEmit` fails loudly rather than anything silently going out under the wrong name.
- **Files modified:** `apps/api/src/services/holosignSend.ts`
- **Commit:** e9f4374

**2. [Rule 2 - Missing critical] A row that can never produce a request must not keep the lease's open slot**

- **Found during:** Task 2
- **Issue:** The plan names `VALIDATION_ERROR` for a null stored page count and for stored anchors that do not fit, but says nothing about what happens to the row. Left as a draft it holds `lease_documents_open_slot_uq` for ever, which is the lock-out T-14-61e exists to prevent, and no retry can fix either condition.
- **Fix:** both paths call `markSendFailed(row.id, "VALIDATION_ERROR", null)`, which frees the slot, before returning the code. No provider call is made.
- **Cost if wrong:** a document the landlord might have wanted to keep as a draft is closed instead; it is recoverable by sending again, and the alternative is a lease nobody can send on.
- **Files modified:** `apps/api/src/services/holosignSend.ts`
- **Commit:** e9f4374

**3. [Rule 1 - Bug] A 404 without `NOT_FOUND` must not close a row**

- **Found during:** Task 2
- **Issue:** The plan's outcome table reads "404 closed with `markProviderGone`", but `holosignErrors.ts` documents that status 404 alone is two different things, and the plan itself mandates `isNotFoundError` as the only predicate. Treating any 404 as a definite refusal would have made a wrong `HOLOSIGN_API_BASE` or a proxy page drop the stored source bytes of every open row at once.
- **Fix:** `classify` checks `isNotFoundError` first; a remaining 404 falls into the undecided group alongside 409 and 5xx, so the row is left for the reconciler. No status number or provider code is compared for the gone case anywhere in the module.
- **Cost if wrong:** a genuinely missing provider document stays `sending` one reconciler pass longer than it needs to, which the reconciler then closes.
- **Files modified:** `apps/api/src/services/holosignSend.ts`
- **Commit:** e9f4374

**4. [Rule 2 - Missing critical] Withdrawing an open row that carries no provider document id**

- **Found during:** Task 2
- **Issue:** The plan covers `withdrawDocument` on `sending`, `sent` and `partially_signed` as "call `voidDocument`", which assumes a provider document id. A row in those statuses always has one on the path this module writes, but a row reached any other way would have had no defined behaviour and no way out.
- **Fix:** no provider document id means nothing can have gone out from the connected account, so the row is closed with `markVoidedLocally` and no provider call is made.
- **Cost if wrong:** none observed; the branch is unreachable through this module's own writes.
- **Files modified:** `apps/api/src/services/holosignSend.ts`
- **Commit:** e9f4374

**5. [Rule 3 - Blocking] The worktree `<verify>` paths**

- **Found during:** Task 1
- **Issue:** Every `<verify>` block in this phase hardcodes `cd /home/rob/src/rentular/source`, the main checkout, which would have verified code this plan never touched.
- **Fix:** the equivalents were run from this worktree's root. Recorded in the Verification table above.
- **Cost if wrong:** a green report about the wrong tree; avoided.
- **Files modified:** none
- **Commit:** n/a

## Assumption Drift (advisory)

**1. The unit test fakes `withLandlordClient` rather than driving the real one through its `deps` seam**

- **Found during:** Task 2
- **Planned:** "Write the test with `withLandlordClient` given a fake client through its `deps` seam and the store mocked."
- **Actual:** `withLandlordClient` is replaced by a fake that honours the real 401 contract (`{ ok: false, code: "RECONNECT_REQUIRED" }` through the real `isReconnectError`, `NOT_CONNECTED` when there is no connection, everything else rethrown). The production module still forwards its `deps` to `withLandlordClient`, and one `it` asserts that the seam it was handed arrives there.
- **Why:** the real `withLandlordClient` loads AES-GCM encrypted credentials out of `holosign_connections`, so using it would have meant a second database fake with real encrypted key material inside a test whose subject is the outcome table, not the credential store. 14-06 already covers that function against its own fake database.
- **Cost if wrong:** a change to `withLandlordClient`'s own 401 handling would not turn this file red. It would turn `lib/__tests__/holosignConnections.test.ts` red, which is where that behaviour lives.

**2. `annexRequired` is computed as "not commercial" in the two southern regions**

- **Found during:** Task 3
- **Planned:** "`annexRequired` true for wallonia and brussels residential and student leases."
- **Actual:** `annexRequiredFor` returns true for Wallonia and Brussels unless the lease type is `commercial`, which is the same set today because `LEASE_TYPES` holds exactly the three residential types, `student` and `commercial`.
- **Why:** writing the exclusion rather than the inclusion means a sixth lease type added later defaults to "the annex is required" and has to be argued out, instead of silently defaulting to "no annex" for a tenant who is owed one.
- **Cost if wrong:** a future non-residential lease type would be told it needs the annex until someone adds it to the exclusion.

## Known Stubs

None. Every value in the state response comes from a real read: `capMonths` stays
null on a document view because no column holds a deposit cap (plan 07's documented
behaviour) and it is carried on a build refusal, where it is computed, instead.

## Threat Flags

None. The six routes, the blob stream and the provider calls are all inside the
plan's own threat register; nothing in this plan opens a surface the register does
not already name.

## Self-Check: PASSED

All six source files exist on disk and all six commits
(1ff42b2, 91acf0b, 11548d2, e9f4374, 7c8b4c0, 3e3fb3d) are in the branch history.
Nothing is missing.
