---
phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-
plan: 09
subsystem: lease document generation
tags: [belgian-lease-law, student-lease, commercial-lease, pure-services, four-languages]
requires:
  - "14-03 (LetterBlock kinds heading, article, signatureFields; layout contract)"
  - "14-04 (LeaseDocumentParams, DocumentBuildResult, listParticulars, depositCapMonths, selectPrintableClauses, clauseText)"
provides:
  - "buildStudentLease"
  - "STUDENT_LEASE, StudentLeaseContent, StudentLeaseArticle"
  - "STUDENT_TERM_OVER_TWELVE_MONTHS"
  - "buildCommercialLease"
  - "COMMERCIAL_TERM_OVER_NINE_YEARS, CommercialLeaseArticle"
affects:
  - "14-11 (assembleGeneratedDocument dispatches student and commercial here)"
  - "14-20 (owner approval of the wording; the commercial switch-off lands in buildCommercialLease)"
tech-stack:
  added: []
  patterns:
    - "pure service module with the purity contract restated in its own words (formalNoticeText.ts)"
    - "Record<LetterLanguage, Copy> of sentences plus one assembly function per region, so a language missing a sentence is a compile error"
    - "every refusal is a DocumentBuildResult code, never a warning"
key-files:
  created:
    - apps/api/src/services/studentLeaseText.ts
    - apps/api/src/services/commercialLeaseText.ts
    - apps/api/src/services/__tests__/studentLeaseText.test.ts
    - apps/api/src/services/__tests__/commercialLeaseText.test.ts
  modified: []
decisions:
  - "The student lease is its own module and imports no sentence from the residential lease modules. The three regions get three different article sequences (11, 14 and 12 articles) because the statutes differ structurally, not verbally."
  - "A Flemish student lease renders no charges article at all and never prints money.monthlyCharges: art. 60 makes the rent all-in, and the amount is folded into the rent article as the list of what may be charged on top."
  - "Brussels folds the term and both notice regimes into one article, because CBL art. 256 regulates them together and art. 218 does not list the duration separately."
  - "A Brussels student lease whose span runs past twelve months is refused with lease.studentTermOverTwelveMonths rather than silently shortened: CBL art. 256 par. 1 takes such a lease out of the student regime altogether."
  - "The commercial lease carries no region dimension. The three housing statutes do not reach it and the one regional commercial regime the research verified is Flemish and short-term, which this document does not invoke, so a per-region wording would fake a difference nobody sourced."
  - "The commercial lease states no notice period and no renewal right, and says in the document that it does not. A lease over nine years is refused with lease.commercialTermOverNineYears because it needs a notarial deed."
  - "The commercial builder still calls depositCapMonths. It returns null for a commercial lease today, so no cap is applied, and a future cap would apply without a code change."
  - "The date helper addMonths is duplicated in both modules rather than shared, so the commercial lease can be switched off or rewritten in plan 14-20 without touching the student lease."
metrics:
  duration: "~40 minutes"
  completed: 2026-12-26
  tasks: 2
  commits: 5
  files_created: 4
  lines: 2804
  tests_added: 27
---

# Phase 14 Plan 09: The student lease and the minimal commercial lease Summary

Three structurally different student leases, one per regional statute, in four languages, plus a commercial lease that states only what the research could source and refuses what it cannot.

## What was built

**`studentLeaseText.ts` (2188 lines).** `buildStudentLease` and `STUDENT_LEASE`, a region-then-language record so a missing pair is a compile error. Each region is written from its own statute, with the article it rests on in the sentence:

- **Flanders** (Vlaams Woninghuurdecreet Title 3, arts. 53 to 64), 11 articles. The rent article is an all-in rent under art. 60 and names the only four things that may be charged on top (energy, water and telecom consumption, and the second residence tax). There is no charges article and `money.monthlyCharges` is never rendered. The term article states the lease ends at its term and that art. 63 holds a tacit renewal clause not to have been written. The tenant's three art. 64 exits each get a paragraph; the landlord's article says the decree gives him none. The deposit article carries the two month cap of art. 62 par. 1 and the ban on asking for it earlier than three months before the start.
- **Wallonia** (decret du 15 mars 2018 Chapter V, arts. 76 to 84), 14 articles. Carries the art. 3 par. 1 particulars in full: the lease type as its own article, both given names and the date and place of birth per party, the common and the private charges as two separate items, the billing method, the meter arrangement with a different sentence per kind, and the PEB certificate date and performance index. The tenant's exit is art. 81 (two months notice, three months indemnity, not after 15 March, with the three statutory exceptions); the landlord has none.
- **Brussels** (Code bruxellois du Logement arts. 253 to 261 with art. 218), 12 articles. The term, the tenant's two months notice with no indemnity, the landlord's expiry-only notice and the under-three-months rule live in one article, because art. 256 regulates them together. Art. 218's own rows get their own articles: the reference rent from loyers.brussels, the charges list with its calculation basis, the quotities in the co-ownership, and the meters with their numbers and EAN codes. Registration names both MyRent and IRISrent and says an unregistered lease cannot be indexed.

The builder gates in one order and every gate refuses: `listParticulars` (plus the twelve month check), the regional deposit cap, then `selectPrintableClauses`. Clause text is looked up only for ids that come back printable.

**`commercialLeaseText.ts` (616 lines).** `buildCommercialLease`, eight articles plus the closing one, four languages, no region dimension. Parties (a company party prints its company name, registered office and enterprise number), premises, permitted activity, term, rent, charges, inventory, registration. The module's own doc comment records why it is this short: only the Flemish short-term commercial decree of 17 June 2016 and the federal registration rules were verified, the Handelshuurwet of 30 April 1951 was not, and the document would otherwise assert triennial notice rules the research could not source. The term article says in as many words that the lease sets no notice period and regulates no renewal right. A span past nine years is refused, because such a lease needs a notarial deed.

## Observed verification

Every figure below was read from a command run **in this worktree**, not in the main checkout. Each `<verify>` block in this plan hardcodes `cd /home/rob/src/rentular/source`, which is the main checkout and would have verified code this plan never touched; the equivalent commands were run from the worktree root instead.

| Check | Command | Observed |
|---|---|---|
| Student tests | `pnpm --filter @rentular/api exec vitest run src/services/__tests__/studentLeaseText.test.ts` | 18 passed |
| Commercial tests | `... vitest run src/services/__tests__/commercialLeaseText.test.ts` | 9 passed |
| Both plus the i18n suite | `... vitest run studentLeaseText.test.ts commercialLeaseText.test.ts src/__tests__/i18n-completeness.test.ts` | 3 files, 55 passed |
| Whole api suite | `pnpm --filter @rentular/api exec vitest run` | 129 files, 2131 passed |
| Lint | `pnpm --filter @rentular/api lint` (`tsc --noEmit`) | exit 0, no output |
| No residential module imported | `grep -c "leaseTextFlanders\|leaseTextWallonia\|leaseTextBrussels" studentLeaseText.ts` | 0 |
| Dashes | `grep -cP '[\x{2014}\x{2013}]'` on both modules and both tests | 0 for each |
| Purity | `grep -c "@rentular/db\|pdfkit"` on both modules | 0 for each |
| No clock, no locale formatting | `grep -c "new Date()"`, `grep -c toLocale` on `studentLeaseText.ts` | 0 and 0 |
| Banned wording | `grep -ciE "qualified\|gekwalificeerd\|qualifi[ée]e?\|qualifiziert"` on both modules | 0 for each |
| Clause gate present | `grep -c selectPrintableClauses studentLeaseText.ts` | 3 |
| Article sequences | `tsx` script reading `STUDENT_LEASE[region].nl.articles(...)` | flanders 11, wallonia 14, brussels 12 |

RED was observed before each GREEN: both test commits were run and reported `Cannot find module` for the module under test before the implementation landed.

## Must-have truths, each as an observed test

