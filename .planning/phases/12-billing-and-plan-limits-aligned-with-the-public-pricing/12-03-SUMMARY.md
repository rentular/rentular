---
phase: 12-billing-and-plan-limits-aligned-with-the-public-pricing
plan: 03
status: complete
subsystem: billing
tags: [stripe, bullmq, vitest, drizzle, timezone]

# Dependency graph
requires:
  - phase: 12-billing-and-plan-limits-aligned-with-the-public-pricing
    plan: 01
    provides: isBillingEnabled, getBillingState, countMonitoredAccounts, billing_accounts
  - phase: 09-psd2-bank-connection-flow
    provides: bank_connections, whose active and error rows are the billable count
provides:
  - apps/api/src/lib/billingStripe.ts, the only place that writes money state at Stripe
  - ensureStripeCustomer, createCheckoutSession, createPortalSession, setCancelAtPeriodEnd, addOnbeperktItem
  - syncBankTrackingQuantity, the absolute bank tracking quantity push
  - applySubscriptionToAccount, the Stripe to billing_accounts mirror the webhook calls
  - billingReconcileWorker with setupBillingReconcileSchedule, the daily convergence job
  - scripts/stripeSetup.ts, the owner-run idempotent product, price, tax rate and portal setup
  - apps/api/src/__tests__/helpers/stripeMock.ts, a reusable fake Stripe client for tests
affects: [12-04, 12-05, 12-08, 12-11, 12-12]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Absolute quantity, never an increment: concurrent syncs converge on the DB count"
    - "Every Stripe mutation is followed by a re-retrieve plus a DB mirror, so the row is current before the webhook arrives"
    - "Stripe errors are logged by message only, never as objects that carry the bearer token"
    - "The setup script is dry run by default and finds everything by lookup key or a metadata marker"

key-files:
  created:
    - apps/api/src/lib/billingStripe.ts
    - apps/api/src/__tests__/helpers/stripeMock.ts
    - apps/api/src/lib/__tests__/bankTrackingSync.test.ts
    - apps/api/src/jobs/billingReconcileWorker.ts
    - apps/api/src/scripts/stripeSetup.ts
  modified: []

key-decisions:
  - "The grace check retrieves the subscription before deciding not to cancel, because sub.created is the only age signal and it lives on the Stripe object"
  - "The checkout idempotency key buckets per ten minutes and the cancel key carries the boolean, so undoing a cancellation is not swallowed as a replay"
  - "No live subscription plus monitored accounts re-creates a bank-only subscription only when a payment method is already on file; otherwise it warns and leaves checkout to the route"
  - "The reconcile worker counts an account as reconciled when syncBankTrackingQuantity resolves, because that function deliberately never throws"

patterns-established:
  - "makeStripeMock plus a vi.hoisted holder: the vi.mock factory reads the client lazily, so the helper can live in its own file"

requirements-completed: []

# Metrics
duration: 13min
completed: 2026-12-23
---

# Phase 12 Plan 03: Stripe billing layer Summary

**One module that owns every money-changing Stripe call, with the bank tracking quantity pushed as an absolute count and mirrored back into billing_accounts, a daily reconcile job behind a 24 hour cancellation grace, and a dry-run-by-default setup script. 27 new tests, 1716 passing in the API suite.**

## Base commit

Started from `9eaa511` ("chore(12): merge wave 1 worktree (12-02 bank tracking copy)"), as instructed. The worktree was spawned at `a803941`, which `git merge-base` confirmed is an **ancestor** of the required base, so the startup check reset forward with a clean working tree. Nothing was discarded. `apps/api/src/lib/billing.ts`, `packages/shared/src/constants/billing.ts` and `packages/db/src/schema/billing.ts` were all present after the reset, so wave 1 is in and nothing here duplicates it.

## Accomplishments

