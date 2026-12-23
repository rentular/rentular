---
phase: 12-billing-and-plan-limits-aligned-with-the-public-pricing
plan: 06
status: complete
subsystem: billing
tags: [sms, bullmq, hono, vitest, enforcement]

# Dependency graph
requires:
  - phase: 12-billing-and-plan-limits-aligned-with-the-public-pricing
    plan: 01
    provides: getSmsAllowance, SmsNotAllowedError, SMS_FAIR_USE_LIMIT, the Brussels month boundary
  - phase: 04-notifications-payment-follow-up
    provides: queueSms, the communications log and the SMS worker the gate is wired into
provides:
  - queueSms refuses on plan and at the fair-use ceiling before it logs or queues anything
  - a second sent-only check in the SMS worker, right before the provider call, that fails the row permanently
  - smsBlockedMessage, the single wording the worker, the routes and the log share
  - 402 with a machine-readable code on POST /sms/test, POST /communications/send and POST /communications/:id/resend
  - the test SMS is logged as a sent communication, so it counts toward the 50
affects: [12-07, 12-08, 12-09, 12-10, 12-12]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Gate at the single funnel, re-check at the provider call: queue-time counting includes queued rows, send time counts only sent rows"
    - "UnrecoverableError for a refusal that will not resolve by retrying"
    - "402 bodies branch on a code field, never on the message"

key-files:
  created:
    - apps/api/src/jobs/__tests__/smsGate.test.ts
  modified:
    - apps/api/src/jobs/smsQueueWorker.ts
    - apps/api/src/routes/sms.ts
    - apps/api/src/routes/communications.ts
    - apps/api/src/lib/billing.ts
    - apps/api/src/jobs/__tests__/smsQueueWorker.test.ts

key-decisions:
  - "meta is now a required parameter of queueSms, because the gate has to know the landlord the SMS is billed to and that is the lease owner, never the manager pressing the button"
  - "A job without ownerId in its data goes through the worker ungated: it was already allowed once at queue time, and failing a message that is already in Redis would punish the landlord for a deploy"
  - "smsBlockedMessage lives in lib/billing, not next to the queue, so a route can share the wording without importing a module that opens a Redis connection"
  - "The gate fails closed on a database error: getSmsAllowance is not wrapped in try/catch anywhere, so a failed lookup refuses or retries rather than sending"

patterns-established:
  - "One refusal wording, three readers: the HTTP body, the worker log and communications.error_message all say the same sentence"

requirements-completed: []

# Metrics
duration: 12min
completed: 2026-12-23
---

# Phase 12 Plan 06: SMS plan gate and fair-use enforcement Summary

**Every SMS in the product now passes `getSmsAllowance` twice, once at the `queueSms` funnel and once in the worker immediately before the provider call, and the three HTTP paths that could have walked around the queue answer 402 with a machine-readable code instead of sending. 15 new tests, full API suite green at 1704.**

## Base commit

Started from `9eaa511` ("chore(12): merge wave 1 worktree (12-02 bank tracking copy)"), which is the base the prompt asked for. The worktree was spawned at `a803941`, an **ancestor** of that base, so the startup check reset forward with a clean working tree. `apps/api/src/lib/billing.ts` was present after the reset, so wave 1 was genuinely in scope. This is the third plan in this phase to be spawned behind its base.

## Performance

- **Duration:** 12 min
- **Started:** 2026-12-23T02:38:00Z
- **Completed:** 2026-12-23T02:50:00Z
- **Tasks:** 2 of 2
- **Files modified:** 6 (1 created, 5 modified)

## Accomplishments

