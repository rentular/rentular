---
phase: 12-billing-and-plan-limits-aligned-with-the-public-pricing
plan: 09
subsystem: web-billing-ui
tags: [i18n, billing, stripe, settings, BILL-01, BILL-06]
status: complete
requires:
  - plan: 12-02
    provides: the rewritten locale catalogs and the extended i18n completeness test this plan appends to
  - plan: 12-04
    provides: "/api/v1/billing/* (wave 3, not yet implemented); this plan consumes the fixed contract only"
provides:
  - "a 39 key billing.* namespace in en, nl, fr and de, including the hint strings plan 10 needs"
  - "settings.billingTab in all four locales"
  - "apps/web/lib/useBillingStatus.ts with the BillingStatus type, useBillingStatus and isBillingActive"
  - "apps/web/components/BillingCard.tsx, the Settings subscription tab content"
  - "Settings tab 7 (Abonnement), reachable through /settings?tab=billing"
  - "7 BILL-01 i18n regression tests in apps/api/src/__tests__/i18n-completeness.test.ts"
affects:
  - "12-04 (the API must return the BillingStatus shape this hook parses)"
  - "12-10 (reads billing.propertyLimit*, billing.sms*, billing.bankTrackingPaywall* and billing.importSkippedPlanLimit; no JSON edits needed)"
  - "12-12 (production build and UAT of the subscription tab)"
tech-stack:
  added: []
  patterns:
    - "Plan state read from the API on every mount, never derived from the query string"
    - "Payment actions rendered only when isBillingActive(status) is true"
    - "?tab= deep link validated against a fixed tab name list"
key-files:
  created:
    - apps/web/lib/useBillingStatus.ts
    - apps/web/components/BillingCard.tsx
    - .planning/phases/12-billing-and-plan-limits-aligned-with-the-public-pricing/12-09-SUMMARY.md
  modified:
    - apps/web/messages/en/common.json
    - apps/web/messages/nl/common.json
    - apps/web/messages/fr/common.json
    - apps/web/messages/de/common.json
    - apps/web/app/(dashboard)/settings/page.tsx
    - apps/api/src/__tests__/i18n-completeness.test.ts
decisions:
  - "The billing card is a seventh Settings tab (Abonnement), built like SmsSettingsCard and ApiTokensCard, rather than a standalone /billing page"
  - "Gratis and Onbeperkt are kept as plan names in all four locales, because they are the plan's brand names in the owner decisions"
  - "The checkout query parameter is read from window.location.search, not useSearchParams, so the page needs no new Suspense boundary"
  - "The cancel confirmation uses the existing AlertDialog, with Keep Onbeperkt as the dismiss action, so no extra i18n key was needed"
requirements: [BILL-01, BILL-06]
metrics:
  tasks_completed: 3
  tasks_total: 3
  duration: ~20min
  completed: 2026-12-23
---

# Phase 12 Plan 09: Billing UI and the billing.* namespace Summary

A Settings tab called Abonnement that reads the landlord's plan from the API and drives Stripe Checkout, the billing portal, cancel and resume, with the whole `billing.*` namespace written in four languages and pinned by seven regression tests.

## Base commit

**Started from `9eaa511`** ("chore(12): merge wave 1 worktree (12-02 bank tracking copy)"), which is the base the prompt required.

The worktree was spawned at `a803941` (phase 11.2 tracking), two commits behind, exactly as the prompt predicted. `git merge-base HEAD 9eaa511` returned `a803941`, so HEAD was an ancestor of the expected base and the startup check reset the branch forward with `git reset --hard 9eaa511`. The working tree was clean before the reset, so nothing was discarded.

