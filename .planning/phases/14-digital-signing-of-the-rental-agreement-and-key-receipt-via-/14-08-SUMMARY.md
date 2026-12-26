---
phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-
plan: 08
subsystem: lease document generation
tags: [belgian-lease-law, regional-statutes, pure-services, four-languages, pdf]
requires:
  - "14-03 (LetterBlock heading, article and signatureFields; layout contract; renderSignableLetterPdf)"
  - "14-04 (LeaseDocumentParams, DocumentBuildResult, listParticulars, depositCapMonths, selectPrintableClauses, clauseText)"
provides:
  - "buildResidentialLease, the dispatcher over the three region modules"
  - "RegionLeaseContent, RegionLeaseText, LeaseArticle"
  - "FLANDERS_LEASE, WALLONIA_LEASE, BRUSSELS_LEASE"
  - "__tests__/fixtures/residentialLease.ts: completeParams, tenantParty, landlordParty"
affects:
  - "14-09 (the student and commercial builders, which this one throws for)"
  - "14-11 (the generate and send route, which unwraps the three refusal codes)"
  - "14-18 (the browser dialog, which shows the particulars this refuses on)"
  - "14-20 (the owner approval of the wording)"
tech-stack:
  added: []
  patterns:
    - "one module per statute behind one dispatcher, with the dispatcher holding no region's sentence"
    - "Record<LetterLanguage, Copy> of strings and template functions, composed by one shared per-region articles() builder (formalNoticeText.ts)"
    - "a table-driven statutory sweep asserted from both sides: value present means text carries it, value removed means refusal by descriptor key"
key-files:
  created:
    - apps/api/src/services/leaseText.ts
    - apps/api/src/services/leaseTextFlanders.ts
    - apps/api/src/services/leaseTextWallonia.ts
    - apps/api/src/services/leaseTextBrussels.ts
    - apps/api/src/services/__tests__/leaseText.test.ts
    - apps/api/src/services/__tests__/fixtures/residentialLease.ts
    - apps/api/src/lib/__tests__/leasePdf.test.ts
  modified: []
decisions:
  - "The optional clauses print in catalogue order, not selection order: selectPrintableClauses preserves whatever order the form sent, so the builder re-sorts by CLAUSE_IDS, which is the order the landlord read them in."
  - "The closing article (number of electronic originals, advanced electronic signature) lives in the dispatcher, because it is the one thing that does not change with the region. Every other sentence belongs to a region module."
  - "The cross-region paragraph inequality is asserted on the region modules' own articles only, with the shared closing article excluded by construction."
  - "The explanatory annex is referenced in all three regions and claimed as attached in none. A per-language list of attachment phrases is asserted absent from every paragraph that mentions the annex."
  - "A shared test fixture module was added so the PDF test can build a lease without importing a test file (which would re-register its describe blocks)."
metrics:
  duration: ~45 min
  completed: 2026-12-26
  tasks: 3
  commits: 6
  files_created: 7
  lines: 3872
  tests_added: 79
---

# Phase 14 Plan 08: The Residential Rental Agreement Summary

Three region modules behind one builder write a Belgian residential lease in Dutch,
French, German and English, each carrying its own statute's mandatory written
particulars, and the builder refuses by name rather than printing a lease that is
missing one, over the deposit cap, or carrying a void clause.

## What was built

**`leaseText.ts` (264 lines), commit `2e86531`.** `buildResidentialLease` throws for a
student or commercial lease, then runs three checks in the order in which a refusal is
cheapest to act on: `listParticulars` filtered to the required ones gives
`MISSING_PARTICULARS` with the descriptor keys, `depositCapMonths` gives
`DEPOSIT_OVER_CAP` with the cap, and `selectPrintableClauses` gives `CLAUSE_VOID` with
the refused ids. It then picks the region module out of an exhaustive
`Record<LeaseRegion, RegionLeaseText>` and assembles the blocks: one level 1 heading,
the region's articles numbered from 1, a level 2 heading and one article per printable
clause where any are selected, a closing article, and the `signatureFields` block whose
signers are the tenants in order followed by the landlord. `senderLines` and
`addresseeLines` are empty and the layout is `contract`.

