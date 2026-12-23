---
phase: 12-billing-and-plan-limits-aligned-with-the-public-pricing
plan: 10
subsystem: web-billing-ui
tags: [i18n, billing, stripe, limits, BILL-02, BILL-03, BILL-04, BILL-06]
status: complete
requires:
  - plan: 12-09
    provides: "the billing.* namespace in four locales and apps/web/lib/useBillingStatus.ts"
  - plan: 12-05
    provides: "402 PROPERTY_LIMIT on POST /properties and importedCounts.skippedPlanLimit"
  - plan: 12-06
    provides: "402 SMS_PLAN / SMS_LIMIT on POST /sms/test (wave 2)"
  - plan: 12-08
    provides: "402 BANK_TRACKING_CHECKOUT on POST /bank-connections (wave 3, consumed as a contract)"
  - plan: 12-04
    provides: "GET /api/v1/billing/status (wave 3, consumed as a contract)"
provides:
  - "the property limit explained on the Properties page with an upgrade link, both add buttons disabled at the limit"
  - "402 PROPERTY_LIMIT rendered as translated copy plus an upgrade link in the add dialog"
  - "skippedPlanLimit on the web ImportedCounts interface and the import result line that reports it"
  - "SMS disabled as a channel in the tenant form on the free plan, with a hint"
  - "plan hint, monthly limit hint and usage line in the SMS settings card, with the toggle and test button gated"
  - "the bank tracking paywall notice and the 402 BANK_TRACKING_CHECKOUT redirect to Stripe Checkout"
  - "?billing=ok handled by polling GET /billing/status, never by unlocking locally"
affects:
  - "12-12 (production build and UAT of every hint added here)"
tech-stack:
  added: []
  patterns:
    - "Hints read plan state from the API and never decide a limit themselves; the 402 is the authority"
    - "Checkout return parameters only trigger polling, the webhook flips the state"
    - "Query parameters read from window.location.search, so no route needs a Suspense boundary"
    - "An upgrade href from an API body is accepted only as a same-site relative path"
key-files:
  created:
    - .planning/phases/12-billing-and-plan-limits-aligned-with-the-public-pricing/12-10-SUMMARY.md
  modified:
    - apps/web/app/(dashboard)/properties/page.tsx
    - apps/web/app/(dashboard)/import/page.tsx
    - apps/web/app/(dashboard)/tenants/page.tsx
    - apps/web/components/SmsSettingsCard.tsx
    - apps/web/app/(dashboard)/bank-connections/connect/page.tsx
    - apps/web/app/(dashboard)/bank-connections/page.tsx
decisions:
  - "The ready line on the bank connect page waits for hasLiveSubscription instead of trusting ?billing=ok, so the UI cannot claim billing is set up before the webhook says so"
  - "upgradeUrl from the 402 body is used only when it is a relative path that is not protocol relative, because it becomes an href"
  - "The SMS test button is disabled at the monthly limit as well as on the plan block, since the server would refuse it either way"
  - "No new i18n keys were needed: every string came from the billing.* namespace plan 09 wrote"
requirements: [BILL-02, BILL-03, BILL-04]
metrics:
  tasks_completed: 3
  tasks_total: 3
  duration: ~35min
  completed: 2026-12-23
---

# Phase 12 Plan 10: Plan limits surfaced in the dashboard Summary

The three plan limits now explain themselves where the landlord runs into them: the Properties page blocks and explains the 4th property with an upgrade link, the tenant form and SMS settings refuse SMS on the free plan and show the monthly allowance, and the first bank connection is routed through Stripe Checkout and back without a dead end. Six files, no JSON edits, full `next build` green.

## Base commit

**Started from `e3295bb`** ("chore(12): mark phase 12 active in state"), which is the base the prompt required.

The worktree was spawned at `a803941` (phase 11.2 tracking), exactly as the prompt predicted. `git merge-base HEAD e3295bb` returned `a803941`, so HEAD was an **ancestor** of the expected base, and the startup check reset the branch forward with `git reset --hard e3295bb`. The working tree was clean before the reset, so nothing was discarded. This is the seventh executor in this phase to arrive at a stale base.

The required guard was checked before any work: `apps/web/lib/useBillingStatus.ts` exists at this base, so plan 09's hook and the `billing.*` hint strings this plan consumes were present. All 12 hint keys were confirmed in the EN catalog before writing a line of JSX.

## What Was Built

### Task 1: the property limit and the import skip count (`5350353`)

