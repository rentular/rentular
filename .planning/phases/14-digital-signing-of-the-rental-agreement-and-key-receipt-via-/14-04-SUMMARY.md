---
phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-
plan: 04
subsystem: lease document generation
tags: [belgian-lease-law, regional-statutes, pure-services, four-languages, clause-catalogue]
requires: []
provides:
  - "LeaseDocumentParams, KeyReceiptParams, DocumentBuildResult, signerKeyFor"
  - "listParticulars, applyParticulars, depositCapMonths"
  - "CLAUSE_IDS, clauseVerdict, clauseRuling, listClauses, selectPrintableClauses"
  - "clauseText, CLAUSE_TEXT, and the three region text modules"
affects:
  - "14-07 (the params loader must pass money.chargesType as null)"
  - "14-08 and 14-09 (the lease and key receipt builders)"
  - "14-11 (the send route, which refuses a refused clause id)"
  - "14-18 (the browser dialog, which renders the descriptors)"
  - "14-20 (the owner approval of the wording)"
tech-stack:
  added: []
  patterns:
    - "pure service module with the purity contract restated in its own words (formalNoticeText.ts)"
    - "Record<LetterLanguage, T> so a missing language is a compile error"
    - "discriminated result type the route unwraps with if (!result.ok)"
key-files:
  created:
    - apps/api/src/services/leaseDocumentTypes.ts
    - apps/api/src/services/leaseParticulars.ts
    - apps/api/src/services/leaseClauses.ts
    - apps/api/src/services/leaseClauseText.ts
    - apps/api/src/services/leaseClauseTextFlanders.ts
    - apps/api/src/services/leaseClauseTextWallonia.ts
    - apps/api/src/services/leaseClauseTextBrussels.ts
    - apps/api/src/services/__tests__/leaseParticulars.test.ts
    - apps/api/src/services/__tests__/leaseClauses.test.ts
  modified: []
decisions:
  - "The billing method is decided from params.money.chargesType alone and is never read from leases.charges_type, which is NOT NULL with default fixed and which no route or form has ever written. The loader always passes null and the answer lives on the document row's inputs."
  - "A deposit over the regional cap is refused with DEPOSIT_OVER_CAP, not warned about."
  - "The domicile is its own answer. The stored correspondence address is only a suggestion the landlord confirms; code never writes it into domicile."
  - "The Flemish register-number-or-birth-data either/or is enforced by not listing a rule that is already satisfied, so a client that ignores requiredUnless still cannot get a lease out with neither route answered."
  - "Each region's clause wording lives in its own module and no paragraph is shared across two regions unless REVIEWED_SHARED_TEXT records why."
  - "Each matrix cell carries the article it rests on and a confidence. The three LOW cells (the lifetime landlord exit in each region, and the smoking ban) are the questions for the lawyer at the owner checkpoint."
metrics:
  duration: "~25 minutes"
  completed: 2026-12-26
  tasks: 3
  commits: 10
  files_created: 9
  lines: 4466
  tests: 79
---

# Phase 14 Plan 04: Lease Particulars and the Clause Catalogue Summary

The shared document contracts, a per-region particulars engine with a test per statutory rule, and a clause verdict matrix keyed by clause, region, lease type and signing date, with the wording drafted separately for each of the three statutes in four languages.

## What was built

**`leaseDocumentTypes.ts` (145 lines).** The parameter and result types every document builder shares: `LEASE_REGIONS`, `LEASE_TYPES`, `LeaseParty`, `LeasePremises`, `LeaseMoney`, `LeaseDocumentParams`, `KeyReceiptParams`, `DocumentBuildResult`, `signerKeyFor`. Types only, plus the two const tuples and the one key function. The field meanings the builders rely on are documented on the fields themselves: `secondGivenName` null means not yet answered and the empty string means confirmed none, `domicile` is never filled from `addressLines` by code, `chargesType` null means the landlord has not been asked.

**`leaseParticulars.ts` (774 lines).** `listParticulars`, `applyParticulars`, `depositCapMonths`. The module opens with a comment table mapping every row of the research table "Mandatory written particulars, side by side" to either the descriptor that asks for it or the lease field that already supplies it, so a reviewer can check the module against the statute list without reading the code. Each rule carries its source article (Flemish decree art. 8, Walloon decree art. 3 par. 1, Brussels Housing Code art. 218, and for the caps Flemish arts. 37 and 62, Walloon arts. 62 and 82/1, the Brussels regime from 1 November 2024).

**`leaseClauses.ts` (411 lines).** The verdict matrix as data: one entry per clause, resolved against the lease's own region, type and signing date, each cell returning the verdict plus the article it rests on and a confidence. `selectPrintableClauses` is the single gate between a selection and printable text, so refusing a void clause is a property of the pipeline rather than a check someone has to remember.