The dispatcher carries no region's sentence: `grep -c "region ===" ` is 0 and the only
copy in the file is the closing article, which states how many electronic originals
exist and that the parties sign with an advanced electronic signature.

**`leaseTextFlanders.ts` (583 lines), commit `2e86531`.** The Vlaams
Woninghuurdecreet of 9 November 2018 in four languages: the party identity of art. 8
(both given names, the domicile, and the national register number or, failing it, the
date and place of birth), the premises, the nature and duration per type, the rent, the
charges, the art. 37 deposit, the art. 9 inventory, the termination grounds per type,
the art. 11 registration duty with MyRent and the two month deadline, and the art. 8, 7
reference to the art. 10 explanatory note.

**`leaseTextWallonia.ts` (703 lines), commit `4637e9c`.** The decret du 15 mars 2018:
the lease type as its own article (Wallonia is the one region that requires it in
writing), the date and place of birth with no register route, the rent stated excluding
charges, the charges as four separate paragraphs (common, private, billing method, and
the allocation method for provisions), the meter arrangement with a different sentence
for individual, collective and mixed, the PEB certificate date and performance index,
the two month art. 62 deposit, the art. 27 inventory with the art. 25/1 ban on charging
a third party's intervention to the tenant, and the art. 3 par. 2 annex.

**`leaseTextBrussels.ts` (742 lines), commit `4e619f8`.** The Code bruxellois du
Logement, Title XI as amended by the ordonnance of 4 April 2024: the rent excluding
private and common charges, the reference rent as published on `loyers.brussels`, the
CBL art. 218 charges cell item by item (list with amount, calculation basis, calculation
method for provisions, quotities in the co-ownership), individual meters with their
numbers and EAN codes, the CBL art. 220 inventory including the exit inventory before
the keys go back, the art. 237 to 239 notice regime per type, registration through both
MyRent and IRISrent since the Constitutional Court judgment of 3 April 2025, and the
art. 218 par. 5 annex. The deposit forms and ceiling and the art. 220/1 tenant insurance
default both branch on whether the lease is signed from 1 November 2024.

## Observed verification

Every number below was read from a command run **in this worktree**, not in
`/home/rob/src/rentular/source`, which is what the `<verify>` blocks name (deviation 1).

| Check | Command | Observed |
|---|---|---|
| Plan test files | `npx vitest run src/services/__tests__/leaseText.test.ts src/lib/__tests__/leasePdf.test.ts` | 2 files passed, 79 tests passed |
| Lease text tests alone | same, first file only | 72 passed |
| Rendered PDF tests alone | same, second file only | 7 passed |
| Banned wording and i18n | `npx vitest run src/__tests__/i18n-completeness.test.ts` | 28 passed |
| Whole api suite | `npx vitest run` in `apps/api` | 129 files passed, 2183 tests passed |
| Lint | `pnpm --filter @rentular/api lint` (`tsc --noEmit`) | exit 0, no output |
| No region branch in the dispatcher | `grep -c "region ===" leaseText.ts` | 0 |
| No ad hoc formatting | `grep -c "toLocale"` on all four modules | 0 each |
| No dash characters | `grep -cP '[\x{2014}\x{2013}]'` on all four modules | 0 each |
| Purity | `grep -c "@rentular/db\|pdfkit"` on all four modules | 0 each |
| Walloon PEB | `grep -ci "PEB" leaseTextWallonia.ts` | 4 (one per language, criterion wanted 4 or more) |
| Brussels registries | `grep -c "IRISrent" leaseTextBrussels.ts` | 4 |
| Brussels reference rent source | `grep -c "loyers.brussels" leaseTextBrussels.ts` | 4 |
| No deletions | `git diff --diff-filter=D --name-only 6f7bbd7..HEAD` | empty |

`pdftotext` resolves at `/usr/bin/pdftotext`, so the extraction assertions in
`leasePdf.test.ts` ran rather than skipped. That matters: the long date, the Belgian
decimal comma and the non-Latin-1 tenant name are asserted on the real extracted text
of the real bytes, with whitespace collapsed first so a line break is not mistaken for a
missing value.

The RED step was observed before each GREEN step:

| Task | RED commit | What failed, observed |
|---|---|---|
| 1 | `5459e00` | `Cannot find module '../leaseText'`, no tests ran |
| 2 | `d18bd71` | 15 failed, 34 passed: `no lease wording for the wallonia region` |
| 3 | `602b502` | 18 failed, 54 passed in the text file; 2 failed, 5 passed in the PDF file |

## Must-have truths, each as an observed test

- **A residential lease is generated in four languages for each of three regions and
  three types, carrying that region's own particulars.** 36 builds asserted per region
  block, plus the nine region and type pairs walked again in the clause test.
- **Exactly the clauses switched on and permitted appear, and never a void one.** Across
  all nine configurations: with every clause off there is no level 2 heading and
  `printedClauseIds` is empty; with every non-void clause of `listClauses` on,
  `printedClauseIds` equals that set in catalogue order. `landlord_year_one_exit` on a
  Flemish lease and `pets_banned` on a Brussels lease signed 2026-01-10 both return
  `CLAUSE_VOID`, and `pets_conditional` on the same Brussels lease builds and prints.
- **A lease over the cap or missing a particular is refused with a named code.**
  Flemish deposit of 3451 against a 1150 rent returns `DEPOSIT_OVER_CAP` with
  `capMonths: 3`; the Walloon 2875 returns `capMonths: 2`. The particulars sweep walks
  34 cells of the research table and asserts both halves of every removable one.
- **Each party is printed with both given names and domicile where the region requires
  them, Walloon and Brussels leases state the meter arrangement, and a Brussels lease
  lists its charges with their basis and the quotities.** Asserted per language. The
  landlord's confirmed-absent second given name prints as `Els Janssens` with no double
  space and no stray comma. The domicile is printed from `party.domicile` and a tenant
  with a different `addressLines` never has that address appear.
- **Every residential lease with charges states the billing method from the landlord's
  own answer, Wallonia prints common and private as two separate items, and charges with
  no answer are refused.** The lump sum and the provision produce different documents in
  each language; the Walloon common item and private item are asserted to be two
  different block entries; an item answered as "none" is printed as a statement and the
  paragraph count is unchanged; `money.chargesType` null with charges is refused in all
  three regions.
- **No generated text claims the explanatory annex is attached or part of the signed
  file.** Per language, every paragraph mentioning the annex is checked against a list of
  attachment phrases for that language, in both Wallonia and Brussels.
- **Dates and amounts are Belgian and a non-Latin-1 name survives into the PDF.** Six
  renders (three regions, nl and fr) assert `%PDF`, two anchors in the order
  `tenant-0`, `landlord`, and extracted text containing the long date, `1.150,00` and
  `Đorđević`.

## Deviations from Plan

### Auto-fixed issues

**1. [Rule 3 - Blocking] Verification was run from this worktree, not the path in `<verify>`**

- **Found during:** Task 1
- **Issue:** All three `<verify>` blocks begin `cd /home/rob/src/rentular/source`, which
  is the main checkout. Running them there would have tested code this plan never put
  in that tree and reported a meaningless pass.
- **Fix:** Ran the identical commands from the worktree root, with `node_modules`
  symlinked from the main checkout per the parallel-executor protocol. This plan touches
  nothing under `packages/`, so the symlink realpath trap does not apply. The symlinks
  were kept out of every commit.
- **Cost if wrong:** a green report about the wrong tree; nothing in the product.
- **Files modified:** none
- **Commit:** n/a

**2. [Rule 3 - Blocking] The region record could not be exhaustive until the third module existed**

- **Found during:** Task 1
- **Issue:** The action requires `Record<LeaseRegion, RegionLeaseText>` so that a missing
  region is a compile error, but task 1's file list contains only the Flemish module,
  and task 1's acceptance criterion is that `tsc --noEmit` exits 0. Both cannot hold at
  once.
- **Fix:** Tasks 1 and 2 annotated the record as
  `Partial<Record<LeaseRegion, RegionLeaseText>>` with a comment saying why and a throw
  for a region with no module. Task 3 widened it to the exhaustive `Record` and deleted
  the throw, so the plan ends with exactly the property the action asked for.