- **One door to Stripe.** `lib/billingStripe.ts` holds every call that can create a charge. Prices come from the environment, the customer from `billing_accounts`, and the quantity from a database count. Nothing reads a price, an email or a customer id out of a request, which is what closes T-12-07.
- **The quantity is absolute.** `syncBankTrackingQuantity` always computes `countMonitoredAccounts(ownerId)` and pushes that number. Two connect callbacks landing at once both push the current truth instead of racing two increments (T-12-09).
- **The mirror is the only writer of plan state.** `applySubscriptionToAccount` reads a Stripe `Subscription` and nothing else, resolves the account by customer id with a `metadata.userId` fallback, and upserts. It is called after every mutation, so the row is right before the webhook repeats it.
- **Cancellation cannot be triggered by accident.** At quantity zero the bank item is deleted when Onbeperkt shares the subscription, and only when it is the sole item does the subscription itself get cancelled, with an optional age check in front of it (T-12-10). Only the reconcile job passes `graceHours`; a real disconnect takes effect at once.
- **Bank flows never break on a Stripe hiccup.** The whole sync body is wrapped: errors are logged as `[Billing] syncBankTrackingQuantity failed: <message>` and the function resolves. A test asserts the bearer token hidden in `err.response.request.options.headers` does not reach the log and that `console.error` is called with exactly one argument (T-12-11).
- **The setup script writes nothing by default.** All eight mutating calls sit inside an `if (flags.apply)` branch, verified mechanically. With `--apply` against a live key it refuses unless `--live` is also passed (T-12-12).

## Task Commits

1. **Task 1: lib/billingStripe.ts with stripeMock helper and tests** - `2df20dd` (test, RED) then `dd3c1cb` (feat, GREEN)
2. **Task 2: Daily billing reconcile worker** - `85d3584` (feat)
3. **Task 3: Idempotent Stripe setup script** - `93158c3` (feat)

No refactor commit: the implementation passed on the first GREEN run and needed no cleanup pass.

## Files Created

- `apps/api/src/lib/billingStripe.ts` - `BillingStripeError`, `ensureStripeCustomer`, `createCheckoutSession`, `addOnbeperktItem`, `createPortalSession`, `setCancelAtPeriodEnd`, `syncBankTrackingQuantity`, `applySubscriptionToAccount`. The Stripe SDK is imported `import type`, so the module performs no Stripe work at import.
- `apps/api/src/__tests__/helpers/stripeMock.ts` - `makeStripeMock`, `installStripeMock`, plus `mockSubscription` and `mockItem` builders that put `current_period_end` on the item, where the API version in use keeps it.
- `apps/api/src/lib/__tests__/bankTrackingSync.test.ts` - 27 tests, 569 lines.
- `apps/api/src/jobs/billingReconcileWorker.ts` - `billingReconcileQueue`, `billingReconcileWorker`, `setupBillingReconcileSchedule`. Cron `30 4 * * *` with `tz: getScheduleTimezone()`.
- `apps/api/src/scripts/stripeSetup.ts` - Steps 1 to 7 from the plan, each printing what it found or would create.

## Verification (actually run, with observed output)

| Check | Command | Observed |
|-------|---------|----------|
| New tests, RED | `vitest run src/lib/__tests__/bankTrackingSync.test.ts` before the implementation | 1 file failed, "Cannot find module .../billingStripe", no tests ran |
| New tests, GREEN | same command after | 1 file passed, **27 tests passed** |
| Full API suite | `npx vitest run` in apps/api | **108 files passed, 1716 tests passed** |
| Typecheck (`pnpm lint`) | `npx tsc --noEmit` in apps/api | exit 0, after each of the three tasks |
| No forbidden checkout keys | `grep -c "customer_email\|payment_method_types" src/lib/billingStripe.ts` | **0** |
| Idempotency keys present | `grep -c "idempotencyKey" src/lib/billingStripe.ts` | **8** (criterion: at least 4) |
| No direct client construction | `grep -c "new Stripe(" src/lib/billingStripe.ts` | **0**; imports `getStripeClient` from `./stripe` |
| Worker wiring | `grep -c "syncBankTrackingQuantity\|getScheduleTimezone\|30 4 \* \* \*"` | **6** |
| Setup script without a key | `env -u STRIPE_SECRET_KEY npx tsx src/scripts/stripeSetup.ts` | exit **1**, "STRIPE_SECRET_KEY is not set. Configure it in your environment." |
| Setup script writes guarded | per-line awk over all 8 create/update calls | every one is inside an `if (flags.apply)` opened 1 to 3 lines above |
| No deletion in the setup script | `grep -nE "\.del\(\|\.delete\("` | no match |
| Setup script contents | greps for both lookup keys, `1900`, `500`, `percentage: 21`, `subscription_update: { enabled: false }` | all present, one each |
| API boots with no Stripe key | `env -u STRIPE_SECRET_KEY DB_PASSWORD=<throwaway> timeout 12 npx tsx src/index.ts` | printed "Rentular API running on http://localhost:4000" |
| billingStripe imports with no key | `env -u STRIPE_SECRET_KEY npx tsx -e "import(...)"` | all 8 exports resolved, no throw |
| Reconcile worker imports with no key | same, on the worker module | 3 exports resolved, no throw |
| No em or en dashes | `grep -nP "[\x{2013}\x{2014}]"` over all 5 new files | no match |
| Worktree resolution | `readlink -f apps/api/node_modules/@rentular/db` | resolves **inside this worktree**, not the main checkout |