**`leaseClauseText.ts` (57 lines) and the three region modules (464, 467 and 465 lines).** `CLAUSE_TEXT` is keyed region first and built from the three constants, so a missing region is a compile error; `clauseText` fills the `{expert}` placeholder and holds no sentence of its own. Each region module carries all fourteen clauses in nl, fr, de and en, drafted against that region's own statute: the Vlaams Woninghuurdecreet, the decret du 15 mars 2018, the Code bruxellois du Logement Title XI.

## Observed verification

Every figure below was read from a command run in this worktree, not inferred.

| Check | Command | Observed |
|---|---|---|
| Particulars tests | `npx vitest run src/services/__tests__/leaseParticulars.test.ts` | 49 passed |
| Clause tests | `npx vitest run src/services/__tests__/leaseClauses.test.ts` | 30 passed |
| Both plan test files | `npx vitest run src/services/__tests__/leaseClauses.test.ts src/services/__tests__/leaseParticulars.test.ts` | 2 files, 79 passed |
| Whole api suite | `npx vitest run` in `apps/api` | 122 files, 2001 passed |
| Lint | `npx tsc --noEmit` in `apps/api` | exit 0, no output |
| Purity, particulars and types | `grep -c 'from "@rentular/db"\|pdfkit\|new Date()'` | 0 for both files |
| Purity, clause modules | `grep -c 'from "@rentular/db"\|pdfkit'` | 0 for all five |
| Dashes | `grep -cP '[\x{2014}\x{2013}]'` over every new file | 0 for each |
| Banned words | `grep -ciE "qualified\|gekwalificeerd\|qualifi[ée]e?\|qualifiziert"` over the three text modules | 0 for each |
| Brussels date branch | `grep -c "2024-11-01" leaseClauses.ts` | 1 |
| No other region cited in the Flemish file | `grep -ci "wallex\|bruxellois\|Code bruxellois"` | 0 |
| Two region files, two commits | `git log --oneline -- ...Wallonia.ts ...Brussels.ts` | `efda89b` Brussels, `335337e` Wallonia |

The RED step was observed failing before each GREEN step: each test commit was run and reported either a missing module or named failing assertions before the implementation landed.

## Must-have truths, each as an observed test

- **Every optional clause has a verdict for each region and lease type, and a void clause yields no printable text there.** `selectPrintableClauses([...CLAUSE_IDS])` is run in all 15 region and type pairs; nothing void is ever printable and every void id appears in `refused`.
- **A blanket pet ban is void on a Brussels lease signed from 1 November 2024, and the year-one landlord exit is void in all twelve housing configurations.** Both asserted over the full loop, including the boundary dates `2024-10-31` and `2024-11-01`.
- **No clause text string is reused across two regions unless the catalogue records the review.** Asserted paragraph by paragraph over all 14 clauses, 4 languages and 3 region pairs. `REVIEWED_SHARED_TEXT` is empty and no sharing was needed: the three modules were drafted from their own statutes, not adapted from each other.
- **The inventory-expert clause names one entity for both inventories, says who pays, and never claims the finding is beyond review.** In each region and language the text carries `{expert}` at least twice, states equal shares, carries a fallback for an unavailable expert, and contains none of "beyond review", "final and binding without appeal", "niet aanvechtbaar", "sans recours", "unanfechtbar".
- **Every particular the regional statute requires in writing and no table holds is asked for.** One test per rule: domicile and both given names per party, the meter arrangement, the Brussels charges list with its calculation method and the quotities in a co-ownership, and the Walloon common and private charges as two separate items.
- **The billing method is asked on every residential and student lease with charges, in all three regions, and is never read from the lease record.** The regression test builds params the way the plan 07 loader will, once from a row whose column reads `fixed` and once from one reading `provision`, and asserts the question is listed as required with a null suggestion both times. The Flemish student lease is the one exception and lists no charges descriptor at all, with charges of 0 and of 150 alike.
- **A Flemish party is identified by a national register number or by a date and place of birth, and either route alone is enough.** Both routes are driven through `applyParticulars` and a second `listParticulars`; the half-answered case keeps the other two descriptors required.

## Deviations from Plan

### Auto-fixed issues

**1. [Rule 3 - Blocking] `leaseClauses.ts` had to exist before task 1 could lint**

- **Found during:** Task 1
- **Issue:** The interfaces block has `leaseDocumentTypes.ts` import `ClauseId` as a type from `./leaseClauses`, but `leaseClauses.ts` was a task 2 file. Task 1's acceptance criterion is `pnpm --filter @rentular/api lint` exits 0, which cannot pass with an import of a module that does not exist.
- **Fix:** Task 1 created `leaseClauses.ts` holding the `CLAUSE_IDS` tuple, `ClauseId` and `ClauseVerdict` only. Task 2 added the matrix and the functions to the same file, as planned.
- **Cost if wrong:** None to the product. The file ends the plan with exactly the exports the interfaces block names; only the commit that introduced the id tuple moved one task earlier.
- **Files modified:** `apps/api/src/services/leaseClauses.ts`
- **Commit:** `eaeb5db`