- **One funnel, gated at the top.** `queueSms` calls `getSmsAllowance(meta.ownerId)` before it writes a row or adds a job, so a refused SMS leaves nothing behind: no half-written `communications` row, no job in Redis, no cost. All six existing callers already passed `meta`, so making it required cost no caller changes.
- **A burst cannot overshoot.** Queue time counts queued rows as well (Plan 01's default), which stops 60 reminders in one evening run from all passing while none is sent. The worker then re-checks with `sentOnly: true` immediately before `sendSms`, with worker concurrency still 1 so that check is serial and the count exact. Over the ceiling, the row is marked `failed` with the explicit reason and the job throws `UnrecoverableError`, so BullMQ does not burn three attempts against a limit that will not move until next month.
- **The gate is billed to the right account.** `meta.ownerId` is the lease owner everywhere it is built, so a property manager acting on a landlord's behalf is checked against the landlord's plan, not their own. A test pins this with a manager user id that differs from the owner id (T-12-24).
- **The three HTTP bypasses are closed.** `POST /sms/test` ran `sendSms` directly with no row and no gate; it now gates first and logs the result, so a test SMS costs the landlord one of their 50 (T-12-22). `POST /communications/send` and `POST /communications/:id/resend` turn `SmsNotAllowedError` into 402 with `code`, `used`, `limit` and an upgrade link, and rethrow anything else.
- **One wording, three readers.** `smsBlockedMessage(reason)` is what the 402 body says, what the worker logs and what ends up in `communications.error_message`, so a landlord reading the log sees the same sentence their browser showed them.
- **Fails closed.** Nothing wraps `getSmsAllowance` in a try/catch. A database error at queue time propagates to the caller and at send time leaves the job to retry. Neither path can send on a failed lookup.

## Task Commits

1. **Task 1: Gate queueSms and re-check in the worker** - `3541788` (test, RED: 7 failed, 1 passed) then `4f3ad91` (feat, GREEN)
2. **Task 2: Gate the HTTP SMS paths with 402** - `67662b1` (test, RED: 5 failed, 10 passed) then `edfb718` (feat, GREEN)

No refactor commit. The one structural change (moving `smsBlockedMessage`) was folded into the Task 2 commit because Task 2 is what needed it.

## Files Created/Modified

- `apps/api/src/jobs/__tests__/smsGate.test.ts` (new, 468 lines) - 15 tests in four blocks: the `queueSms` gate, the worker re-check, `POST /sms/test`, and the two `communications` paths. The bullmq mock captures the processor the module hands to `Worker`, so the processor is exercised without a real worker and without an ioredis connection. The `@rentular/db` mock serves selects from a FIFO row queue.
- `apps/api/src/jobs/smsQueueWorker.ts` - The gate at the top of `queueSms`, `meta` promoted to a required third parameter, `ownerId` added to the job data, and the sent-only re-check plus `UnrecoverableError` in the processor. Re-exports `smsBlockedMessage` so the module's public surface still carries it.
- `apps/api/src/routes/sms.ts` - Gate before the send, 402 on refusal, and a `communications` row with `status: "sent"` after a successful send so the test SMS is counted. The logging insert is wrapped: a failed log must not turn a delivered SMS into an error for the landlord. The default test body moved to a constant rather than being repeated in the send and the log.
- `apps/api/src/routes/communications.ts` - `smsNotAllowedResponse(c, err)` and a try/catch around both `queueSms` calls.
- `apps/api/src/lib/billing.ts` - `smsBlockedMessage(reason)`.
- `apps/api/src/jobs/__tests__/smsQueueWorker.test.ts` - A billing mock (the module now imports the gate) and the "works without meta" test converted, since there is no longer an ungated way to queue an SMS.

## Verification (actually run, with observed output)

| Check | Command | Observed |
|-------|---------|----------|
| Task 1 RED | `vitest run src/jobs/__tests__/smsGate.test.ts` before the implementation | **7 failed, 1 passed** (the legacy-job case passes vacuously with no gate) |
| Task 1 GREEN | same command after | **8 passed** |
| Task 1 plus the existing worker tests | `vitest run src/jobs/__tests__/smsGate.test.ts src/jobs/__tests__/smsQueueWorker.test.ts` | 2 files passed, **12 tests passed** |
| Task 2 RED | `vitest run src/jobs/__tests__/smsGate.test.ts` before the route work | **5 failed, 10 passed** |
| Task 2 GREEN | same command after | 1 file passed, **15 tests passed** |
| Full API suite | `vitest run` in `apps/api` | **108 files passed, 1704 tests passed** (1697 after Task 1, 1682 at the end of Plan 01) |
| Typecheck | `tsc --noEmit` in `apps/api` | exit 0, after Task 1 and again after Task 2 |
| Gate present twice | `grep -c "getSmsAllowance(" smsQueueWorker.ts` | 2 |
| No retry on refusal | `grep -c "UnrecoverableError" smsQueueWorker.ts` | 2 |
| meta required | `grep -n "meta: CommunicationMeta" smsQueueWorker.ts` | line 141, no `?` |
| Route contract | `grep -c "SMS_PLAN"` in sms.ts / `grep -c "insert(communications)"` | 1 / 1 |
| Route contract | `grep -c "SMS_LIMIT"` / `grep -c "instanceof SmsNotAllowedError"` in communications.ts | 1 / 2 |
| No em or en dashes | `grep -nP "[\x{2013}\x{2014}]"` over all six touched files | no match |
| No worktree leftovers | `git status --short` after removing the symlinks | empty |

**Not verified, and cannot be here:** no SMS was sent to a real provider and no real BullMQ worker or Redis connection was opened, by design. The behaviour against a live MariaDB `communications` table is only proven by Plan 01's unit tests of `countSmsThisMonth`; the index that makes the count cheap exists in the schema but the DDL has still not been applied to m1 (Plan 11 owns that). The 402 bodies have no UI consumer yet (Plans 08 to 10).

## Decisions Made

- **`meta` is required, not optional.** The gate cannot run without knowing whose plan to check, and an optional `meta` would have left a silent ungated path open for the next caller to find. All six callers already passed it, so the change is type-level only.
- **A job without `ownerId` is not gated in the worker.** Jobs queued before this deploy are already sitting in Redis, were allowed once at queue time, and carry no owner. Failing them would charge the landlord a lost reminder for a deploy. The window is one queue drain.
- **The worker check is sent-only, the queue check is not.** Inherited from Plan 01 and load-bearing: symmetric counting at both ends would either let a burst through (sent-only at queue time) or refuse messages that are merely in flight (queued-inclusive at send time).
- **Refusal is a 402, not a 403.** Payment Required is what it is: the account can do this, it just has not paid for it. The browser branches on `code`, which is why the body carries one.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] The existing smsQueueWorker.test.ts had to change**
- **Found during:** Task 1
- **Issue:** The plan's acceptance criterion is "the existing smsQueueWorker.test.ts still passes", but two things in it could not survive a required `meta`. Its fourth test called `queueSms` with no `meta` to assert the backward-compatible path, which is exactly the path this plan removes, and its `@rentular/db` mock has no `select`, so the new `lib/billing` import would have thrown the moment `getSmsAllowance` ran.
- **Fix:** Added a plain-factory mock of `../../lib/billing` (no `importOriginal`, so the real billing module and its database imports are never loaded) whose allowance always says yes, and a `UnrecoverableError` class to its bullmq mock. Converted "should work without meta (backward compatible)" into "should return the queue job id", passing `meta`, with a comment saying why there is no longer an unlogged path.
- **Cost if wrong:** Low and local. The file's three other tests are untouched and still pin the logging and queueing behaviour; only the deleted assertion ("no insert when meta is absent") is gone, and it asserts behaviour this plan deliberately removed.
- **Files modified:** `apps/api/src/jobs/__tests__/smsQueueWorker.test.ts`
- **Verification:** both files run together, 12 tests passed.
- **Committed in:** `4f3ad91`

