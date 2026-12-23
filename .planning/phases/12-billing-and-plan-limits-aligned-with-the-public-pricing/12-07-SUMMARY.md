---
phase: 12-billing-and-plan-limits-aligned-with-the-public-pricing
plan: 07
status: complete
subsystem: billing
tags: [sms, whatsapp, reminders, hono, bullmq, vitest, i18n]

# Dependency graph
requires:
  - phase: 12-billing-and-plan-limits-aligned-with-the-public-pricing
    plan: 01
    provides: getSmsAllowance, SmsNotAllowedError, SMS_FAIR_USE_LIMIT
  - phase: 12-billing-and-plan-limits-aligned-with-the-public-pricing
    plan: 06
    provides: the queueSms gate whose refusal this plan has to absorb
  - phase: 04-notifications-payment-follow-up
    provides: the reminder ladder, the due-date nudge and the magic-link reminder buttons
provides:
  - resolveReminderChannel takes an smsAllowed input and moves an SMS tenant to WhatsApp, then email
  - sendReminderViaPreferredChannel never lets SmsNotAllowedError reach its caller
  - the extra follow-up SMS rides on WhatsApp or is skipped with a logged reason
  - the due-date nudge degrades to WhatsApp and is otherwise skipped, never silently retried
  - the landlord magic-link SMS button falls back and says what happened in EN, NL, FR, DE
  - every degraded send is recorded as the channel it really went out on
affects: [12-08, 12-09, 12-10, 12-12]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "A plan refusal is a routing decision, not an error: resolve the channel with the allowance, do not throw"
    - "Belt and braces at every SMS caller: read the allowance up front and still catch SmsNotAllowedError, because the ceiling can move between the two"
    - "The degraded channel is what gets logged and what goes in payment_reminders.channel"

key-files:
  created:
    - apps/api/src/services/__tests__/manualReminderSmsFallback.test.ts
    - apps/api/src/routes/__tests__/landlordActionsSmsFallback.test.ts
  modified:
    - apps/api/src/services/reminderChannel.ts
    - apps/api/src/services/paymentFollowUp.ts
    - apps/api/src/jobs/paymentCheckWorker.ts
    - apps/api/src/routes/landlordActions.ts
    - apps/api/src/services/__tests__/reminderChannel.test.ts
    - apps/api/src/services/__tests__/paymentFollowUp.test.ts

key-decisions:
  - "The allowance is only read when an SMS would actually go out, so a WhatsApp or email tenant costs no extra query"
  - "A tenant who chose WhatsApp still sees a broken bridge; one we moved to WhatsApp ourselves gets email as a third try"
  - "The due-date nudge has no email variant: when SMS is refused and there is no bridge it is dropped, because the overdue escalation reaches the tenant by email a few days later"
  - "The degraded WhatsApp message in paymentFollowUp goes through sendWhatsAppLogged, not the bare sendWhatsApp the plan named, so the communications log records what was really sent"

patterns-established:
  - "Fallback results are their own result values (fallback_whatsapp, fallback_email), so the page copy and the recorded channel both follow from one answer"

requirements-completed: [BILL-03]

# Metrics
duration: 16min
completed: 2026-12-23
---

# Phase 12 Plan 07: Reminder channel fallback when SMS is not allowed Summary

**Every reminder path now treats a refused SMS as a routing decision instead of an error: WhatsApp when the bridge is configured, email otherwise, logged with the reason and recorded as the channel that really carried it. The manual reminder and the landlord magic link are proven by test to fall back rather than fail, both of them failing against the base. 31 new tests, full API suite green at 1785.**

## Base commit

Started from `e3295bb` ("chore(12): mark phase 12 active in state"), which is the base the prompt asked for. The worktree was spawned at `a803941`, an **ancestor** of that base, so the startup check reset forward with a clean working tree. `apps/api/src/jobs/__tests__/smsGate.test.ts` was present after the reset, so Plan 06's gate was genuinely in scope, which is what the prompt said to check. This is the fourth plan in this phase spawned behind its base.

## Performance

- **Duration:** 16 min
- **Started:** 2026-12-23T02:55:00Z
- **Completed:** 2026-12-23T03:11:00Z
- **Tasks:** 2 of 2, plus one handoff-mandated test task
- **Files modified:** 8 (2 created, 6 modified)