**2. [Rule 3 - Blocking] The purity header says "no PDF renderer", not "no pdfkit"**

- **Found during:** Task 1
- **Issue:** The plan's action requires a header comment restating the purity contract, and its acceptance criterion requires `grep -c 'from "@rentular/db"\|pdfkit\|new Date()'` to report 0. The analog's own sentence, "no database, no pdfkit, no filesystem, no clock", makes the criterion unsatisfiable: the contract sentence trips the grep.
- **Fix:** The contract is restated as "no database, no PDF renderer, no filesystem, no clock" in all seven modules. The action allows restating it "in this module's own words".
- **Cost if wrong:** None. The sentence carries the same contract and the greps now measure real dependencies rather than the comment describing their absence.
- **Files modified:** all seven service modules
- **Commit:** `eaeb5db`, `f7abbf3`

**3. [Rule 1 - Bug] The French Walloon garden clause tripped its own banned-word check**

- **Found during:** Task 3
- **Issue:** "que le decret ... qualifient de petites reparations" matches the banned pattern `qualifi[ée]e?`. The test caught it; the clause would have shipped a word the catalogue forbids in every language.
- **Fix:** Reworded to "rangent parmi les petites reparations". Verified by rerunning the assertion and the grep.
- **Cost if wrong:** None observed; the check is now green and the sentence reads the same.
- **Files modified:** `apps/api/src/services/leaseClauseTextWallonia.ts`
- **Commit:** `335337e`

**4. [Rule 2 - Missing] Extra exports so each matrix cell can carry its basis and confidence**

- **Found during:** Task 2
- **Issue:** The action requires every matrix entry to carry a `basis` and a `confidence`, but the interfaces block fixes `clauseVerdict` to return a bare verdict, which has nowhere to put them.
- **Fix:** Added `ClauseRuling`, `clauseRuling`, `ClauseConfidence`, `ClauseContext` and `BRUSSELS_NEW_REGIME_FROM`. `clauseVerdict` is `clauseRuling(...).verdict`, so the signature the later plans consume is unchanged. `leaseClauseText.ts` likewise exports `ClauseTextInputs` for `clauseText`'s fourth parameter.
- **Cost if wrong:** Low. These are additive exports; a consumer that only wants the verdict never sees them. Plan 14-20 reads `basis` and `confidence` to put the LOW cells in front of the lawyer.
- **Files modified:** `apps/api/src/services/leaseClauses.ts`, `apps/api/src/services/leaseClauseText.ts`
- **Commit:** `f7abbf3`

### Assumption Drift (advisory)

**1. Task 3 landed as six commits, not three**

- **Found during:** Task 3
- **Planned:** The action asks for the two region files in two separate commits, with the test extended alongside.
- **Actual:** Six commits: a failing test commit and an implementation commit for Wallonia, the same pair for Brussels, and the same pair for the combiner.
- **Why:** The test file imports all three region modules, so one test file cannot be partially green. Interleaving the pairs is the only way to see each region's RED before its GREEN while still introducing the two region files in two separate commits.
- **Cost if wrong:** None. The acceptance criterion on `git log` is satisfied and each region was observed failing before it passed.

**2. No requirement was marked complete**

- **Found during:** End of plan
- **Planned:** The frontmatter names SIG-09, SIG-11, SIG-13 and SIG-03.
- **Actual:** `REQUIREMENTS.md` was not touched.
- **Why:** The plan's own context says the owner approval in plan 14-20 "gates SIG-09 and SIG-11, not this code". SIG-13's accuracy wording exists here but reaches a tenant only through the builders of plans 08 and 09, and SIG-03's regional deposit correctness is a cap function here and a refusal there. Marking them now would record as done what is only half built.
- **Cost if wrong:** Low and visible. The orchestrator or the verifier can mark them from the roll-up; nothing downstream reads a requirement checkbox.

## Known Stubs

None. `REVIEWED_SHARED_TEXT` is deliberately empty, which is its correct state: no paragraph is shared between two regions, so there is nothing to record.

## Threat Flags

None. The files introduce no network endpoint, no auth path, no file access and no schema change. The one schema-adjacent finding, `leases.charges_type` being a written-by-nobody NOT NULL column, is handled by not reading it (T-14-21d) and is documented in a comment above the rule.

## What the next plans need from this one

- **Plan 14-07 (the params loader)** must pass `money.chargesType: null`. The comment above the billing method rule says why, and the regression test fails if the loader's shape changes.
- **Plans 14-08 and 14-09 (the builders)** refuse with `MISSING_PARTICULARS` on any descriptor `listParticulars` returns with `required: true`, and look clause text up only for ids `selectPrintableClauses` returns as printable.
- **Plan 14-20 (owner approval)** reads `CLAUSE_TEXT` per region and language, and `clauseRuling(...).confidence` to find the three LOW cells.

## Self-Check: PASSED

All nine source and test files exist on disk and are tracked by git. All eleven commits of this plan resolve in `git log --all`. The deletion check reported no deletions on any commit of this plan.
