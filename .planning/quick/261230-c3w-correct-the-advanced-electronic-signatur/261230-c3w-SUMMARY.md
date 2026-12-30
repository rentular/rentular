---
phase: quick-261230-c3w
plan: 01
subsystem: documents
tags: [signing, holosign, eidas, i18n, copy, vitest]

# Dependency graph
requires:
  - phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt
    provides: the generated lease, key receipt and signature page copy, and the signing test suite
provides:
  - Generated leases, key receipts and signature pages that name a plain electronic signature and claim no eIDAS tier
  - signing.signatureType in nl, fr, de and en saying the same, byte-identical to the signature page footer
  - An ADVANCED_WORDING guard in two test files that fails if the claim is pasted back
  - SIG-08 corrected to ban the advanced claim alongside the qualified one
affects: [phase 14 remaining steps, any future signing copy, 14-PROVIDER-FACTS correction]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Negative wording guards beside the existing BANNED_WORDING regex, scoped to the strings that make the claim"

key-files:
  created: []
  modified:
    - apps/api/src/services/leaseText.ts
    - apps/api/src/services/commercialLeaseText.ts
    - apps/api/src/services/studentLeaseText.ts
    - apps/api/src/services/keyReceiptText.ts
    - apps/api/src/services/signaturePageText.ts
    - apps/web/messages/nl/common.json
    - apps/web/messages/fr/common.json
    - apps/web/messages/de/common.json
    - apps/web/messages/en/common.json
    - apps/api/src/services/__tests__/leaseText.test.ts
    - apps/api/src/services/__tests__/signingTexts.test.ts
    - apps/api/src/lib/__tests__/holosignUpload.test.ts
    - .planning/REQUIREMENTS.md

key-decisions:
  - "The replacement names no tier at all, not 'simple' or 'ordinary' (D-01)"
  - "The 910/2014 citation is dropped rather than retargeted at art. 3(10) or 25"
  - "The advanced-wording guard in leaseText.test.ts is scoped to the closing article, because a full lease legitimately says 'une avance' about charges"
  - "The French guard matches the feminine participle avanc[ee]e, not the bare stem avanc, so the three legitimate 'avance' hits survive"

patterns-established:
  - "ADVANCED_WORDING: a negative regex guard mirroring BANNED_WORDING, verified by mutation rather than assumed"

requirements-completed: [SIG-08]

# Metrics
duration: 9min
completed: 2026-12-30
---

# Quick Task 261230-c3w: Signature-characterisation correction Summary

**Thirty-two generated-document and UI strings now say "electronic signature" with no eIDAS tier and no Regulation (EU) No 910/2014 citation, with a mutation-verified regex guard in two test files stopping the advanced claim from coming back.**

## Performance

- **Duration:** 9 min
- **Started:** 2026-12-30T15:34:08Z
- **Completed:** 2026-12-30T15:43:30Z
- **Tasks:** 2
- **Files modified:** 13

## Accomplishments

- All 32 strings reworded to the locked plain term per language: 4 residential closings, 4 commercial, 12 student, 4 key receipt, 4 signature page footers, 4 catalogue `signing.signatureType` values. The count breaks down exactly as the plan specified.
- The four residential closings lost the 910/2014 citation and kept their subject and their statement of the number of originals, which Brussels Housing Code art. 218 requires.
- The SHA-256 certificate-of-completion and audit-trail descriptors survive in all eight footer and catalogue strings, and the footer constants parse byte-identical to the catalogue values in all four languages (checked by script, not by eye).
- The `ADVANCED` map that positively asserted each footer carried its language's word for advanced is gone, replaced by an `ADVANCED_WORDING` regex the strings must not match. `BANNED_WORDING`, the guard against the qualified claim, is unchanged in both files.
- SIG-08 bans both claims.

## Task Commits

1. **Task 1: Reword the 32 strings, the leaseText doc comment and SIG-08** - `a009046` (fix)
2. **Task 2: Bring the three test files in line and add the advanced-wording guard** - `b1450b6` (test)

## Files Created/Modified

