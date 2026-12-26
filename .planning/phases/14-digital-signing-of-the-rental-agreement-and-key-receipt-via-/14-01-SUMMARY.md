---
phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-
plan: 01
subsystem: database
tags: [drizzle, mariadb, mysql2, longblob, customType, ddl, holosign, vitest]

# Dependency graph
requires:
  - phase: 13-android-app
    provides: the app_handoff_codes DDL and parity-test pattern this plan copies for a new table
  - phase: 11.2-formal-notice
    provides: the formal-notice.sql enum restatement pattern and its parity test
provides:
  - holosign_connections, holosign_account_requests and lease_documents as Drizzle tables
  - the longblob customType, the first and only customType in this repo
  - packages/db/sql/holosign-signing.sql, additive and idempotent, for the operator
  - a DDL parity gate (23 assertions) holding the SQL and the Drizzle modules together
  - writeLeaseDocumentBytes and readLeaseDocumentBytes over the mysql2 binary protocol
  - webhook_events.status can record a rejected delivery
affects: [14-02, 14-03, 14-07, 14-11, 14-13, 14-16, 14-21]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "customType for a MySQL LONGBLOB column, since Drizzle 0.36 ships no blob type"
    - "a nullable unique column (open_slot) used as a database-level single-open-document lock"
    - "blob writes through pool.execute (binary protocol), reads scoped by parent id"

key-files:
  created:
    - packages/db/src/schema/holosign.ts
    - packages/db/sql/holosign-signing.sql
    - packages/db/src/documentBytes.ts
    - apps/api/src/__tests__/holosignDdl.test.ts
    - apps/api/src/__tests__/leaseDocumentBytes.test.ts
  modified:
    - packages/db/src/schema/webhookEvents.ts
    - packages/db/src/schema/index.ts
    - packages/db/src/connection.ts
    - packages/db/src/index.ts

key-decisions:
  - "The blob goes over the binary protocol through pool.execute, not through Drizzle's text protocol, which hex-expands a Buffer to two characters per byte"
  - "connection.ts retains the pool and exposes getPool(), which is deliberately not re-exported from the package barrel, so application code never holds the raw pool"
  - "lease_documents.open_slot is a nullable unique varchar, so MariaDB itself refuses a second open document of one kind on one lease"
  - "No foreign key on any of the three tables, so the file is safe to apply unattended (errno 150 on a collation mismatch)"
  - "writeLeaseDocumentBytes throws when the UPDATE matched no row, so a write against a deleted document cannot look like a success"

patterns-established:
  - "longblob customType: the single declaration every future blob column reuses"
  - "DDL parity test split per CREATE TABLE block, so a column of one table cannot satisfy another"
  - "Blob helper takes an optional executor, so a unit test needs no database"

requirements-completed: [SIG-05, SIG-14, SIG-16, SIG-06]

# Metrics
duration: 22min
completed: 2026-12-26
---

# Phase 14 Plan 01: Signing storage foundation Summary

**Three signing tables, the repo's first LONGBLOB column via a Drizzle customType, a hand-written additive DDL file held to the schema by a 23-assertion parity gate, and a binary-protocol blob helper scoped by lease.**

## Performance

- **Duration:** 22 min
- **Started:** 2026-12-26T19:30:00Z
- **Completed:** 2026-12-26T19:52:00Z
- **Tasks:** 3 (two of them TDD, so 5 commits)
- **Files modified:** 9 (5 created, 4 modified)

## Accomplishments

- `holosign_connections`, `holosign_account_requests` and `lease_documents` exist as Drizzle modules and as `CREATE TABLE IF NOT EXISTS` statements that match them column for column, index for index and enum value for enum value.
- `longblob` is declared once as a `customType` and used for `source_pdf` and `completed_pdf`. It is the only `customType` in the repo, verified by grep.
- `packages/db/sql/holosign-signing.sql` is additive and idempotent: no DROP, TRUNCATE, DELETE, RENAME, no FOREIGN KEY, no ON UPDATE, and its single ALTER only restates `webhook_events.status` with `'rejected'` appended last. The header names the backup, the three files still unapplied on m1 in their order, and the `max_allowed_packet` floor of 16777216.
- `writeLeaseDocumentBytes` refuses a non-Buffer, a Buffer that does not start with `%PDF-`, and a Buffer over 12,000,000 bytes, each with its own message, then writes bytes, byte length and sha256 in one `execute` call with the Buffer bound as a parameter.
- `readLeaseDocumentBytes` carries `lease_id` as well as `id` in its WHERE clause, so a mismatched pair is indistinguishable from an absent row.

## Task Commits

1. **Task 1: Drizzle schema module, LONGBLOB custom type and the webhook_events enum value** - `38d02ed` (feat)
2. **Task 2: Hand-written DDL file and the parity test that guards it** (TDD)
   - `3b006d4` (test, RED: the test reads a SQL file that does not exist yet)
   - `4a2d4e8` (feat, GREEN: the SQL file, 23 assertions pass)