**Not verified, and cannot be here:**

- **No Stripe API call was ever made.** Every assertion about Stripe behaviour (that `subscriptionItems.del` is refused on the last item, that `error_if_incomplete` fails rather than leaving an incomplete subscription, that a `licensed` recurring price accepts the quantity updates) is from the installed type definitions and the RESEARCH document, not from a request. Plan 11 is the first run against a real test-mode account.
- **The reconcile worker has no unit test.** Importing it starts a BullMQ worker that retries Redis forever, which the project constraints forbid in tests. It is covered by typecheck plus the two greps and one timed import outside the suite. The import check did log the expected Redis `ECONNREFUSED` from this environment having no Redis; the module itself did not throw.
- **The API boot check needed a throwaway `DB_PASSWORD`.** Without one, `packages/db/connection.ts` refuses to build a pool, which is a pre-existing guard unrelated to Stripe. The value used was a local throwaway string, never a real credential, and no database was reached.
- **`pnpm lint` was run as `npx tsc --noEmit`,** the exact command that script wraps. `pnpm --filter` cannot resolve in a worktree with symlinked `node_modules`.

## Decisions Made

- **The grace window costs one extra `subscriptions.retrieve`.** The plan says to check `sub.created`, which only exists on the Stripe object, so the age check cannot be made from `billing_accounts` alone. Inside the window the job logs the age and returns without any mutating call; the test asserts neither `subscriptions.cancel` nor `subscriptionItems.del` was touched.
- **The cancel idempotency key carries the boolean.** `cancel-${userId}-${cancel}-${minuteBucket}`. Without the flag in the key, resuming a subscription inside the same minute would be swallowed as a replay of the cancellation.
- **The checkout session throws a plain `Error` when Stripe returns no url.** `BillingStripeError` has exactly the three codes the plan specifies, and inventing a fourth would have widened a contract Plan 04 consumes.
- **`addOnbeperktItem` returns silently when the item already exists** rather than erroring, so a double click on upgrade does not produce a second Onbeperkt line.
- **The reconcile count is "resolved", not "succeeded".** `syncBankTrackingQuantity` swallows its own Stripe errors by design, so the worker's `failed` counter can only ever catch something thrown outside it (a database error while listing accounts, for instance). The log line says "reconciled n accounts (f failed)" as specified; the honest reading of `n` is "accounts attempted".
- **`accountsToReconcile` runs two queries and unions in memory** rather than a SQL `UNION`. Drizzle's MySQL builder has no portable union of two differently-shaped selects, and the row count here is the number of billable landlords.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 2 - Missing guard] syncBankTrackingQuantity returns early at quantity zero with no bank item**
- **Found during:** Task 1
- **Issue:** The plan enumerates the zero cases as "bank item present and Onbeperkt item present" and "bank item is the only item", but says nothing about zero with no bank item at all, which is the common case for a landlord who never connected a bank account. Falling through would have deleted or cancelled on a null item id.
- **Fix:** `if (!state.bankTrackingItemId) return;` before the removal branches, with a test asserting zero Stripe calls.
- **Cost if wrong:** None observed. If the early return were wrong, a stale `bank_tracking_item_id` of null would leave a real Stripe item unbilled until the next reconcile, which also returns early, so it would need a webhook to fix. The DB column is written only from Stripe objects, so a null there means Stripe has no such item.
- **Files modified:** `apps/api/src/lib/billingStripe.ts`
- **Committed in:** `dd3c1cb`

