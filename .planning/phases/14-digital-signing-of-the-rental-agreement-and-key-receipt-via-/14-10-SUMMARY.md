---
phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-
plan: 10
subsystem: signing document text
tags: [key-receipt, signature-page, email, four-languages, pure-services]
requires:
  - "14-03 (SignaturePageContent, renderSignaturePagePdf, the heading/table/signatureFields blocks)"
  - "14-04 (KeyReceiptParams, LeaseParty, the purity contract)"
provides:
  - "keyReceiptText.buildKeyReceipt"
  - "keyReceiptText.KEY_RECEIPT_COPY"
  - "signaturePageText.buildSignaturePageContent"
  - "signaturePageText.SIGNATURE_PAGE_COPY"
  - "signaturePageText.SignaturePageSigner"
  - "signingEmailText.buildCompletedEmail"
  - "signingEmailText.COMPLETED_EMAIL_COPY"
  - "signingEmailText.CompletedDocumentKind"
affects:
  - "14-11 (the send route, which validates the same field caps with zod)"
  - "14-13 (the completion path, which supplies the recipients this module refuses to know)"
  - "14-15 (the upload path, which renders the signature page content)"
  - "14-18 (the S3b dialog, which shows the same inventory note)"
tech-stack:
  added: []
  patterns:
    - "the printed sentence and the dialog sentence have one source: the test reads signing.send.inventoryNote and signing.signatureType out of apps/web/messages and asserts equality"
    - "Record<LetterLanguage, T> dictionaries, so a missing language is a compile error"
    - "CR and LF become a space before any value is interpolated into a mail subject"
key-files:
  created:
    - apps/api/src/services/keyReceiptText.ts
    - apps/api/src/services/signaturePageText.ts
    - apps/api/src/services/signingEmailText.ts
    - apps/api/src/services/__tests__/keyReceiptText.test.ts
    - apps/api/src/services/__tests__/signingTexts.test.ts
  modified: []
decisions:
  - "The inventory note and the signature type footer are not paraphrased: the tests read them out of the four web catalogues and assert equality, so a catalogue edit that drifts from the printed document fails the suite."
  - "The Brussels exit timing sentence deliberately avoids the regional words for the inventory of fixtures (plaatsbeschrijving, etat des lieux, Zustandsbericht). Those three appear only in the one disclaiming sentence, which is what makes the assertion that the receipt never reads as an inventory checkable."
  - "The key receipt carries the parties in the body, not in the postal blocks: layout is contract, so the renderer draws no address window."
  - "buildCompletedEmail takes no address. Recipients come only from the stored signers of the document row (T-14-56), and the module cannot leak one it never sees."
  - "A non-integer key count is refused alongside a count below one. Half a key is not a fact a signed document should state."
metrics:
  duration: ~20 min
  completed: 2026-12-26
  tasks: 2
  commits: 4
  files: 5
  tests_added: 18
---

# Phase 14 Plan 10: The key receipt, the signature page and the completion email Summary

Three pure text modules in four languages: a key receipt built from the five inputs
of the send dialog that says plainly it is not an inventory, the signature page
Rentular appends to an uploaded agreement, and the plain-text mail that delivers a
completed PDF to every signer.

## What was built

**Task 1, commits `be1a641` (RED) and `5f8a560` (GREEN)**

`apps/api/src/services/keyReceiptText.ts`. `buildKeyReceipt(params: KeyReceiptParams)`
returns `{ ok: true; document: LetterDocument }` or
`{ ok: false; code: "MISSING_PARTICULARS"; missing: string[] }`. The document uses
`layout: "contract"`, so the parties and the premises are body paragraphs rather than
postal blocks. Its blocks, in order: the title as a level 1 heading, the parties, the
rented property, the direction sentence with the handover date through `formatLongDate`,
a level 2 heading and a `table` of description and count, the numeric total, optionally
a second heading and `table` for the meter readings, the lock change sentence, the
inventory note, in Brussels the exit timing sentence, the document date, the closing
line naming an advanced electronic signature, and a `signatureFields` block with the
tenants first and the landlord last.

