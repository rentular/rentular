---
phase: 12-billing-and-plan-limits-aligned-with-the-public-pricing
plan: 04
status: complete
subsystem: billing
tags: [stripe, hono, webhooks, vitest, idempotency, BILL-01, BILL-06]

# Dependency graph
requires:
  - phase: 12-billing-and-plan-limits-aligned-with-the-public-pricing
    plan: 01
    provides: isBillingEnabled, getBillingState, canAddProperty, getSmsAllowance, isUnlimited, logBillingBootState
  - phase: 12-billing-and-plan-limits-aligned-with-the-public-pricing
    plan: 03
    provides: createCheckoutSession, addOnbeperktItem, createPortalSession, setCancelAtPeriodEnd, applySubscriptionToAccount, syncBankTrackingQuantity, setupBillingReconcileSchedule
provides:
  - "apps/api/src/routes/billing.ts, the session-only /billing router the web app reads"
  - "GET /billing/status, the one place plan, limits and prices are reported"
  - "POST /billing/checkout, /portal, /cancel, /resume, browser session only"
  - "a rewritten POST /stripe/webhook that mirrors Stripe into billing_accounts idempotently"
  - "setupBillingReconcileSchedule wired into src/index.ts, so the daily reconcile actually fires"
  - "logBillingBootState called at boot"
  - "apps/api/src/__tests__/noLegacyPlans.test.ts, the guard that keeps the three old plans gone"
affects: [12-09, 12-10, 12-11, 12-12]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "The account a billing call acts on is c.get(\"userId\") and nothing else; the body carries an intent and no identifiers"
    - "Record the webhook delivery before processing it, so the unique event_id is what makes a retry a no-op"
    - "Duplicate delivery is detected from the driver error code (ER_DUP_ENTRY / errno 1062), never from a message string"
    - "A Stripe failure is a generic 502 to the browser and a one-string log line on the server"

key-files:
  created:
    - apps/api/src/routes/billing.ts
    - apps/api/src/routes/__tests__/billing.test.ts
    - apps/api/src/routes/__tests__/stripeWebhook.test.ts
    - apps/api/src/__tests__/noLegacyPlans.test.ts
  modified:
    - apps/api/src/routes/stripe.ts
    - apps/api/src/index.ts

key-decisions:
  - "All four POST routes are gated on isBillingEnabled(), not just /checkout, because getStripeClient() throws without a key and a 503 with a code beats a 502 with none"
  - "The already-Onbeperkt case is 409 ALREADY_ONBEPERKT, checked before the add-item branch, so a double click cannot buy the plan twice"
  - "The webhook resolves the subscription id and always re-fetches; the event payload is stored for forensics and never read for state"
  - "scripts/stripeSetup.ts is the one allowed reference to the old price env names, because it reads them only to deactivate those prices"

requirements-completed: [BILL-01, BILL-06]

# Metrics
duration: 14min
completed: 2026-12-23
---

# Phase 12 Plan 04: Billing routes and the Stripe webhook Summary

**A session-only /billing router that reports the plan and drives Checkout, the portal, cancel and resume, plus a rewritten Stripe webhook that is now the single writer of plan state, idempotent on event id and never trusting the payload. 51 new tests, 1805 passing in the API suite.**

## Base commit

**Started from `e3295bb`** ("chore(12): mark phase 12 active in state"), the base the prompt required.

The worktree was spawned at `a803941` (phase 11.2 tracking), exactly as the prompt predicted for the seventh plan running. `git merge-base HEAD e3295bb` returned `a803941`, so HEAD was an ancestor of the required base and the startup check reset the branch forward with `git reset --hard e3295bb` on a clean working tree. Nothing was discarded.

The required post-reset check passed: `apps/api/src/lib/billingStripe.ts` exists (16023 bytes), so wave 2 is in and every function this plan calls is really there. `apps/api/src/jobs/billingReconcileWorker.ts` and `apps/api/src/lib/billing.ts` were present too.

## What Was Built

### Task 1: the /billing router and the index.ts wiring

RED `2f83343`, GREEN `1edb5db`.