## Accomplishments

- **The live gap from Plan 06 is closed.** `resolveReminderChannel` takes an optional `smsAllowed` and, when it is explicitly false, moves a tenant who prefers SMS onto WhatsApp or email. `sendReminderViaPreferredChannel` reads the lease owner's allowance before resolving, so `queueSms` is not even reached on a free or over-limit account, and it also catches `SmsNotAllowedError` for the case where the ceiling is hit between the lookup and the queue. Both the up-front read and the late catch were needed: the queue-time count includes queued rows, so an evening run can cross the ceiling mid-flight.
- **Both human-facing paths are proven, not assumed.** `manualReminderSmsFallback.test.ts` drives `sendManualReminder` on top of the **real** `reminderChannel` rather than a mocked dispatcher, and `landlordActionsSmsFallback.test.ts` drives the actual Hono route with a real signed token. Each was run against the base source to confirm it is load bearing: 4 of 5 and 7 of 8 fail there, and the manual-reminder case fails with `SmsNotAllowedError` escaping to the caller, which is exactly the fault the handoff described.
- **The magic link was worse than a 500, and now is neither.** Plan 06 predicted a 500. In fact the handler's outer `try/catch` swallowed the throw and returned the generic acknowledgement page, so the landlord was told nothing had gone wrong while the tenant got nothing at all. That is the silent failure D-17 forbids. It now sends by WhatsApp or email and says which, in the landlord's language.
- **Nothing is logged as a lie.** A degraded WhatsApp send goes through `sendWhatsAppLogged`, so `communications.channel` says `whatsapp`; a degraded email goes through the normal reminder sender, so it says `email`. `payment_reminders.channel` records the same (T-12-26). A test asserts the queued WhatsApp row exists and is marked sent, rather than asserting only that a provider function was called.
- **The cost surface on the unauthenticated link is closed twice.** The SMS button is not drawn when the owner's plan cannot pay for one, and the handler re-reads the allowance anyway, because the token lives for weeks and the plan or the monthly count can move in between (T-12-27).
- **The plan is always the lease owner's.** Every call site passes `lease.ownerId` or `ctx.ownerId`, never the acting manager. Two tests pin it, one of them sending as `manager-B` on a lease owned by `owner-A` and asserting `getSmsAllowance("owner-A")` with an explicit `not.toHaveBeenCalledWith("manager-B")` (T-12-28). This is the check Plan 06 pinned and it is not weakened.
- **The due-date nudge degrades or stops, it does not loop.** When SMS is refused it moves to WhatsApp if the bridge is there and is otherwise skipped with a logged reason, because there is no due-day email variant by design and the overdue escalation reaches the tenant by email a few days later.

## Task Commits

1. **Task 1: Preferred-channel resolution and the follow-up SMS** - `d0ec931` (test, RED: 12 failed, 108 passed) then `27cae46` (feat, GREEN: 120 passed)
2. **Handoff task: prove the manual reminder path** - `37c1a60` (test only; passes on the Task 1 code, fails 4 of 5 against the base)
3. **Task 2: Due-date nudge and landlord magic link** - `970163e` (implementation and 8 route tests in one commit)

No refactor commit. The one structural change, extracting `sendEmailReminder` out of the remind handler, is what made the email fallback possible and belongs with Task 2.

## Files Created/Modified