- `KEY_RECEIPT_COPY: Record<LetterLanguage, KeyReceiptCopy>` holds every sentence. The
  `inventoryNote` member is the catalogue's `signing.send.inventoryNote` word for word
  in each language.
- Direction `in` says the landlord handed the keys to the tenant, `out` says the tenant
  returned them, and the two differ in all four languages.
- `lockChange` `none`, `landlord` and `tenant` each add exactly one sentence, and the
  three differ.
- Free text is capped where the route caps it: 120 characters for a key description or
  a meter name, 60 for a reading.
- Refusals: empty `keys`, any key with a blank description, a count below one or a
  non-integer count name `keys`; a handover date that is not `YYYY-MM-DD` names
  `handoverDate`; no tenant at all names `tenants`. `missing` is sorted, so the refusal
  is as reproducible as the document.

**Task 2, commits `b674b68` (RED) and `d099d12` (GREEN)**

`apps/api/src/services/signaturePageText.ts`. `buildSignaturePageContent` returns the
`SignaturePageContent` that 14-03's `renderSignaturePagePdf` draws: a title, an intro
naming the uploaded document and the pages before this one with their count
interpolated, one signer per input signer in input order with a translated role label,
and a footer equal to the language's `signing.signatureType` sentence. The intro has a
singular branch, so a one page upload does not read "the 1 pages". A page count of zero
or less is floored to one rather than claiming pages that are not there.

`apps/api/src/services/signingEmailText.ts`. `buildCompletedEmail` returns
`{ subject, body, attachmentFileName }`. The subject names the kind and the property
label; the plain-text body greets the signer, says every party signed, names the
attached PDF, states the completion date through `formatLongDate` and says to keep the
document. For `agreement` it adds one sentence that the landlord still has to register
the lease; for `key_receipt` it does not. File names are ASCII and differ by kind
(`rental-agreement-signed.pdf`, `key-receipt-signed.pdf`). The register is nl `je`,
fr `vous`, de `Sie`.

## Verification results (observed, not inferred)

Every command was run from the worktree root. The `<verify>` blocks of this plan begin
`cd /home/rob/src/rentular/source`, the main checkout, which holds none of these files;
running them there would have reported a pass about code this plan never touched. See
deviation 2.

| Command | Observed |
|---|---|
| `pnpm --filter @rentular/api exec vitest run src/services/__tests__/keyReceiptText.test.ts` | 1 file passed, 11 tests passed |
| `pnpm --filter @rentular/api exec vitest run src/services/__tests__/signingTexts.test.ts` | 1 file passed, 7 tests passed |
| `pnpm --filter @rentular/api exec vitest run src/services/__tests__/keyReceiptText.test.ts src/services/__tests__/signingTexts.test.ts` | 2 files passed, 18 tests passed |
| `pnpm --filter @rentular/api exec vitest run src/services/__tests__/signingTexts.test.ts src/__tests__/i18n-completeness.test.ts` | 2 files passed, 35 tests passed |
| `pnpm --filter @rentular/api lint` (`tsc --noEmit`) | exit 0, no output |
| `pnpm --filter @rentular/api test` (whole suite) | 129 files passed, 2122 tests passed |
| `grep -cP '[\x{2014}\x{2013}]' apps/api/src/services/keyReceiptText.ts` | 0 |
| the same grep on `signaturePageText.ts` and `signingEmailText.ts` | 0 each |
| `grep -c "@rentular/db\|pdfkit\|new Date()" apps/api/src/services/keyReceiptText.ts` | 0 |
| `git diff --diff-filter=D --name-only` on each commit | empty, nothing deleted |

The RED step was real in both tasks. Task 1 failed with
`Cannot find module '../keyReceiptText'` before the module existed; task 2 failed the
same way on `../signaturePageText`. Neither file collected a single test until its
module was written.

The i18n completeness suite matters here beyond its own assertions: its
`textSourceFiles()` glob covers `src/services` files whose names start with
`keyReceipt`, `signaturePage` or `signing`, so all three new modules are now inside the
banned-wording scan line by line. Before this plan the glob matched the lease modules
only; it now matches three more and still passes.

