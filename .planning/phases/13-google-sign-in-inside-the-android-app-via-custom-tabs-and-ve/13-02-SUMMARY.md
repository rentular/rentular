---
phase: 13-google-sign-in-inside-the-android-app-via-custom-tabs-and-ve
plan: 02
status: complete
subsystem: auth
tags: [drizzle, mysql, mariadb, ddl, vitest, android, oauth]

# Dependency graph
requires: []
provides:
  - app_handoff_codes table as a Drizzle export (appHandoffCodes) from @rentular/db
  - hand-written idempotent DDL for m1 in packages/db/sql/app-handoff-codes.sql
  - apps/api/src/__tests__/appHandoffDdl.test.ts, the parity guard between the two
affects: [13-01, 13-04, 13-05, 13-06, 13-08, 13-09]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Hashed single-use credential in char(64) with a unique index, after api_tokens but with no pepper (D-23)"
    - "Nullable code_hash under a unique index: MariaDB allows many NULLs, so the fallback leg can clear it"
    - "Explicit DEFAULT CURRENT_TIMESTAMP on the first TIMESTAMP column to suppress the implicit ON UPDATE"
    - "Parity test parses the CREATE TABLE body and compares it to getTableConfig, rather than eyeballing two files"

key-files:
  created:
    - packages/db/src/schema/appHandoffCodes.ts
    - packages/db/sql/app-handoff-codes.sql
    - apps/api/src/__tests__/appHandoffDdl.test.ts
  modified:
    - packages/db/src/schema/index.ts

key-decisions:
  - "No foreign key to users, in neither definition: a row lives at most ten minutes plus the sweep, the exchange refuses when the user row is gone, and an errno 150 rejection on a charset or collation mismatch would make the file unsafe to apply unattended"
  - "code_hash is nullable because hybrid delivery (D-32) clears it on a fallback confirmation and the claim then stores the hash of a fresh code; the unique index still holds because MariaDB permits repeated NULLs"
  - "challenge carries its own UNIQUE KEY, not the plain index the research proposed, because the claim looks a row up by challenge and two live rows with the same challenge would make that lookup ambiguous"
  - "provider is varchar(32), never an enum, so a fourth provider never needs a production ALTER"
  - "The parity test asserts index names and uniqueness on both sides, so an index renamed in one file alone fails the API suite"

patterns-established:
  - "First CREATE TABLE in packages/db/sql: CREATE TABLE IF NOT EXISTS, explicit CHARACTER SET and COLLATE on every string column, ENGINE and CHARSET on the table, and a Verify afterwards footer"

requirements-completed: []

# Metrics
duration: 14min
completed: 2026-12-23
---

# Phase 13 Plan 02: The handoff table, defined twice Summary

**app_handoff_codes exists as a Drizzle table and as an idempotent hand-written CREATE TABLE for the operator, with a 7-test parity guard that fails the API suite if either definition drifts from the other.**

## What was built

### The Drizzle table (`packages/db/src/schema/appHandoffCodes.ts`)

`appHandoffCodes`, eight columns, three indexes, modelled on `apiTokens.ts` down
to the import list, the comment that says what is **not** stored, and the
`(table) => ({...})` index callback. Two deliberate divergences from the analog,
both recorded in the file itself: no pepper (D-23) and no `.references()` to
`users`.

The header comment carries the hybrid-delivery lifecycle (D-32), because the
nullable `code_hash` makes no sense without it: a row is inserted after the
browser sign-in with the hash of the App Link code, a fallback confirmation
clears that hash, and the app's claim with its verifier stores the hash of a
fresh 60 second code. The row is deleted on exchange, so single use is the
delete being atomic.

Barrel export appended as the last line of `packages/db/src/schema/index.ts`.

### The DDL (`packages/db/sql/app-handoff-codes.sql`)

One statement: `CREATE TABLE IF NOT EXISTS app_handoff_codes`, the eight columns
in the same order and with the same widths, `PRIMARY KEY (id)`, two `UNIQUE KEY`s
and one `KEY`. The house header is intact: what the table is for, the
`mysqldump rentular` backup sentence, "Idempotent: safe to run more than once",
the hand-written-on-purpose paragraph, "Purely additive", "Apply BEFORE
deploying the code that reads the table", and a `Verify afterwards:` footer with
the two statements the operator runs plus the instruction that the
`SHOW CREATE TABLE` output must not contain `ON UPDATE`.

