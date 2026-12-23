---
phase: 12-billing-and-plan-limits-aligned-with-the-public-pricing
plan: 08
status: complete
subsystem: billing
tags: [stripe, ponto, hono, vitest, psd2]

# Dependency graph
requires:
  - phase: 12-billing-and-plan-limits-aligned-with-the-public-pricing
    plan: 01
    provides: isBillingEnabled, getBillingState, countMonitoredAccounts
  - phase: 12-billing-and-plan-limits-aligned-with-the-public-pricing
    plan: 03
    provides: createCheckoutSession, syncBankTrackingQuantity, billingReconcileWorker
  - phase: 09-psd2-bank-connection-flow
    provides: the Ponto connect, callback, renew and revoke lifecycle this hooks into
provides:
  - 402 BANK_TRACKING_CHECKOUT gate on POST /api/v1/bank-connections
  - the quantity resync on connect callback, on disconnect and on consent expiry
  - a db test mock that evaluates eq and and predicates, so owner scoping is really exercised
affects: [12-10, 12-11, 12-12]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Billing fails closed on the way in and open on the way out: no consent starts without a payment relationship, no Stripe error blocks a disconnect"
    - "The route decides the paywall, the lib decides the money: bankTrackingPaywall returns a response shape and never touches Stripe itself beyond createCheckoutSession"
    - "A route test mock that honours eq and and turns the owner-scoped WHERE into a real assertion instead of a comment"

key-files:
  created: []
  modified:
    - apps/api/src/routes/bankConnections.ts
    - apps/api/src/services/bankConnectionSync.ts
    - apps/api/src/routes/__tests__/bankConnections.test.ts
    - apps/api/src/services/__tests__/bankConnectionSyncCallSite.test.ts

key-decisions:
  - "The paywall is a helper returning a response shape, not a middleware, because only POST / needs it and a middleware would have to know which routes bill"
  - "The locale is read in its own small select, only on the paywall branch, so the paid path keeps its single users query"
  - "The callback sync uses payload.ownerId from the verified OAuth state, never a request value"
  - "The expiry hook is covered by a source-level call-site guard, in the shape this repo already uses for the OGM call site, rather than a fake of the whole refresh path"

patterns-established:
  - "logSyncFailure: one logger for both lifecycle hooks, so neither of them can grow into logging a whole error object"

requirements-completed: [BILL-04, BILL-06]

# Metrics
duration: 9min
completed: 2026-12-23
---

# Phase 12 Plan 08: Bank tracking billing on the connection lifecycle Summary

**A landlord with no running subscription now gets a 402 with a Stripe Checkout url before any Ponto consent is started, and every connect, disconnect and consent expiry pushes the absolute monitored-account count to Stripe. 18 new tests, 1772 passing in the API suite.**

## Base commit

Started from `e3295bb` ("chore(12): mark phase 12 active in state"), as instructed. The worktree was spawned at `a803941`, which `git merge-base` confirmed is an **ancestor** of the required base, so the startup check reset forward on a clean tree. Nothing was discarded. `apps/api/src/lib/billingStripe.ts` was present after the reset (16 KB, with `createCheckoutSession` and `syncBankTrackingQuantity` exported), so wave 2 is in and the quantity sync this plan calls really exists.

## Performance

- **Duration:** about 9 minutes of execution (first commit 03:00:39Z, last code commit 03:04:05Z, plus setup and verification)
- **Tasks:** 2 of 2
- **Files modified:** 4

## Accomplishments

- **No consent starts for free.** `POST /bank-connections` now runs `bankTrackingPaywall(userId)` after the Ponto configuration check and before anything is written. A non-exempt landlord without a live subscription gets `402 { error, code: "BANK_TRACKING_CHECKOUT", url }`, with no pending row inserted and no state JWT minted, which closes T-12-29. The test asserts both absences, not just the status code.
- **A Stripe outage during the gate refuses, it does not wave the landlord through.** `createCheckoutSession` throwing returns `502 { error: "Billing provider error" }` and still inserts nothing. Failing closed on the way in is the whole point of the gate.
- **A Stripe outage after the fact never traps anyone.** Both lifecycle hooks are `await syncBankTrackingQuantity(id).catch(logSyncFailure)`. A rejected sync still redirects the callback to `?connected=1` and still returns `200 { status: "revoked" }` from the delete, both asserted. The daily `billingReconcileWorker` from Plan 03 converges whatever the call could not (T-12-31).
- **The quantity is absolute, and it is the account holder's.** Nothing here increments. The callback passes `payload.ownerId` from the verified OAuth state (T-12-32); the delete passes `userId`, which the owner-scoped select immediately above has already proven owns the row. An acting property manager can therefore never move the owner's quantity.
- **An expired consent stops being billed without anyone noticing it.** The token refresh catch block in `bankConnectionSync.ts` now resyncs after marking the row `expired` and before rethrowing, so the next invoice drops the account.
- **Billing off and exempt accounts are untouched.** Two tests pin that: with `isBillingEnabled()` false, `getBillingState` is never even called (D-14), and an exempt landlord connects with no checkout (D-19).