`apps/web/app/(dashboard)/properties/page.tsx`

- `useBillingStatus(apiUrl)` plus `const tb = useTranslations("billing")`. `atLimit` is `!!billing && !billing.unlimited && billing.propertyLimit !== null && billing.propertyCount >= billing.propertyLimit`, the plan's derivation verbatim.
- An amber card under the page header when `atLimit`, carrying `propertyLimitTitle`, `propertyLimitBody` and a `View plans` button linking to `/settings?tab=billing`. The property list itself is untouched: existing properties stay visible and editable.
- Both add buttons (header and empty state) get `disabled={atLimit}` with `title={tb("propertyLimitBody")}`, so the reason is readable on hover rather than being a silently dead control.
- In the submit handler, `res.status === 402 && errJson?.code === "PROPERTY_LIMIT"` sets the dialog error to `tb("propertyLimitBody")` and renders `propertyLimitCta` as a link beside it. Every other error keeps the existing generic path untouched.
- A successful create calls `refreshBilling()` so the count the notice reads comes back from the server rather than from a local increment.

`apps/web/app/(dashboard)/import/page.tsx`

- `ImportedCounts` gains `skippedPlanLimit?: number`, the field plan 12-05 added to the API and deliberately left for this plan.
- A line under the existing `skippedSummary` renders `importSkippedPlanLimit({count})` with an upgrade link whenever `(skippedPlanLimit ?? 0) > 0`, so an import that quietly imported fewer properties now says why.

### Task 2: SMS gated for free accounts (`8368f97`)

`apps/web/app/(dashboard)/tenants/page.tsx`

- `smsBlockedByPlan = !!billing && billing.enabled && !billing.exempt && billing.smsReason === "plan"`.
- The SMS option renders as `disabled` with a ` (needs Onbeperkt)` suffix, and a second hint line under `preferredChannelHint` carries `smsChannelHint` plus a link to the subscription tab. WhatsApp and email options are unchanged. A tenant already set to `sms` still shows that value; delivery fallback is the server's job.

`apps/web/components/SmsSettingsCard.tsx`

- Three derived flags off the same status: `smsBlockedByPlan`, `smsAtMonthlyLimit` and `smsUsageShown`.
- Below the provider status line: `smsChannelHint` plus an upgrade link when the reason is `plan`; `smsLimitHint({limit})` when it is `limit`; a muted `smsUsage({used, limit})` line when SMS is allowed and a limit exists. This closes the gap plan 09 flagged in its own drift note, where an Onbeperkt landlord at the ceiling saw only numbers.
- The due-date toggle gains `|| smsBlockedByPlan`. The test button gains `|| smsBlockedByPlan || smsAtMonthlyLimit`.
- `sendTest` maps a 402 by code: `SMS_PLAN` toasts `smsChannelHint`, `SMS_LIMIT` toasts `smsLimitHint` with the server's own `limit`, anything else falls back to the existing generic failure string. The raw API message is no longer shown for a 402.

### Task 3: the bank connection paywall (`d413fe4`)

`apps/web/app/(dashboard)/bank-connections/connect/page.tsx`

- `needsBilling = !!billing && billing.enabled && !billing.exempt && !billing.hasLiveSubscription`. In the `info` step this renders an amber block with `bankTrackingPaywallTitle` and `bankTrackingPaywallBody` under the existing `pricingDisclosure`, and the continue button becomes `bankTrackingContinue`.
- `handleConnect` on a 402 with `code === "BANK_TRACKING_CHECKOUT"` and a string `url` sets the `redirecting` step and navigates to the Stripe Checkout URL. Other 402s and every other failure keep the existing error step. An `res.ok` response with no consent link now falls to the error step explicitly rather than through the old fall-through.
- The `billing` return parameter is read **once** from `window.location.search` inside an effect, guarded by a ref. `ok` starts a poll of `refreshBilling()` every 2 s for at most 10 attempts, with the attempt counter in a ref so a status update does not reset it; the poll stops as soon as `hasLiveSubscription` is true. `cancelled` leaves the landlord on the info step.

`apps/web/app/(dashboard)/bank-connections/page.tsx`

- The empty state adds `bankTrackingPaywallBody` under `pricingDisclosure` when `needsBilling`, and nothing else. The API's 402 still drives the flow.

### Follow-up: plan 12-08's confirmed contract (`2830a7f`)

