---
phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-
plan: 20
subsystem: legal-content
tags: [legal-review, owner-gate, samples, pdf, i18n, french-agreement]

# Dependency graph
requires:
  - "14-08, 14-09, 14-10: the region, student and commercial lease text modules"
  - "14-05: the four message catalogues the review files quote"
provides:
  - "apps/api/src/scripts/leaseSample.ts: every lease in every region and language on paper, with a self-check"
  - "an owner decision on record for all twelve region/language pairs and the four open questions"
  - "French party lines that do not print masculine for every tenant"
affects: [14-22 production run, phase verification, any later change to lease wording]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Approval per region and language pair, not per document: a pair nobody read is recorded NOT APPROVED, never approved by silence"
    - "Sample scripts assert their own output (void clause leakage, off-page anchors, missing translations, dash characters) so a bad sample fails at generation"

key-files:
  created:
    - apps/api/src/scripts/leaseSample.ts
  modified:
    - apps/api/src/services/leaseTextWallonia.ts
    - apps/api/src/services/studentLeaseText.ts
    - apps/api/src/services/commercialLeaseText.ts

key-decisions:
  - "French gender agreement fixed by rewording to invariable constructions, not by printing ne(e)/domicilie(e) and not by adding a gender field"
  - "All twelve region/language pairs recorded NOT APPROVED, none on hold, so all twelve stay generatable and no code gates on language"
  - "Open questions (a) lifetime landlord exit, (b) smoking clause, (c) electronic originals: ship as drafted"
  - "Commercial lease ships minimal, not switched off"
  - "The 55 added screen strings ship as drafted"

patterns-established:
  - "Blocking legal-content gate: the owner is shown the matrix and the full output before anything reaches a tenant, and the reply is recorded verbatim"

requirements-completed: [SIG-16]

# Metrics
duration: 2 sessions (Task 1 2026-12-26, Tasks 2 and 3 2026-12-27)
completed: 2026-12-27
---

# Phase 14 Plan 20: Legal Content Approval Summary

**Every lease this phase can write was put on paper in every region and language for the owner, who answered the gate on 2026-12-27. One real defect was found and fixed: the French documents printed masculine participles for every tenant.**

## Performance

- **Tasks:** 3 (one auto, one blocking human gate, one auto)
- **Files modified:** 4 (1 created, 3 corrected)
- **Commits:** `67a55e0` (Task 1), `2c44dd1` (Task 3)

## Task 1 outcome: the sample and self-check script

`apps/api/src/scripts/leaseSample.ts`, 1154 lines, committed in `67a55e0`. Nothing generated is tracked.

Output, verified by running it:

| Check | Observed |
|-------|----------|
| folders | 12 (`<region>/<language>`, flanders/wallonia/brussels x nl/fr/de/en) |
| lease PDFs | 108 (9 per folder: 4 lease types x on/off clauses, plus commercial) |
| key receipt PDFs | 8 (`key-receipts/`, four languages, both directions) |
| total PDFs | 116 |
| `clauses.txt` | 12, all non-empty, all 14 clause ids present in each |
| region cross-check | no two regions' `clauses.txt` byte-identical in the same language, so no region was sampled by a stand-in |
| em/en dashes in the text files | 0 |
| `grep -c "@rentular/db"` | 0: no database, no network, no `.env` |
| exit code | 0 |

The script's own assertions cover what a file listing cannot show: a void clause reaching a document, a signature anchor off the page, an anchor count not matching the signer count, a key missing from one of the four catalogues.

## Task 2 outcome: the owner gate

**Gate type:** `checkpoint:human-verify`, `gate="blocking"`.

