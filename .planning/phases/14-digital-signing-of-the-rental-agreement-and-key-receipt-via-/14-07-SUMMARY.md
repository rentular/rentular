---
phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-
plan: 07
subsystem: api
tags: [drizzle, mysql, holosign, signing, vitest, tdd, state-machine]

# Dependency graph
requires:
  - phase: 14-01
    provides: the lease_documents table, the two blob helpers and the open_slot unique index
  - phase: 14-03
    provides: the SignatureAnchor type stored on a document row
  - phase: 14-04
    provides: LeaseParty, LeasePremises, LeaseMoney, LeaseRegion, LeaseType and signerKeyFor
provides:
  - the document row store, with a select list that cannot hand out a blob
  - the shared status mapping the send pipeline, the webhook and the reconciler all read
  - the open slot taken by writing it and released on every terminal status
  - the two dead-end closers, markProviderGone and closeOrphanDrafts
  - the per signer completed-PDF delivery schedule
  - loadLeaseDocumentContext and buildRecipients
affects: [14-08, 14-11, 14-13, 14-16, 14-18]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "a status transition expressed as a pure monotonic function, with the one backwards step as its own predicate"
    - "the status carried in the WHERE of every conditional UPDATE, with affectedRows as the answer"
    - "rendering a Drizzle WHERE or ORDER BY with MySqlDialect in a test, so a clause is asserted against real column names without a database"
    - "a blob column nulled by a raw SQL statement, so no Drizzle blob field name exists in the module to leak into a select"

key-files:
  created:
    - apps/api/src/lib/leaseDocuments.ts
    - apps/api/src/lib/__tests__/leaseDocuments.test.ts
    - apps/api/src/services/leaseDocumentData.ts
    - apps/api/src/services/__tests__/leaseDocumentData.test.ts
  modified: []

key-decisions:
  - "The two blob columns are nulled by raw SQL, because the acceptance grep forbids a sourcePdf or completedPdf field name anywhere in the store, which is what keeps them out of the select list"
  - "applyProviderDocument releases the slot on every terminal status, not only the three the plan names, so a stalled completion cannot lock the lease out of sending"
  - "returnToDraft and markVoidedLocally carry the status in their WHERE, like markSending and markSendFailed, so a late caller cannot move a closed row"
  - "properties.epcScore is not mapped into premises.epcIndex: an EPC label and an expiry date are not the performance index and certificate date the Walloon decree names"
  - "A tenant with no usable correspondence address gets an empty addressLines, not the rented property, so the domicile question is asked rather than suggested from the premises"

patterns-established:
  - "DOCUMENT_COLUMNS: the explicit select list every read of lease_documents uses"
  - "Explicit per-table column maps in the loader, which is also how leases.charges_type stays unread"

requirements-completed: [SIG-05, SIG-01, SIG-02, SIG-03]

# Metrics
duration: 21min
completed: 2026-12-26
---

# Phase 14 Plan 07: Document store and lease parameters loader Summary

**The signing document row store, whose select list cannot hand out a blob and whose status function cannot move a row backwards, plus the loader that turns a lease id into typed document parameters with every statutory particular the record does not hold left null.**

## Performance

- **Duration:** 21 min
- **Started:** 2026-12-26T20:43:00Z
- **Completed:** 2026-12-26T21:04:00Z
- **Tasks:** 2, both TDD, so 4 commits
- **Files modified:** 4 (4 created, 0 modified)

## Accomplishments

- `apps/api/src/lib/leaseDocuments.ts` owns every document row read and write. All 31 exports the plan's interface block names are present.
- The four pure pieces the rest of the feature leans on are pure and tested on their own: `mapProviderStatus`, `nextStatus`, `shouldReturnToDraft` and `deliveryDue`.
- The open slot is written, never checked, and released by `storeCompletedPdf`, `markSendFailed`, `markVoidedLocally`, `markProviderGone`, `closeOrphanDrafts` and `applyProviderDocument`. One test walks all five writers and asserts each one nulls the slot in its own statement; another runs `createDocumentRow` straight after `markProviderGone` and confirms the lease can take the slot again.
- Both ways a row could otherwise hold the slot for ever are closed. `markProviderGone` ends a row whose provider document the connected account does not hold, under `PROVIDER_DOCUMENT_GONE` rather than `voided`, and drops the source bytes in the same statement so `canResend` goes false. `closeOrphanDrafts` closes a byte-less draft past a fifteen minute grace and reports how many it closed.
- `apps/api/src/services/leaseDocumentData.ts` maps a lease, its property, its owner and its tenants into the plan 04 types. `leases.charges_type` is not in any column map and is never read, and an end to end test puts the loaded context through `listParticulars` for all three regions with the column set to each of its two values.

