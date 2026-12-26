---
phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-
plan: 03
subsystem: pdf-rendering
tags: [pdf, pdfkit, signing, geometry, holosign]
requires: []
provides:
  - "LetterBlock kinds: heading, article, signatureFields"
  - "LetterDocument.layout: letter | contract"
  - "pdfLetter.PAGE_WIDTH"
  - "pdfLetter.SignatureAnchor"
  - "pdfLetter.renderSignableLetterPdf"
  - "pdfLetter.renderSignaturePagePdf"
  - "pdfLetter.SignaturePageContent"
  - "holosignAnchors.SignatureField"
  - "holosignAnchors.holosignFieldsFrom"
  - "holosignAnchors.assertFieldsWithinPage"
  - "holosignAnchors.shiftAnchorPages"
affects:
  - apps/api/src/services/formalNoticeText.ts
tech-stack:
  added: []
  patterns:
    - "anchors are collected during the draw pass that produces the bytes, never recomputed afterwards"
    - "a percentage carries its denominator: SignatureAnchor ships the page size it was measured against"
key-files:
  created:
    - apps/api/src/lib/holosignAnchors.ts
    - apps/api/src/lib/__tests__/holosignAnchors.test.ts
  modified:
    - apps/api/src/lib/pdfLetter.ts
    - apps/api/src/lib/letterDocument.ts
    - apps/api/src/lib/__tests__/pdfLetter.test.ts
    - apps/api/src/services/formalNoticeText.ts
decisions:
  - "A second entry point rather than a changed return type: renderLetterPdf keeps its body and its bare Buffer, because one of its four call sites ends in a court file"
  - "Signature field geometry divides by the page size carried on the anchor, never by a module constant, so a field can only describe the pass that drew it"
  - "renderSignaturePagePdf is self-contained and derives its geometry from the given page size, so a non-A4 uploaded document still places correctly"
  - "A heading at level 1 is centred; level 2 is left aligned (the plan left the typography open)"
metrics:
  duration: ~15 min
  completed: 2026-12-26
  tasks: 2
  files: 6
  tests_added: 16
---

# Phase 14 Plan 03: Contract blocks and signature anchors Summary

Two new render entry points return the signature boxes they drew, and a conversion
module turns those anchors into signing-provider percentages that cannot be derived
from anything else.

## What Was Built

**Task 1, commits `53848a8` (RED) and `375660c` (GREEN)**

- `letterDocument.ts`: three new `LetterBlock` members (`heading`, `article`,
  `signatureFields`) and an optional `layout?: "letter" | "contract"` on
  `LetterDocument`. The four existing members are untouched.
- `pdfLetter.ts`: `export const PAGE_WIDTH = 595.28` beside `PAGE_HEIGHT`, the
  `SignatureAnchor` interface, drawers `drawHeading`, `drawArticle` and
  `drawSignatureFields`, and the three new cases of the exhaustive `drawBlock`
  switch. Every string still goes through the single `draw()` helper, so NFC
  normalisation stays in one place: `grep -c "doc.text("` is 2 before and after.
- `drawLetter` takes an optional anchor collector and, in the contract layout,
  skips the postal blocks, the address window, the date line and the subject,
  starting the body at the top margin.
- `renderSignableLetterPdf` returns `{ bytes, anchors, pageCount }`, with the page
  count read from `bufferedPageRange()` before `doc.end()`. `renderLetterPdf` keeps
  its body and its bare `Buffer` return.
- `renderSignaturePagePdf` is a self-contained single-page drawer for the upload
  path: its own `PDFDocument` at `opts.size`, the same two Liberation Sans fonts,
  content width derived from the given page width, and anchors carrying the real
  page size. A size under 300 points on either side falls back to A4.

**Task 2, commits `a8aa56e` (RED) and `3da348d` (GREEN)**

- `holosignAnchors.ts`: `holosignFieldsFrom` divides by the anchor's own
  `pageWidthPt` / `pageHeightPt`, multiplies by 100 and rounds to two decimals, with
  `page` copied through unchanged (already 1-based) and no import of page constants.
  `assertFieldsWithinPage` refuses a value still in points, a box past an edge, page
  0, a fractional page, a page the document does not have, two overlapping boxes for
  one signer on one page, and an empty field list, naming the signer and the value in
  the message. `shiftAnchorPages` moves anchors by whole pages for the append path.