The guard string was then checked before any work: `grep -c "5 euro per opgevolgd rekeningnummer per maand, excl. btw" apps/web/messages/nl/common.json` returned **3** (plan 12-02's `terms` clause variant, `bankConnections.pricingDisclosure` and `marketing.pricingBankNote`), confirming plan 12-02's locked NL copy was present.

## What Was Built

### Task 1: the billing namespace in four locales plus a parity test (`62b31e4`)

- `settings.billingTab` added to all four catalogs, right before `apiTokensTab` so the tab labels sit together: EN "Subscription", NL/FR/DE "Abonnement".
- A new top-level `billing` namespace, inserted after `ledger` in all four catalogs, with **39 keys**: the 27 the card renders plus the 12 hint strings plan 10 will use (`propertyLimit*`, `smsChannelHint`, `smsLimitHint`, `smsPlanRequired`, `bankTrackingPaywall*`, `bankTrackingContinue`, `bankTrackingReady`, `bankTrackingWaiting`, `importSkippedPlanLimit`).
- EN and NL are the plan's wording verbatim. FR and DE are real translations in the dashboard register (FR "vous", DE "Sie"), using the terminology the catalogs already established: FR "biens" and "suivi bancaire", DE "Immobilien", "Tarif" and "Bankabgleich". Plan names stay "Gratis" and "Onbeperkt" in every locale.
- Seven tests appended as `describe("billing namespace (BILL-01 UI)")`: every required key is a non-empty string in all four locales; the key set matches EN exactly; `settings.billingTab` exists; no U+2013 or U+2014 in any `billing.*` value; `description`, `propertyLimitBody` and `bankTrackingPaywallBody` differ from EN in nl, fr and de; **ICU placeholders match EN per key per locale**; and the NL paywall body still quotes the locked price sentence.
- The dash and escape characters in the new test block are written as `\u` escapes, so the test file stays pure ASCII (verified with `grep -cP '[\x80-\xFF]'`, 0 lines).

The locale edits were made by a scripted key-path insertion, not by line, after confirming a `json.loads`/`json.dumps(indent=2, ensure_ascii=False)` round trip is byte identical for all four files. The resulting diff is **42 insertions and 0 deletions per catalog**.

### Task 2: the status hook and the card (`5bd4fdc`)

`apps/web/lib/useBillingStatus.ts`

- Exports the `BillingStatus` interface exactly as the Plan 04 contract defines it, plus `UseBillingStatus`.
- `useBillingStatus(apiUrl)` reads `GET /api/v1/billing/status` with `credentials: "include"`. A non-2xx response, a missing `data` envelope or a thrown fetch all set `error` and leave `status` null. It never throws, so a billing outage cannot take down the Settings page.
- `isBillingActive(status)` is `status !== null && status.enabled && !status.exempt`, the single predicate the card uses to decide whether a payment button is worth rendering.

`apps/web/components/BillingCard.tsx` (295 lines)

- Loading renders skeleton rows with an `sr-only` `loading` string. A failed status read renders the generic error line, never an API error body.
- `!status.enabled` renders the title plus `planSelfHosted` and **no buttons at all**. `status.exempt` renders `planExempt` and no buttons. That is BILL-06 by construction rather than by disabling.
- The active state renders a badge (`planFree` or `planOnbeperkt`) with `priceOnbeperkt` next to it on Onbeperkt; the three usage lines (`propertiesUsage` / `propertiesUnlimited`, `smsUsage` / `smsNotIncluded`, `bankTracking` / `bankTrackingNone`); `statusPastDue` when the Stripe status is `past_due`; `cancelScheduled` with the formatted period end when the subscription is set to cancel; `renewsOn` otherwise; and `vatNote` as the small print.
- Buttons: `upgrade` on Gratis (`POST /checkout` with `{ intent: "onbeperkt" }`, redirect on `url`, refresh plus toast on `upgraded`), `resume` when a cancellation is scheduled, `cancel` behind an `AlertDialog` whose dismiss action is `resume`, and `manage` whenever `hasCustomer` is true (`POST /portal`, redirect).
- `?checkout=success` only shows the `checkoutSuccess` toast and polls `GET /status` every 2 seconds up to 8 times, stopping as soon as `plan` is `onbeperkt`. It writes no local plan state (T-12-33). `?checkout=cancelled` only shows a toast. The parameter is read once, guarded by a ref, and the pending timer is cleared on unmount.
- Every non-2xx path ends in `toast.error(t("errorGeneric"))`; no API error text is rendered (T-12-34). No Stripe key or price id appears anywhere in the web app.
- Every visible string goes through `t()`. No English copy is hardcoded in the JSX.

### Task 3: the Settings tab (`eef6f60`)

- `BillingCard` imported, `<TabsTrigger value="billing">{t("billingTab")}</TabsTrigger>` added after api-tokens, `<TabsContent value="billing">` added at the end, and the `TabsList` grid widened to `md:grid-cols-7`.
- The page already read `?tab=` in a `useEffect` over `window.location.search` and set it unvalidated. It now checks against a `SETTINGS_TABS` list of the seven known names, so `/settings?tab=billing` works and an unknown value falls back to the first tab instead of leaving the page with no panel rendered.

## Verification Results (observed, not assumed)

| Check | Command | Observed |
|-------|---------|----------|
| i18n suite green | `./node_modules/.bin/vitest run src/__tests__/i18n-completeness.test.ts` in `apps/api` | `Test Files 1 passed (1)`, **`Tests 21 passed (21)`** (14 pre-existing, 7 new) |
| Full API suite | `./node_modules/.bin/vitest run` in `apps/api` | **`Test Files 107 passed (107)`, `Tests 1696 passed (1696)`** |
| Web typecheck | `./node_modules/.bin/tsc --noEmit` in `apps/web` (this is `pnpm --filter @rentular/web lint`) | exit 0, no output |
| API typecheck | `tsc --noEmit -p tsconfig.json` in `apps/api` | exit 0, no output |
| Key count per locale | `python3` over the four catalogs | `en 39, nl 39, fr 39, de 39` |
| settings.billingTab | same script | `Subscription`, `Abonnement`, `Abonnement`, `Abonnement` |
| NL locked footnote intact | `grep -c "5 euro per opgevolgd rekeningnummer per maand, excl. btw" apps/web/messages/nl/common.json` | **3**, same as at the base commit |
| Plan 12-02 strings unchanged | `git diff --numstat 9eaa511 HEAD -- apps/web/messages/` | `42 0` for each of the four catalogs: **insertions only, zero deletions** |
| Test file additions only | `git diff --numstat 9eaa511 HEAD -- apps/api/src/__tests__/i18n-completeness.test.ts` | `133 0` |
| Endpoint references | `grep -c "api/v1/billing/\(status\|checkout\|portal\|cancel\|resume\)"` | `useBillingStatus.ts 2`, `BillingCard.tsx 3`: all five endpoints present |
| Every card key used | per-key grep over `BillingCard.tsx` for the 25 card keys | 25 of 25 found |
| Settings page | `grep -c 'value="billing"'` and greps for the import and the grid | `2`, `BillingCard` imported at line 26, `md:grid-cols-7` at line 946 |
| No dashes | `grep -nP '[\x{2013}\x{2014}]'` over all six touched files | no match (the test file carries them only as `\u` escapes) |
| Test file pure ASCII | `grep -cP '[\x80-\xFF]'` on the test file | 0 lines |
| Tests actually catch a regression | NL `renewsOn` given an em dash and NL `description` reverted to the EN string | **2 tests failed** ("uses no en dash or em dash in any billing.* value", "translates the long billing copy in nl, fr and de"); restored and green again |
| No deletions in any commit | `git diff --diff-filter=D --name-only HEAD~1 HEAD` after each commit | empty each time |

**Not verified, and cannot be here:**

- **Nothing was rendered.** No dev server or browser was run from this worktree. The card's visual states, the Stripe redirect and the poll behaviour are unproven at runtime. Per project memory, UAT happens in production, which is plan 12.
- **The API endpoints do not exist yet.** `/api/v1/billing/*` lands in plan 12-04 (wave 3). Against the current API every call in this card would 404, so `error` would be true and the card would render the generic error line. This is the plan's own sequencing, not a defect, but it means the contract match is proven only by the TypeScript interface, not by a live response.
- **No production build.** `next build` was not run (plan 12 owns it). The `?checkout=` parameter is read from `window.location.search` rather than `useSearchParams` specifically so the build cannot fail on a missing Suspense boundary, but that is an argument, not an observation.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] `useSearchParams` replaced with `window.location.search` in both files**
- **Found during:** Tasks 2 and 3
- **Issue:** The plan asks `BillingCard` to read `checkout` from `useSearchParams` and the Settings page to read `tab` from it, with a Suspense boundary added "if the build reports a missing boundary". The production build is not run in this plan (plan 12 owns it), so that condition could not be evaluated here, and a `useSearchParams` call without a boundary makes `next build` fail on this route. The Settings page already solved the same problem for `?tab=gocardless` with `new URLSearchParams(window.location.search)` inside a `useEffect`.
- **Fix:** Both reads use `window.location.search` inside a `useEffect`, matching the pattern already in the file. No Suspense boundary is needed and the deep link behaves identically.
- **Cost if wrong:** The parameter is read once on mount instead of reactively, so a client-side navigation that only changes the query string would not re-trigger it. Nothing in the app does that: the upgrade links are full navigations and Stripe returns through a browser redirect. If reactivity is ever needed, it is a hook swap plus a boundary.
- **Files modified:** `apps/web/components/BillingCard.tsx`, `apps/web/app/(dashboard)/settings/page.tsx`
- **Commits:** `5bd4fdc`, `eef6f60`