`apps/api/src/routes/billing.ts` (270 lines) exports `billingRouter` with five routes:

- **GET /status** composes `getBillingState`, `canAddProperty(userId, 0)` and `getSmsAllowance` into the exact object `apps/web/lib/useBillingStatus.ts` parses, with `currentPeriodEnd` as an ISO string and the three prices from `@rentular/shared`. Readable by a PAT; it reports, it does not spend.
- **POST /checkout** takes `{ intent: "onbeperkt" | "bank_tracking" }` and nothing else. 503 `BILLING_DISABLED` when billing is not configured, 400 `BILLING_EXEMPT` for an exempt account, 409 `ALREADY_ONBEPERKT` when the plan is already paid for, the `addOnbeperktItem` upgrade path when a bank-only subscription already exists (answering `{ data: { upgraded: true, status } }`), otherwise the Checkout url.
- **POST /portal** maps `NO_CUSTOMER` to 404 and returns the portal url.
- **POST /cancel** and **POST /resume** call `setCancelAtPeriodEnd(userId, true|false)` and answer with a freshly read status, so the browser never has to guess what changed.

Two local middlewares: `requireBrowserSession` (403 when `c.get("tokenId")` is set, copied from `apiTokens.ts`) on the four POST routes, and `requireBillingEnabled` (503 with a code) on the same four. A router-level `use("*")` repeats the 401 so mounting the router elsewhere cannot expose plan state.

`src/index.ts`: `"/billing"` added to `protectedPrefixes`, `app.route("/billing", billingRouter)` added, the two `app.use("/stripe/checkout" ...)` / `app.use("/stripe/subscription" ...)` lines and the "GET subscription is a no-op" comment removed, `logBillingBootState()` called after the queue boot logs, and `setupBillingReconcileSchedule()` called in the schedule block. `/stripe` stays mounted outside `protectedPrefixes`, and `csrfPolicy.ts` already skips `/api/v1/stripe/webhook`, so neither was touched.

### Task 2: the webhook rewrite and the legacy guard

RED `6e85a4c`, GREEN `7a84e00`.

`apps/api/src/routes/stripe.ts` is now 177 lines containing `stripeRouter` and one route. The flow: read the raw body with `c.req.text()`, verify with `constructEvent`, insert a `webhook_events` row with `status: "processing"`, resolve a subscription id from the event, re-fetch that subscription from Stripe, hand the Stripe object to `applySubscriptionToAccount`, mark the row `processed`.

- A duplicate delivery hits the unique `event_id` key; the error code (`ER_DUP_ENTRY` or errno 1062) turns it into `200 { received: true, duplicate: true }` with no Stripe call and no mirror write.
- `subscriptionIdFromEvent` covers checkout sessions, the five `customer.subscription.*` types and the three invoice types, reading `parent.subscription_details.subscription` as either a string or an expanded object. Anything else is stored `skipped` and acknowledged.
- `customer.subscription.deleted` calls `syncBankTrackingQuantity(userId)` when the mirror resolved a user, which is what stops a cancelled Onbeperkt from leaving paid bank tracking running for free (D-16).
- A processing failure marks the row `failed` with the message and answers 500, so Stripe retries. Marking the row can never itself break the handler: it has its own try and logs.

`PLANS`, `GET /plans`, `POST /checkout`, `GET /subscription`, `customer_email`, `payment_method_types` and every Starter/Standard/Professional string are gone. `apps/api/src/__tests__/noLegacyPlans.test.ts` walks `src` (skipping `__tests__`) and fails if any of them reappears.

## Verification (actually run, with observed output)