- Header comment records the mismatch the send service has to respect: field pages
  are 1-based, signer order is 0-based.

## Verification Results (observed, not inferred)

Run from the worktree root, not from `/home/rob/src/rentular/source` (see deviation 2).

| Command | Observed |
|---|---|
| `pnpm --filter @rentular/api exec vitest run src/lib/__tests__/pdfLetter.test.ts src/lib/__tests__/holosignAnchors.test.ts` | 2 files passed, 36 tests passed |
| `pnpm --filter @rentular/api lint` (`tsc --noEmit`) | exit 0, no output |
| `pnpm --filter @rentular/api test` (whole suite) | 121 files passed, 1939 tests passed |
| `grep -c "export const PAGE_WIDTH = 595.28" apps/api/src/lib/pdfLetter.ts` | 1 |
| `grep -c "doc.text(" apps/api/src/lib/pdfLetter.ts` | 2, same as `HEAD` before the task |
| `grep -c "595\|841" apps/api/src/lib/holosignAnchors.ts` | 0 |
| `grep -c 'from "./holosign"' apps/api/src/lib/holosignAnchors.ts` | 0 |
| `grep -cP '[\x{2014}\x{2013}]'` on the four touched source files | 0 each |
| `git diff --stat` against the plan's untouchable files | `formalNotice.ts`, `paymentFollowUp.ts`, `scripts/formalNoticeSample.ts` all absent from the diff |

The RED step was real in both tasks: 8 new tests failed with
`renderSignableLetterPdf is not a function` while the 20 pre-existing tests in the
same file passed, and the `holosignAnchors.test.ts` file failed to import at all
before the module existed.

The page-2 case is checked against the produced bytes, not asserted in the
abstract: a six-article contract reports `pageCount === 2`, `countPages` of the
uncompressed bytes is also 2, and both anchors report `page === 2`, which is what
proves the signature block moved as a whole rather than split.

`pdftotext` is present at `/usr/bin/pdftotext`, so the non-Latin-1 signer test ran
rather than skipped: a name passed in as NFD comes back out of the extracted text in
NFC form.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] `blockText` in `formalNoticeText.ts` needed the three new cases**

- **Found during:** Task 1, first `tsc --noEmit` after extending the union
- **Issue:** `LetterBlock` is matched by a second exhaustive switch,
  `blockText` at `formalNoticeText.ts:345`, which renders the plain-text copy stored
  as proof of what was sent. Adding union members broke the build with TS2366.
  The plan named only `pdfLetter.ts`'s `drawBlock` switch.
- **Fix:** Added `heading`, `article` and `signatureFields` cases that flatten to
  text. Formal notices never contain these blocks, so no existing stored body
  changes; `formalNoticeText.test.ts` and `formalNotice.test.ts` stay green.
- **Cost if wrong:** a contract's stored plain-text copy would omit a section; the
  drawn PDF, which is the legal artefact, is unaffected.
- **Files modified:** `apps/api/src/services/formalNoticeText.ts`
- **Commit:** `375660c`

**2. [Rule 3 - Blocking] Verification was run from the worktree, not the path in `<verify>`**

- **Found during:** Task 1
- **Issue:** Both `<verify>` blocks begin `cd /home/rob/src/rentular/source`, which
  is the main checkout. Running them there would have tested code this plan never
  touched and reported a false pass.
- **Fix:** Ran the identical commands from the worktree root. `node_modules` was
  symlinked from the main checkout per the parallel-executor protocol and the
  symlinks were kept out of every commit (`git status` verified before each).
- **Cost if wrong:** a green report about the wrong tree; nothing in the product.
- **Files modified:** none
- **Commit:** n/a

**3. [Rule 2 - Missing guard] `renderSignaturePagePdf` refuses a signer list that cannot fit one page**

- **Found during:** Task 2 design of the single-page guarantee
- **Issue:** The plan requires one page, but with many signers on a small page the
  rows would either spill onto a second page or produce a zero or negative box
  height, which is a field the provider would reject or, worse, accept at the wrong
  place.
- **Fix:** Rows share the space left after the title, intro and footer and shrink to
  at most `SIGNATURE_HEIGHT`; if the resulting box height is not positive the
  function throws an Error naming the signer count and the page size. Combined with
  the under-300-point fallback to A4 this closes T-14-16.
