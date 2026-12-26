---
phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-
plan: 13
subsystem: api
tags: [holosign, webhooks, hmac, bullmq, reconciliation, nodemailer, signing]

# Dependency graph
requires:
  - phase: 14-01
    provides: lease_documents and webhook_events tables, readLeaseDocumentBytes, LEASE_DOCUMENT_MAX_BYTES
  - phase: 14-02
    provides: HolosignClient (getDocument, downloadDocument), isNotFoundError, toSigningError, safeErrorMessage
  - phase: 14-06
    provides: withLandlordClient, loadWebhookVerifier
  - phase: 14-07
    provides: the document store (apply, return to draft, close, store bytes, per-signer delivery)
  - phase: 14-10
    provides: buildCompletedEmail
provides:
  - "reconcileDocument / runReconciliation / deliverCompleted in services/holosignReconcile.ts"
  - "holosignWebhookRouter and verifyHolosignSignature in routes/holosignWebhook.ts"
  - "setupHolosignReconcileSchedule in jobs/holosignReconcileWorker.ts"
  - "recordReconcileError in lib/leaseDocuments.ts (a code on an open row, no status change)"
affects: [14-16 mounting and scheduling, 14-18 the lease page resend, 14-20 e2e]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Raw-body HMAC verification with a per-connection secret, before any JSON parse"
    - "Insert-first webhook dedupe on a provider-namespaced event id"
    - "A reconciler pass that stamps every row it looked at, so a backlog rotates"
    - "One reconciliation pass per process, guarded in the service as well as in BullMQ"

key-files:
  created:
    - apps/api/src/services/holosignReconcile.ts
    - apps/api/src/routes/holosignWebhook.ts
    - apps/api/src/jobs/holosignReconcileWorker.ts
    - apps/api/src/jobs/__tests__/holosignReconcile.test.ts
    - apps/api/src/routes/__tests__/holosignWebhook.test.ts
  modified:
    - apps/api/src/lib/leaseDocuments.ts

key-decisions:
  - "The webhook event is only a trigger: a verified delivery re-reads the document through reconcileDocument and never writes a status from the payload"
  - "The signature is checked before the replay window, so an unsignable body learns nothing about our clock"
  - "A failed webhook answers 200 with the row marked failed, because the provider's retry queue drains once a day and the reconciler recovers faster"
  - "Delivery runs after the reconcile pass in the same run, so a document that completes is emailed in that run rather than fifteen minutes later"
  - "Bad completed bytes leave a code on the row through a new store write rather than a status change, so the next run asks again"

patterns-established:
  - "Deps injection for a job service: store, withLandlordClient, readBytes, sendEmail and the clock all replaceable, with defaults from the real modules"
  - "A worker's concurrency comes from a constant the service exports, so it can be asserted without importing the worker"

requirements-completed: [SIG-05, SIG-06, SIG-15]

# Metrics
duration: 25min
completed: 2026-12-26
---

# Phase 14 Plan 13: Reconciler and webhook receiver Summary

**A quarter-hourly poll that completes a signed lease, stores its PDF and emails every signer with bounded per-signer retries, plus a public receiver that authenticates each delivery over the raw body with the connection's own secret.**

## Performance

- **Duration:** ~25 min
- **Tasks:** 3 of 3
- **Files created:** 5
- **Files modified:** 1
- **Tests added:** 75 (43 reconciler, 32 receiver)

## Accomplishments

- `services/holosignReconcile.ts`: reads every non-terminal document oldest-reconciled-first, applies the provider status, downloads and stores the completed PDF inside the job, and returns a send that never arrived to a resendable draft. A 404 carrying `NOT_FOUND` closes the row with `markProviderGone` and frees the lease's open slot; a 403, a 500 or a timeout changes nothing.
- `deliverCompleted`: one email per signer through `sendEmail` directly, with the PDF as a base64 attachment, each signer's result written before the next is tried, five attempts per signer with the store's backoff, and `markCompletedDelivered` once everyone is settled.
- `routes/holosignWebhook.ts`: `POST /:hookToken` behind a 256 KB `bodyLimit`, raw text first, token lookup (404 with no record for an unknown token), HMAC-SHA256 over `"<t>.<raw body>"` against that connection's stored secret with a constant-time compare and a 300 second window, then the parse, then an insert-first record on `holosign:<event id>`, then a re-read of the document through `reconcileDocument`.
- `jobs/holosignReconcileWorker.ts`: the `holosign-reconcile` queue with `*/15 * * * *` in `getScheduleTimezone()`, an empty payload, and `concurrency: HOLOSIGN_RECONCILE_CONCURRENCY`.