The coordinator sent plan 12-08's finished contract mid-execution: the route answers 402 with `{ error, code, url }`, `code: "BANK_TRACKING_CHECKOUT"`, the `error` text is English by API convention and must not be displayed, and Stripe Checkout itself opens in `users.locale` so nothing past the redirect needs copy.

Two of the three points were already satisfied by the Task 3 commit, and this was verified rather than assumed: `grep` for `data?.error` / `json?.error` over the connect page returns **nothing**, so the English body text was never rendered, and the branch already keyed on `data?.code` rather than the message.

One real gap remained. A 402 carrying `BANK_TRACKING_CHECKOUT` but no usable `url` fell through to the shared `error` step, which shows `connectError`. That string is translated, so no English leaked, but it tells the landlord the connection failed when the truth is that payment is required. This commit adds a `paywallBlocked` flag set on exactly that case, and the error step then renders `bankTrackingPaywallTitle` and `bankTrackingPaywallBody` instead of the generic error. The flag resets at the start of every connect attempt.

No new i18n keys were needed for this either: both strings already exist in all four locales.

## Verification Results (observed, not assumed)

| Check | Command | Observed |
|-------|---------|----------|
| Web typecheck, after each task | `./node_modules/.bin/tsc --noEmit` in `apps/web` (this is `pnpm --filter @rentular/web lint`) | exit 0, no output, four times (three tasks plus the follow-up) |
| **Full production build** | `next build` in `apps/web` with placeholder env | **exit 0**, 34 routes compiled, including `/properties`, `/tenants`, `/import`, `/bank-connections`, `/bank-connections/connect`, `/settings`. **No Suspense boundary error.** Re-run after the follow-up commit: exit 0 again. |
| Server error text never rendered | grep for `data?.error` / `json?.error` in the connect page | **no match**: the English 402 body text cannot reach the UI |
| 402 branch keys on the code | grep for `BANK_TRACKING_CHECKOUT` | 1 occurrence, in a `data?.code ===` comparison, never a message match |
| i18n suite | `./node_modules/.bin/vitest run src/__tests__/i18n-completeness.test.ts` in `apps/api` | `Test Files 1 passed (1)`, **`Tests 21 passed (21)`**, the same count plan 09 observed |
| Full API suite | `./node_modules/.bin/vitest run` in `apps/api` | **`Test Files 111 passed (111)`, `Tests 1754 passed (1754)`** |
| Task 1 greps | plan's own command | properties `PROPERTY_LIMIT\|propertyLimitCta\|useBillingStatus` = **5**, import `importSkippedPlanLimit` = **1** |
| Task 2 greps | plan's own command | tenants `smsPlanRequired\|smsChannelHint` = **2**, card `smsLimitHint\|smsUsage\|SMS_PLAN` = **6** |
| Task 3 greps | plan's own command | connect `BANK_TRACKING_CHECKOUT\|bankTrackingReady\|bankTrackingContinue` = **3**, list `bankTrackingPaywallBody` = **1** |
| **12-02 and 12-09 strings unchanged** | `git diff --numstat e3295bb HEAD -- apps/web/messages/` | **empty**: not one locale file touched, so no existing string could be reworded |
| No new i18n keys needed | per-key grep of every string rendered | all 12 hint keys came from the existing `billing.*` namespace |
| No dashes in source | `grep -rnP '[\x{2013}\x{2014}]'` over all six files | **no match** |
| No dashes in commit messages | `git log --format=%B e3295bb..HEAD \| grep -nP '[\x{2013}\x{2014}]'` | **no match** |
| No `useSearchParams` added | grep over all six files | only a comment mentions it; **zero calls** |
| No secrets in the web app | `grep -rn "sk_live\|sk_test\|price_" apps/web` | **no match** |
| BILL-06 gating | grep for `billing.enabled` | 6 occurrences; every SMS and bank hint requires `enabled && !exempt` |
| Scope | `git diff --stat e3295bb HEAD` | exactly the **6** files the plan lists, nothing outside `files_modified` |
| STATE and ROADMAP untouched | `git diff --numstat e3295bb HEAD -- .planning/STATE.md .planning/ROADMAP.md` | **empty** |
| No deletions in any commit | `git diff --diff-filter=D --name-only HEAD~1 HEAD` after each | empty each time |

**Not verified, and cannot be here:**