| Check | Command | Observed |
|-------|---------|----------|
| Billing routes, RED | `vitest run src/routes/__tests__/billing.test.ts` before the router | 1 file failed, **28 tests failed**, "Cannot find module .../routes/billing" |
| Billing routes, GREEN | same command after | 1 file passed, **28 tests passed** |
| Billing plus existing write guards | `vitest run src/routes/__tests__/billing.test.ts src/routes/__tests__/writeGuards.test.ts` | 2 files passed, **37 tests passed** |
| Webhook plus guard, RED | `vitest run src/routes/__tests__/stripeWebhook.test.ts src/__tests__/noLegacyPlans.test.ts` before the rewrite | **15 failed, 7 passed** (the 7 are the pre-existing 400 branches) |
| Webhook plus guard, GREEN | same command after | 2 files passed, **23 tests passed** (16 webhook, 7 guard) |
| Full API suite | `vitest run` in apps/api | **114 files passed, 1805 tests passed** |
| Typecheck | `./node_modules/.bin/tsc --noEmit` in apps/api (this is `pnpm lint`) | exit **0**, after each task |
| `/billing` wired | `grep -c '"/billing"' src/index.ts` | **2** (protectedPrefixes and app.route) |
| Old stripe guards gone | `grep -n "stripe/checkout\|stripe/subscription" src/index.ts` | no match |
| Boot wiring | `grep -n "logBillingBootState\|setupBillingReconcileSchedule" src/index.ts` | both imported and both called |
| Reconcile passes a timezone | `grep -n "tz\|cron" src/jobs/billingReconcileWorker.ts` | `repeat: { pattern: "30 4 * * *", tz: getScheduleTimezone() }` |
| No price env in the router | `grep -c "STRIPE_PRICE\|customer_email\|process.env" src/routes/billing.ts` | **0** |
| Webhook key calls | `grep -c "subscriptions.retrieve\|applySubscriptionToAccount\|webhookEvents" src/routes/stripe.ts` | **6** (criterion: at least 3) |
| Legacy strings in the router | `grep -c "PLANS\|starter\|professional\|/plans\|customer_email" src/routes/stripe.ts` | **0** |
| No stale callers | repo-wide grep for `stripe/plans`, `stripe/checkout`, `stripe/subscription` in apps and packages | only the two prose lines inside the new guard test |
| **API boots with no Stripe key** | `env -u STRIPE_SECRET_KEY -u STRIPE_PRICE_ONBEPERKT -u STRIPE_PRICE_BANK_TRACKING -u STRIPE_WEBHOOK_SECRET DB_PASSWORD=<throwaway> timeout 15 tsx src/index.ts` | printed `[Billing] disabled (self-hosted mode, no limits)` then `Rentular API running on http://localhost:4000`. Run twice: after the index wiring and again after the webhook rewrite |
| No em or en dashes | `grep -nP '[\x{2013}\x{2014}]'` over all six touched files, plus over the index.ts diff | no match in any new file; the one hit in `index.ts` line 124 is the pre-existing Ponto comment, untouched by this plan's diff |
| No deletions in any commit | `git diff --diff-filter=D --name-only HEAD~1 HEAD` after each commit | empty each time |
| Worktree resolution | `readlink -f apps/api/node_modules/@rentular/db` | resolves **inside this worktree**, not the main checkout |

**Not verified, and cannot be here:**