## Task Commits

1. **Task 1: the reconciler service and completed-PDF delivery** - `7f936ce` (test, RED), `aca3d01` (feat, GREEN)
2. **Task 2: the webhook receiver** - `e22a91d` (test, RED), `8eb5ca2` (feat, GREEN)
3. **Task 3: the reconcile worker** - `48ced2c` (feat)

## Files Created/Modified

- `apps/api/src/services/holosignReconcile.ts` - the pass, one row's reconciliation, and completed-PDF delivery
- `apps/api/src/routes/holosignWebhook.ts` - the per-connection receiver and `verifyHolosignSignature`
- `apps/api/src/jobs/holosignReconcileWorker.ts` - the quarter-hourly repeatable job
- `apps/api/src/jobs/__tests__/holosignReconcile.test.ts` - 43 tests against a fake store that honours the batch order, the unique open slot and the `%PDF-` guard
- `apps/api/src/routes/__tests__/holosignWebhook.test.ts` - 32 tests on the `stripeWebhook.test.ts` model, fixtures signed with `createHmac`
- `apps/api/src/lib/leaseDocuments.ts` - added `recordReconcileError` (see deviation 1)

## Verification: what was actually run

Every `<verify>` block in this plan hardcodes `cd /home/rob/src/rentular/source`, the main checkout. Following that literally from a worktree would have verified code this plan never touched, so the equivalents were run from the worktree root instead:

- `pnpm --filter @rentular/api exec vitest run src/jobs/__tests__/holosignReconcile.test.ts src/routes/__tests__/holosignWebhook.test.ts` -> **75 passed**, 0 failed.
- `pnpm --filter @rentular/api lint` (`tsc --noEmit`) -> **exit 0**, no output.
- `pnpm --filter @rentular/api exec vitest run` (the whole API suite, to prove the `leaseDocuments.ts` change broke nothing) -> **2415 passed in 138 files**, 0 failed.
- Every grep in all three `<acceptance_criteria>` blocks was run and matched: queue/`.add(` 0, `new HolosignClient(` 0, no `console.*(…, err)`, `recordSignerDelivery` 6, `deliveryDue` 2, `shouldReturnToDraft` 3, `markProviderGone` 4, `isNotFoundError` 2, `closeOrphanDrafts` 4, `require(` 0, `timingSafeEqual` 3, `holosign:rejected:` 1, `envelope.event` 0, cron pattern 1, `removeRepeatableByKey` 1, no test names the worker module.

Not verified, and not verifiable here: nothing talks to a real Holosign account, a real Redis or a real MariaDB. The provider's actual signature header and the real `GET /documents/{id}` payload are taken from the pinned spec and `14-PROVIDER-FACTS.md`, not observed. Mounting and scheduling are plan 16, so neither the route nor the repeatable job is live yet.

## Decisions Made