**2. [Rule 2 - Missing] The `?tab=` deep link accepted any value**
- **Found during:** Task 3
- **Issue:** The existing `useEffect` did `if (tab) setActiveTab(tab)` with no validation, so `/settings?tab=nonsense` left the `Tabs` component with a value matching no `TabsContent` and rendered a page with tabs and no panel. Adding a seventh tab made the allowed set worth writing down anyway, and the plan explicitly lists the seven allowed values with a fallback to follow-up.
- **Fix:** A module-level `SETTINGS_TABS` array, checked with `includes` before `setActiveTab`.
- **Cost if wrong:** A tab name added later without being added to the array would silently stop deep-linking. The array sits directly above the component, so it is hard to miss.
- **Files modified:** `apps/web/app/(dashboard)/settings/page.tsx`
- **Commit:** `eef6f60`

**3. [Rule 2 - Missing] A placeholder parity test beyond the plan's list**
- **Found during:** Task 1
- **Issue:** The plan asks for key parity, a dash guard and a translation check. None of those catches a translator writing `{aantal}` where EN has `{count}`, which in next-intl renders the literal brace text to the landlord rather than a number. With 39 keys across four languages and more coming in plan 10, that is the likeliest way this namespace breaks.
- **Fix:** A seventh test comparing the sorted `{placeholder}` list of every key against EN, per locale.
- **Cost if wrong:** None; it is additive and it passes. A future key that deliberately drops a placeholder in one language would need the test updated.
- **Files modified:** `apps/api/src/__tests__/i18n-completeness.test.ts`
- **Commit:** `62b31e4`