- **A student lease is built by its own module with its own content, its own termination grounds and no tacit renewal, and differs structurally per region.** The article title sequences of the three regions are pairwise different in all four languages, and their lengths are pairwise different too (11, 14, 12), which is asserted rather than eyeballed. `grep` proves no residential module is imported.
- **A Flemish student lease carries an all-in rent and no separate charges provision.** With `monthlyCharges` 150, no article title in any of the four languages names the charges and the text does not contain `formatEur(150)` anywhere, while it does contain the rent. The billing method is never asked: the same params with `chargesType: null` build.
- **A commercial lease is a minimal document that offers no optional clause.** Any selected id comes back `CLAUSE_VOID` in all three regions. The four languages carry none of "three months", "drie maanden", "trois mois", "drei Monate", and each carries the sentence that says the lease fixes no notice period.
- **Refusals, not warnings.** `MISSING_PARTICULARS` is asserted key by key: `tenant-0.domicile` and `tenant-0.secondGivenName` in Flanders and Wallonia, `premises.metersKind` in Wallonia and Brussels, `money.chargesType` in Wallonia and Brussels but never in Flanders, `money.chargesCommon` and `money.chargesPrivate` as two separate Walloon items, `money.chargesBreakdown`, `money.quotities` and `money.referenceRent` in Brussels, `premises.epcCertificateDate` in Wallonia, `premises.permittedActivity` on a commercial lease, plus `lease.studentTermOverTwelveMonths` and `lease.commercialTermOverNineYears`. `DEPOSIT_OVER_CAP` with `capMonths: 2` is asserted for Flanders and Wallonia.
- **No text claims the explanatory annex is in the signed file.** For Wallonia and Brussels the annex article is looked up by its own title and checked, per language, against a list of the phrases the module could plausibly have used ("gevoegd bij", "maakt deel uit", "annexée au présent", "fait partie intégrante", "beigefügt", "Bestandteil dieses", "attached to this", "forms part of", and others). All four languages instead say the annex is not contained in this electronic document and that the landlord hands it over separately.
- **Output is deterministic.** Two calls with the same params are deeply equal, in all three regions.

## Deviations from Plan

### Auto-fixed issues

**1. [Rule 1 - Bug] French and German shipped without accents on the first pass**

- **Found during:** Task 1
- **Issue:** The first draft of `studentLeaseText.ts` was written in ASCII transliteration ("Bail etudiant", "du decret flamand", "spaetestens"). The existing clause modules from plan 04 use proper orthography, so the optional clauses and the lease body would have been rendered side by side in one PDF with and without accents, and a Belgian legal document in French without accents reads as broken.
- **Fix:** A one-off script rewrote the French and German copy blocks with proper orthography, then every French and German string was read back line by line. Six words the script got grammatically wrong were corrected by hand ("l'annexé" back to "l'annexe", "le Gouvernement flamand publié" back to "publie", "être donne" to "être donné", "être résilie" to "être résilié", "s'eleve" to "s'élève", "lui-meme" to "lui-même").
- **Cost if wrong:** A wrong accent in a signed lease is cosmetic, but a wrong verb form ("publié" for "publie") changes a sentence's grammar in a document the owner is about to approve. Every French and German sentence was therefore read back in full, not sampled.
- **Files modified:** `apps/api/src/services/studentLeaseText.ts`
- **Commit:** `bc3f245`

**2. [Rule 1 - Bug] Dutch diaereses missing**

- **Found during:** End of task 2
- **Issue:** "Beeindiging", "beeindigen", "geindexeerd", "officiele" and the French "notariele" were spelled without the diaeresis. Two of them are article titles, so they would have been printed as headings in a signed document.
- **Fix:** Corrected in both modules. The tests look the annex article up by the content record's own title rather than by a literal, so the change did not need a test edit.
- **Cost if wrong:** Cosmetic, but visible: it is a heading on page one of a contract.
- **Files modified:** both modules
- **Commit:** `1d05498`

### Assumption Drift (advisory)

**1. The commercial lease has no region dimension**