This is the first `CREATE TABLE` in `packages/db/sql` written in this style
(`formal-notice.sql` and `indexation-alerts.sql` are `ALTER TABLE` only), so it
borrows the table-creation shape from `phase-12-billing.sql` and the header from
`formal-notice.sql`. Every string column carries an explicit
`CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`, as both `ALTER` files do.

Nothing was applied anywhere. No database was contacted, and `drizzle-kit`
was not invoked in any form.

### The guard (`apps/api/src/__tests__/appHandoffDdl.test.ts`)

Seven tests, modelled on `formalNoticeDdl.test.ts`: same path resolution, same
trick of deriving a comment-free copy so prose cannot satisfy a check. It parses
the `CREATE TABLE` body with a parenthesis-depth scan, splits it into entries,
and separates column definitions from key definitions by their first token.

1. Exactly eight columns, and the set matches `getTableConfig(appHandoffCodes)`
   column for column.
2. `challenge` and `code_hash` are `char(64)` in the SQL and
   `char(64)` according to Drizzle's own `getSQLType()`.
3. The three index names appear in both, and the same two are unique in both.
4. Additive only: no DROP, TRUNCATE, DELETE, RENAME, ALTER.
5. Idempotent, and no ON UPDATE, no FOREIGN KEY, no ENUM.
6. `claim_expires_at` carries an explicit `DEFAULT CURRENT_TIMESTAMP`.
7. The header mentions `mysqldump` and the word `Idempotent`.

The test imports only the table symbol from `@rentular/db` and never calls
`getDb`, so it opens no connection.

## Verification performed

Every number below was observed, not inferred.

| Check | Command | Result |
|-------|---------|--------|
| New test | `vitest run src/__tests__/appHandoffDdl.test.ts` | 1 file passed, **7 tests passed** |
| Whole `src/__tests__` directory | `vitest run src/__tests__` | 7 files passed, **77 tests passed** |
| API typecheck | `tsc --noEmit` in `apps/api` | exit 0 |
| Web typecheck | `tsc --noEmit` in `apps/web` | exit 0 |
| No migration generated | `git status --porcelain packages/db/drizzle` | empty |
| Dash characters | `grep -nP '[\x{2013}\x{2014}]'` on all four files | no match |

The plan's acceptance greps, run and observed: barrel export count 1,
`CREATE TABLE IF NOT EXISTS` count 1, forbidden-keyword count outside comments
0, `mysqldump` 1, `Idempotent` 1, `references` in the Drizzle file 0, `getDb` in
the test 0.

**The mandated negative check was run.** `code_hash` was renamed to
`code_hash_typo` in the SQL file alone with `perl -0pi`, the suite was run, and
it failed: 2 failed, 5 passed, on the column-parity test and the char(64) test.
The file was then restored from a scratchpad copy and
`git status --porcelain packages/db/sql` confirmed it byte-identical to the
commit before the test was committed.

`pnpm --filter` was not used. The worktree has no pnpm workspace wiring, so the
`lint` and `test` scripts were run as the binaries they are
(`./node_modules/.bin/tsc --noEmit`, `./node_modules/.bin/vitest run`), which is
the same command the script would have executed.

## Deviations from Plan

### Auto-fixed Issues

None. No bug, missing-mitigation or blocking issue arose.

### Assumption Drift (advisory)

**1. The worktree was spawned at a stale base, again**
- **Found during:** the pre-flight base assertion, before any work
- **Planned:** the worktree starts at `ca931a4`
- **Actual:** it started at `a803941`, which is not a descendant of `ca931a4`, so
  `git merge-base --is-ancestor` reported BASE_STALE
- **Why:** the known plugin defect the prompt warned about. The 12-01 summary
  records the same thing happening on `f2ab6b5`, so this is the second recorded
  occurrence, not a one-off.