- `apps/api/src/services/reminderChannel.ts` - `smsAllowed` on the resolver; the allowance read in the dispatcher, gated on an SMS preference with a phone outside the test phase; the SMS and WhatsApp blocks reordered so a refusal at the queue can fall through to WhatsApp; a `degraded` flag so a WhatsApp failure drops to email only when we chose WhatsApp on the tenant's behalf.
- `apps/api/src/services/paymentFollowUp.ts` - the extra follow-up SMS block now reads the allowance, degrades through a small local `degradeToWhatsApp` helper, and catches `SmsNotAllowedError` with the same handling. The body and meta are built once and shared by both legs.
- `apps/api/src/jobs/paymentCheckWorker.ts` - `dueChannel` is now a `let`, the allowance is read before the once-per-payment check, and `queueSms` is wrapped. The `paymentReminders` insert was already keyed on `dueChannel`, so it records the real channel without further change.
- `apps/api/src/routes/landlordActions.ts` - `smsAllowed` on `ReminderContext`, read in `loadReminderContext` so the page builder stays synchronous; the result union widened with two fallback values and `smsResultHtml` extended to a typed `Record<string, Record<SmsReminderResult, string>>` in four languages; `sendEmailReminder` extracted; `smsFallbackReminder` added; the remind handler records whatsapp or email for the fallback results.
- `apps/api/src/services/__tests__/reminderChannel.test.ts` - 13 new tests in two blocks, plus a local `SmsNotAllowedError` stand-in and a `getSmsAllowance` mock so the real billing module and its database import never load.
- `apps/api/src/services/__tests__/paymentFollowUp.test.ts` - 5 new tests; the billing, whatsapp and communicationLog mocks are hoisted because the file imports `sendReminder` statically.
- `apps/api/src/services/__tests__/manualReminderSmsFallback.test.ts` (new, 247 lines) - 5 tests through the real dispatcher.
- `apps/api/src/routes/__tests__/landlordActionsSmsFallback.test.ts` (new, 341 lines) - 8 tests through the real route and a real signed token.

## Verification (actually run, with observed output)

| Check | Command | Observed |
|-------|---------|----------|
| Baseline, the two files Task 1 touches | `vitest run reminderChannel.test.ts paymentFollowUp.test.ts` at the base | **2 files, 102 tests passed** |
| Task 1 RED | same command after the tests, before the implementation | **12 failed, 108 passed** |
| Task 1 GREEN | same command after the implementation | **2 files, 120 tests passed** |
| Handoff test, against the base source | `vitest run manualReminderSmsFallback.test.ts` with `reminderChannel.ts` swapped back to `e3295bb` | **4 failed, 1 passed**, one failure being `SmsNotAllowedError: SMS not allowed: limit` reaching the caller |
| Handoff test, against the fix | same command on the committed source | **5 passed** |
| Task 2 route test, against the base source | `vitest run landlordActionsSmsFallback.test.ts` with `landlordActions.ts` swapped back to `e3295bb` | **7 failed, 1 passed** |
| Task 2 route test, against the fix | `vitest run landlordActionsSmsFallback.test.ts landlordActionsSnooze.test.ts` | **2 files, 16 tests passed** |
| Full API suite | `vitest run` in `apps/api` | **113 files passed, 1785 tests passed** |
| Typecheck | `tsc --noEmit` in `apps/api` | exit 0, after Task 1, after the handoff test and after Task 2 |
| Fallback present | `grep -c smsAllowed reminderChannel.ts` / `getSmsAllowance(` / `instanceof SmsNotAllowedError` | 4 / 1 / 1 |
| Follow-up leg | `grep -c "SMS skipped"` and `sendWhatsAppLogged(` in paymentFollowUp.ts | 1 / 1 |
| Worker | `grep -c getSmsAllowance` / `"SMS not allowed"` in paymentCheckWorker.ts | 2 / 4 |
| Route copy | `grep -c fallback_whatsapp` / `fallback_email` / `smsAllowed` in landlordActions.ts | 8 / 8 / 4 |
| FR and DE accents | asserted in the route test on the rendered HTML | `Le rappel a ete envoye par WhatsApp.` and `Die Erinnerung wurde per WhatsApp gesendet.` both found, with their real accents in the source |
| No em or en dashes | `grep -nP "[\x{2013}\x{2014}]"` over all eight touched files | no match |
| No bare select on leases in the files I changed | `grep -n "select()"` over the four source files | the only two hits are on `paymentFollowUpSettings` and `bankConnections`, not `leases` |
| No worktree leftovers | `git status --short` after removing the symlinks | empty |

The 31 new tests are 18 added to the two existing files (102 to 120, observed directly) and 13 in the two new files (5 and 8, observed directly). The full-suite figure of 1785 is an observation; the base figure of 1754 that it implies is arithmetic, not a run I made.

**Not verified, and cannot be here:** no SMS, WhatsApp message or email reached a real provider, and no BullMQ worker or Redis connection was opened, by design. The behaviour against a live MariaDB is unproven for the same reason it was in Plan 06: `getSmsAllowance` is mocked in every test here. Nobody has clicked the real magic link on a real free-plan account; that is UAT, and in this project UAT happens in production.