- **Found during:** Task 2
- **Planned:** The plan says "four languages" for the commercial module and does not say whether the content is keyed by region. The first behavior bullet reads "for each region and language", which could be read either way.
- **Actual:** `COMMERCIAL_LEASE_COPY` is a `Record<LetterLanguage, CommercialLeaseCopy>` with no region key. `buildCommercialLease` still takes the region in its params and passes it to `listParticulars` and `selectPrintableClauses`, so every region builds and is tested, but the words are the same in all three.
- **Why:** The document deliberately states nothing regional. The three housing statutes do not reach a commercial lease, and the only regional commercial regime the research verified is the Flemish short-term decree, which this document does not invoke. Three identical copies would have implied a sourced difference.
- **Cost if wrong:** Low and cheap to undo. If the owner later wants a Flemish short-term variant, the copy record gains a region key and the builder picks on `params.region`; nothing else changes. The test already loops over all three regions, so a region split would be caught immediately.

**2. `addMonths` is duplicated rather than shared**

- **Found during:** Task 2
- **Planned:** Not addressed. Both the Brussels twelve month check and the commercial nine year check need the same date arithmetic.
- **Actual:** A twelve-line `addMonths` plus `termExceedsMonths` lives in both modules, with a comment in the commercial copy saying why.
- **Why:** The plan's `files_modified` names four files and no shared helper module, and plan 14-20 may switch the commercial lease off entirely. Keeping the two documents independent was worth twelve duplicated lines; adding a fifth file or importing a student-lease helper into the commercial module would both have been worse.
- **Cost if wrong:** Low. If a third caller appears, the function moves to a shared pure module and both copies go.

**3. Sixteen behavior bullets became eighteen `it` blocks in the student test**

- **Found during:** Task 1
- **Planned:** One `it` per behavior bullet.
- **Actual:** 18 tests for 16 bullets. The extra two are the determinism assertion (which plan 08 asks for on the residential builder and which costs nothing here) and the split of the Brussels meter numbers out of the meter bullet.
- **Cost if wrong:** None. No bullet lost its test.

## Known Stubs

None. Every article of every region renders from the params it is given, and nothing is hardcoded to an empty value. The wording itself is a draft awaiting owner approval in plan 14-20, which the plan records as the expected state rather than as a stub.

## Threat Flags

None. Both modules are pure: no network endpoint, no auth path, no file access, no schema change. The threats in this plan's register (T-14-46 to T-14-50) are all mitigated and asserted:

| Threat | Mitigation as built |
|---|---|
| T-14-46 student lease built from residential text | separate module, `grep` asserts no residential import, article title sequences differ per region by test in all four languages |
| T-14-47 Flemish separate charges provision | no charges article, no `formatEur(monthlyCharges)` in the text, asserted with charges set to 150 |
| T-14-48 tacit renewal on a Flemish student lease | `CLAUSE_VOID` refusal plus an explicit no-renewal sentence citing art. 63 |
| T-14-49 commercial lease asserting unverified termination rules | minimal text, the four notice-period phrases asserted absent, the silence stated in the document |
| T-14-50 commercial lease over nine years as a private deed | refused with `lease.commercialTermOverNineYears`, asserted with the nine-years-to-the-day boundary building |

T-14-51 (wrong wording reaching a real tenant) stays transferred to the owner approval in plan 14-20, as planned.

## What the next plans need from this one

- **Plan 14-11** dispatches `student` to `buildStudentLease` and `commercial` to `buildCommercialLease`, and unwraps the same `DocumentBuildResult` as plan 08's residential builder. Two refusal keys are new and are not descriptor keys, so a client rendering `missing` as a list of questions has to handle them as messages: `lease.studentTermOverTwelveMonths` and `lease.commercialTermOverNineYears`.
- **Plan 14-18** needs message catalogue entries for those two keys.
- **Plan 14-20** reads `STUDENT_LEASE[region][language]` for the wording, and switching the commercial lease off is a change to `buildCommercialLease` alone.

## Self-Check: PASSED

All four files exist on disk and are tracked by git. All five commits of this plan (`e0bf2aa`, `bc3f245`, `717f9eb`, `63c2d38`, `1d05498`) resolve in `git log --all`. The deletion check reported no deletions on any of the five.