3. **Task 3: Retain the mysql2 pool and add the binary-protocol blob helper** (TDD)
   - `e55a5ce` (test, RED: 12 failing assertions against a fake executor)
   - `a89c819` (feat, GREEN: getPool plus documentBytes.ts, 16 assertions pass)

No REFACTOR commit on either TDD task: nothing needed cleaning after GREEN.

## Files Created/Modified

- `packages/db/src/schema/holosign.ts` - the three tables plus the `longblob` customType. 16, 14 and 29 columns.
- `packages/db/sql/holosign-signing.sql` - the operator-applied DDL, comment header included.
- `packages/db/src/documentBytes.ts` - `LEASE_DOCUMENT_MAX_BYTES`, `writeLeaseDocumentBytes`, `readLeaseDocumentBytes`, the fixed two-entry column map.
- `apps/api/src/__tests__/holosignDdl.test.ts` - the DDL parity gate, split per CREATE TABLE block.
- `apps/api/src/__tests__/leaseDocumentBytes.test.ts` - the blob helper against a fake executor.
- `packages/db/src/schema/webhookEvents.ts` - `"rejected"` appended last to the status enum.
- `packages/db/src/schema/index.ts` - exports `./holosign`.
- `packages/db/src/connection.ts` - retains the pool, exports `getPool()`. `buildPoolOptions`, `applyUtcSession` and `UTC_SESSION_SQL` untouched.
- `packages/db/src/index.ts` - re-exports the two helpers, the cap and the two types. Not `getPool`.

## Decisions Made

- **Binary protocol for the blob.** `pool.execute()` binds a Buffer as `Types.BLOB` with one length prefix and one copy. Drizzle's mysql2 driver always calls `client.query`, which hex-expands a Buffer to two characters per byte, so a 4 MB PDF would travel as an 8 MB statement. Recorded in `documentBytes.ts` and in the SQL header.
- **`getPool()` is not in the package barrel.** The grep in the plan's acceptance criteria is the enforcement: application code gets the two helpers, never the pool.
- **No index on `holosign_connections` beyond its two unique keys.** The plan specified none; the gocardless analog has one, but adding an unspecified index would have put a row in the parity test that nothing asked for.
- **`writeLeaseDocumentBytes` throws on `affectedRows === 0`** (Rule 2, correctness): a write against a document that was deleted underneath must not return a digest as if the bytes were stored. The check is skipped when the executor returns no header, so the fake-executor contract in the test stays simple.
- **`BOOLEAN` for `key_collected` in the SQL**, which MariaDB treats as `TINYINT(1)`, matching Drizzle's `boolean()`.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] The plan's verify commands point at the main checkout, not the worktree**
- **Found during:** Task 1
- **Issue:** Every `<verify>` block starts `cd /home/rob/src/rentular/source`, which is the main checkout. Running them there would have tested the main checkout's files, not this worktree's.
- **Fix:** Ran the same commands from the worktree root instead.
- **Cost if wrong:** Every verification in this plan would have passed against code that does not contain the changes, so the plan would have reported green with nothing actually checked.
- **Files modified:** none
- **Commit:** n/a (execution mechanics)

**2. [Rule 3 - Blocking] The worktree's `@rentular/db` resolved to the main checkout**
- **Found during:** Task 1 verification
- **Issue:** Symlinking `apps/api/node_modules` wholesale makes `apps/api/node_modules/@rentular/db` resolve, through its relative target and realpath, to the **main checkout's** `packages/db`. The first `pnpm --filter @rentular/api lint` therefore typechecked a `packages/db` without `holosign.ts` in it, and every later test would have imported the wrong schema.
- **Fix:** Replaced `apps/api/node_modules` with a real directory of symlinks to the main checkout's entries, with `@rentular/db` and `@rentular/shared` pointed at this worktree's packages. Verified with `require.resolve`.
- **Cost if wrong:** Both parity tests and the blob test would have been green while asserting nothing about the files in this commit; the DDL gate in particular would have silently passed over any drift.
- **Files modified:** none tracked (node_modules only, never staged)
- **Commit:** n/a (execution mechanics)

**3. [Rule 3 - Blocking] `pnpm --filter @rentular/db exec tsc --noEmit` is not a usable gate**
- **Found during:** Task 1
- **Issue:** `packages/db` has no `tsconfig.json` and no lint script, so `tsc` walks up to the repo-root config, compiles the whole monorepo including `apps/web`, and reports 5070 errors, all pre-existing on the base commit and none of them in `packages/db`.
- **Fix:** Used `pnpm --filter @rentular/api lint` (`tsc --noEmit`) as the gate instead, which is the plan's own fallback ("or the package's own lint script if it differs"). It typechecks `packages/db` sources transitively, and once `holosignDdl.test.ts` imports the three tables it typechecks `holosign.ts` directly. Confirmed clean: `grep -E "packages/db|holosign"` over the 5070 errors returns nothing.
- **Cost if wrong:** Either a false red that stalls the plan, or 5070 pre-existing errors mistaken for new ones and "fixed" out of scope.
- **Files modified:** none
- **Commit:** n/a (execution mechanics)