**2. [Rule 2 - Missing guard] A missing Stripe customer is warned about, not dereferenced**
- **Found during:** Task 1
- **Issue:** The no-live-subscription branch reads `customer.invoice_settings.default_payment_method`, which presumes a `stripeCustomerId` exists. A landlord with monitored bank connections and no billing row at all (possible for pre-Phase-12 connections, per the RESEARCH runtime inventory) has none.
- **Fix:** An explicit null check that logs `[Billing] <id> monitors n bank account(s) with no Stripe customer; skipping` and returns. The deleted-customer case is handled too: `customers.retrieve` can return a `DeletedCustomer` with no `invoice_settings`.
- **Cost if wrong:** Low. The worst case is a landlord whose accounts stay unbilled until they pass through Checkout, which the bank-connection route in Plan 08 forces anyway.
- **Files modified:** `apps/api/src/lib/billingStripe.ts`
- **Committed in:** `dd3c1cb`

**3. [Rule 3 - Blocking] Worktree node_modules rebuilt per entry rather than symlinked wholesale**
- **Found during:** Task 1 setup
- **Issue:** A worktree has no dependencies, and the obvious wholesale symlink of `apps/api/node_modules` points `@rentular/db` at the main checkout, which would have run these tests against a schema with no `billing.ts`.
- **Fix:** Applied the recipe from the 12-01 summary verbatim: per-entry symlinks including the hidden `.bin`, with `@rentular/db` and `@rentular/shared` pointed at this worktree. Confirmed with `readlink -f`.
- **Cost if wrong:** The tests would have passed while proving nothing about this worktree's code. Verified, so zero.
- **Files modified:** None. Build environment only, removed before this summary was committed, not part of any commit.

### Assumption Drift (advisory)

**1. The plan's verify commands name a path that does not exist on this machine**
- **Found during:** Task 1
- **Planned:** `cd /Users/jnuyens/src/rentular/source/apps/api && ... && pnpm lint`, and the plan's `<execution_context>` points at `/Users/jnuyens/.claude/plugins/...`.
- **Actual:** This project lives at `/home/rob/src/rentular/source`, and the executor ran inside a worktree beneath it. The plan was authored on the owner's Mac.
- **Why:** Paths were captured from the authoring machine.
- **Effect:** Commands were run with the equivalent relative paths from the worktree's `apps/api`, and `pnpm lint` as `npx tsc --noEmit` because `pnpm --filter` does not resolve through symlinked `node_modules`. Same checks, same results.
- **Cost if wrong:** None. The checks themselves are unchanged.

**2. The repeatable job pattern the plan cites does not pass `defaultJobOptions`**
- **Found during:** Task 2
- **Planned:** "the repeatable job pattern (webhookCleanup.ts)" plus a `defaultJobOptions` block on the Queue.
- **Actual:** `webhookCleanup.ts` constructs its Queue with `{ connection }` only and puts the retention counts on the `add` call. Both were used here: the plan's `defaultJobOptions` on the Queue, and the same counts on the repeatable `add`, since a repeatable job's options come from the `add` call.
- **Why:** The two places are not interchangeable in BullMQ and the plan specified only one of them.
- **Cost if wrong:** Cosmetic. At worst the retention counts are stated twice and agree.