- `apps/api/src/services/leaseText.ts` - 4 residential closings without the level word or the citation; the doc comment at lines 80-82 now says the closing states no level and cites no regulation, and why
- `apps/api/src/services/commercialLeaseText.ts` - 4 closing paragraphs
- `apps/api/src/services/studentLeaseText.ts` - 12 closing paragraphs, three regions by four languages
- `apps/api/src/services/keyReceiptText.ts` - 4 closings, `\u` escapes preserved
- `apps/api/src/services/signaturePageText.ts` - 4 footers, `\u` escapes preserved, SHA-256 and audit trail intact
- `apps/web/messages/{nl,fr,de,en}/common.json` - `signing.signatureType`, literal accents preserved
- `apps/api/src/services/__tests__/signingTexts.test.ts` - `ADVANCED` map out, `ADVANCED_WORDING` guard in, footer pinned to SHA-256, test renamed
- `apps/api/src/services/__tests__/leaseText.test.ts` - `ADVANCED_WORDING` declared beside `BANNED_WORDING`; the closing test keeps the originals-count assertion and gains two negatives; test renamed
- `apps/api/src/lib/__tests__/holosignUpload.test.ts` - footer fixture follows the copy
- `.planning/REQUIREMENTS.md` - SIG-08

## Decisions Made

None beyond the locked ones. D-06 and D-07, both marked as discretion in CONTEXT.md and both taken in the plan, were implemented as written.

## Verification: what was actually run, and what it printed

1. **Mandated suite, from the worktree's `apps/api`** (`vitest run` on leaseText, signingTexts, holosignUpload, commercialLeaseText, studentLeaseText, keyReceiptText): **6 files passed, 129 tests passed**. The vitest banner confirmed `RUN v4.1.2 .../worktrees/agent-a22dbe078b7180f5d/apps/api`, so `signingTexts.test.ts` read this worktree's catalogues through `process.cwd()`, not the main checkout's.
2. **Full API suite** (`vitest run`, no filter): **146 files passed, 2684 tests passed**. Run to catch any other test pinning the old wording. None did.
3. **`tsc --noEmit` in `apps/api`**: exit 0, no output. `LetterLanguage` is still used in `signingTexts.test.ts` at four sites, so the import stayed.
4. **Advanced-wording grep over `apps` and `packages`**, case-insensitive, `__tests__` excluded: no output, exit 1. Inside `__tests__`, the same grep matches only the two `ADVANCED_WORDING` declarations, as the plan allows.
5. **910/2014 across `apps` and `packages`**: one hit, `leaseText.test.ts:533`, which is the new `not.toContain` negative. No positive assertion and no shipped string.
6. **Footer against catalogue**, by script parsing both and comparing: nl, fr, de, en all MATCH.
7. **Dash check** on every added line of the full diff: no U+2013 or U+2014.
8. **`git diff --stat` against the base**: exactly the 13 files in `files_modified`. `14-PROVIDER-FACTS.md` is not among them.
9. **Legitimate hits preserved**: `studentLeaseText.ts:966` ("une avance décomptée"), `fr/common.json:986` and `:2328` ("à l'avance"), and `holosignConnect.ts:510` ("could not be advanced") are all untouched.

### The guards were proved, not assumed

Rather than trust that `ADVANCED_WORDING` would fire, I temporarily reintroduced the old nl footer and the old nl residential closing, re-ran the two test files, and watched **3 tests fail** with the expected messages (`nl claims a signature level Holosign does not reach: Geavanceerde elektronische handtekening, met een SHA-256-...` and `expected ... not to contain '910/2014'`). I then restored both files with `git checkout --` on those two paths and re-ran: 3 files, 91 tests passing. The mutation was never committed; the diff after restoring showed only the three test files.

## Deviations from Plan

### Auto-fixed Issues

None. No bug, missing-critical or blocking issue surfaced; the plan was executable as written.

### Plan gate that is wrong, reported rather than worked around

**1. Task 2's `grep -rnE 'toContain\("910/2014"\)'` gate cannot pass a correct implementation**
- **Found during:** Task 2 verification
- **Issue:** The gate's pattern matches `expect(closing).not.toContain("910/2014")` as a substring, and that negative assertion is exactly what D-04 and verification item 3 of the same plan require. The gate is self-contradictory, not a signal that the code is wrong.
- **What I did:** Did not weaken the test to satisfy the gate. Ran the substantive check instead: no *positive* `toContain("910/2014")` anywhere in `apps/api/src` (exit 1, no output), and only the one negative assertion mentions the citation at all. Reported here instead of silently reporting the gate as green.
- **Cost if wrong:** If the intent had really been to drop the citation from the test entirely, the suite would no longer pin that the citation stays out, so a future paste could restore it unnoticed. The negative assertion is strictly stronger, so the risk runs the other way.

### Environment work, not a code change