- **No real Stripe request was made.** Signature verification is the one piece of real Stripe code exercised (the tests sign with the SDK's own `generateTestHeaderString`). Everything else is the mock: that `subscriptions.retrieve` returns what the mirror expects, that a real `checkout.session.completed` carries `subscription` populated, and that `invoice.paid` really puts the subscription under `parent.subscription_details` on the account's API version are read from the installed type definitions and 12-RESEARCH, not from a delivery. Plan 11 is the first run against a live test-mode account.
- **No browser rendered the card.** The route shapes match `apps/web/lib/useBillingStatus.ts` field by field, but that is a TypeScript argument, not an observation. Nothing was fetched from a running web app.
- **Nothing was written to a database.** `webhook_events` and `billing_accounts` are mocked in every test, and `packages/db/sql/phase-12-billing.sql` is still unapplied on m1, so the first real insert happens in plan 11 or 12.
- **The boot check needs a throwaway `DB_PASSWORD`.** Without one, `packages/db/connection.ts` refuses to build a pool, a pre-existing guard unrelated to Stripe. The value used was a local throwaway string, never a credential, and no database was reached. Redis `ECONNREFUSED` noise in that run is this environment having no Redis.
- **`pnpm lint` was run as `./node_modules/.bin/tsc --noEmit`,** the exact command the script wraps. `pnpm --filter` cannot resolve through a worktree's symlinked `node_modules`.

## The two handoffs from wave 2

**1. `setupBillingReconcileSchedule()` is now called.** Imported in `src/index.ts` and invoked in the same block as the other six schedule setups, with the same `.catch` logging shape. The timezone requirement is satisfied upstream: the worker's repeatable job already carries `tz: getScheduleTimezone()`, verified by grep rather than assumed, and nothing was hardcoded here.

**2. The checkout is billed to the right account.** 12-03 flagged that `createCheckoutSession` counts monitored accounts for whatever id it is handed, and that the route must pass the account holder's id rather than a property manager's. In `/billing` those are the same thing by construction, and deliberately so: the router has no owner parameter, reads no owner id from the body or the query, and derives the account from `c.get("userId")` alone. A property manager calling `/billing/checkout` buys their own plan, which is correct; what must never happen is the landlord's account being billed or read.

Five tests pin it, in the shape 12-06 used for the SMS gate:

- `POST /billing/checkout` as `manager-B` with `{ intent, userId: "owner-1", ownerId: "owner-1", accountId: "owner-1" }` asserts `createCheckoutSession` was called once, with `"manager-B"`, and that `"owner-1"` appears in no call.
- `GET /billing/status?userId=owner-1&ownerId=owner-1` as `manager-B` asserts every call to `getBillingState`, `canAddProperty` and `getSmsAllowance` received `"manager-B"`.
- `/portal`, `/cancel` and `/resume` as `manager-B` with `{ userId: "owner-1" }` each assert the Stripe-facing function got `"manager-B"`.
- A separate test sends `price`, `customer` and `customer_email` in the checkout body and asserts the call arguments are unchanged.

## The contract plan 12-09 wrote against

Checked field by field against `apps/web/lib/useBillingStatus.ts` and `apps/web/components/BillingCard.tsx`. **No deviation.** The card should now render real plan data where it previously showed the generic error line.

| What the web does | What this plan returns |
|---|---|
| `GET /api/v1/billing/status`, reads `body.data` as `BillingStatus` | `{ data: { enabled, exempt, unlimited, plan, status, hasLiveSubscription, cancelAtPeriodEnd, currentPeriodEnd, propertyCount, propertyLimit, smsAllowed, smsReason, smsUsed, smsLimit, bankTrackingQuantity, hasCustomer, prices: { onbeperktEur, bankTrackingEur, vatPercent } } }`, all 17 fields, same types |
| `POST /checkout { intent: "onbeperkt" }`, reads `data.url` then `data.upgraded` | `{ data: { url } }`, or `{ data: { upgraded: true, status } }` on the add-item path |
| `POST /portal`, reads `data.url` | `{ data: { url } }` |
| `POST /cancel` and `/resume`, needs a truthy `data` then refreshes | `{ data: <fresh status> }` |
| Any non-2xx renders `billing.errorGeneric` | 400, 403, 404, 409, 502 and 503 all carry `{ error, code }`; the card shows the generic line |

Two notes for whoever does UAT, neither a contract break:

- The web renders one generic error for every failure, so a landlord who clicks Upgrade while already on Onbeperkt (409 `ALREADY_ONBEPERKT`) sees the same sentence as a Stripe outage (502). The codes are there to be used later if that reads badly; no JSON or API change is needed, only a branch in the card.
- `GET /billing/status` is readable by a PAT, the four writes are not. 12-09's card only ever runs in a browser session, so this is invisible to it.

## Decisions Made

- **All four POST routes are gated on `isBillingEnabled()`, not just `/checkout`.** The plan specifies 503 `BILLING_DISABLED` for checkout only. `getStripeClient()` throws without a key, so an unguarded `/portal` on a self-hosted install would have produced a bare 502 with no code. Same guard, same code, four routes.
- **`ALREADY_ONBEPERKT` is checked before the add-item branch.** `plan === "onbeperkt"` already implies `onbeperktItemId`, so the branches cannot both fire, but the explicit order means a reader does not have to derive that from `getBillingState`.
- **The webhook stores the event payload and never reads it for state.** The row exists for forensics and for the dedupe key. Every state decision comes from the re-fetched `Stripe.Subscription`, which is what makes a signed replay of a stale body harmless.
- **Insert first, then process.** `gocardlessWebhook.ts` selects for the event id before inserting; this route relies on the unique key instead, which closes the window where two concurrent retries both pass a select. The same `webhook_events` table and the same `processing` to `processed`/`failed` lifecycle.
- **Marking the row has its own try.** If the status update fails, the webhook still answers for what actually happened, and the failed update is logged. Otherwise a dead connection during the final `UPDATE` would have turned a successful mirror into a 500 and an endless Stripe retry.
- **`getStripeClient()` is called inside a guard that answers 400.** On an install with no key, an incoming webhook cannot be verified at all, so "invalid signature" is the honest answer, and it keeps the no-key install from throwing out of the handler.
- **Cancel and resume share one handler factory.** They differ only in a boolean, and two copies of the same error mapping is how one of them drifts.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 2 - Missing guard] `isBillingEnabled()` gates /portal, /cancel and /resume too**
- **Found during:** Task 1
- **Issue:** The plan only specifies the 503 for `/checkout`. `createPortalSession` and `setCancelAtPeriodEnd` both reach `getStripeClient()`, which throws when `STRIPE_SECRET_KEY` is unset, so on a self-hosted install those two routes would have answered 502 "Billing provider error" with no machine-readable code.
- **Fix:** One `requireBillingEnabled` middleware on all four POST routes, returning the same `503 { code: "BILLING_DISABLED" }`.
- **Cost if wrong:** Low and bounded. If billing is configured the middleware is a no-op; if it is not, the only behaviour changed is a 503 with a code instead of a 502 without one. The worst case is a future route that should work without Stripe being mounted behind this middleware by copy-paste.
- **Files modified:** `apps/api/src/routes/billing.ts`
- **Commit:** `1edb5db`