**3. `countMonitoredAccounts` is called with the owner id as the checkout user id**
- **Found during:** Task 1
- **Planned:** `createCheckoutSession(userId, intent, locale)` adds "[BANK x n]" without saying whose n.
- **Actual:** Implemented as `countMonitoredAccounts(userId)`, treating the checkout user as the billing owner. That matches Pitfall 7 (bill the owner, not the manager) only because a checkout is always started by the account holder for their own account.
- **Why:** The plan's interface has no separate owner parameter.
- **Cost if wrong:** If Plan 04 ever lets a property manager start a checkout on a landlord's behalf, the line item quantity would come from the manager's own connections. Flagged for whoever writes the billing routes: the route must pass the account holder's id.

---

**Total deviations:** 3 auto-fixed (2 missing guards, 1 blocking environment).
**Assumption drift:** 3 advisory, none blocking.
**Impact on plan:** None on scope. All three guards are inside behaviours the plan already specified.

## Issues Encountered

**The worktree was spawned at a stale base, for the third plan running.** `git merge-base HEAD 9eaa511` returned `a803941`, two commits behind. Resolved with the mandated `git reset --hard 9eaa511` on a clean tree.

**`git status` lists the worktree symlinks as untracked.** The repository's `.gitignore` entry does not match a symlink named `node_modules`, so the three top-level links show as `??`. They were never staged (every commit here stages named files) and were removed before this summary was committed.

## Known Stubs

None. Every export is implemented. The one thing deliberately left unwired is scheduling: `setupBillingReconcileSchedule` is exported but not called from `src/index.ts`, because Plan 04 owns that file and wiring it from two worktrees in the same wave would conflict. Until Plan 04 lands, the reconcile job exists but never fires, which is why the per-event sync calls in Plan 08 are not optional.

## Threat Flags

None beyond the plan's register, which this plan mitigates as follows:

- **T-12-07** (tampering, checkout): mitigated. Prices from `process.env`, customer from `ensureStripeCustomer`, `client_reference_id` set to the user id. A test asserts the params object has no `customer_email` and no `payment_method_types` key.
- **T-12-08** (tampering, portal): mitigated. The setup script's configuration sets `subscription_update: { enabled: false }`.
- **T-12-09** (repudiation, quantity): mitigated. Absolute count plus an idempotency key whose type a test asserts is `string`, after this codebase once sent `[object Object]` to GoCardless.
- **T-12-10** (DoS, reconcile versus fresh checkout): mitigated. 24 hour grace, tested both inside and outside the window.
- **T-12-11** (disclosure, logs): mitigated. A test throws a Stripe-shaped error carrying `Authorization: Bearer sk_test_secret` in nested request options and asserts the logged string contains the message, contains `[Billing]`, and does not contain the token.
- **T-12-12** (elevation, live mode): mitigated. Dry run default, `--live` required with `--apply` on a live key, and the script prints `livemode=<bool>` before anything else.

No new network endpoint, auth path or trust-boundary schema change. No packages added (T-12-SC).

## User Setup Required

Nothing new from this plan. The two outstanding items are both owned elsewhere:

- The four Stripe key answers from 12-01's checkpoint still gate Plan 11 and Plan 12. `scripts/stripeSetup.ts` is now ready to run, and running it is Plan 11's job, not this one's.
- `packages/db/sql/phase-12-billing.sql` still has to be applied to m1 before anything here can write a row.

## Next Phase Readiness

Plan 04 can import `createCheckoutSession`, `createPortalSession`, `setCancelAtPeriodEnd`, `addOnbeperktItem` and `applySubscriptionToAccount` as specified, and must call `setupBillingReconcileSchedule()` from `src/index.ts` alongside the other schedule setups. Plan 08 can call `syncBankTrackingQuantity(ownerId)` from the connect callback, the delete route and the expiry write without wrapping it: it never throws.

One note for Plan 04: `createCheckoutSession` counts monitored accounts for the id it is given, so the route must pass the account holder's id, not a property manager's.

---
*Phase: 12-billing-and-plan-limits-aligned-with-the-public-pricing*
*Plan 03 completed: 2026-12-23*
## Self-Check: PASSED

All five created source files exist on disk. All four commit hashes (`2df20dd`, `dd3c1cb`, `85d3584`, `93158c3`) resolve in `git log`, with `9eaa511` as the parent of the first. Build-environment symlinks removed; `git status` shows only this summary.