## Task Commits

1. **Task 1: Paywall gate on POST / and quantity sync on callback and delete** (tdd) - `756d35d` (test, RED) then `c771401` (feat, GREEN)
2. **Task 2: Resync after expiry in bankConnectionSync** - `4fed383` (feat)

No refactor commit: the GREEN implementation passed on the first run and the only cleanup considered (a shared `resyncBankTracking` wrapper) was reverted on purpose, see Decisions.

## Files Modified

- `apps/api/src/routes/bankConnections.ts` (+75) - `resolveLocale`, `bankTrackingPaywall`, `logSyncFailure`, the gate in `POST /`, and the two `syncBankTrackingQuantity` calls in `GET /callback` and `DELETE /:id`.
- `apps/api/src/services/bankConnectionSync.ts` (+11) - the resync inside the token refresh catch block, plus the import.
- `apps/api/src/routes/__tests__/bankConnections.test.ts` (+423, -19) - billing mocks, a db mock that evaluates predicates, and 14 new tests.
- `apps/api/src/services/__tests__/bankConnectionSyncCallSite.test.ts` (+38) - 4 new source-level guards on the expiry hook.

## Verification (actually run, with observed output)

| Check | Command | Observed |
|-------|---------|----------|
| Route tests, baseline | `npx vitest run src/routes/__tests__/bankConnections.test.ts` before any change | 1 file passed, **3 tests passed** |
| Route tests, RED | same, after the test commit | 1 file failed, **7 failed / 10 passed (17)**; the 7 failures are exactly the 7 new-behaviour tests, named one by one in the run output |
| Route tests, GREEN | same, after the implementation | 1 file passed, **17 tests passed** |
| Expiry guards | `npx vitest run src/services/__tests__/bankConnectionSyncCallSite.test.ts` | 1 file passed, **8 tests passed** (4 pre-existing plus 4 new) |
| Full API suite after Task 1 | `npx vitest run` in apps/api | **111 files passed, 1768 tests passed** |
| Full API suite after Task 2 | `npx vitest run` in apps/api | **111 files passed, 1772 tests passed** |
| Typecheck (`pnpm lint`) | `npx tsc --noEmit` in apps/api | exit **0**, after the test commit, after Task 1 and after Task 2 |
| Error code present once | `grep -c BANK_TRACKING_CHECKOUT src/routes/bankConnections.ts` | **1** |
| Sync called exactly twice in the route | `grep -c 'syncBankTrackingQuantity(' src/routes/bankConnections.ts` | **2** (callback, delete) |
| Sync wired once in the service | `grep -c syncBankTrackingQuantity src/services/bankConnectionSync.ts` | **2** lines: one import, one call |
| No em or en dashes added | `git diff -U0 ... | grep '^+' | grep -cP "[\x{2013}\x{2014}]"` on all four files | **0** (the five dashes the greps still find in the two test and route files are all pre-existing Phase 09 comment lines, untouched) |
| No deletions | `git diff --diff-filter=D --name-only e3295bb HEAD` | empty |
| No tracking files touched | `git diff --stat e3295bb HEAD` | 4 files, none of them STATE.md or ROADMAP.md |
| Worktree resolution | `readlink -f apps/api/node_modules/@rentular/db` | resolves **inside this worktree** |

`pnpm lint` and `pnpm test` were run as `npx tsc --noEmit` and `npx vitest run`, the exact commands those two scripts wrap (`apps/api/package.json`), because `pnpm --filter` cannot resolve through a worktree's symlinked `node_modules`.

**Not verified, and cannot be here:**

- **No Stripe or Ponto call was made.** Both are mocked. That the 402 url really opens a Checkout for the bank tracking price, and that the quantity change really lands on the subscription, is Plan 11's job against a test-mode account.
- **The expiry hook has no behavioural test.** Driving the token refresh catch block needs a fake provider, a fake encryption triplet and a fake database at once. It is covered by typecheck plus four source-level guards that pin the call, its argument, its `.catch`, and its position between the `status: "expired"` write and the rethrow. Those guards would fail if the line were deleted; they do not prove the Stripe side.
- **The ownership tests are mock-level.** The fake db evaluates the `eq`/`and` predicates the route hands it, so a manager asking for `conn-1` with `ownerId = manager-x` really gets an empty result the way MySQL would. It proves the route builds the owner-scoped WHERE and acts on an empty result; it does not re-prove that MySQL applies a WHERE.
- **Nothing was run against a database.** Production rows are untouched by this plan; `packages/db/sql/phase-12-billing.sql` still has to be applied on m1 before any of this can read a `billing_accounts` row (owned by Plan 11).