The owner was given `REVIEW.txt` (the per-pair checklist) and `verdicts.txt` (14 clauses x 15 region/type configurations) as files, plus a digest in chat covering the three verdicts the research set against the original brief (blanket pet ban, first-year landlord exit, the Flemish student lease's void charges and void tacit renewal), the three remaining open questions, the commercial decision, the screen-text decision, and the French defect described below.

The owner's reply, verbatim, on 2026-12-27:

```
2
```
```
continue as recommended
```

Read as: option 2 for the French agreement defect (the recommended one of the three offered), and the orchestrator's stated defaults for everything else. Those defaults were spelled out in the checkpoint before the reply, so they are what "as recommended" names:

### Decisions recorded

| Item | Decision |
|------|----------|
| French gender agreement | **Option 2**: reword to the invariable constructions (see Task 3) |
| (a) landlord exit on a lifetime lease | **ship as drafted**: stays VOID |
| (b) smoking clause | **ship as drafted**: stays permitted-but-unenforceable in all three regions |
| (c) electronic originals, art. 8.20 Civil Code | **ship as drafted**: mitigated by stating the number of originals and mailing every signer the finished file |
| (d) explanatory annex | answered 2026-12-26, **ship as drafted** (not re-asked) |
| commercial lease | **ship minimal**, not switched off |
| the 55 added screen strings in `ui-additions.txt` | **ship as drafted** |

### Open approval gates

**No region/language pair was individually approved.** All twelve are recorded **NOT APPROVED**, and none was marked **hold**.

| Region | nl | fr | de | en |
|--------|----|----|----|----|
| flanders | not approved | not approved | not approved | not approved |
| wallonia | not approved | not approved | not approved | not approved |
| brussels | not approved | not approved | not approved | not approved |

What that means, per the plan's own rule: a pair marked "not approved" without "hold" changes no code and stays generatable. So every region and language can still be sent. What is on record is that **no lawyer has read any of this content, and the owner gave no per-pair sign-off.**

Plan 14-22 and the phase verification must read this table. If a pair must not reach a real tenant, it needs an explicit "hold", which makes that region's builders return `MISSING_PARTICULARS` with `lease.textNotApprovedForLanguage`. None is held today.

## Task 3 outcome: the correction

One correction to apply, and it was a defect rather than a style preference.

**What was wrong.** French past participles agree with the person they describe. A lease carries no gender for its parties (`LeaseParty` has no gender or salutation field), so the identity line printed masculine for every tenant:

```
Malgorzata Zofia Wisniewska, domicilie a Paardenmarkt 18, 2000 Antwerpen, ne le 18 avril 1992
```

Both participles needed the feminine `-e`. A francophone tenant reads this on the first line of her own lease.

**Scope was wider than first reported.** The checkpoint said "the Walloon module only". Grepping every place a party name is followed by a participle found **five** sites, not one:

| Site | File | Was |
|------|------|-----|
| Walloon residential lease | `leaseTextWallonia.ts:231,234` | `domicilie a X`, `ne le D a P` |
| Flemish student lease | `studentLeaseText.ts:321,323` | both |
| Walloon student lease | `studentLeaseText.ts:900,901` | both |
| Brussels student lease | `studentLeaseText.ts:1593` | `domicilie a X` |
| Commercial lease (all regions) | `commercialLeaseText.ts:192` | `domicilie a X` |

The first scoping only looked at the three residential region modules, which is why the student and commercial leases were missed. Worth noting as a lesson: the student lease keeps its own per-region copy blocks, so a wording property of "the Flemish lease" is not one place in the tree.

**What was applied**, the owner's option 2, taking the constructions the Flemish residential lease already used because they do not inflect:

```
domicilie a X          ->  ayant son domicile a X
ne le D a P            ->  date et lieu de naissance : D a P
```

No new field to collect, no change to the send dialog, and the three regions now word the party line the same way. The other two options were `ne(e)`/`domicilie(e)` (conventional in Belgian forms but bureaucratic) and adding a gender field (correct output, but new data and UI beyond this phase).

Brussels residential (`residant a`, `lieu et date de naissance :`) was already invariable and is untouched. Dutch (`wonend te`, `geboren op`), German (`wohnhaft in`, `geboren am`) and English do not inflect here. `indexationEmail.ts:176` keeps `au bail signe le ... et entre en vigueur le ...`, where the participles agree with `le bail`, a masculine noun, which is correct French.

**No verdict changed, no clause text changed, no catalogue changed, and nothing was put on hold**, so `leaseClauses.ts`, the three `leaseClauseText<Region>.ts` modules and the four `common.json` files were not touched by this task.

## Verification actually run

| Check | Command | Observed |
|-------|---------|----------|
| no gendered participle left on a name | `grep -rn "domicilie\|ne le " apps/api/src/services/*.ts` | only the explanatory comments and the correct `le bail signe le` |
| no test pinned the old wording | `grep -rn "domicilie\|ne le " --include=*.test.ts` | nothing |
| targeted suites | the plan's four-file `vitest run` | 4 files, 150 tests, all pass |
| full API suite | `pnpm vitest run` in `apps/api` | 143 files, 2643 tests, all pass |
| typecheck | `pnpm lint` | 4/4 successful |
| sample regenerated | `tsx src/scripts/leaseSample.ts` | exit 0, 12 folders, 116 PDFs |
| **the output, not the source** | `pdftotext` on the French leases of all three regions, residential, student and commercial | every party line now reads `ayant son domicile a ...`, `date et lieu de naissance : ...` |

The last row is the one that matters: the fix was confirmed in the rendered PDFs a tenant would receive, not only in the template strings.

## Task Commits

1. **Task 1: The sample and self-check script** - `67a55e0` (feat)
2. **Task 2: Owner approval** - no commit (gate only; the reply and the twelve decisions are recorded above)
3. **Task 3: Apply the owner's corrections** - `2c44dd1` (fix)

## Decisions Made

- The French defect was fixed at every site found, not only the one named in the checkpoint. Fixing the Walloon residential lease alone would have left a female student tenant reading the same error in three regions.
- The twelve pairs stay generatable. The owner chose the documented default rather than holding anything, so the record, not the code, is what says the content is unreviewed.
- An explanatory comment sits at each changed site saying why the wording avoids agreement, so a later contributor does not "improve" it back to `domicilie`.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] The French agreement defect reached five modules, not the one the checkpoint named**

- **Found during:** Task 3
- **Issue:** The checkpoint told the owner the defect was isolated to the Walloon French module. It was not: the student lease carries its own French copy block per region and the commercial lease a third, all with `domicilie a`.
- **Fix:** Grepped for every place a party name variable is followed by text, found and corrected all five sites in the one commit.
- **Cost if wrong:** A female tenant on a student or commercial lease would still have read the masculine form, in a document already signed.
- **Files modified:** `leaseTextWallonia.ts`, `studentLeaseText.ts`, `commercialLeaseText.ts`
- **Verification:** `pdftotext` on the regenerated French PDFs of all three regions and all five lease types
- **Committed in:** `2c44dd1`

---

**Total deviations:** 1 auto-fixed (scope of a defect wider than reported at the gate)
**Impact on plan:** None on scope. Task 3 changed only wording the owner asked to change, in more places than first counted.

## Follow-up Work

- **Open approval gates**: the twelve-pair table above. Nothing blocks on it in code; plan 14-22 must not treat a generatable pair as a reviewed one.
- **A lawyer has still read none of this.** Three verdicts contradict the original brief and three legal questions ship on Claude's reading of the statutes.
- **The annex "merge" branch** stays unimplemented, as the plan says: the official annex PDFs are not in this repo and no source names where the current per-language versions are published. Shipping as drafted means the text does not claim the annex is in the file.