**2. [Rule 2 - Missing guard] The webhook answers 400 rather than throwing when there is no Stripe key**
- **Found during:** Task 2
- **Issue:** The plan says to keep the existing 400 branches. The existing code called `getStripeClient()` inside the verification `try`, so a missing key was caught as "invalid signature" by accident. Rewriting the flow made it easy to lift that call out of the try and reintroduce an unhandled throw on an install with a webhook secret but no secret key.
- **Fix:** The client is fetched in its own guard that logs `[Stripe] webhook received with no Stripe key` and answers 400. Verified by booting the API with all four Stripe variables unset.
- **Cost if wrong:** None observed. A 400 makes Stripe stop retrying a delivery it could never verify, which is the correct outcome for an endpoint that is not configured to receive it.
- **Files modified:** `apps/api/src/routes/stripe.ts`
- **Commit:** `7a84e00`

**3. [Rule 3 - Blocking] The legacy guard needed one documented exception**
- **Found during:** Task 2
- **Issue:** The plan's guard, written exactly as specified, failed on `src/scripts/stripeSetup.ts`, which reads `STRIPE_PRICE_STARTER`, `_STANDARD` and `_PROFESSIONAL` from the environment. Plan 12-03 added that block on purpose: it is how the owner deactivates the old prices at Stripe, step 6 of the setup script. Deleting it would have removed the only tool for archiving the old products; weakening the guard to a bare skip would have let a real reintroduction hide in the same file.
- **Fix:** A per-pattern `allow` list containing exactly `scripts/stripeSetup.ts` for the price-name pattern, plus a new test proving the exception is justified: the file has exactly three such references, all `process.env` reads, all feeding `oldPriceIds`, which is only ever passed to `prices.update(priceId, { active: false })`, and never to a `line_items` array.
- **Cost if wrong:** Narrow. If someone reintroduced the old plans inside `stripeSetup.ts` specifically, the pattern test would not catch it, but the justification test would: three references, deactivation only, no line items.
- **Files modified:** `apps/api/src/__tests__/noLegacyPlans.test.ts`
- **Commit:** `7a84e00`

