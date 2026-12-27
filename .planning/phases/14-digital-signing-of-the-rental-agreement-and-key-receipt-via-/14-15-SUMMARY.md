---
phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-
plan: 15
subsystem: api
tags: [holosign, signing, upload, multipart, pdf-lib, bodyLimit, csrf, idor]

# Dependency graph
requires:
  - "14-03 renderSignaturePagePdf, shiftAnchorPages, holosignFieldsFrom, assertFieldsWithinPage"
  - "14-10 buildSignaturePageContent"
  - "14-11 authoriseLease, createAndSend, leaseSigningRouter, the outcome to status mapping"
  - "14-14 pdf-lib 1.17.1 and the three upload fixtures"
provides:
  - "POST /api/v1/leases/:id/signing/agreement/upload, the first multipart route in this API"
  - "lib/holosignUpload.ts: inspectUploadedPdf, appendSignaturePage, MULTIPART_MAX"
  - "documentName exported from services/leaseDocument.ts"
affects:
  - "14-16 mounts the router that now carries the upload route"
  - "14-18 the send dialog that will post to it"
  - "the reconciler, which reads propertyLabel flat out of an uploaded row's inputs"

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "bodyLimit on the Content-Length before the access check, access check before formData()"
    - "Magic bytes and size decided before the third-party parser is reached"
    - "Zero-call assertions on every refusal path, the 431f8c2 IDOR property"
    - "Test-local patch of Request.prototype.formData to count parses across bodyLimit's stream swap"

key-files:
  created:
    - apps/api/src/lib/holosignUpload.ts
    - apps/api/src/lib/__tests__/holosignUpload.test.ts
    - apps/api/src/routes/__tests__/leaseDocumentUpload.test.ts
  modified:
    - apps/api/src/routes/leaseSigning.ts
    - apps/api/src/services/leaseDocument.ts

key-decisions:
  - "documentName exported from services/leaseDocument.ts rather than copied into the route, so the CR/LF strip and the 120 character cap exist once"
  - "The merged page count is read back from pdf-lib after addPage, never the uploaded count plus one and never the highest anchor page"
  - "The declared MIME type of the part is never consulted; only the first five bytes and the parse decide"
  - "No ignoreEncryption, and the word appears nowhere in the source, including in a comment arguing against it"

requirements-completed: [SIG-12, SIG-04]

# Metrics
duration: 17min
completed: 2026-12-27
---

# Phase 14 Plan 15: The Uploaded Agreement Summary

**A landlord's own agreement PDF goes out for signature with a Rentular-drawn signature page appended at the upload's own page size, and the role check runs before the API will parse the file at all.**

## Performance

- **Duration:** 17 min
- **Tasks:** 2, both TDD
- **Files created:** 3
- **Files modified:** 2

## Accomplishments

- `lib/holosignUpload.ts` classifies an uploaded file by code: `FILE_TOO_LARGE` on the size, `INVALID_UPLOAD` on the five magic bytes, `ENCRYPTED_PDF` on a password, `INVALID_UPLOAD` on an unreadable parse. The size and the magic bytes are settled before `pdf-lib` is reached, and the tests assert that by counting `PDFDocument.load` calls rather than by reading a code.
- `appendSignaturePage` copies the upload's pages behind the rendered page with `copyPages` plus `addPage`, reads the merged page count back off the document, re-checks the merged size, and moves the anchors with `shiftAnchorPages(anchors, uploadedPageCount)`. The landlord's pages keep their original sizes, which a test pins by reading them back with the unmocked parser.
- `POST /:id/signing/agreement/upload` runs `bodyLimit({ maxSize: 4_200_000 })`, then `authoriseLease(c, id, "write")`, then `c.req.formData()`, then the inspection, then the render, then the merge, then `createAndSend({ source: "uploaded" })`. Each refusal asserts that the later steps did not run.
- The three upload codes joined the router's existing outcome table: `INVALID_UPLOAD` 400, `ENCRYPTED_PDF` 400, `FILE_TOO_LARGE_AFTER_SIGNATURE_PAGE` 413.
- `csrfPolicy.ts` is byte-identical to main and a test asserts `shouldSkipCsrf` is false for the upload path.
- The whole API suite went from 2643 passing tests in 143 files to 2677 in 145.

## Task outcomes

### Task 1: inspect and append

RED at `f3ab48f` (12 tests, the module did not exist), GREEN at `afa9c12`. No refactor commit: nothing needed cleaning up.

The one test that needed a trick is the merged-size refusal. A fixture that merges to over 4,000,000 bytes would be a 4 MB file in git, so the `pdf-lib` mock instead enlarges what `save()` returns while the upload stays the 2,266 byte fixture, which is the "spy the size check with an upload just under the ceiling" the plan asked for.

### Task 2: the upload route

RED at `c2f7bb6` (22 tests, 20 failing, 2 passing), GREEN at `390d81e`.

`formData()` is counted by patching `Request.prototype.formData` for the file, not by spying on one Request object: `bodyLimit` replaces `c.req.raw` with a counting stream on a chunked body, so a per-object spy would miss the replacement and the zero-call assertions would be vacuous. The patch is restored in `afterAll`.

The library and the renderer are real in the route test. A stubbed merge would make "the anchors are all on page 4" true by construction, which is the assertion most worth not faking.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] The worktree was based on a stale commit**