- **Nothing was rendered or clicked.** `next build` proves the routes compile and prerender, not that any hint looks right. No dev server, browser or Stripe sandbox was driven from this worktree. Per project memory, UAT happens in production, which is plan 12.
- **No 402 was ever received.** Every branch added here is proven by typecheck and by reading the contract, not by a live response. `/api/v1/billing/*` (plan 12-04) is same-wave work, so against the API at this base `GET /billing/status` 404s, `status` stays null, and **every hint in this plan renders as absent**. That is the plan's own sequencing, not a defect: a null status makes `atLimit`, `smsBlockedByPlan` and `needsBilling` all false, so the pages behave exactly as they did before. Plan 12-08 merged behind this worktree, so its route is not present here either; its 402 handling is written against the contract the coordinator supplied and is unexercised.
- **No automated test was added.** This plan is presentational and the plan file specifies only lint as its gate. The limits themselves are tested server-side in 12-05 and 12-06.
- **The polling loop was not observed running.** Its attempt-counter-in-a-ref design is reasoned, not measured.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] The ready banner would have claimed billing was set up before the webhook confirmed it**
- **Found during:** Task 3
- **Issue:** The plan says, on `?billing=ok`, to "show bankTrackingReady with a spinner line bankTrackingWaiting". `bankTrackingReady` reads "Billing is set up. You can now connect your bank." Rendering that the instant the landlord returns from Checkout states something the server has not confirmed, and if the webhook is slow or the payment failed the page would be telling the landlord the opposite of what the API would say on the next connect attempt. The project constraint is explicit: a hint must not contradict the server.
- **Fix:** The banner branches on `billing?.hasLiveSubscription`. Until the API confirms, the card shows `bankTrackingWaiting` with the spinner; once confirmed it switches to the green `bankTrackingReady`. Both strings are the plan's, used for the state each actually describes, and the polling behaviour is unchanged.
- **Cost if wrong:** If the status endpoint is down, the landlord sits on "Waiting for the payment confirmation..." rather than a false green. That is the safer failure, and the connect button is gated by the API regardless.
- **Files modified:** `apps/web/app/(dashboard)/bank-connections/connect/page.tsx`
- **Commit:** `d413fe4`

**2. [Rule 2 - Missing] `upgradeUrl` from the 402 body was used as an href unvalidated**
- **Found during:** Task 1
- **Issue:** The plan says to link to `errJson.upgradeUrl || "/settings?tab=billing"`. That value becomes a `Link href`. The register accepts a redirect URL from the authenticated API (T-12-38) because it is the same trust as the Ponto consent link, but that reasoning covers a `window.location` redirect to a known payment provider, not an arbitrary href rendered into the page, where a `javascript:` or off-site value is a different shape of problem for one line of defence.
- **Fix:** Accepted only when it is a string starting with `/` and not with `//` (which would be protocol relative and therefore off-site). Anything else falls back to the hardcoded `/settings?tab=billing`.
- **Cost if wrong:** If the API ever legitimately returns an absolute upgrade URL, the link silently points at the local settings tab instead. That is the correct destination today and the check is three lines to relax.
- **Files modified:** `apps/web/app/(dashboard)/properties/page.tsx`
- **Commit:** `5350353`

**3. [Rule 2 - Missing] The SMS test button stayed enabled at the monthly limit**
- **Found during:** Task 2
- **Issue:** The plan's wording is that "a limit-reached account keeps the toggle but the test button is disabled too", which is what was built, but it is worth recording as an explicit decision rather than an inference: the toggle stays usable because next month's reminders should still be configurable, while the test send is disabled because the server would refuse it right now.
- **Fix:** `smsAtMonthlyLimit` added to the test button's disabled condition only, not the toggle's.
- **Cost if wrong:** None; the 402 handler still covers the case if the status read is stale.
- **Files modified:** `apps/web/components/SmsSettingsCard.tsx`
- **Commit:** `8368f97`

**4. [Rule 2 - Missing] A paywall 402 with no Checkout URL reported a connection failure**
- **Found during:** the 12-08 contract follow-up
- **Issue:** Raised by the coordinator's mid-execution message carrying plan 12-08's finished contract. A 402 with `code: "BANK_TRACKING_CHECKOUT"` but a missing or non-string `url` fell through to the shared error step and rendered `connectError`. Translated, so nothing English leaked, but it blames the connection when the real cause is that payment is required, which is the one thing the landlord needs to know to get unstuck.
- **Fix:** A `paywallBlocked` state set on exactly that branch; the error step then renders `bankTrackingPaywallTitle` and `bankTrackingPaywallBody`. Reset at the start of each connect attempt so a later unrelated failure is not mislabelled as a paywall.
- **Cost if wrong:** If the API ever returns this code for a non-payment reason, the landlord is pointed at billing instead of at the real fault. The code is defined to mean payment required, so that would be an API contract break, not a UI one.
- **Files modified:** `apps/web/app/(dashboard)/bank-connections/connect/page.tsx`
- **Commit:** `2830a7f`

