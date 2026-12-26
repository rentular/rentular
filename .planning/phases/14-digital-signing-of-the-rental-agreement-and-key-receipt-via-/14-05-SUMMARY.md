---
phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-
plan: 05
subsystem: ui
tags: [i18n, next-intl, vitest, typescript, react, holosign, copywriting]

# Dependency graph
requires:
  - phase: 13
    provides: the four-locale catalogue convention and the i18n completeness test this plan extends
provides:
  - the complete signing.* message namespace in en, nl, fr and de, 244 keys with identical key sets
  - settings.signingTab, the eighth settings tab label
  - fourteen clause names and 42 region-specific verdict reason drafts per locale
  - a vitest block that fails CI on a missing key, an untranslated value, a claimed qualified signature, a dash or placeholder drift in signing copy
  - apps/web/lib/signingTypes.ts, the API response shapes both signing surfaces build against
  - apps/web/components/signing/SigningReconnectBanner.tsx, surface S4
affects: [14-06, 14-18, 14-19, 14-20, settings page, lease detail page, lease document text modules]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Message catalogues generated from one key-to-four-values table, so key order and line counts cannot diverge between locales"
    - "Untranslated-value detection with a named, commented allowlist plus a brand-token skip rule, rather than a loose prefix filter"
    - "Banned-wording assertion that globs product text modules by filename prefix and passes on zero matches"

key-files:
  created:
    - apps/web/lib/signingTypes.ts
    - apps/web/components/signing/SigningReconnectBanner.tsx
    - .planning/phases/14-digital-signing-of-the-rental-agreement-and-key-receipt-via-/deferred-items.md
  modified:
    - apps/web/messages/en/common.json
    - apps/web/messages/nl/common.json
    - apps/web/messages/fr/common.json
    - apps/web/messages/de/common.json
    - apps/api/src/__tests__/i18n-completeness.test.ts

key-decisions:
  - "signing.signatureType is a single string key, following the UI-SPEC, not a sub-group as the plan's group list implies"
  - "signing.common.cancel and close live under the signing namespace because this catalogue has no top-level common group"
  - "No signing.leaseType.* group: leases.typeResidentialLong, typeResidentialShort, typeLifetime, typeStudent and typeCommercial already exist and are reused for the clauses.verdictsFor interpolation"
  - "Clause reasons were drafted in all four languages now, so the parity test needs no exemption for the reason subtree; the owner still approves the wording in plan 14-20"
  - "The one-entry allowlist is the single source for the permitted en collision; the collision assertion pins its shape rather than restating the key, so the literal appears once"
  - "Prettier was applied to the new test block only. The pre-existing describe blocks in the same file are not prettier-clean and reformatting them is out of scope"

patterns-established:
  - "Four-locale copy is written as one table of {key: [en, nl, fr, de]} and applied programmatically, which guarantees identical key sets, identical ordering and equal line counts"
  - "Region-specific legal reasons are separate keys per region, never one sentence with the region interpolated"
  - "A reconnect surface carries no failed, error or try again wording in any language, asserted by grep"

requirements-completed: [SIG-08, SIG-07, SIG-17, SIG-15]

# Metrics
duration: 15min
completed: 2026-12-26
---

# Phase 14 Plan 05: Signing Catalogue, Parity Test and Shared Web Pieces Summary

**244 signing message keys in four languages, a vitest block that fails CI on an untranslated value or a claimed qualified signature, plus the shared response types and the S4 reconnect banner.**

## Performance

- **Duration:** 15 min
- **Started:** 2026-12-26T19:44:00Z
- **Completed:** 2026-12-26T19:59:00Z
- **Tasks:** 3
- **Files modified:** 7 (2 created, 5 modified)

## Accomplishments

- The whole `signing.*` namespace landed in en, nl, fr and de at once, so the two UI plans in wave 4 never touch the same JSON files. 244 keys per locale, identical key sets, identical ordering, equal line counts (2484 each).
- Every string the UI-SPEC's copywriting contract specifies was copied verbatim in all four languages, plus the additions the plan listed: the `signing.particulars.*` group, eight extra error codes, `send.annexNote`, region names and role names.
- The clause reason subtree was drafted in all four languages rather than left as English in four places, so the parity test runs with no subtree exemption. Fourteen clause ids times three regions times four locales is 168 reason strings, drafted from the Clause Verdict Matrix in `14-RESEARCH.md`.
- The i18n test now fails CI on six distinct faults in signing copy: a missing key, a value left byte-identical to English, a claimed qualified signature in the catalogues, the same claim in the phase's text modules, an en or em dash, and placeholder drift.
- `signingTypes.ts` and `SigningReconnectBanner.tsx` give both UI plans one set of response types and one banner.

## Task Commits

1. **Task 1: The signing namespace in four languages** - `0b1a093` (feat)
2. **Task 2: Extend the i18n test with parity, untranslated, banned wording and dash assertions** - `2c49f5c` (test), `b613d5c` (style)
3. **Task 3: Shared web types and the S4 reconnect banner** - `bc21a21` (feat)

## Files Created/Modified