## Must-have truths, each as an observed test

| Truth | Test that observes it |
|---|---|
| A key receipt is generated in four languages from this one handover and says which way the keys went | "builds a receipt in every language and both directions..." and "says the landlord handed the keys over for in and the tenant returned them for out..." |
| It states that it records a fact and is not a substitute for the inventory | "prints the catalogue inventory note verbatim for the language" and "claims nowhere to be an inventory: the regional terms appear only in the disclaiming sentence" |
| The signature page and the completion email exist in four languages and claim nothing about a qualified signature | "has all four languages for both functions" and "uses no dash characters, claims no signature level Holosign does not produce, and names the advanced signature in the footer", plus the i18n suite's line-by-line scan of both modules |

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] The purity grep counted the word "pdfkit" in the header comment**

- **Found during:** Task 1 acceptance check
- **Issue:** The acceptance criterion
  `grep -c "@rentular/db\|pdfkit\|new Date()" apps/api/src/services/keyReceiptText.ts`
  must equal 0, but the purity contract the plan asks the module to restate is
  `formalNoticeText.ts`'s, which says "no database, no pdfkit, no filesystem, no clock".
  The literal word in the contract sentence made the criterion report 1 while the module
  imported nothing of the sort.
- **Fix:** The header now reads "no database, no PDF renderer, no filesystem, no clock",
  which is the wording `leaseDocumentTypes.ts` already uses for the same contract. The
  grep reports 0 and the contract is unchanged in substance.
- **Cost if wrong:** none; the sentence is a comment, and the criterion's real target
  (no impure import, no clock) is what the grep now measures.
- **Files modified:** `apps/api/src/services/keyReceiptText.ts`
- **Commit:** `5f8a560`

**2. [Rule 3 - Blocking] Verification was run from the worktree, not the path in `<verify>`**

- **Found during:** Task 1
- **Issue:** Both `<verify>` blocks start `cd /home/rob/src/rentular/source`, the main
  checkout, which does not contain this plan's files. Following that literally would
  have produced a meaningless pass.
- **Fix:** Ran the identical commands from this worktree's root, with `node_modules`
  symlinked from the main checkout per the parallel-executor protocol. No `packages/`
  file is touched by this plan, so the symlink realpath trap does not apply. All five
  symlinks were removed before the final commit and
  `git status --porcelain --untracked-files=all` is empty.
- **Cost if wrong:** a green report about the wrong tree; nothing in the product.
- **Files modified:** none
- **Commit:** n/a

**3. [Rule 2 - Missing guard] A non-integer key count and a blank key description are refused**

- **Found during:** Task 1
- **Issue:** The plan names "a key count below 1" as a refusal. A count of `1.5`, a `NaN`
  or a description of only spaces are equally unusable in a document a tenant signs, and
  each would have printed as a fact.
- **Fix:** `missingParticulars` requires every key to have a non-blank description and an
  integer count of at least one; any failure names `keys`.
- **Cost if wrong:** a landlord who meant something by a fractional count gets a refusal
  naming `keys` instead of a receipt; nothing is mis-stated.
- **Files modified:** `apps/api/src/services/keyReceiptText.ts`
- **Commit:** `5f8a560`

**4. [Rule 2 - Missing guard] An empty tenant list is refused, and a zero page count is floored**

- **Found during:** Tasks 1 and 2
- **Issue:** A receipt with no tenant has nobody to sign it, and a signature page claiming
  "pages 1 to 0" would be a false statement about the document it is appended to.
- **Fix:** `missingParticulars` names `tenants` when the list is empty;
  `buildSignaturePageContent` floors the page count at one with the reason in a comment.
- **Cost if wrong:** both are failure-path only. The route (plan 11) validates the same
  things, so the worst case is a refusal the caller already prevents.
- **Files modified:** `apps/api/src/services/keyReceiptText.ts`,
  `apps/api/src/services/signaturePageText.ts`
- **Commit:** `5f8a560`, `d099d12`

### Assumption Drift (advisory)

**1. The Brussels exit timing sentence cannot use the regional term for the inventory**