## Decisions Made

- **The allowance is read only when an SMS would really go out.** `wantsSms` gates it on an SMS preference, a phone and the test phase being off, so a WhatsApp or email tenant costs no query. A test asserts `getSmsAllowance` is not called for those.
- **Two different answers to a WhatsApp failure.** A tenant who chose WhatsApp gets the error propagated, because the person who asked for WhatsApp should hear that the bridge is down. A tenant we moved to WhatsApp ourselves gets email as a third try, because D-17 names an unavailable bridge as a reason to use email. The `degraded` flag is what tells them apart, and both are tested.
- **The due-date nudge is dropped rather than emailed.** The plan already called this and it holds: there is no due-day email, inventing one would mean a new message type, and the tenant is reached by the normal overdue escalation within days. The skip is logged with that sentence so the reason is visible in the log.
- **`sendWhatsAppLogged`, not `sendWhatsApp`.** See the deviations below. The communications log has to say what was really sent.
- **Fallback is a result value, not a flag.** `fallback_whatsapp` and `fallback_email` come back from one function and drive both the page copy and the recorded channel, so the two cannot drift apart.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 2 - Correctness] The degraded WhatsApp send is logged, so it uses sendWhatsAppLogged rather than the bare sendWhatsApp the plan named**
- **Found during:** Task 1
- **Issue:** The plan's action text for `paymentFollowUp.ts` says `await sendWhatsApp({ to, body })` from `../lib/whatsapp`, and its acceptance criterion greps for `sendWhatsApp(`. A bare `sendWhatsApp` writes no `communications` row, so a reminder that degraded from SMS to WhatsApp would not appear in the log at all. The standing rule for this plan is that a degraded path must still be recorded honestly, and T-12-26 in the plan's own register says the real channel has to be recorded.
- **Fix:** `sendWhatsAppLogged` from `../lib/communicationLog`, with the same meta the SMS leg would have used, so the row says `channel: whatsapp` with the reminder type and the lease owner. The same choice was made in `landlordActions.ts`, where `sendWhatsAppReminder` already used the logged variant.
- **Cost if wrong:** Near zero functionally: same message, same recipient, one extra row and one extra update per degraded send. The literal grep `sendWhatsApp(` does not match `sendWhatsAppLogged(`, so a checker reading the acceptance criterion as a string match will see a miss where the behaviour is in fact stronger than asked.
- **Files modified:** `apps/api/src/services/paymentFollowUp.ts`
- **Verification:** a test asserts `sendWhatsAppLogged` is called with the rendered SMS body and `ownerId: "owner-1"`; the route test asserts the `communications` insert with `channel: "whatsapp"` exists and is later marked sent.
- **Committed in:** `27cae46`

**2. [Rule 2 - Missing proof] A test file the plan does not list, for the manual reminder path**
- **Found during:** after Task 1
- **Issue:** The handoff requires `manualReminder` to be proven by test, but `manualReminder.test.ts` mocks `../reminderChannel` wholesale at file scope, so nothing in it can exercise the real dispatcher, and vitest gives no way to unmock for a single test in that file.
- **Fix:** A separate file, `manualReminderSmsFallback.test.ts`, which mocks the providers, the queues, billing and the database but lets the real `reminderChannel`, `paymentFollowUp` and `communicationLog` run. Confirmed load bearing by running it against the base `reminderChannel.ts`.
- **Cost if wrong:** Low. It is an added file; nothing else depends on it. If a later plan changes the dispatcher's contract this file has to move with it, which is the point of having it.
- **Files created:** `apps/api/src/services/__tests__/manualReminderSmsFallback.test.ts`
- **Committed in:** `37c1a60`

**3. [Rule 2 - Missing proof] A route test file for the magic link, likewise not in the plan**
- **Found during:** Task 2
- **Issue:** The plan's verification runs `landlordActionsSnooze.test.ts`, which only covers the indexation snooze route and statically mocks `isSmsConfigured` to false, so it cannot reach the SMS branch at all. The plan calls a smoke test optional ("in case a smoke test is cheap to add"); the handoff does not.
- **Fix:** `landlordActionsSmsFallback.test.ts`, driving the real route with a real signed token and a thenable database proxy. Confirmed load bearing against the base `landlordActions.ts`.
- **Cost if wrong:** Low, same as above. Its database fake is a proxy that answers any drizzle chain from a FIFO of rows, which is brittle if the handler's read order changes; the read sequence is documented in the file so the next change can follow it.
- **Files created:** `apps/api/src/routes/__tests__/landlordActionsSmsFallback.test.ts`
- **Committed in:** `970163e`