### Assumption Drift (advisory)

**1. "The three sha256 columns" are two**
- **Found during:** Task 2 (writing the parity test)
- **Planned:** The plan's behavior bullet says "The three sha256 columns are CHAR(64) on both sides".
- **Actual:** The column list the same plan specifies contains exactly two `char(64)` columns, `source_pdf_sha256` and `completed_pdf_sha256`. No third digest column exists anywhere in the three tables.
- **Why:** Most likely a counting slip between the two PDF hashes and the `webhook_token`, which is a `varchar(64)` and not a digest.
- **Handling:** The assertion derives the digest columns from the Drizzle table (`getSQLType() === "char(64)"`) and pins the result to exactly those two names, so it fails if a third ever appears on either side rather than hard-coding the wrong count.
- **Cost if wrong:** If a third digest column was genuinely intended by a later plan, the test now names the set explicitly and will fail loudly when it is added, which is the cheap outcome.

---

**Total deviations:** 3 auto-fixed (3 blocking, all worktree or tooling mechanics), 1 advisory drift
**Impact on plan:** No product-code deviation. The plan's column, index and enum specification was implemented exactly as written. No scope creep.

## Issues Encountered

- The RED commit of each TDD task leaves `tsc --noEmit` failing by construction (the test imports symbols that do not exist yet). Both GREEN commits restore it; the final `pnpm --filter @rentular/api lint` is clean.
- `node_modules` symlinks created for the worktree show as untracked because `.gitignore` has `node_modules/` with a trailing slash, which does not match a symlink. They were never staged; all five commits staged named files only.

## Verification

Observed results, all run from the worktree root:

- `pnpm --filter @rentular/api exec vitest run src/__tests__/holosignDdl.test.ts src/__tests__/leaseDocumentBytes.test.ts` - **2 files passed, 35 tests passed**.
- `pnpm --filter @rentular/api exec vitest run src/__tests__/holosignDdl.test.ts src/__tests__/formalNoticeDdl.test.ts src/__tests__/appHandoffDdl.test.ts` - **3 files passed, 36 tests passed** (the webhook enum change broke neither sibling gate).
- `pnpm --filter @rentular/api exec vitest run` (whole suite) - **122 files passed, 1957 tests passed**.
- `pnpm --filter @rentular/api lint` - **exit 0, no output**.
- Acceptance greps, all as specified: `customType` appears only in `holosign.ts`; `"rejected"` is the final enum member; the barrel export line count is 1; no `foreign key` outside comments; 3 `CREATE TABLE IF NOT EXISTS`; 4 `LONGBLOB`; `16777216` present; `lease_documents_open_slot_uq` once; `page_count` and `send_requested_at` present; `.query(` count 0 in `documentBytes.ts`; `lease_id = ?` present; `getPool` absent from the barrel; zero em-dashes or en-dashes in every file touched.
- **No `drizzle-kit` command was run**, neither `push` nor `generate`.
- **Not verified, by design:** nothing was applied to any database. The DDL has never been executed against MariaDB; it is asserted structurally by the parity test only. Plan 14-21 is where the operator applies it, and the `max_allowed_packet` reading is theirs to take.

## Known Stubs

None. Every column, index and helper this plan declares is fully specified; the rows that will fill them arrive with plans 14-02 and later.

## Threat Flags

None. The files created here introduce no network endpoint, no auth path and no file access. The three storage-side mitigations in the plan's threat register are in place and asserted: no plaintext key column (T-14-01), additive and foreign-key-free DDL (T-14-02), `lease_id` in the read's WHERE clause (T-14-03), the 12,000,000 byte cap plus the operator's packet check (T-14-04), the fixed column map with bound parameters (T-14-05), the enum superset restated in order with the new value last (T-14-06), and the nullable unique `open_slot` (T-14-06b).

## User Setup Required

None in this plan. The operator work (applying `packages/db/sql/holosign-signing.sql` on m1 after a `mysqldump rentular` backup, behind `sepa-collection.sql`, `phase-12-billing.sql` and `app-handoff-codes.sql`, and after checking `max_allowed_packet` clears 16777216) belongs to plan 14-21.

## Next Phase Readiness

- Plans 14-02 and later can read and write all three tables through `@rentular/db` today; the e2e database is created from the Drizzle schema, so tests do not wait on the operator.
- Any plan touching the schema must keep `holosign.ts` and `holosign-signing.sql` in step. `apps/api/src/__tests__/holosignDdl.test.ts` fails if either side drifts, including a reordered enum.
- Enum values append LAST, in both files, with no exception.
- Nothing in this plan runs against the production database. Until plan 14-21 is applied, any deploy that reads these tables would fail on m1.

## Self-Check: PASSED

All 9 files verified present on disk. All 5 commits verified in `git log`. No stub patterns found in the created files.

---
*Phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-*
*Completed: 2026-12-26*