**2. [Rule 2 - Correctness] smsBlockedMessage moved from smsQueueWorker to lib/billing**
- **Found during:** Task 2
- **Issue:** The plan has Task 1 export `smsBlockedMessage` from `smsQueueWorker.ts` and Task 2 import it into `routes/sms.ts`. That import would make a route whose whole job is a single provider test depend on a module that constructs a BullMQ `Queue` and `Worker` at import time, which opens an ioredis connection. It also conflicts with the standing rule in this phase's execution notes about not pulling worker modules into test paths: any future test of `smsRouter` would have had to mock the queue module and reimplement the wording to assert on it.
- **Fix:** The function is defined in `lib/billing.ts`, which has no import-time side effects and which `routes/sms.ts` already imports for `getSmsAllowance`. `smsQueueWorker.ts` imports and re-exports it, so the artifact contract in the plan ("export a `smsBlockedMessage(reason)` helper") still holds from both modules.
- **Cost if wrong:** Near zero. Same function, same wording, one module earlier in the graph. If a later plan expected it only in `smsQueueWorker`, the re-export still satisfies that import.
- **Files modified:** `apps/api/src/lib/billing.ts`, `apps/api/src/jobs/smsQueueWorker.ts`
- **Verification:** `tsc --noEmit` exit 0; `routes/sms.ts` imports nothing from `jobs/`.
- **Committed in:** `edfb718`

**3. [Rule 1 - Dead condition] Simplified a guard queueSms can no longer fail**
- **Found during:** Task 1
- **Issue:** `if (communicationId && job.id)` guarded the externalId update back when `communicationId` was only set for calls with `meta`. With `meta` required it is always set, so the first half of the condition is dead and reads as if the row might be missing.
- **Fix:** Reduced to `if (job.id)`.
- **Cost if wrong:** None. Same branch taken in every reachable case.
- **Files modified:** `apps/api/src/jobs/smsQueueWorker.ts`
- **Committed in:** `4f3ad91`

### Assumption Drift (advisory)

**1. The plan's error contract has `limit: number | null`, the thrown error's limit is always a number**
- **Found during:** Task 2
- **Planned:** The interfaces block gives `SmsNotAllowedError` a `limit: number | null` and the 402 body `limit: number | null`.
- **Actual:** Plan 01 shipped `SmsNotAllowedError.limit` as a non-nullable `number` defaulting to `SMS_FAIR_USE_LIMIT`, while `getSmsAllowance` really does return `limit: null` when billing is off or the account is exempt.
- **Why:** The null case only happens when the answer is `allowed: true`, so the error never carries it. Plan 01 tightened the type to match reality.
- **Effect:** `queueSms` passes `allowance.limit ?? SMS_FAIR_USE_LIMIT` into the constructor. The `/sms/test` body can still carry `limit: null` because it reads the allowance directly, not an error. A client must therefore handle `limit: null` on that one route even though the two `communications` routes never send it.
- **Cost if wrong:** Low. A UI that assumes a number would render an empty ceiling on a route that cannot be refused in the first place.