**4. [Rule 1 - Bug] The Edit tool silently turned `\u2013\u2014` into literal dash characters**
- **Found during:** Task 1
- **Issue:** The new test block was written with `const DASHES = /[\u2013\u2014]/;` to match plan 12-02's pure-ASCII convention. `grep -nP '[\x{2013}\x{2014}]'` afterwards found a literal em dash and en dash on that line: the escapes had been normalised into the characters themselves. The regex still worked, but the file violated the project's no-dash rule and the test contained the exact characters it forbids.
- **Fix:** Rewritten with `perl -CSD -i -pe` back to `\u` escapes, then re-verified with `grep -cP '[\x80-\xFF]'` (0 lines) and by re-running the suite.
- **Cost if wrong:** Cosmetic only; the regex is equivalent either way. Worth recording because any later agent editing this file through the same tool will reintroduce it.
- **Files modified:** `apps/api/src/__tests__/i18n-completeness.test.ts`
- **Commit:** `62b31e4`

### Self-inflicted, fixed before committing

While proving the dash guard actually fails, the deliberately broken NL catalog was restored with `git checkout -- apps/web/messages/nl/common.json`, which reverted the file to HEAD and therefore also removed the whole NL billing namespace (it was not committed yet). Caught immediately by re-checking `'billing' in d` per locale, and re-applied by re-running the insertion script for nl only. The final `git diff --numstat` against the base shows the NL catalog at `42 0`, identical to the other three. Nothing from plan 12-02 was lost: the locked NL footnote still greps at 3 occurrences.

## Assumption Drift (advisory)

**1. The EN copy calls the paid plan "Onbeperkt", the EN marketing page calls it "Unlimited"**
- **Found during:** Task 1
- **Planned:** The plan gives the EN values verbatim, and they use the Dutch plan names in English sentences: "Onbeperkt removes the limit", "Upgrade to Onbeperkt", "needs Onbeperkt".
- **Actual:** The existing EN marketing catalog names the same plan `pricingUnlimitedName` = "Unlimited" and `pricingFreeName` = "Free". An English-speaking landlord sees "Unlimited" on the pricing page and "Onbeperkt" in Settings. The same split exists in FR ("Illimité" / "Gratuit") and DE ("Unbegrenzt" / "Kostenlos").
- **Why:** The owner decisions (D-10, D-16) name the plan "Onbeperkt" as a brand, while the marketing page was written earlier with translated plan names. The plan's copy follows the decisions; the marketing page follows the older convention.
- **Cost if wrong:** A non-Dutch landlord may not connect the Settings plan name to the pricing page plan name. It is a naming consistency call for the owner, not a bug: either the marketing names become "Onbeperkt" everywhere, or the billing namespace adopts the translated names. Four values either way, in the `billing.plan*` keys or the `marketing.pricing*Name` keys.