- `apps/web/messages/{en,nl,fr,de}/common.json` - `settings.signingTab` plus the full `signing` namespace: `signatureType`, `common`, `connect`, `documents`, `status`, `send`, `clauses` (with `name` and `reason`), `verdict`, `upload`, `paste`, `toasts`, `errors`, `particulars`, `region`, `role`.
- `apps/api/src/__tests__/i18n-completeness.test.ts` - a new `describe("signing catalogue (phase 14)")` with seven assertions, reusing the file's existing `loadMessages` and `LOCALES`.
- `apps/web/lib/signingTypes.ts` - `SigningConnectionState`, `SigningConnectionStatus`, `SigningDocumentStatus`, `SigningDocumentView`, `ClauseVerdict`, `SigningParticular`, `LeaseSigningState`, `signingErrorKey()` and `SIGNING_FILE_MAX`. No credential field anywhere in the projection.
- `apps/web/components/signing/SigningReconnectBanner.tsx` - surface S4: an amber `role="alert"` block with the reconnect title, body and an outline link to the signing settings.
- `.planning/phases/14-.../deferred-items.md` - the out-of-scope prettier drift in the pre-existing test blocks.

## Verification Run

Observed output, not inferred:

- `pnpm --filter @rentular/api exec vitest run src/__tests__/i18n-completeness.test.ts` - **28 passed (28)**, 1 test file passed.
- `pnpm --filter @rentular/web lint` (`tsc --noEmit`) - **exit 0**, no output.
- `pnpm --filter @rentular/api lint` (`tsc --noEmit`) - exit 0, no output.
- Task 1 criteria: all four catalogues parse; `wc -l` reports 2484 for each; dash count is 0 now and was 0 at HEAD for each file; `"QUOTA_EXCEEDED"` appears once in de; no `"UNAUTHORIZED"` entry in en; the reset-date phrases report 0; all eighteen named addition keys appear at least once in each of the four files.
- Task 2 criterion 4 (the RED proof) was actually run: setting `signing.status.sent` in the fr catalogue to its English value made the suite fail with `1 failed | 27 passed`, naming `signing.status.sent` in the untranslated-value assertion. Reverted with `git checkout --` and re-run green before committing.
- `grep -c "signing.send.meterName"` on the test file equals 1; dash count in the test file equals 0.
- Task 3 criteria: `dark:` 0, `role="alert"` 1, `failed|error|try again` 0 in the banner, `apiKey|api_key` 0 in the types file, `green` 0 in the banner.
- Collision scan across the whole signing namespace: nl has exactly one value identical to en (`send.meterName`), fr and de have none.

## Decisions Made

- **`signing.signatureType` is a plain string.** The plan's sub-group list names it alongside the groups, but the UI-SPEC's sentence 1 defines it as the key `signing.signatureType` and the S2 detail table renders it as one line. The UI-SPEC is authoritative for the shared web pieces, so it is a string.
- **`signing.common.cancel` and `close` sit inside the signing namespace.** The plan said to reuse top-level `common` keys if they exist. This catalogue has no top-level `common` group at all, so the plan's fallback applies.
- **No `signing.leaseType.*` group.** `leases.typeResidentialLong`, `typeResidentialShort`, `typeLifetime`, `typeStudent` and `typeCommercial` already carry the five labels in four languages, so `clauses.verdictsFor` interpolates those.
- **The catalogue was applied programmatically from one key-to-four-values table.** Writing 976 values by hand across four files invites exactly the drift the test exists to catch. The generator validated four non-empty values, no dashes, no banned wording and placeholder parity before writing anything, and refused to finish if the line counts diverged.
- **Reason copy for regions where the research says a clause does not engage** describes what that region's own statute does require, rather than asserting a verdict the research did not establish. Example: `student_separate_charges.brussels` says the all-in rule is Flemish only, which is a verified negative from a full-text search, and then gives practical advice rather than a legal claim.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] Restructured the collision assertion so the allowlisted key appears once**
- **Found during:** Task 2
- **Issue:** The first draft asserted `SAME_AS_EN_ALLOWLIST[0].key` against the literal `"signing.send.meterName"`, which put the string in the file twice and broke the acceptance criterion `grep -c "signing.send.meterName" ... equals 1`.
- **Fix:** The allowlist is now the single source for the key. The collision test asserts length 1, `locales` equal to `["nl"]`, a `signing.` prefix and a non-empty `why`. Pointing the allowlist at a different key does not widen the exemption, because the untranslated-value assertion then reports the real collision instead, which is a stronger pin than the literal comparison was.
- **Cost if wrong:** A future editor could swap the allowlisted key for another one and the test would still pass on the shape assertion. The untranslated-value assertion catches that in the same run, so the realistic cost is a less obvious failure message, not a missed failure.
- **Files modified:** apps/api/src/__tests__/i18n-completeness.test.ts
- **Verification:** `grep -c` returns 1; the suite still passes 28 of 28; the RED proof still fails on a broken fr value.
- **Committed in:** `2c49f5c`