**4. [Rule 1 - Self-inflicted, recovered] I reverted my own uncommitted work and reapplied it**
- **Found during:** Task 2
- **Issue:** To prove the new route test was load bearing I copied the base `landlordActions.ts` over the working file, then restored it with `git checkout -- apps/api/src/routes/landlordActions.ts`. The Task 2 implementation was not committed yet, so HEAD still held the base version and the restore threw the work away rather than bringing it back.
- **Fix:** Reapplied all seven edits from context, re-ran `tsc --noEmit` (exit 0) and both route test files (16 passed), and committed before touching the tree again. The earlier swap for `reminderChannel.ts` was safe only by luck: that file was already committed.
- **Cost if wrong:** None remaining; the committed file behaves as the reverted one did and the tests that were green before the swap are green after. The lesson, for the next agent doing this: commit the implementation first, then swap the base file in to confirm the test fails, then restore from HEAD.
- **Files modified:** `apps/api/src/routes/landlordActions.ts`
- **Committed in:** `970163e`

### Assumption Drift (advisory)

**1. The magic link did not return a 500, it returned a page saying nothing was wrong**
- **Found during:** Task 2
- **Planned:** The handoff from Plan 06 says `manualReminder` and the landlord magic link "currently surface as a 500 when SMS is not allowed".
- **Actual:** True for `manualReminder`, which has nothing between the throw and the route. Not true for the magic link: the handler wraps every action in a `try/catch` that logs and then falls through to `renderKey(c, lang, action)`, so the landlord got HTTP 200 and the generic acknowledgement for the `remind` action while the tenant got nothing.
- **Why:** The outer catch predates the gate; Plan 06 reasoned about the throw without reading that handler's error path.
- **Effect:** The fix is the same and the urgency is higher, not lower, because an error page at least tells somebody. A test now pins the fallback text instead of merely pinning a non-500.
- **Cost if wrong:** None. The behaviour is tested either way.

**2. The log line format puts the counts outside the parentheses**
- **Found during:** Task 1
- **Planned:** `[ReminderChannel] SMS not allowed (${reason}, ${used}/${limit}) for owner ${ownerId}; sending by ${channel}`.
- **Actual:** `[ReminderChannel] SMS not allowed (${reason}) for owner ${ownerId}, ${used}/${limit} used; sending by ${channel}`.
- **Why:** The plan's own behaviour bullet asks for a log "containing `SMS not allowed (plan)`", which its format string does not produce. Moving the counts out satisfies both the bullet and the intent.
- **Effect:** Anything grepping for the exact planned string will miss; `SMS not allowed (` and the reason still match.
- **Cost if wrong:** Trivial. No consumer parses these lines, and nothing else in the phase greps them.