- **Cost if wrong:** none to the product. Between task 1 and task 3 a Walloon or
  Brussels lease would have failed loudly rather than silently; after task 3 the same
  mistake is a compile error.
- **Files modified:** `apps/api/src/services/leaseText.ts`
- **Commits:** `2e86531`, `4637e9c`, `4e619f8`

**3. [Rule 3 - Blocking] A shared params fixture, so the PDF test does not import a test file**

- **Found during:** Task 3
- **Issue:** `leasePdf.test.ts` needs a region-complete `LeaseDocumentParams` for all
  three regions. Importing `completeParams` from `leaseText.test.ts` would have imported
  that file's `describe` blocks too, running 72 tests a second time under the PDF test
  file. Duplicating the 60 line fixture in both files would drift.
- **Fix:** Added `apps/api/src/services/__tests__/fixtures/residentialLease.ts` on the
  existing `fixtures/arrearsLease.ts` pattern, holding `tenantParty`, `landlordParty`,
  `completeParams` and the fixture value constants. Both test files import it. This is
  one file more than the plan's `files_modified` list.
- **Cost if wrong:** none; it is test-only code in the directory the repo already uses
  for exactly this.
- **Files modified:** `apps/api/src/services/__tests__/fixtures/residentialLease.ts`
- **Commit:** `602b502`

**4. [Rule 1 - Bug] Clauses printed in selection order instead of catalogue order**

- **Found during:** Task 1
- **Issue:** The action requires the printable clauses in catalogue order, but
  `selectPrintableClauses` returns them in whatever order the selection arrived in,
  because it iterates `selected`. A form that sent the ids reordered would have produced
  a lease whose clause numbering did not match what the landlord read.
- **Fix:** The builder re-sorts the printable ids through `CLAUSE_IDS.filter`, and the
  test asserts `printedClauseIds` equals the catalogue-ordered permitted set in all nine
  configurations.
- **Cost if wrong:** clause articles numbered in a different order than the selection
  screen showed them, in a signed document.
- **Files modified:** `apps/api/src/services/leaseText.ts`
- **Commit:** `2e86531`

**5. [Rule 1 - Bug] The Brussels and Walloon Dutch lifetime leases shared a sentence**

- **Found during:** Task 3, first run of the three-region inequality assertion
- **Issue:** Both modules opened their lifetime termination article with "De
  overeenkomst eindigt bij het overlijden van de huurder." Identical wording across two
  statutes is the exact drafting shortcut the cross-region test exists to catch, and
  `REVIEWED_SHARED_TEXT` records no reason for it.
- **Fix:** The Brussels Dutch sentence was rewritten to match its own French and English
  wording ("s'éteint", "lapses"): "De huurovereenkomst dooft uit bij het overlijden van
  de huurder."
- **Cost if wrong:** cosmetic in this instance, but the guard it tripped is what stops a
  Walloon paragraph being reused for a Brussels lease where the law differs.
- **Files modified:** `apps/api/src/services/leaseTextBrussels.ts`
- **Commit:** `4e619f8`

**6. [Rule 1 - Bug] A test asserted the annex article in the wrong case**

- **Found during:** Task 2 GREEN
- **Issue:** The Walloon test looked for `artikel 3, par. 2` but the sentence opens the
  paragraph, so the real text is `Artikel 3, par. 2`.
- **Fix:** The assertion was corrected rather than the sentence: a mid-sentence
  lowercase citation would have been the wrong fix.
- **Cost if wrong:** none; the assertion now matches the drawn text.
- **Files modified:** `apps/api/src/services/__tests__/leaseText.test.ts`
- **Commit:** `4637e9c`

### Assumption Drift (advisory)

**1. The closing article is dispatcher copy, not region copy**

- **Found during:** Task 1
- **Planned:** the plan fixes `RegionLeaseContent` to five members and separately says
  "every region's text carries the [number of originals] line".
- **Actual:** the number-of-originals line and the signature-level line live in a
  `CLOSING_COPY` record inside the dispatcher, so every region's document carries them
  without any region module holding them. The dispatcher therefore does contain copy,
  though none of it is region specific.
- **Why:** the fixed interface has nowhere to put a closing article, and duplicating the
  same two sentences across three modules in four languages would be twelve copies of
  one statement about this product's signing mechanism, not about any statute.