**2. [Rule 3 - Blocking] Formatted only the new test block, not the whole file**
- **Found during:** Task 3 (running `prettier --check` over the touched files)
- **Issue:** `apps/api/src/__tests__/i18n-completeness.test.ts` fails `prettier --check` on code that predates this phase. A blanket `prettier --write` reformatted 159 lines across 24 hunks, 18 of them inside the pre-existing communications, bankConnections and billing describe blocks.
- **Fix:** Reverted the blanket write, split the file at the new `describe`, formatted the new block alone and spliced it back. The pre-existing drift was logged to `deferred-items.md`.
- **Cost if wrong:** The file stays mixed-format until someone runs a repo-wide `pnpm format`. No behavioural effect; the drift was there before this plan.
- **Files modified:** apps/api/src/__tests__/i18n-completeness.test.ts, deferred-items.md
- **Verification:** `git diff -U0` shows all six remaining hunks inside the new block; the suite passes; `tsc --noEmit` exits 0.
- **Committed in:** `b613d5c`

### Assumption Drift (advisory)

**1. The clause reason drafts are not under the owner checkpoint the UI-SPEC describes**
- **Found during:** Task 1
- **Planned:** The UI-SPEC says the `signing.clauses.reason.*` subtree holds an English draft in all four locales until the owner approves, with the parity test exempted for that subtree by an explicit named exemption.
- **Actual:** The plan's own context block overrides this, stricter not looser, and asks for real drafts in all four languages now. The reasons are genuine nl, fr and de sentences, the parity test needs no exemption, and the test file carries no reason-subtree exemption to remove later.
- **Why:** Doing it this way means plan 14-20 only has to approve wording, not also land three translations and delete a test exemption in the same commit.
- **Cost if wrong:** If the owner rewrites a reason materially in 14-20, the translation work in three locales is redone for that string. 42 reason keys per locale are affected at most.

**2. The reason text makes practical rather than legal statements where the research found no statute**
- **Found during:** Task 1
- **Planned:** One or two region-specific sentences per clause per region, drafted from the verdict matrix.
- **Actual:** For the three region-and-clause combinations the research marks "n/a" (`student_tacit_renewal` in Wallonia and Brussels, `student_separate_charges` outside Flanders), the copy states the verified negative (the restriction is Flemish only) and then gives drafting advice, rather than asserting what those regions permit.
- **Why:** The phase context forbids copy that claims more than was verified, and the research establishes the absence of a Flemish-style rule, not the presence of a permission.
- **Cost if wrong:** A landlord in Brussels reads advice where they might have expected a verdict. The badge still carries the verdict, which is where the UI-SPEC puts it.

---

**Total deviations:** 2 auto-fixed (both Rule 3, blocking an acceptance criterion)
**Impact on plan:** Neither changed scope. Both made a stated criterion pass without weakening what the criterion was protecting.

## Issues Encountered

- A fresh worktree has no `node_modules`. Symlinked the main checkout's trees for the root and the four workspaces so vitest and tsc could run; the symlinks were never staged.
- The worktree's `.gitignore` does not hide a `node_modules` **symlink** (the ignore rule has a trailing slash and so matches directories only), so they showed as untracked throughout. Every commit staged files by name, never `git add .`, so nothing leaked in. Confirmed with `git status --short` before each commit.

## Threat Flags

None. This plan adds no network endpoint, no auth path, no file access and no schema change. The mitigations the plan's threat register assigns are all in place: T-14-23 and T-14-24 by the banned-wording assertion with an empty allowlist and by copying UI-SPEC strings verbatim, T-14-25 because `SigningConnectionStatus` has no credential field and the grep confirms it, T-14-26 because the reconnect banner greps clean for failed, error and try again, and T-14-27 by the byte-identical-to-en assertion with a named one-entry allowlist.

## Known Stubs

None. Every key carries real copy in all four languages. The clause reason wording is a draft pending the owner's approval in plan 14-20, which is an owner checkpoint the UI-SPEC already names, not an unwired placeholder: the strings are complete sentences in four languages and the surfaces can render them today.

## User Setup Required

None - no external service configuration required.

## Next Phase Readiness

- Wave 4's two UI plans can import `signingTypes.ts` and `SigningReconnectBanner`, and neither needs to touch the catalogues again.
- The API plans have the authoritative list of error codes the browser knows: the twenty in `KNOWN_ERROR_CODES` plus the `errors.failed` fallback. A server code outside that list renders the fallback copy, which is deliberate.
- `signing.send.meterName` is the only permitted en collision. Any new one needs its own allowlist entry with a reason, and the test says so.
- Plan 14-20 should put every string this plan added beyond the approved UI-SPEC in front of the owner: the `particulars` group, `documents.waitingToSend`, `discardButton`, `discardConfirmTitle`, `discardConfirmBody`, `undelivered`, `incompleteDraft`, `sendingSlow`, `send.annexNote`, the eight added error codes, the region and role labels, and the 42 reason drafts per locale.

---
*Phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-*
*Completed: 2026-12-26*

## Self-Check: PASSED

All nine declared files exist on disk. All five commits (`0b1a093`, `2c49f5c`, `b613d5c`, `bc21a21`, `e3f5fea`) resolve in the log. Working tree clean apart from the untracked `node_modules` symlinks, which were never staged.