**4. [Rule 3 - Blocking] Worktree node_modules rebuilt per entry**
- **Found during:** Setup
- **Issue:** A worktree has no dependencies, and a wholesale symlink of `apps/api/node_modules` points `@rentular/db` at the main checkout, which would have run these tests against a different schema.
- **Fix:** The 12-01 recipe verbatim: per-entry symlinks including the hidden `.bin`, with `@rentular/db` and `@rentular/shared` pointed at this worktree. Confirmed with `readlink -f`.
- **Cost if wrong:** The tests would have passed while proving nothing about this worktree. Verified, so zero.
- **Files modified:** None. Build environment only, removed before this summary was committed, in no commit.

### Assumption Drift (advisory)

**1. `GET /billing/status` reads the account's plan state three times**
- **Found during:** Task 1
- **Planned:** The plan's `buildStatus` composes `getBillingState`, `canAddProperty(userId, 0)` and `getSmsAllowance(userId)`.
- **Actual:** `canAddProperty` and `getSmsAllowance` each call `getBillingState` internally (by design, so no caller can forget the gate), so one status read issues the same `users` left join `billing_accounts` query three times, plus up to two count queries.
- **Why:** 12-01 deliberately made the helpers self-gating rather than taking a pre-read state.
- **Cost if wrong:** Three primary-key lookups per status read, on a page one landlord opens occasionally. If it ever matters, the fix is an optional `state` parameter on both helpers, which is additive and touches no caller.

**2. `propertyCount` is 0 for any unlimited account**
- **Found during:** Task 1
- **Planned:** `canAddProperty(userId, 0)` for the count and the limit.
- **Actual:** `canAddProperty` short-circuits for unlimited accounts and returns `{ count: 0, limit: null }` without counting, so an Onbeperkt landlord with 40 properties reports `propertyCount: 0`.
- **Why:** The helper exists to answer "may I add one", not "how many are there".
- **Effect:** None visible. `BillingCard.tsx` renders `propertiesUnlimited` whenever `propertyLimit === null` and never reads `propertyCount` in that branch. Checked in the web source rather than assumed.
- **Cost if wrong:** If a later UI wants "40 properties, unlimited", it must call `countActiveOwnedProperties` instead; the field would otherwise read as a true zero.

**3. The plan's verify commands name a path that does not exist on this machine**
- **Found during:** Task 1
- **Planned:** `cd /Users/jnuyens/src/rentular/source/apps/api && ... && pnpm lint`, with an `<execution_context>` under `/Users/jnuyens/.claude/`.
- **Actual:** The project lives at `/home/rob/src/rentular/source`, and this ran in a worktree beneath it. The plan was authored on the owner's Mac, as 12-03 also recorded.
- **Cost if wrong:** None. The same commands were run from this worktree's `apps/api`, with `pnpm lint` as the `tsc --noEmit` it wraps.

---

**Total deviations:** 4 auto-fixed (2 missing guards, 2 blocking).
**Assumption drift:** 3 advisory, none blocking.
**Impact on plan:** None on scope. Every behaviour the plan specifies is implemented, and the two wave-2 handoffs are closed.

## Issues Encountered

**The worktree was spawned at a stale base, for the seventh plan running.** `git merge-base HEAD e3295bb` returned `a803941`, two commits behind. Resolved with the mandated `git reset --hard e3295bb` on a clean tree.

**The `tsc` cast on `event.data.object` needed `as unknown as`.** The union of every Stripe object type does not overlap `Record<string, unknown>` (`ReceivedDebit` has no index signature), so the direct cast the plan implies is a TS2352. Caught by `tsc --noEmit`, not by the tests, which is the argument for running both.

**`git status` lists the worktree symlinks as untracked.** The root `.gitignore` uses `node_modules/` with a trailing slash, which does not match a symlink. They were never staged (every commit here names its files) and were removed before this summary was committed.

## Known Stubs

None. Every route is implemented and every branch is covered by a test.

One thing is deliberately out of this plan's hands: `webhook_events` and `billing_accounts` have never received a real row, because `packages/db/sql/phase-12-billing.sql` is still unapplied on m1. The code is complete; the first real write happens when the owner applies that DDL.

## Threat Flags

None beyond the plan's register, which this plan mitigates as follows:

- **T-12-13** (spoofing the webhook): mitigated. `constructEvent` over the raw `c.req.text()` body with `STRIPE_WEBHOOK_SECRET`, 400 otherwise. Four tests: no header, wrong secret, body tampered after signing, no secret configured. A fifth signs pretty-printed JSON to prove the handler verifies the bytes it received rather than a re-serialised copy.
- **T-12-14** (replay): mitigated. The unique `event_id` makes the second delivery a duplicate-key error, acknowledged with `200 { duplicate: true }`; the test asserts `subscriptions.retrieve` and the mirror are both untouched on the repeat. State is re-fetched from Stripe on every event that is processed.
- **T-12-15** (elevation through `?checkout=success`): mitigated. The webhook ignores the query string entirely, pinned by a test that delivers an unhandled event to `?plan=onbeperkt&checkout=success` and asserts nothing was mirrored. Plan state is written only by `applySubscriptionToAccount`.
- **T-12-16** (leaked PAT): mitigated. `requireBrowserSession` on all four POST routes, with a parameterised test asserting 403 and zero Stripe calls on each, and a companion test that a token can still read the status.
- **T-12-17** (tampering with the checkout body): mitigated. `zValidator` with a two-value enum; a test sends `price`, `customer` and `customer_email` alongside and asserts the call arguments are unchanged; `grep` shows no `process.env.STRIPE_PRICE` in the router at all.
- **T-12-18** (information disclosure in errors): mitigated. Every unmapped failure is `502 { error: "Billing provider error" }`. A test throws an error whose message carries a live price id and a customer id, asserts neither reaches the response body, and asserts `console.error` was called with exactly one string argument, because a Stripe error object hides the bearer token in `err.response.request.options.headers`. The webhook failure test does the same with a token planted in those nested options.
- **T-12-SC**: no packages added.

No new auth path and no schema change. `/billing` is a new network surface, declared in the plan's register, mounted behind `requireAuth` plus `requireWriteScope` and reading no identifier from the request.

## User Setup Required

Nothing new from this plan. Still outstanding, and owned elsewhere:

- `packages/db/sql/phase-12-billing.sql` has to be applied on m1 before any billing row can be written.
- The Stripe keys, prices, tax rate and portal configuration from 12-01's checkpoint, which `scripts/stripeSetup.ts` is ready to create.
- The webhook endpoint at Stripe must be subscribed to `checkout.session.completed`, the `customer.subscription.*` types and `invoice.paid` / `invoice.payment_failed`, pointing at `/api/v1/stripe/webhook`. Plan 11 owns that step; the endpoint now does something when those arrive.

## Next Phase Readiness

- **12-09's billing card should now show real data** against a configured install, with no web change needed.
- **12-10** can rely on `GET /billing/status` for the hints it renders, and on the `BILLING_DISABLED` / `BILLING_EXEMPT` codes.
- **12-11** can run the setup script, point the Stripe webhook at this endpoint and watch `webhook_events` fill with `resource_type = "stripe"` rows.
- **12-12** has the UAT path: Settings, Abonnement tab, Upgrade, pay in test mode, return, and the card flips to Onbeperkt once the webhook lands.

---
*Phase: 12-billing-and-plan-limits-aligned-with-the-public-pricing*
*Plan 04 completed: 2026-12-23*

## Self-Check: PASSED

- `apps/api/src/routes/billing.ts` FOUND
- `apps/api/src/routes/__tests__/billing.test.ts` FOUND
- `apps/api/src/routes/__tests__/stripeWebhook.test.ts` FOUND
- `apps/api/src/__tests__/noLegacyPlans.test.ts` FOUND
- `apps/api/src/routes/stripe.ts` FOUND and rewritten
- `apps/api/src/index.ts` FOUND and modified
- commits `2f83343`, `1edb5db`, `6e85a4c`, `7a84e00` all resolve in `git log`, with `e3295bb` as the parent of the first
- `git diff --name-only e3295bb..HEAD` lists exactly the six source files above: **STATE.md and ROADMAP.md untouched**, as the prompt requires
- build-environment symlinks removed before this summary was committed, and in no commit