- **Found during:** Task 1
- **Planned:** one bullet asks for a Brussels sentence that "the exit inventory, where one
  is drawn up, precedes the return of the keys"; a neighbouring bullet asks that
  "plaatsbeschrijving", "etat des lieux" and "Zustandsbericht" appear nowhere outside the
  one disclaiming sentence.
- **Actual:** both hold only if the Brussels sentence names the exit report without those
  three words. It now says, per language, that where a contradictory report on the
  condition of the property is drawn up at the end of the lease, it is drawn up after the
  tenant has vacated and before the keys go back to the landlord. In French that is
  "un constat contradictoire de sortie"; in German a "gemeinsames Protokoll uber den
  Zustand des Mietobjekts"; in Dutch "een tegensprekelijk verslag over de staat van het
  goed".
- **Why:** the statutory term and the disclaimer's term are the same words, so using the
  term twice would have made the "never reads as an inventory" assertion unenforceable.
- **Cost if wrong:** a Brussels reader meets a description instead of the term of art.
  The legal point (CBL art. 220 timing) is stated; only the label is paraphrased. If the
  owner prefers the term of art at the 14-20 wording checkpoint, the sentence and one
  test line change together.

**2. The Brussels sentence is printed for both directions, not only for a return**

- **Found during:** Task 1
- **Planned:** the bullet reads "Brussels: the document adds one sentence", with no
  direction condition, while the sentence itself is about the return of the keys.
- **Actual:** it is printed on every Brussels receipt, ingoing and outgoing. On an
  ingoing handover it reads as advance notice of what has to happen at the end.
- **Why:** the bullet keys the sentence to the region alone, and the test asserts exactly
  that.
- **Cost if wrong:** one sentence of forward-looking information on an ingoing Brussels
  receipt. Making it direction-specific is a one-line change with its own test.

## Threat Mitigations Applied

| Threat ID | How |
|---|---|
| T-14-52 | The disclaiming sentence is asserted present and equal to `signing.send.inventoryNote` for each language, and the three regional terms for the inventory are asserted absent from every other line of a Brussels receipt with meters |
| T-14-53 | The footer is `signing.signatureType` word for word, asserted equal to the catalogue; both new modules and the key receipt are now inside the i18n suite's line-by-line banned-wording scan, which also runs over all four catalogues |
| T-14-54 | 120 character caps on a key description and a meter name, 60 on a reading, asserted against 300 and 200 character inputs. Plan 11 enforces the same numbers with zod |
| T-14-55 | `oneLine()` turns every control character, CR and LF included, into a space before any interpolation. The test feeds `"Jonas\r\nBcc: attacker@example.com"` as a name and `"Naamsestraat 12\nSubject: injected"` as a label and asserts the subject is a single line with the injected text inert on it |
| T-14-56 | `buildCompletedEmail` takes no address and returns none. Its parameters are a language, a kind, a display name, a property label and a date |

## Known Stubs

None. All three modules are complete against their behavior bullets and exercised by
their own tests. Their first production callers are plans 11, 13 and 15.

## Threat Flags

None. This plan adds no route, no network call, no storage and no dependency.

## Self-Check: PASSED

- `apps/api/src/services/keyReceiptText.ts` FOUND
- `apps/api/src/services/signaturePageText.ts` FOUND
- `apps/api/src/services/signingEmailText.ts` FOUND
- `apps/api/src/services/__tests__/keyReceiptText.test.ts` FOUND
- `apps/api/src/services/__tests__/signingTexts.test.ts` FOUND
- commits `be1a641`, `5f8a560`, `b674b68`, `d099d12` FOUND in `git log --all`
- no change to `STATE.md`, `ROADMAP.md` or `REQUIREMENTS.md`
- all five `node_modules` symlinks removed; `git status --porcelain --untracked-files=all`
  empty before the summary commit

## TDD Gate Compliance

Both tasks ran RED then GREEN with the RED failure observed and committed separately.
No REFACTOR commit was needed. Gate sequence in `git log`: `test(14-10)` then
`feat(14-10)`, twice.