**2. The worktree had no `node_modules`, so no test could run in it**
- **Found during:** Task 1 verification (prettier), before any test ran
- **Issue:** `pnpm exec` failed with `ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL`. The plan's verify commands are written as `cd /home/rob/src/rentular/source/...`, the main checkout, which would have tested the unmodified files and reported a false pass.
- **What I did:** Symlinked the main checkout's `node_modules` into the worktree at the root, `apps/api`, `apps/web`, `packages/db` and `packages/shared`, ran everything with the worktree as cwd, then removed the symlinks. `git status` is clean and the main checkout's `node_modules` are intact. Nothing was committed.
- **Cost if wrong:** A symlinked workspace resolves `@rentular/*` to the main checkout's `packages/`. This task changed nothing under `packages/`, so the resolution is equivalent. If a future task touches `packages/`, this shortcut would mask the change and a real `pnpm install` in the worktree would be needed.

---

**Total deviations:** 0 auto-fixed. 1 plan-gate defect reported, 1 environment workaround.
**Impact on plan:** None on scope. All 32 strings and all three test files are as the plan specified.

## Assumption Drift (advisory)

**1. Prettier is not a gate on this repo, and these files are not prettier-clean**
- **Found during:** Task 1
- **Planned:** Nothing in the plan said anything about formatting, which implicitly assumes the shortened strings keep the files clean.
- **Actual:** There is no `.prettierrc` anywhere, so prettier runs at the default 80-column width, and `keyReceiptText.ts`, `signaturePageText.ts` and `leaseText.ts` already failed `prettier --check` at the base commit. I confirmed this by checking out the base copies into the tree (so the same config applies) and diffing prettier's output: the differences are in a deposit-cap expression, several arrow-function bodies and a `.map().filter().join()` chain, none of them near a signature string.
- **Why:** The repo has drifted from `pnpm format`, probably across a prettier version change.
- **What I did:** Left formatting alone, per the scope boundary. I verified that prettier's output differs from my files only at those pre-existing sites, so my edits introduce no new drift. Running `--write` would have reformatted a dozen unrelated lines into the signature-correction commit.
- **Cost if wrong:** If someone later runs `pnpm format`, it will produce a large unrelated diff. That was already true before this task.

**2. Four of the reworded strings are short enough that prettier's default width would now collapse them onto one line**
- **Found during:** Task 1
- **Planned:** The plan gave target sentences without saying how they should be laid out.
- **Actual:** I kept each string on the continuation line its predecessor occupied, matching the file's existing shape, rather than joining it to its key.
- **Why:** Consistency with the neighbouring entries in the same record beats satisfying a formatter the repo does not currently satisfy.
- **Cost if wrong:** Cosmetic only. A future `pnpm format` would join them.

## Issues Encountered

None. The catalogue-to-footer equality held on the first run, which the plan flagged as the likeliest failure.

## Known Stubs

None.

## Threat Flags

None. No endpoint, input, dependency or data flow changed. T-c3w-01 is mitigated by the Task 1 rewording and T-c3w-02 by the Task 2 guard, which was mutation-tested as described above.

## User Setup Required

None.

## Next Phase Readiness

- The shipped copy and SIG-08 now agree with each other and with what the Holosign flow actually delivers.
- **Still inconsistent, deliberately out of scope:** `.planning/phases/14-.../14-PROVIDER-FACTS.md` still carries the original claim under "What the signature legally is". It is the source the strings were written from, and the owner is correcting it separately. Until that lands, the repo asserts the advanced tier in one place and denies it everywhere else.
- The per-page-footer sentence, also named out of scope, was not examined.

---
*Quick task: 261230-c3w*
*Completed: 2026-12-30*

## Self-Check: PASSED

All listed files exist on disk and both task commits (`a009046`, `b1450b6`) are present in the log. No dash characters in this summary.

## Follow-up after review: the clauses were tautological

Removing the level word left 24 of the 32 strings saying the same thing twice:
"The parties sign this agreement electronically with an electronic signature", and the
same construction in nl, fr and de. The 8 signature-page and catalogue strings are noun
phrases and were unaffected.

The owner chose to drop the redundant half rather than keep the signature named or
restate the mechanism. Each clause keeps its subject and loses the restatement:

| Language | Residential closing clause |
|---|---|
| nl | De partijen ondertekenen deze overeenkomst elektronisch. |
| fr | Les parties signent le present contrat par voie electronique. |
| de | Die Parteien unterzeichnen diesen Vertrag elektronisch. |
| en | The parties sign this agreement electronically. |

Commit `02e296f`, 4 files, 24 strings. Verified in the main checkout rather than a
worktree: full API suite 146 files and 2684 tests passed, `tsc --noEmit` exit 0, no
en-dash or em-dash on any added line. Accent storage style was preserved per file, so
`keyReceiptText.ts` keeps its `\u00e7` and `\u00e9` escapes while `leaseText.ts` keeps
its literal accents.