## Task Commits

1. **Task 1: Document row store and provider status mapping** (TDD)
   - `e609d68` (test, RED: 49 assertions against a module that does not exist)
   - `87381f9` (feat, GREEN: 49 passing)
2. **Task 2: Lease to document parameters loader and recipient ordering** (TDD)
   - `c52bce0` (test, RED: 16 assertions against a module that does not exist)
   - `88f1157` (feat, GREEN: 16 passing)

No REFACTOR commit on either task: nothing needed cleaning after GREEN.

## Files Created/Modified

- `apps/api/src/lib/leaseDocuments.ts` - the store. `DOCUMENT_COLUMNS` (27 columns, both blobs absent), the five status tuples and six constants, `DocumentInFlightError`, four pure functions, `toDocumentView`, six reads and fourteen writes.
- `apps/api/src/lib/__tests__/leaseDocuments.test.ts` - 49 tests. `@rentular/db` is only partially mocked, so `leaseDocuments` is the real Drizzle table and every WHERE and ORDER BY is rendered to SQL with real column names.
- `apps/api/src/services/leaseDocumentData.ts` - `LeaseDocumentContext`, `DocumentRecipient`, four explicit column maps, `orderTenantRows`, `loadLeaseDocumentContext` and `buildRecipients`.
- `apps/api/src/services/__tests__/leaseDocumentData.test.ts` - 16 tests, the last two being the charges-type regression gate.

## Decisions Made

- **Raw SQL for the two statements that drop blob bytes.** The plan's acceptance criterion is `grep -c "completedPdf:\|sourcePdf:"` equals 0 over the whole store, which is what keeps a blob out of `DOCUMENT_COLUMNS`. Drizzle's `.set()` can only name a column by its TypeScript field, so `markProviderGone` and the second statement of `storeCompletedPdf` are written as one raw `UPDATE` each, naming the real `source_pdf` column, with every value bound as a parameter. This is the same approach `packages/db/src/documentBytes.ts` already takes for these columns. Both statements are asserted by rendering them with `MySqlDialect`.
- **`nextStatus` uses a rank over the open statuses.** `draft` 0, `sending` 1, `sent` 2, `partially_signed` 3. A provider status only moves a row up the rank, a terminal status is adopted as-is, and a terminal current status is never left. `completed` without stored bytes moves a row no further than `sent`, so a completed row always has a downloadable PDF.
- **`toDocumentView` returns `capMonths: null`.** The field is in the web view shape but no column holds a deposit cap; it is a property of the lease configuration that `depositCapMonths` computes when a send is refused. Noted in a comment beside the field.
- **The view shape is mirrored, not imported.** `apps/api` never imports from `apps/web`; `routes/billing.ts` sets the precedent of a local interface with a comment naming the web file it has to match. `SigningDocumentView` is declared the same way.
- **`reopenForResend` and `bumpAttempt` read the attempt back.** The increment is `attempt + 1` inside the single UPDATE, so the slot, the status and the attempt can never disagree, but MySQL returns no updated row, so the new value is read in a second statement. Both return 0 when the UPDATE matched nothing.
- **The landlord's family name is the last word of `users.name`.** That table holds one name column. The split is the same one the rest of the codebase makes of it, and the lease document prints the parts separately.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] Every `<verify>` block points at the main checkout**
- **Found during:** Task 1
- **Issue:** Both `<verify>` blocks begin `cd /home/rob/src/rentular/source`, which is the main checkout, not this worktree. Running them literally would have tested files this plan never touched and reported a pass that meant nothing. Two wave 1 agents hit the same defect.
- **Fix:** Ran the equivalent commands from this worktree's root throughout. Every result quoted under Verification below was observed there.
- **Cost if wrong:** Every gate in this plan would have been green against code without the changes in it, so neither module would have been tested at all.
- **Files modified:** none
- **Commit:** n/a (execution mechanics)

**2. [Rule 3 - Blocking] The worktree's `@rentular/db` resolved to the main checkout**
- **Found during:** setup
- **Issue:** Symlinking `apps/api/node_modules` wholesale makes `@rentular/db` resolve, through realpath, to the main checkout's `packages/db`. This plan reads `leaseDocuments` and `writeLeaseDocumentBytes` from there, and the test deliberately keeps the real table rather than a stand-in, so resolving to the wrong copy would have rendered WHERE clauses against a `packages/db` that is not the one under test.
- **Fix:** Rebuilt `apps/api/node_modules` as a directory of links to the main checkout's entries, with `@rentular/db` and `@rentular/shared` pointed at this worktree's packages, and proved it with `require.resolve`. This is the same fix 14-01 recorded.
- **Cost if wrong:** The clause assertions and the parity between the store and the table would have been asserted against another checkout's schema.
- **Files modified:** none tracked (node_modules only, never staged)
- **Commit:** n/a (execution mechanics)