**3. The two read-only callers of resolveReminderChannel still answer as if SMS were available**
- **Found during:** Task 1
- **Planned:** The new parameter is optional "because callers of resolveReminderChannel in paymentCheckWorker.ts and manualReminder.ts still compile".
- **Actual:** The callers that pass no allowance are `leaseCommunications.ts:343` (the contract page's schedule preview) and `paymentCheckWorker.ts:818` (which channel the landlord late email names), not `manualReminder.ts`, which goes through the dispatcher and is therefore covered.
- **Why:** Both are display-only and synchronous; threading an await through them is a change to two features this plan does not own.
- **Effect:** A free-plan landlord can still see "SMS" named in a schedule preview for a reminder that will actually go out by WhatsApp or email. Nothing is sent wrongly; only the preview can read optimistically.
- **Cost if wrong:** Cosmetic, and visible to the landlord rather than the tenant. Listed under deferred items below so Plans 08 to 10, which own the billing UI, can pick it up.

---

**Total deviations:** 4 auto-fixed (1 correctness, 2 added proof, 1 recording a self-inflicted revert and its recovery).
**Assumption drift:** 3 advisory, none blocking.
**Impact on plan:** None on scope. All three must-have truths hold, and both artifact contracts hold except the literal `sendWhatsApp(` grep, explained in deviation 1.

## Issues Encountered

**Worktree spawned behind its base, again.** `git merge-base HEAD e3295bb` returned `a803941`, so the worktree started behind rather than on its base. Reset forward with a clean tree as instructed, nothing discarded. Plans 01 and 06 report the same; it is now the norm in this phase, not an exception.

**No node_modules in the worktree.** Built as per-entry symlinks following the recipe in `12-01-SUMMARY.md`, with `@rentular/db` and `@rentular/shared` pointed at this worktree's own packages (confirmed with `readlink -f`) so tests and the typecheck read this worktree's schema. All symlinks were removed before this summary was committed, appear in no commit, and `git status --short` is empty.

**A bare select on leases that I did not touch.** `apps/api/src/services/manualReminder.ts:69` is `db.select().from(leases).where(eq(leases.id, ...))`, a bare select on the one table carrying the unapplied `sepa_lead_days` column. It is not in this plan's `files_modified` and this plan changes nothing about how `manualReminder` reads the lease, so it is reported rather than silently fixed. It is a real production hazard: the emitted SQL names every schema column, including one m1 does not have. `manualReminder.ts:176` is a second bare select, on `paymentFollowUpSettings`, which is harmless. The two bare selects in `paymentCheckWorker.ts` (lines 764 and 1060) are on `paymentFollowUpSettings` and `bankConnections`, so the hazard does not reach the file I did change.

## Known Stubs

None. Every path this plan touches is implemented and tested.

## Deferred Items

- **Schedule previews can still name SMS for an account that may not send one.** `leaseCommunications.ts:343` and `paymentCheckWorker.ts:818` call `resolveReminderChannel` without an allowance. Both are display-only. Whoever owns the billing UI (Plans 08 to 10) is better placed to decide whether a preview should say "WhatsApp (SMS not in your plan)" or stay quiet.
- **The bare select on `leases` in `manualReminder.ts:69`,** described above. Not mine to fix in this worktree, and worth a line in the DDL plan (Plan 11) either way, since applying `sepa_lead_days` on m1 would also make it harmless.

## Threat Flags

None. The register covers what this plan introduces:

- **T-12-26** (repudiation of a silent downgrade): mitigated. One log line with the reason at every degrade point, `communications.channel` written by the logged senders, and `payment_reminders.channel` set from the channel really used. The landlord page names the fallback in their own language.
- **T-12-27** (cost denial of service through the magic-link SMS button): mitigated. The button is not drawn when the plan cannot pay for an SMS, and the handler re-reads the allowance regardless of what the page showed, because the token outlives the page.
- **T-12-28** (allowance read for the wrong account): mitigated. `lease.ownerId` and `ctx.ownerId` everywhere, with two tests, one of them asserting the manager's id is not asked about.
- **T-12-SC** (npm installs): no packages added.

No new endpoint and no schema change. The magic link's token check and the payment lookup still run before anything in this plan does, so an invalid token learns nothing about any account's plan.

## User Setup Required

None from this plan. With billing switched off (no Stripe key, no price ids) every fallback here is inert by construction: `getSmsAllowance` returns allowed, so a self-hosted install and production before the switch behave exactly as they did.

## Next Phase Readiness

Plans 08 to 10 can render against a settled contract: the fallback is invisible to the API surface (no new status codes, no new fields), the landlord-facing wording for a refused SMS now exists in four languages in `landlordActions.ts`, and `smsBlockedMessage` from Plan 06 is still the single wording for the 402 paths. The one open UI question this plan hands over is whether the schedule preview should admit that SMS is not available, listed under deferred items.

---
*Phase: 12-billing-and-plan-limits-aligned-with-the-public-pricing*
*Plan 07 completed: 2026-12-23*

## Self-Check: PASSED

All eight source and test files plus this summary exist on disk. All four commit hashes (`d0ec931`, `27cae46`, `37c1a60`, `970163e`) resolve in `git log`, with `e3295bb` as the parent of the first. Two line counts quoted in the file list were corrected against `wc -l` before this check (247 and 341, not 237 and 296). `STATE.md` and `ROADMAP.md` are untouched, as the prompt requires: the orchestrator owns those.