- **Delivery is driven by `listUndeliveredCompleted`, after the reconcile pass of the same run.** A row that completes during the pass is therefore picked up by that same run's delivery query rather than waiting fifteen minutes, and there is exactly one place that decides who gets emailed.
- **`reconcileDocument` rethrows a read failure other than a 404 `NOT_FOUND`.** `runReconciliation` catches per row, so one failure cannot stop the batch, and the row is still stamped in a `finally`.
- **The `NOT_CONNECTED` result from `withLandlordClient` skips the owner's remaining rows too**, not only `RECONNECT_REQUIRED`. The plan names the second; both mean there is no usable key for that owner this pass, and the reasoning is identical.
- **A webhook failure answers 200.** Stripe's receiver answers 500 to be retried; Holosign's retry queue drains once a day in this deployment, so a 500 buys up to a day of nothing while the reconciler would have fixed it in fifteen minutes.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] Added `recordReconcileError` to the document store**
- **Found during:** Task 1
- **Issue:** The plan requires that completed bytes which are not a PDF, or are over `LEASE_DOCUMENT_MAX_BYTES`, leave `errorCode` `INVALID_UPLOAD` or `FILE_TOO_LARGE` on the row **without changing its status**. Plan 07's store exposes no such write: `markSendFailed` and `markProviderGone` both move the status and release the slot, and `applyProviderDocument` does not touch `errorCode`. There was no way to satisfy the behaviour through the store, and writing SQL from a service would break the rule that `lib/leaseDocuments.ts` is the only writer of that table.
- **Fix:** Added `recordReconcileError(documentId, code)` to `apps/api/src/lib/leaseDocuments.ts`: one UPDATE setting `error_code` and `updated_at`, with the three non-terminal statuses in the WHERE so a row that completed or closed in the meantime is not touched. Same `dbCall` logging as every other write in that module.
- **Cost if wrong:** A stray code on a row that moved on in the meantime, which the next pass overwrites. The WHERE clause is what bounds it. Neither 14-11 nor 14-12 (the other wave-3 plans) touches this file, so no merge collision.
- **Files modified:** `apps/api/src/lib/leaseDocuments.ts`
- **Verification:** `tsc --noEmit` exit 0; the two "not a PDF" and "over the cap" tests assert the status is unchanged and the code is set; the full 2415-test API suite still passes.
- **Committed in:** `aca3d01`

**2. [Rule 2 - Missing critical] A second concurrency guard inside `runReconciliation`**
- **Found during:** Task 3
- **Issue:** The orchestrator's hard constraint is that the reconciler runs at concurrency one, because `recordSignerDelivery` does a read-modify-write of the whole `signers` JSON column with no row lock. `concurrency: 1` on the BullMQ worker only bounds one worker in one process; a second API process would reintroduce the race, and BullMQ's default is not something to rely on silently.
- **Fix:** `concurrency: HOLOSIGN_RECONCILE_CONCURRENCY` is passed explicitly to `new Worker`, and `runReconciliation` additionally refuses to start while a pass of the same process is still running (it returns `{ skipped: true }` and logs one line).
- **Cost if wrong:** A legitimate second pass is dropped rather than queued, which costs at most fifteen minutes of latency on the rows of that pass. That is strictly cheaper than a lost signer delivery, which has no log line at all.
- **Files modified:** `apps/api/src/services/holosignReconcile.ts`, `apps/api/src/jobs/holosignReconcileWorker.ts`
- **Verification:** a test starts two overlapping passes and asserts the second is skipped and the store was read once; a second test locates the worker by the queue it owns (without importing it, which would open a Redis connection) and asserts it passes the constant.
- **Committed in:** `aca3d01`, `48ced2c`

**3. [Rule 3 - Blocking] The worker assertion had to avoid naming the worker module**
- **Found during:** Task 3
- **Issue:** The orchestrator requires the concurrency to be asserted by a test; the plan's own acceptance criterion requires that `grep -rn "holosignReconcileWorker" apps/api/src --include=*.test.ts` return nothing, because importing a worker module starts it and opens a Redis connection.
- **Fix:** The test finds the worker by scanning `src/jobs` for a `*Worker.ts` whose text contains the queue name `holosign-reconcile`, and reads it as text. Nothing is imported, no literal module name appears in a test, and the assertion is still about the real file rather than only the constant.
- **Cost if wrong:** If the worker is ever renamed or the queue name changed, the test fails with "no worker owns the holosign-reconcile queue" rather than silently passing. That is the failure mode we want.
- **Files modified:** `apps/api/src/jobs/__tests__/holosignReconcile.test.ts`
- **Committed in:** `48ced2c`

---