- **Cost if wrong:** if a region ever needs its own originals wording, it has to be
  moved into `RegionLeaseContent` first. Nothing is lost in the meantime; the test reads
  it off the built document either way.

**2. The deposit cap is printed as a digit, not a word**

- **Found during:** Task 1
- **Planned:** nothing explicit, but every other value in the Flemish text reads as
  prose.
- **Actual:** the Flemish deposit article interpolates `depositCapMonths` as "3", while
  the Walloon and Brussels caps are written out ("twee maanden huur") because those caps
  are fixed by statute and need no parameter.
- **Why:** the Flemish cap is computed, and spelling a computed integer in four
  languages is a number-to-words table nobody asked for.
- **Cost if wrong:** a cosmetic inconsistency inside one article of one region, for the
  owner to flag at the plan 14-20 wording approval.

## Threat Mitigations Applied

| Threat ID | How |
|---|---|
| T-14-39 | `listParticulars` gate returns `MISSING_PARTICULARS` before any block is built, and the 34 cell sweep asserts both halves of every removable particular in all three regions |
| T-14-40 | `DEPOSIT_OVER_CAP` is returned before any block exists, with a cent tolerance so a deposit exactly at the cap is not refused by float noise; asserted at cap 3 and cap 2 |
| T-14-41 | `selectPrintableClauses` is the only path to clause text, a non-empty `refused` refuses the whole document, and the every-clause-on assertion covers all nine configurations |
| T-14-42 | One module per statute, and paragraph inequality asserted per type and per language across all three region pairs. It caught one real collision (deviation 5) |
| T-14-43 | The closing article says advanced electronic signature; the banned-wording regex is asserted over the flattened text of every configuration, and the repo's own `i18n-completeness` sweep now covers these four files line by line |
| T-14-44 | Accepted, not mitigated. The originals line is kept and names the party count; whether an electronically signed lease satisfies art. 8.20 of the Civil Code stays open, with delivery of the completed PDF to every signer (plan 13) as the mitigation. Recorded in the module header for the lawyer |
| T-14-45 | Transferred. All three regions reference the annex and none claims it is attached; a per-language list of attachment phrases is asserted absent from every paragraph that mentions the annex, in both Wallonia and Brussels. The owner decides in plan 14-20 whether referenced is acceptable |

## Known Stubs

None. All four modules are complete for the three residential types in four languages
and are exercised by their own tests. The student and commercial builders are plan 09,
which is why `buildResidentialLease` throws for those two types rather than writing
something plausible.

## Known Limitations

- **The wording is a draft.** Plan 14-20 is the owner's per-language approval. Nothing
  here has been read by a Belgian lawyer.
- **The explanatory annex is referenced, not merged, in all three regions.** Wallonia
  (art. 3 par. 2) and Brussels (CBL art. 218 par. 5) require attachment. Whether a
  reference is good enough is the owner question in plan 14-20 step 4 d.
- **`leases.leaseRegistered` is still one boolean.** The Brussels text states both
  MyRent and IRISrent, but the record cannot represent "federally registered, regionally
  not". Not widened in this phase, as planned.

## Threat Flags

None. This plan adds no route, no network call, no storage and no dependency. All four
modules are pure functions over their parameters.

## Self-Check: PASSED

- `apps/api/src/services/leaseText.ts` FOUND
- `apps/api/src/services/leaseTextFlanders.ts` FOUND
- `apps/api/src/services/leaseTextWallonia.ts` FOUND
- `apps/api/src/services/leaseTextBrussels.ts` FOUND
- `apps/api/src/services/__tests__/leaseText.test.ts` FOUND
- `apps/api/src/services/__tests__/fixtures/residentialLease.ts` FOUND
- `apps/api/src/lib/__tests__/leasePdf.test.ts` FOUND
- commits `5459e00`, `2e86531`, `d18bd71`, `4637e9c`, `602b502`, `4e619f8` FOUND in `git log`

## TDD Gate Compliance

All three tasks ran RED then GREEN with the RED failure observed and recorded above. No
REFACTOR commit was needed. Gate sequence in `git log`: `test(14-08)` then
`feat(14-08)`, three times.