**3. [Rule 2 - Missing guard] `returnToDraft` and `markVoidedLocally` carry the status in their WHERE**
- **Found during:** Task 1
- **Issue:** The plan specifies a status guard for `markSending`, `markSendFailed` and `markProviderGone` but names none for these two. Without one, a reconciler run that decided to return a row to draft could rewrite a row the landlord discarded in the meantime, which is the same race the plan closes for the other three.
- **Fix:** `returnToDraft` names `sending`, `markVoidedLocally` names the four open statuses. Both are asserted.
- **Cost if wrong:** A discarded or completed row could be reopened by a late caller, putting a lease back into an open state its landlord already closed.
- **Files modified:** `apps/api/src/lib/leaseDocuments.ts`
- **Commit:** `87381f9`

**4. [Rule 2 - Missing guard] `applyProviderDocument` releases the slot on every terminal status**
- **Found during:** Task 1
- **Issue:** The plan names `voided`, `expired` and `send_failed`. A row that reaches `completed` through this function (possible when the bytes landed but the second statement of `storeCompletedPdf` did not) would have kept the slot for ever, which is exactly the lock-out T-14-37d exists to prevent.
- **Fix:** The condition is `isTerminal(next)`, a superset of the three. The plan's own truth statement says the slot is "released on every terminal status", so this follows the stated intent rather than widening it.
- **Cost if wrong:** Nothing: a terminal row has no use for the slot in any case.
- **Files modified:** `apps/api/src/lib/leaseDocuments.ts`
- **Commit:** `87381f9`

### Assumption Drift (advisory)

**1. `properties.epcScore` exists and plausibly holds the Walloon performance index**
- **Found during:** Task 2
- **Planned:** The behaviour block lists "energy certificate date and index" among the fields that "come back null, so `listParticulars` asks for them". The action text, one paragraph later, says to "map any address, energy certificate or company columns the property and user tables really have".
- **Actual:** `properties` holds `epcScore` ("numeric score (kWh/m²)"), `epcLabel`, `epcCertificateNumber` and `epcExpiryDate`. The Walloon decree's "indice de performance énergétique" is that same quantity, so the score could have been mapped into `premises.epcIndex`. The behaviour block is the tested contract, so both `epcIndex` and `epcCertificateDate` come back null and the landlord is asked.
- **Why:** An expiry date is not the date a certificate was drawn up, and a free-text `varchar(10)` score of unknown provenance is not a figure to print into a signed lease unconfirmed. Following the behaviour block also keeps the suggestion mechanism available: a later plan can offer `epcScore` as a `suggestion` on the `premises.epcIndex` descriptor, which is where a value the landlord confirms belongs, rather than as the answer.
- **Cost if wrong:** A Walloon landlord types a figure Rentular already held. No document states anything unconfirmed either way, and the existing column is untouched, so offering it as a suggestion later is additive.

---

**Total deviations:** 4 auto-fixed (2 blocking worktree mechanics, 2 missing guards), 1 advisory drift
**Impact on plan:** No change of scope. Every export, behaviour bullet and acceptance criterion the plan names was implemented as written; the two guards are additions in the direction the plan's own threat register points.

## Issues Encountered

- Drizzle binds a `timestamp` parameter as the UTC string the driver sends (`YYYY-MM-DD HH:MM:SS.mmm`), not as a `Date`. The `closeOrphanDrafts` boundary assertion parses that string back before comparing, which is noted in the test.
- The RED commit of each task leaves `tsc --noEmit` failing by construction, since the test imports symbols that do not exist yet. Both GREEN commits restore it.
- The five `node_modules` symlinks a worktree needs show as untracked, because `.gitignore` has `node_modules/` with a trailing slash and git does not treat a symlink as a directory. They were never staged; all five commits staged named files only, and the symlinks were removed before the final commit.

## Verification

Observed results, all run from the worktree root, not from the path the `<verify>` blocks name:

- `pnpm --filter @rentular/api exec vitest run src/lib/__tests__/leaseDocuments.test.ts` - **1 file passed, 49 tests passed**.
- `pnpm --filter @rentular/api exec vitest run src/services/__tests__/leaseDocumentData.test.ts` - **1 file passed, 16 tests passed**.
- Both together, which is the plan's `<verification>` line - **2 files passed, 65 tests passed**.
- `pnpm --filter @rentular/api lint` (`tsc --noEmit`) - **exit 0, no output**.
- `pnpm --filter @rentular/api exec vitest run` (whole suite) - **129 files passed, 2169 tests passed**. The base commit had 122 files and 1957 tests, so nothing regressed and no sibling gate broke.
- Task 1 acceptance greps: `grep -c "completedPdf:\|sourcePdf:" apps/api/src/lib/leaseDocuments.ts` is **0**; `grep -c "emailQueueWorker\|reminderChannel"` is **0**.
- Task 2 acceptance checks: `git diff --stat packages/db/src/schema/leases.ts packages/db/src/schema/tenants.ts` is **empty**; the comment-stripped grep for a `chargesType` read is **0**; `grep -c "provision"` in the loader test is **4**.
- Zero em-dashes or en-dashes in all four files.
- `git diff --diff-filter=D --name-only` over the four commits: **no deletions**.
- **Not verified, by design:** no statement in either module has ever been executed against MariaDB. The faked database asserts the clauses, the bound parameters and the branch logic; whether `open_slot` really refuses the second row and whether `created_at <= ?` really excludes a draft at 899 seconds are properties of the index and the server, and the DDL is still unapplied until plan 14-21. The `SEND_CONFIRM_GRACE_SECONDS` claim about plan 02's request timeout is asserted nowhere yet; the plan assigns that assertion to plan 11.

## Known Stubs

None. Every export the plan names is implemented. Three values are deliberately constant rather than loaded, each with its reason in a comment at the point of use:

- `money.chargesType` is always null, which is the plan's own requirement and the subject of the regression test.
- `premises.epcCertificateDate` and `premises.epcIndex` are always null. See the advisory above.
- `toDocumentView` returns `capMonths: null`, because no column holds a deposit cap and `depositCapMonths` computes it when a send is refused.

None of these prevents the plan's goal: each is a question `listParticulars` asks the landlord, which is the designed path.

## Threat Flags

None. Neither file opens a network endpoint, an auth path or a file access path. The plan's eleven mitigations are all in place and asserted:

- T-14-34: `loadDocumentForLease` puts `id` and `lease_id` in one `and(...)`, asserted by rendering the clause. There is no exported read by id alone; the internal `loadById` is module-private.
- T-14-35: `DOCUMENT_COLUMNS` omits both blobs, asserted on its keys and again on the column map of every read.
- T-14-36: `storeCompletedPdf` checks the `%PDF-` prefix before anything is written, and `writeLeaseDocumentBytes` checks it again and stores the length and digest with the bytes.
- T-14-37: `nextStatus` is monotonic and unit tested across all eight statuses; `shouldReturnToDraft` is the one backwards step and needs a 120 second grace.
- T-14-37b, T-14-37d: the unique open slot is written by `createDocumentRow` and `reopenForResend` and released by all six writers, each asserted.
- T-14-37e: `markSending` carries `draft` in its WHERE and reports whether it changed a row.
- T-14-37c: delivery is recorded per signer, capped at five attempts with a 15, 60, 240, 960 minute backoff, each boundary tested.
- T-14-38: the loader's doc comment states it performs no access check and that the route must run the lease access chain first.
- T-14-38b: the loader never selects or reads `leases.charges_type`, and the end to end test with plan 04 fails the day someone maps it.

## User Setup Required

None. Both modules are library code with no route, no job and no configuration. They cannot run against production until the operator applies `packages/db/sql/holosign-signing.sql` in plan 14-21.

## Next Phase Readiness

- Plan 11 (send pipeline) can take a draft through `createDocumentRow`, `markProviderDraft`, `markSending` and `markSendFailed` today, and owes the assertion that plan 02's `HOLOSIGN_REQUEST_TIMEOUT_MS` in seconds is below `SEND_CONFIRM_GRACE_SECONDS`.
- Plan 13 (webhook and reconciler) has `listNonTerminalDocuments`, `applyProviderDocument`, `shouldReturnToDraft`, `storeCompletedPdf`, `markProviderGone`, `closeOrphanDrafts`, `touchReconciled`, `listUndeliveredCompleted`, `deliveryDue`, `recordSignerDelivery` and `markCompletedDelivered`. The reconciler must run at concurrency one: `recordSignerDelivery` reads, changes and writes the signers JSON without a row lock, which the doc comment says out loud.
- Plan 18 (lease page) gets `toDocumentView`, whose shape has to stay in step with `SigningDocumentView` in `apps/web/lib/signingTypes.ts` by hand. Nothing enforces that across the two apps.
- Any plan that adds a column to `lease_documents` must add it to `DOCUMENT_COLUMNS` as well, or the reads will silently stop returning it.

## Self-Check: PASSED

All 4 files verified present on disk. All 4 commits verified in `git log`. No stub patterns found in the created files.

---
*Phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-*
*Completed: 2026-12-26*