- **Cost if wrong:** a bounded upload with an unusual signer count fails loudly at
  render time instead of producing a mislaid signature field.
- **Files modified:** `apps/api/src/lib/pdfLetter.ts`
- **Commit:** `375660c`

**4. [Rule 2 - Missing functionality] `rule()` gained an optional right edge**

- **Found during:** Task 1
- **Issue:** The existing `rule()` always spans the full content width. A signature
  line under a 200 point box has to stop at the box.
- **Fix:** `rule(doc, y, right = CONTENT_RIGHT)`. Both existing callers are
  unchanged in behaviour.
- **Cost if wrong:** cosmetic only, a line of the wrong length.
- **Files modified:** `apps/api/src/lib/pdfLetter.ts`
- **Commit:** `375660c`

### Assumption Drift (advisory)

**1. The `doc.text(` acceptance criterion counts two calls, not one**

- **Found during:** Task 1 acceptance check
- **Planned:** `grep -c "doc.text(" apps/api/src/lib/pdfLetter.ts` "equals the count
  before this task (the single call inside `draw`)".
- **Actual:** the pre-existing count is 2. `drawPageNumbers` writes the page footer
  with `doc.text` directly, because it deliberately writes inside the bottom margin.
  The criterion as a before-and-after comparison holds (2 before, 2 after); only its
  parenthetical was wrong.
- **Why:** the plan's prose assumed `draw()` was the only `doc.text` caller.
- **Cost if wrong:** none. The intent, that no new drawer bypasses the NFC helper,
  is satisfied and verified.

**2. Signature row height is pinned to `SIGNATURE_HEIGHT` on both sides of the check**

- **Found during:** Task 1
- **Planned:** reserve the whole block through `ensureSpace`, each row
  `SIGNATURE_HEIGHT` tall.
- **Actual:** the row's drawn content is about 84 points, but `doc.y` is advanced to
  `rowTop + SIGNATURE_HEIGHT` so the reservation and the layout use the same number.
  A per-row `ensureSpace(SIGNATURE_HEIGHT)` sits behind it as a safety net for a
  block taller than any page, and by construction never fires once the block-level
  reservation succeeded.
- **Why:** mixing a measured row height with a reserved one would make the per-row
  guard break a block the block-level reservation had just kept together.
- **Cost if wrong:** a signature block could split across pages, which the page-2
  test would catch.

## Threat Mitigations Applied

| Threat ID | How |
|---|---|
| T-14-13 | Fields derive only from anchors of the same pass; `assertFieldsWithinPage` checks range, page existence, page integrality and per-signer overlap; the first test in `holosignAnchors.test.ts` ties the page numbers to `countPages` of the produced bytes |
| T-14-14 | Every new drawer calls `draw()`, so NFC normalisation is unchanged and single-sourced; an NFD signer name is asserted precomposed in the `pdftotext` output |
| T-14-15 | `renderLetterPdf` body and return type unchanged; its seven call sites in the test file, `formalNotice.test.ts` (90 tests) and `formalNoticeText.test.ts` all pass |
| T-14-16 | A size under 300 points on either side falls back to A4, and a signer list that cannot fit one page throws rather than drawing a degenerate box |

## Known Stubs

None. Both entry points and the conversion module are complete and used by their
own tests; plans 08 to 11 and 15 are the first production callers.

## Threat Flags

None. This plan adds no network surface, no route, no storage and no new
dependency.

## Self-Check: PASSED

- `apps/api/src/lib/holosignAnchors.ts` FOUND
- `apps/api/src/lib/__tests__/holosignAnchors.test.ts` FOUND
- `apps/api/src/lib/pdfLetter.ts` FOUND (modified)
- `apps/api/src/lib/letterDocument.ts` FOUND (modified)
- `apps/api/src/lib/__tests__/pdfLetter.test.ts` FOUND (modified)
- `apps/api/src/services/formalNoticeText.ts` FOUND (modified)
- commits `53848a8`, `375660c`, `a8aa56e`, `3da348d` FOUND in `git log`

## TDD Gate Compliance

Both tasks ran RED then GREEN with the RED failure observed. No REFACTOR commit was
needed. Gate sequence in `git log`: `test(14-03)` then `feat(14-03)`, twice.