## Decisions Made

- **The paywall is a helper that returns a response shape, not middleware.** Only `POST /` bills. A middleware would have to carry a list of which routes charge, and the renew route deliberately does not (a renewal changes no quantity until its callback lands, per the plan).
- **The shared `resyncBankTracking` wrapper was written and then reverted.** It read better but it moved `syncBankTrackingQuantity(` to a single occurrence, which breaks the plan's own acceptance grep ("exactly twice") and the `key_links` pattern the phase uses to check the wiring. The call is now inline at both sites and only the error logger is shared, so both the mechanical check and the single log format survive.
- **`resolveLocale` is a second small select rather than an extension of `resolveModel`.** The gate runs before `resolveModel`, and the paid path (the common one) must not pay for a column it never reads. Net effect: the paywall branch does two user lookups, the normal connect path still does one.
- **The locale falls back to `"en"` on an empty or null column**, which is also what the fake db returns, so the default is the tested path and the Dutch case is tested explicitly.
- **The db test mock now evaluates predicates.** The old mock returned `[]` for every select and stringified `eq()` to `"EQ"`, which made an ownership test impossible to write: any row configured would come back to any caller. Teaching the mock to filter on `eq`/`and` is what turns "a property manager cannot disconnect the owner's connection" into a real assertion. The mock's table columns had to change from snake_case to camelCase strings for that, which no route code depends on.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] The drizzle-orm test mock was missing exports the import graph needs**
- **Found during:** Task 1
- **Issue:** `routes/enableBankingConnections.ts`, which `bankConnections.ts` mounts, imports `ne` from `drizzle-orm`, and the mock factory in this test file exported only `eq`, `and` and `desc`. It happened not to break because nothing under test calls `ne`, but the rewritten mock had to be correct about what the module provides.
- **Fix:** Added `ne` and `inArray` to the `drizzle-orm` mock factory, and `getFinancialInstitution` to the `pontoConnect` mock, which the callback calls and the old mock also omitted (it was swallowed by a `console.warn` catch, leaving the institution name silently null in every callback test).
- **Cost if wrong:** Low and already paid. Without `getFinancialInstitution` the two new callback tests would still pass, but through a caught TypeError rather than the real path, so the test would have proven less than it claims.
- **Files modified:** `apps/api/src/routes/__tests__/bankConnections.test.ts`
- **Committed in:** `756d35d`

**2. [Rule 3 - Blocking] Worktree node_modules rebuilt per entry**
- **Found during:** Setup
- **Issue:** A worktree has no dependencies, and the wholesale symlink of `apps/api/node_modules` points `@rentular/db` at the main checkout, whose schema would not match this branch.
- **Fix:** Applied the 12-01 recipe verbatim: per-entry symlinks including the hidden `.bin`, with `@rentular/db` and `@rentular/shared` pointed at this worktree. Confirmed with `readlink -f`.
- **Cost if wrong:** The whole suite would have passed while testing the wrong tree. Verified, so zero.
- **Files modified:** None. Build environment only, removed before this summary was committed and part of no commit.

### Assumption Drift (advisory)

**1. The plan's verify commands name a path that does not exist on this machine**
- **Found during:** Task 1
- **Planned:** `cd /Users/jnuyens/src/rentular/source/apps/api && ... && pnpm lint`, with an `<execution_context>` under `/Users/jnuyens/.claude/`.
- **Actual:** The project lives at `/home/rob/src/rentular/source`, and execution ran in a worktree beneath it. Same commands, run from this worktree's `apps/api`, with `pnpm lint` and `pnpm test` as the scripts they wrap.
- **Why:** The plan was authored on the owner's Mac. Every summary in this phase so far records the same drift.
- **Cost if wrong:** None. The checks themselves are identical.

**2. The plan assumed the existing test file could exercise the callback success path as written**
- **Found during:** Task 1
- **Planned:** "for callback reuse the existing state-signing helpers in the file; if the success path is not yet exercised there, add one test that mocks the exchange helpers".
- **Actual:** The success path was not exercised, and mocking the exchange helpers was not enough: the new-connection branch needs the pending row to come back from a select the old mock always answered with `[]`. The db mock had to be reworked before any callback success test could exist at all.
- **Why:** The plan sized this as "add one test"; it was "add one test plus a mock that can return rows".
- **Cost if wrong:** The rework touched the mock three pre-existing tests depend on. All three still pass, verified in the RED run before any implementation existed, so the rework is proven not to have loosened them.