**5. [Rule 1 - Standing rule] Two pre-existing em dashes in import page comments**
- **Found during:** Task 1
- **Issue:** `apps/web/app/(dashboard)/import/page.tsx` carried an em dash on two comment lines from an earlier phase, at lines 123 and 157 of the file at the base commit, in the comments about parsing JSON columns and about selecting all discovered properties by default. The standing project rule forbids them in any output including comments, and this plan touches that file. Plan 12-05 applied the same fix to `properties.ts` for the same reason.
- **Fix:** Both became commas, via `perl -CSD -i -pe`, then re-verified with `grep -nP`. Comments only.
- **Cost if wrong:** None. No behaviour.
- **Files modified:** `apps/web/app/(dashboard)/import/page.tsx`
- **Commit:** `5350353`

**6. [Rule 3 - Blocking] GSD metadata written into product comments, then removed**
- **Found during:** Task 1
- **Issue:** Two comments were first written as "(plan 12-05)" and "(D-02)", which is GSD bookkeeping in product source and forbidden by the project constraints.
- **Fix:** Both rewritten to describe the behaviour instead. Caught by a grep for `D-0[0-9]\|plan 12` over the touched files before committing, which now returns nothing.
- **Cost if wrong:** None; caught pre-commit, so no commit carries it.
- **Files modified:** `apps/web/app/(dashboard)/properties/page.tsx`, `apps/web/app/(dashboard)/import/page.tsx`
- **Commit:** `5350353`

### Assumption Drift (advisory)

**1. The unresolved Unlimited / Onbeperkt naming split is now visible in four more places**
- **Found during:** all three tasks
- **Planned:** The handoff says the naming split is the owner's call and instructs this plan to use the existing keys and not harmonise. It was followed exactly: no key was reworded.
- **Actual:** Using those keys unchanged means the suffix `(needs Onbeperkt)` now appears in the EN, FR and DE tenant forms, and `smsChannelHint` reads "SMS is only available on Onbeperkt" in all four, while the EN pricing page still says "Unlimited" and the FR one "Illimité". Plan 09 surfaced the split in Settings only; this plan propagates it to the tenant form, the SMS settings card and two bank pages.
- **Why:** Correct per instruction. Recording it because the decision now has a wider blast radius than when plan 09 raised it: harmonising later is still only the four `billing.plan*` or `marketing.pricing*Name` values, but the inconsistency is in front of more landlords.
- **Cost if wrong:** A non-Dutch landlord may not connect "Onbeperkt" in a disabled dropdown option to "Unlimited" on the pricing page. Copy-only, no code change either way.

**2. The property limit notice is gated on `unlimited`, not on `enabled`**
- **Found during:** Task 1
- **Planned:** The plan specifies `atLimit` without an `enabled` check, unlike the SMS and bank derivations which it specifies with one.
- **Actual:** Built as specified. It is still correct for BILL-06: the hook documents `unlimited` as true "whether through the plan, an exemption or a disabled setup", so a self-hosted install reports `unlimited: true` and `propertyLimit: null`, making `atLimit` false twice over.
- **Why:** The plan leans on the contract's own wording rather than restating the gate.
- **Cost if wrong:** If plan 12-04 ever ships `unlimited: false` with a non-null `propertyLimit` on a disabled install, a self-hosted landlord would see an upgrade card for a product they cannot buy. Worth one assertion in 12-04's tests; the fix here would be adding `billing.enabled &&` to one expression.

**3. `next build` needed placeholder env values to get past page collection**
- **Found during:** final verification
- **Planned:** The plan's gate is lint only; the prompt asks for `next build` or at least `tsc --noEmit`.
- **Actual:** The first `next build` compiled and type-checked cleanly, then failed at "Collecting page data" with `DB_PASSWORD must be set; refusing to connect with a default password`, because a worktree has no `.env`. Re-run with throwaway `DB_PASSWORD`, `AUTH_SECRET` and DB values it completed with exit 0.
- **Why:** The repo fails closed on a missing DB password, which is correct behaviour from the security backlog, and the build imports code that reads it.
- **Cost if wrong:** None to the code. No real secret was read, echoed or committed; the values were obvious placeholders passed inline for one command.