**2. The card shows the SMS allowance as a plan feature, but the API treats it as fair use on both axes**
- **Found during:** Task 2
- **Planned:** The plan's rendering rule is `smsUsage({used, limit})` when the plan is onbeperkt, else `smsNotIncluded`.
- **Actual:** Plan 12-01's `getSmsAllowance` deliberately does not consult `isUnlimited`, because Onbeperkt is not unlimited for SMS: it still has the 50 per month ceiling, and `smsReason` distinguishes `"plan"` from `"limit"`. The card renders what the plan asked for and ignores `smsAllowed` and `smsReason`, so a landlord on Onbeperkt who has used all 50 sees "50 of 50 SMS sent this month" with no explanation that sending has stopped.
- **Why:** The `smsLimitHint` string exists for exactly that case but belongs to plan 10, which attaches it at the point of sending. The card is a plan summary, not a send-time gate.
- **Cost if wrong:** A landlord at the ceiling has to infer it from the numbers. If that reads badly in UAT, the card can show `smsLimitHint` when `smsReason === "limit"`; the string is already translated in all four locales, so it is a three-line change with no JSON edits.

## Deferred Issues

- The `billing.bankTracking` DE value reads "{count} überwachte(s) Konto" where EN has "monitored account(s)". German does not pluralise with a parenthesised suffix as naturally; a proper ICU `plural` block would be better in all four locales for `bankTracking`, `propertiesUsage` and `importSkippedPlanLimit`. Out of scope here (the plan specifies plain interpolation and the placeholder parity test assumes it), and it needs the plural forms agreed per language.
- Plan 12-02's two open owner questions about the pricing footnotes are untouched and still open. Nothing in this plan edits or depends on `marketing.pricing*`.

## Known Stubs

None in the copy: all 156 values across the four locales are real text in their target language.

One state is unavoidably inert until wave 3: with `/api/v1/billing/*` not yet implemented, the card renders the generic error line rather than plan data. That is the plan's sequencing (this plan consumes a contract plan 12-04 implements), not a placeholder left in the code, and the component needs no change when the endpoints land.

## Threat Flags

None. The plan's register covers everything introduced:

- **T-12-33** (elevation via `?checkout=success`): mitigated. The parameter only triggers a toast and a re-read of `GET /billing/status`. No local plan state is written and no feature is unlocked client side.
- **T-12-34** (disclosure through error toasts): mitigated. Every failure path renders `billing.errorGeneric`; the API response body is parsed only for `url` and `upgraded` and is never shown.
- **T-12-35** (redirect URL tampering): accepted per the plan. The URL comes from the authenticated API response.
- **T-12-SC**: no packages were added.

No new network endpoint, auth path, file access or schema change. The web app reads no secret: no Stripe key or price id appears in any file this plan touched.

## Issues Encountered

**The worktree was spawned at a stale base again**, `a803941`, two commits behind `9eaa511`, exactly as the prompt warned. Resolved by the mandated `git reset --hard 9eaa511` with a clean working tree, then confirmed by grepping for plan 12-02's locked NL sentence before touching anything.

**The worktree `node_modules` recipe from 12-01 was followed and extended to `apps/web`.** The per-entry symlink build was needed for `apps/web` as well as `apps/api`, with `@rentular/db` and `@rentular/shared` pointed at the worktree's own packages. `readlink -f` confirmed both apps resolve `@rentular/db` to the worktree, not the main checkout. All symlinks (`node_modules`, `packages/db/node_modules`, `packages/shared/node_modules`, `apps/api/node_modules`, `apps/web/node_modules`) were removed before this summary was written and appear in no commit; the main checkout's own `node_modules` were verified intact afterwards. Note that the root `.gitignore` uses `node_modules/` with a trailing slash, which does not match a symlink, so these show up as untracked and must be staged around by naming files explicitly.

## Self-Check: PASSED

- `apps/web/lib/useBillingStatus.ts` FOUND
- `apps/web/components/BillingCard.tsx` FOUND
- `apps/web/app/(dashboard)/settings/page.tsx` FOUND and modified
- `apps/web/messages/{en,nl,fr,de}/common.json` FOUND and modified, insertions only
- `apps/api/src/__tests__/i18n-completeness.test.ts` FOUND and modified, insertions only
- `.planning/phases/12-billing-and-plan-limits-aligned-with-the-public-pricing/12-09-SUMMARY.md` FOUND
- commit `62b31e4` FOUND
- commit `5bd4fdc` FOUND
- commit `eef6f60` FOUND
- STATE.md and ROADMAP.md untouched by this agent