**2. The plan's line numbers for routes/communications.ts are stale**
- **Found during:** Task 2
- **Planned:** "POST /:id/resend lines 149 to 197, POST /send lines 199 to 270".
- **Actual:** resend is at 150 to 204 and send starts at 305; `POST /:id/posted` (Plan 11.2, merged since) sits between them.
- **Why:** The plan was written before phase 11.2 landed.
- **Effect:** None. Both handlers were found by name.
- **Cost if wrong:** None.

---

**Total deviations:** 3 auto-fixed (1 blocking, 1 correctness, 1 dead condition).
**Assumption drift:** 2 advisory, neither blocking.
**Impact on plan:** None on scope. All four must-have truths hold.

## Issues Encountered

**Worktree spawned behind its base, again.** `git merge-base HEAD 9eaa511` returned `a803941`, so the worktree started two commits behind. Reset forward with a clean tree as instructed, nothing discarded. Plan 01 reported the same thing; it is now consistent rather than occasional.

**No node_modules in the worktree.** Built as per-entry symlinks following the recipe in `12-01-SUMMARY.md`, with `@rentular/db` and `@rentular/shared` pointed at this worktree's own packages (verified with `readlink -f`) so tests and typecheck read the worktree's schema and not the main checkout's. All symlinks were removed before this summary was committed and appear in no commit; `git status --short` is empty.

## Known Stubs

None. Every path this plan touches is implemented and tested.

**One deliberate gap, handed to Plan 07 (wave 3, `depends_on: [12-06]`):** the automated reminder paths now throw `SmsNotAllowedError` out of `queueSms` instead of falling back. Checked where that lands:

- `paymentCheckWorker` reminder loop and due-date nudge: both are inside a per-payment `try/catch` that logs and continues, so one blocked landlord cannot abort an evening run. The reminder is skipped rather than downgraded.
- `manualReminder` (`POST /payments/.../remind`) and `landlordActions` magic link: these would surface as a 500 until Plan 07 adds `smsAllowed` to `resolveReminderChannel`, which is exactly what Plan 07's first must-have truth covers.

`services/reminderChannel.ts`, `services/paymentFollowUp.ts`, `jobs/paymentCheckWorker.ts` and `routes/landlordActions.ts` are all in Plan 07's `files_modified`, so they were deliberately left untouched here rather than fixed in a parallel worktree.

## Threat Flags

None. The register covers what this plan introduces:

- **T-12-22** (cost DoS via `POST /sms/test`): mitigated. Gated and counted; two tests assert `sendSms` is not called on refusal and one asserts the sent row is written.
- **T-12-23** (burst overshoot): mitigated. Two checks, sent-only at the provider call, concurrency 1 unchanged.
- **T-12-24** (wrong billing owner for manager actions): mitigated. A test sends as `manager-B` on a lease owned by `owner-1` and asserts `getSmsAllowance("owner-1")`.
- **T-12-25** (repudiation of a blocked send): mitigated. `status: "failed"` with the explicit message, plus a `[SmsQueue] blocked (<reason>) for owner <id>` log line.
- **T-12-SC** (npm installs): no packages added.

No new endpoint, no new auth path, no schema change. The ownership and role checks in both `communications` handlers still run before the gate, so a caller without manager access gets 403 and never learns anything about the owner's plan.

## User Setup Required

None from this plan. The Stripe key answers and the m1 DDL from Plan 01 are still outstanding and still belong to Plans 11 and 12. Note that with billing switched off (no key, no price ids) this gate is inert by construction: `getSmsAllowance` returns allowed, so nothing changes for a self-hosted install or for production before the switch is thrown.

## Next Phase Readiness

Plan 07 can proceed: `getSmsAllowance` is now the thing to consult before resolving a channel, `smsBlockedMessage` gives it the landlord-facing wording, and `SmsNotAllowedError` is what it has to stop letting escape. Plans 08 to 10 have the 402 contract they render against: `{ error, code: "SMS_PLAN" | "SMS_LIMIT", used, limit, upgradeUrl: "/settings?tab=billing" }`.

---
*Phase: 12-billing-and-plan-limits-aligned-with-the-public-pricing*
*Plan 06 completed: 2026-12-23*

## Self-Check: PASSED

All six source files and the summary exist on disk. All four commit hashes (`3541788`, `4f3ad91`, `67662b1`, `edfb718`) resolve in `git log`, with `9eaa511` as the parent of the first.