## Deferred Issues

- The ICU pluralisation gap plan 09 deferred now has one more consumer: `importSkippedPlanLimit` renders "1 properties were not imported" for a single skipped property in all four languages. Fixing it properly means plural blocks for `importSkippedPlanLimit`, `propertiesUsage` and `bankTracking` together, agreed per language, plus relaxing 09's placeholder parity test. Out of scope here (this plan edits no JSON) and it should be done as one copy pass, not piecemeal.
- Plan 12-02's two open owner questions about the pricing footnotes remain untouched.

## Known Stubs

None. Every hint added is wired to a real field on the live status contract and to a real 402 code; nothing renders placeholder text or hardcoded empty data.

The one inert state is sequencing, not a stub: until plans 12-04 and 12-08 land in this same wave, `GET /billing/status` 404s, `status` stays null, and all three derived flags are false, so every page behaves exactly as it did before this plan. No component needs a change when those endpoints arrive.

## Threat Flags

None. The plan's register covers everything introduced, and one item was hardened beyond it:

- **T-12-36** (re-enabling the disabled SMS option in dev tools): mitigated as designed. The `disabled` attribute and the hint are cosmetic; `queueSms` (plan 12-06) refuses server-side, and the 402 handler here shows the same message if a stale status let the request through.
- **T-12-37** (`?billing=ok`): mitigated. The parameter is read once and only starts a poll of `GET /billing/status`. No plan state, no local unlock, and the connect POST is still gated by the API. Deviation 1 strengthens this: the UI does not even *claim* billing is active until the API says so.
- **T-12-38** (402 URL redirect): accepted as planned for the Checkout redirect, which goes to `window.location` from the authenticated API body, the same trust as the existing consent link. **Narrowed** for `upgradeUrl`, which is rendered as an href and is now restricted to a same-site relative path (deviation 2).
- **T-12-SC**: no packages were added.

No new network endpoint, auth path, file access or schema change. No ownership or access check was touched: every gate added here is presentational, and all six files read plan state from the authenticated status endpoint. No Stripe key or price id appears anywhere in the web app.

## Issues Encountered

**The worktree was spawned at a stale base, again.** `a803941` rather than `e3295bb`. Resolved by the mandated `git reset --hard e3295bb` with a clean working tree. Seven for seven in this phase.

**No `node_modules` in the worktree.** Built per the 12-01 recipe, per entry including the hidden `.bin`, with `@rentular/db` and `@rentular/shared` pointed at the **worktree's** own packages and confirmed with `readlink -f`. Applied to both `apps/web` (for `tsc` and `next build`) and `apps/api` (for vitest), with `.vite` excluded from the API link set so vitest could not write its cache into the main checkout. All symlinks, the real `node_modules` directories holding them, and `apps/web/.next` were removed before this summary was written; `git status` is clean apart from the summary and they appear in **no commit**. The main checkout's `node_modules` were verified intact afterwards (24 entries under `apps/web`, 26 under `apps/api`, `@rentular/db` still resolving to the main `packages/db`).

**The Edit tool dash hazard did not recur**, but it was checked for after every single file write, per the prompt's warning. The two dashes found were pre-existing at the base commit (confirmed with `git show HEAD:<file>`), not tool-introduced.

## Self-Check: PASSED

- `apps/web/app/(dashboard)/properties/page.tsx` FOUND and modified
- `apps/web/app/(dashboard)/import/page.tsx` FOUND and modified
- `apps/web/app/(dashboard)/tenants/page.tsx` FOUND and modified
- `apps/web/components/SmsSettingsCard.tsx` FOUND and modified
- `apps/web/app/(dashboard)/bank-connections/connect/page.tsx` FOUND and modified
- `apps/web/app/(dashboard)/bank-connections/page.tsx` FOUND and modified
- `.planning/phases/12-billing-and-plan-limits-aligned-with-the-public-pricing/12-10-SUMMARY.md` FOUND
- commit `5350353` FOUND
- commit `8368f97` FOUND
- commit `d413fe4` FOUND
- commit `2830a7f` FOUND
- `STATE.md` and `ROADMAP.md` untouched by this agent, confirmed by diff against the base

---
*Phase: 12-billing-and-plan-limits-aligned-with-the-public-pricing*
*Plan 10 completed: 2026-12-23*