**3. The owner-for-billing question the plan never raises**
- **Found during:** Task 1
- **Planned:** `createCheckoutSession(userId, "bank_tracking", locale)`, with `userId` from `getRequiredUserId(c)`.
- **Actual:** Kept exactly that, and a test now pins it (`getBillingState` is called with the caller's id). It is correct here only because `POST /bank-connections` has no owner path parameter: the caller always connects their own bank. Plan 03's summary flagged the same thing from the other side.
- **Why:** The route has no notion of acting on another landlord's behalf, so there is nothing to disambiguate yet.
- **Cost if wrong:** If a later plan lets a property manager start a connection for a landlord, this gate would read the manager's subscription and bill the manager. Whoever writes that must pass the account holder's id to both `getBillingState` and `createCheckoutSession`, not the session id.

---

**Total deviations:** 2 auto-fixed, both blocking and both in the test or build environment.
**Assumption drift:** 3 advisory, none blocking.
**Impact on plan:** None on scope. No production behaviour beyond what the plan specifies.

## Issues Encountered

**The worktree was spawned at a stale base, for the seventh plan running.** `git merge-base HEAD e3295bb` returned `a803941`, four commits behind. Resolved with the mandated `git reset --hard e3295bb` on a clean tree.

**`git status` lists the worktree symlinks as untracked.** The repository's `.gitignore` entry does not match a symlink named `node_modules`, so three top-level links show as `??`. They were never staged (every commit here stages named files) and were removed before this summary was committed.

## Known Stubs

None. Both hooks are wired and the gate is live behind `isBillingEnabled()`.

One thing is deliberately not wired, and it is not this plan's to wire: `setupBillingReconcileSchedule()` from Plan 03 is still not called from `src/index.ts` (Plan 04 owns that file). Until it is, the daily reconcile never fires, so the per-event syncs added here are the only thing moving the quantity. That is why both of them are unconditional rather than best-effort-with-a-TODO.

## Threat Flags

The plan's register is mitigated as follows:

- **T-12-29** (elevation, connect without paying): mitigated. The gate runs before the insert and before the state JWT; a test asserts both are absent on the 402, and a second asserts the 502 path inserts nothing either.
- **T-12-30** (tampering, quantity drift): mitigated. Nothing increments. Every hook calls the absolute push, and the renew route intentionally does not touch the quantity.
- **T-12-31** (DoS, Stripe outage during the bank flow): mitigated. Both hooks are `.catch`ed and two tests drive a rejected sync through the callback and the delete.
- **T-12-32** (spoofing, callback owner): mitigated. `payload.ownerId` comes from the verified state JWT; the delete uses the id the owner-scoped select already matched. Two tests prove a property manager gets 404 from both the read and the delete, with no update written and no quantity pushed for either party.
- **T-12-SC** (npm installs): no packages added.

**New surface found, not introduced by this plan:**

| Flag | File | Description |
|------|------|-------------|
| threat_flag: log-disclosure | `apps/api/src/routes/bankConnections.ts` | Four pre-existing catch blocks log whole error objects (`POST / error`, `/callback exchange error`, `GET /:id error`, the `revokeAccess failed` warning). A Ponto client error carries its bearer token in `err.response.request.options.headers`, which is the exact leak the project rules name. Out of scope for this plan, which only added `.message`-only logs; logged in `deferred-items.md` with the one-line fix. |

## User Setup Required

Nothing new. The gate stays dormant until `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ONBEPERKT` and `STRIPE_PRICE_BANK_TRACKING` are all set on m1, which is Plan 11's checkpoint. Until then every bank connection behaves exactly as it did in Phase 09.

## Next Phase Readiness

Plan 10 (web) can code against the contract as specified: `402` with `{ error, code: "BANK_TRACKING_CHECKOUT", url }` on `POST /api/v1/bank-connections`, and `502 { error: "Billing provider error" }` when Stripe itself is unreachable. The 402 body's `error` string is English on purpose, in line with this codebase's rule that the API returns structured data and the web owns the four languages: Plan 10 should key on `code`, not on the message, and needs its own EN, NL, FR and DE copy for the paywall screen. The Checkout page itself opens in the landlord's `users.locale`, so no translation is needed there.

Plan 11 can verify end to end in sandbox: connect a bank with no subscription (expect the 402 and a working Checkout), complete it, connect again (expect 201), then disconnect and read the subscription item quantity back from Stripe.

---
*Phase: 12-billing-and-plan-limits-aligned-with-the-public-pricing*
*Plan 08 completed: 2026-12-23*
## Self-Check: PASSED

All four modified source files and this summary exist on disk. All three commit hashes (`756d35d`, `c771401`, `4fed383`) resolve in `git log`, with `e3295bb` as the parent of the first. Build-environment symlinks removed before this commit; `git status` shows only the planning files.