- **Found during:** startup, before Task 1
- **Issue:** The branch `worktree-agent-ac46097a4f5523c3d` was created from `a803941` ("docs(phase-11.2): update tracking after wave 4"), which predates all of phase 14. None of `lib/holosignAnchors.ts`, `services/holosignSend.ts`, `routes/leaseSigning.ts` or the three fixtures existed in it, so every dependency this plan declares was absent.
- **Fix:** Verified the branch had zero unique commits (`git log main..HEAD` empty) and was a strict ancestor of `main` with a clean tree, then fast-forwarded with `git merge --ff-only main`. No reset, no force, nothing discarded.
- **Cost if wrong:** If the branch had carried work of its own, a fast-forward would have failed outright rather than losing it, so the worst case was a stopped run, not lost commits.
- **Commit:** none of its own; the fast-forward moved the branch to `a4cef32`.

**2. [Rule 3 - Blocking] `documentName` was not exported**

- **Found during:** Task 2
- **Issue:** The plan requires the uploaded document to carry "the generated `Rental agreement <property label>` form", but `documentName` in `services/leaseDocument.ts` was module-private. That function strips every CR and LF out of landlord-entered text before it reaches a provider e-mail subject and a `Content-Disposition` header, and caps it at 120 characters.
- **Fix:** Added `export` to the existing function and a line to its doc comment saying why. No behaviour change, no signature change, and `services/leaseDocument.ts` is owned by no other plan in this wave.
- **Why not reimplement it in the route:** a second copy of a header-injection strip is a second thing to get wrong, and the next person to fix one would not know about the other.
- **Cost if wrong:** `leaseDocument.ts` picks up one line that a sibling plan also edits, which is a one-line conflict at merge; the alternative risked two divergent sanitisers on the same hostile string.
- **Commit:** `390d81e`

### Acceptance criteria that were wrong rather than unmet

**`grep -c "file.name" apps/api/src/routes/leaseSigning.ts` equals 0 — the criterion is wrong, the code is right.**

It returns `1`. The match is line 656, `/** A fixed ASCII file name per kind. No landlord or tenant text in a header. */`, where the unescaped `.` in the pattern matches the space in the English phrase "file name". That comment was written by plan 14-11 (commit `3e3fb3d`) and it asserts the very property the criterion is testing for.

The criterion's intent holds, checked three ways:

- `grep -c 'file\.name'` returns 0
- `grep -cF 'file.name'` returns 0
- the only thing read off the uploaded part anywhere in the file is `await part.arrayBuffer()`

A correct comment from a shipped plan was not edited to satisfy a regex typo. The criterion wants `grep -cF` or an escaped dot.

## Assumption Drift (advisory)

**`renderSignaturePagePdf` does not return `pageCount`.**

- **Found during:** Task 1
- **Planned:** the plan's `<interfaces>` block records plan 03 as providing `renderSignaturePagePdf(content, { size }) -> { bytes, anchors, pageCount }`.
- **Actual:** it returns `{ bytes, anchors }`. Only `renderSignableLetterPdf` reports a `pageCount`.
- **Why it did not matter:** the signature page is one page by construction, and the count this plan needs is the merged document's, which is read off pdf-lib after `addPage`. Nothing had to change.
- **Cost if wrong:** nil here. It would matter to a later plan that trusts the interface block and reads `render.pageCount` for the appended page: it would get `undefined` and, if it flowed into `createAndSend`, a `VALIDATION_ERROR` rather than a type error.

## Known Stubs

None. Every path in this plan is wired end to end; the route calls the real inspector, the real renderer and the real merge.

## Threat Flags

None. The route's surface is the one the plan's threat register already covers: the multipart body (T-14-91), the parser (T-14-92, T-14-93, T-14-98), the access check (T-14-94), CSRF (T-14-95), the fields (T-14-96) and the client's name for the file (T-14-97). Nothing new at a trust boundary.

## Verification

Everything below was run from the worktree root `/home/rob/src/rentular/source/.claude/worktrees/agent-ac46097a4f5523c3d`, not from the main checkout the plan's `<verify>` blocks name.

| Check | Result |
|---|---|
| `vitest run src/lib/__tests__/holosignUpload.test.ts` | 12 passed |
| `vitest run src/routes/__tests__/leaseDocumentUpload.test.ts src/routes/__tests__/leaseSigning.test.ts` | 97 passed in 2 files |
| `vitest run` (whole API) | 2677 passed in 145 files |
| `turbo run lint --force` | 4 successful, 0 cached |
| `grep -c "ignoreEncryption" lib/holosignUpload.ts` | 0 |
| `grep -c "shiftAnchorPages" lib/holosignUpload.ts` | 3 |
| other non-test `from "pdf-lib"` importers | 0 |
| `test -f lib/csrfPolicy.ts` and `git diff --stat main -- lib/csrfPolicy.ts` | exists, diff empty |
| `authoriseLease(` before `formData()` in the handler | lines 466 and 471 |
| `grep -c "file.name" routes/leaseSigning.ts` | 1, from a pre-existing comment; see above |

`turbo run lint` without `--force` replayed cached logs from three other agents' worktrees and reported a pass in under 100 ms. Every lint run recorded here used `--force`.

## Self-Check: PASSED

All five source files and this summary exist on disk; all four task commits (`f3ab48f`, `afa9c12`, `c2f7bb6`, `390d81e`) are in the branch history.