- **Resolved:** `git reset --hard ca931a4271b3e18b47064f16ca0e4850134c746d` on a
  clean tree, re-verified BASE_OK before the first file was written.
- **Cost if wrong:** had it gone unnoticed, the schema would have been written
  against a two-commit-older tree and the merge back would have silently
  reverted phase 14 documentation work.

**2. `challenge` is unique, where the research had it as a plain index**
- **Found during:** Task 1, reading the plan's interfaces block against
  13-RESEARCH.md lines 704 to 786
- **Planned (by the research):** `KEY app_handoff_codes_challenge_idx (challenge)`
- **Actual (per the plan, which supersedes it):**
  `UNIQUE KEY app_handoff_codes_challenge_unique (challenge)`
- **Why:** the research predates D-20 and D-32. Under hybrid delivery the claim
  leg looks a row up **by challenge**, so two live rows sharing a challenge
  would make that lookup ambiguous. The plan's interfaces block already made
  this call; it is recorded here only so a reader of the research is not
  surprised by the difference.
- **Cost if wrong:** a second concurrent start with the same challenge would be
  rejected by the unique index rather than creating a second row. That is the
  intended behaviour, but plan 13-01 must handle the duplicate-key error on
  insert rather than assuming the insert always succeeds.

## Notes for the plans that follow

- **13-01 (mint and sweep):** the sweep column is `claim_expires_at`, which is
  the indexed one. `code_expires_at` has no index on purpose; it is only ever
  read from a row already found by challenge or by code hash.
- **13-01 and 13-05:** the confirm and the claim are `UPDATE`s on this table.
  That is exactly why the explicit `DEFAULT CURRENT_TIMESTAMP` on
  `claim_expires_at` is load-bearing rather than belt and braces (T-13-09), and
  why plan 13-09 must read `SHOW CREATE TABLE` output and confirm it contains no
  `ON UPDATE`.
- **13-09 (operator):** `packages/db/sql/app-handoff-codes.sql` is the file to
  apply, after `mysqldump rentular`, before the code deploy.
- **13-08 (e2e):** the e2e harness builds its schema with
  `drizzle-kit push --force` against its own throwaway container (D-30). It
  picks the new table up from the Drizzle definition with no change needed, and
  that bootstrap must not be rewritten.
- **MOB-04 is not yet met and is deliberately left unchecked in
  REQUIREMENTS.md.** This plan supplies only the storage half: `char(64)`
  hashes, the unique index and the delete-on-exchange shape. Single use within
  60 seconds, the challenge binding and the absence from every log line are
  properties of the mint and exchange code in 13-01 and 13-05, and the
  requirement should be checked off there.

## Known Stubs

None. Both files are complete definitions, and nothing in this plan renders or
reads data.

## Threat Flags

None. The only new surface is a table that holds SHA-256 digests, which is the
mitigation T-13-08 asked for rather than a new exposure. No endpoint, auth path
or file access was added.

## Self-Check: PASSED

- `packages/db/src/schema/appHandoffCodes.ts` FOUND
- `packages/db/sql/app-handoff-codes.sql` FOUND
- `apps/api/src/__tests__/appHandoffDdl.test.ts` FOUND
- commit `d460de7` FOUND
- commit `32673e5` FOUND

## Issues Encountered

**No `node_modules` in the worktree.** Built per the recipe in the 12-01
summary: root, `packages/db` and `packages/shared` `node_modules` symlinked to
the main checkout, but `apps/api/node_modules` and `apps/web/node_modules`
rebuilt as real directories of per-entry symlinks (including the hidden `.bin`)
with `@rentular/db` and `@rentular/shared` pointed at **this worktree's** own
packages. Confirmed with `readlink -f` and with
`tsc --noEmit --listFiles | grep appHandoffCodes`, which listed the worktree
path, so the typecheck and the tests read the worktree's schema and not the main
checkout's. This matters more here than in 12-01: a schema plan whose tests
silently resolve the main checkout's `packages/db` would report green while
proving nothing.

These symlinks are build environment only and are in no commit. The root-level
ones show as untracked because `.gitignore` has `node_modules/` with a trailing
slash, which does not match a symlink.