**Total deviations:** 3 auto-fixed (2 blocking, 1 missing critical)
**Impact on plan:** No scope change. One store function added, one guard added, one test written without importing a worker. Every behaviour bullet in the plan is covered by a test.

## Assumption Drift (advisory)

**1. "Completed within one reconciliation run" is "within one run per 200 open documents"**
- **Planned:** the plan asks the run to log "the count of open rows whenever that count exceeds the batch".
- **Actual:** the pass can only see `rows.length`, which the SQL `LIMIT` caps at 200. There is no `COUNT(*)` query, so the line reads "at least 200 open documents; anything beyond the batch waits for a later run".
- **Why:** adding a count query to every pass costs a table scan every fifteen minutes to produce a log line. The capped number still tells the operator the limit has been reached, which is what the line is for.
- **Cost if wrong:** an operator reading the log learns that the batch is full but not by how much. A `COUNT(*)` is a one-line change if that ever matters.

**2. The property label in the completed email comes out of the row's stored `inputs`**
- **Planned:** the plan says the subject and body come from `buildCompletedEmail` in the document's language, and does not say where `propertyLabel` comes from.
- **Actual:** `propertyLabelFrom(row.inputs)` reads `premises.addressLines` (an agreement) or `premisesAddressLines` (a key receipt) or a plain `propertyLabel`, joins them with commas, and returns `""` when the inputs carry none of them.
- **Why:** the document should name the property as the signed document names it, and the row already carries those particulars. Reaching for the lease would add a database read and could name the property differently from the PDF attached to the same email.
- **Cost if wrong:** if plan 11 stores `inputs` in a shape none of the three keys match, the subject reads "Ondertekende huurovereenkomst voor" with nothing after it. The email is still correct and the PDF still arrives. Worth a glance once plan 11 has landed.

## Issues Encountered

None that needed problem-solving beyond the three deviations. The reconciler's tests passed on the first run of the implementation apart from the worker assertion, which belongs to Task 3 and was moved into that commit so every commit is green.

## Open points for the owner

- **SIG-06 is structurally incomplete, exactly as the plan says.** Holosign provisions neither a webhook URL nor a signing secret through the account-request flow, so a landlord who connected the ordinary way has no delivery pointed at Rentular and Rentular has no secret to verify one with. Those deliveries are refused with `no_secret` and recorded. The reconciler carries SIG-05 alone for them. This needs an owner decision on how a secret reaches Rentular (threat `T-14-87`, accepted).
- **A Holosign retry may re-sign with a fresh `t`, or may not.** If it does not, a retry a day later falls outside the 300 second window and is rejected. The reconciler completes the document anyway, so this costs latency and a `stale` row, nothing else.
- **Concurrency one holds per process.** If the API is ever run with more than one instance (PM2 cluster mode, a second container), both the BullMQ worker and the in-process guard are per process and the `signers` read-modify-write race returns. The real fix is a row lock or a row per signer in `lib/leaseDocuments.ts`, which is a plan 07 change and was deliberately not made here.

## Next Phase Readiness

- Plan 16 mounts `holosignWebhookRouter` at `/webhooks/holosign` and calls `setupHolosignReconcileSchedule()`. Neither is wired yet, which is why nothing in this plan is live.
- The receiver URL for a landlord is `POST /api/v1/webhooks/holosign/<webhookToken>`, with the token from `webhookEndpointFor(ownerId)` (plan 06).
- Plan 18's resend uses the `draft` a stuck send is returned to, with the same bytes, the same `attempt` and the same idempotency keys.

## Self-Check: PASSED

- `apps/api/src/services/holosignReconcile.ts` FOUND
- `apps/api/src/routes/holosignWebhook.ts` FOUND
- `apps/api/src/jobs/holosignReconcileWorker.ts` FOUND
- `apps/api/src/jobs/__tests__/holosignReconcile.test.ts` FOUND
- `apps/api/src/routes/__tests__/holosignWebhook.test.ts` FOUND
- commits `7f936ce`, `aca3d01`, `e22a91d`, `8eb5ca2`, `48ced2c` all FOUND in git log

---
*Phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-*
*Plan: 13*
*Completed: 2026-12-26*
