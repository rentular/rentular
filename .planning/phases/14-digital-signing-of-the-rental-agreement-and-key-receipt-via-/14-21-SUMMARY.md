---
phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-
plan: 21
type: execute
subsystem: deploy
tags: [release-readiness, ddl, operator, m1, production]

# Dependency graph
requires: ["14-15", "14-16", "14-17", "14-18", "14-19", "14-20"]
provides:
  - "a recorded release readiness result for phase 14"
  - "the operator checklist for m1, with the expected counts verified in advance"
affects: [14-22]

key-files:
  created:
    - .planning/phases/14-digital-signing-of-the-rental-agreement-and-key-receipt-via-/14-21-SUMMARY.md
  modified: []

key-decisions:
  - "Task 1 ran in full and passed. Tasks 2 and 3 are blocking human-action and are not started."

requirements-completed: []

# Metrics
completed: null
---

# Phase 14 Plan 21: Deploy to m1 Summary

**Task 1 (release readiness) passed in full on 2026-12-27. Tasks 2 and 3 need the operator and have not started. Nothing has been run against m1 and no credential has been asked for.**

## Task 1: release readiness, actually run

### Step 1, the five commands

| Command | Result |
|---------|--------|
| `pnpm --filter @rentular/api test` | **PASS**, 146 test files, 2684 tests, 0 failures |
| `pnpm --filter @rentular/api lint` | **PASS** |
| `pnpm --filter @rentular/web lint` | **PASS** |
| `pnpm --filter @rentular/web build` | **PASS** |
| `pnpm --filter @rentular/e2e lint` | **PASS** |

The web build needs `DB_PASSWORD` set to anything non-empty: `/api/app-handoff/start` throws at module init during "Collecting page data" without it. Pre-existing, unrelated to this phase, and type checking completes before that stage either way. Run here with a placeholder value.

`turbo run lint --force` was also run on the merged tree: 4 successful, **0 cached**. The force matters. Plan 14-15 found that the `node_modules` symlinks worktrees use also share turbo's cache, so a `turbo run lint` can replay a sibling worktree's logs and report four passing tasks in under a second without typechecking anything.

### Step 2, the DDL

`apps/api/src/__tests__/holosignDdl.test.ts` on its own: **23 tests passed**.

Read of `packages/db/sql/holosign-signing.sql`, confirmed statement by statement. The file contains exactly four DDL statements:

| Line | Statement | Additive |
|------|-----------|----------|
| 49 | `CREATE TABLE IF NOT EXISTS holosign_connections` | yes |
| 80 | `CREATE TABLE IF NOT EXISTS holosign_account_requests` | yes |
| 107 | `CREATE TABLE IF NOT EXISTS lease_documents` | yes |
| 181 | `ALTER TABLE webhook_events MODIFY COLUMN status ENUM(...)` | yes, see below |

**Nothing drops, renames or narrows.** There is no `DROP`, `RENAME` or `TRUNCATE` anywhere in the file.

The enum change lists every existing value in its existing order with `rejected` appended last:

```
'pending', 'processing', 'processed', 'failed', 'skipped', 'rejected'
```

which matches the array in `packages/db/src/schema/webhookEvents.ts`. That byte-identity is what the 23-test parity suite asserts, so a future reorder fails in CI rather than on production rows. `NOT NULL` and `DEFAULT 'pending'` are restated because `MODIFY COLUMN` replaces the whole definition and would otherwise drop them.

**Column counts independently recounted from the SQL**, because the operator is asked to report them and a wrong expected number would waste a production step:

| Table | Header says | Counted |
|-------|-------------|---------|
| `holosign_connections` | 16 | **16** |
| `holosign_account_requests` | 14 | **14** |
| `lease_documents` | 29 | **29** |

### Step 3, phase-wide gates

| Gate | Result |
|------|--------|
| No em-dash or en-dash on any line **added** in this phase | **PASS**, 0 (see note) |
| No dash in any file this phase created | **PASS**, 0 |
| `new HolosignClient(` outside tests | **PASS**: only `lib/holosignConnections.ts` and `services/holosignConnect.ts`, the two files the plan names |
| `apps/api/src/lib/csrfPolicy.ts` exists | **PASS** |
| `git diff <base>..HEAD --stat -- apps/api/src/lib/csrfPolicy.ts` | **PASS**, empty |
| No `drizzle-kit push` / `db:generate` / `db:push` against anything but the e2e throwaway | **PASS** |

**Note on the dash gate, because it failed as written and passes as meant.** The plan's form of the check is "no file added or changed in this phase contains U+2014 or U+2013". Run literally it names five files, including `apps/api/src/index.ts`. That dash is at line 133 and was introduced by commit `b436131` in phase 09-03 (2026-05-12); this phase's diff of that file adds no dash. The check as written cannot distinguish a file this phase touched from a line this phase wrote.

Re-run against **added lines only**, it found three, all in planning documents and none in code: two in `STATE.md` written by the GSD tooling's own templates and one in `14-15-SUMMARY.md`. Thirty dashes in total across `STATE.md`, `HANDOFF.json`, `ROADMAP.md` and that summary were removed, `HANDOFF.json` was re-parsed afterwards to confirm it still parses, and the added-line count is now 0. The pre-existing dash in `index.ts` was left alone: rewriting a phase-09 comment is not this phase's business.

The three `drizzle-kit push` mentions are all from 14-19 and all concern `e2e/run-local.sh`, which pushes to the throwaway e2e database. **Useful data point for the operator:** that push created the `longblob` columns on MariaDB 11 and a signed PDF round-tripped through them, so the column type is known to work on this engine family before it reaches m1.

### Step 4, the two approvals

| Approval | Found |
|----------|-------|
| Plan 14-14, package legitimacy for `pdf-lib` | **yes**, recorded verbatim in `14-14-SUMMARY.md`: `approved pdf-lib 1.17.1`, on 2026-12-26 |
| Plan 14-20, owner approval of legal content | **yes**, recorded in `14-20-SUMMARY.md`, replies of 2026-12-27 with the twelve region/language decisions and the four open questions |

Both present, so this plan may proceed to the operator.

**But read the 14-20 record before deploying.** All twelve region/language pairs are on record as **NOT APPROVED** and none is held, so every region and language still generates. No lawyer has read any of the legal content.

### Step 5, was the browser run performed

**Yes.** Plan 14-19 ran the real suite with Docker up: 57 passed, 0 failed, 0 skipped, all eight signing cases among them. Re-run after the radio-group label fix on the merged tree: 57 passed again, exit 0. So plan 14-22 is **not** the first end-to-end run, and the prominent warning the plan asks for in the negative case does not apply.

What 14-19 cannot tell us, in its own words: everything green there is green against the **pinned spec**, which is the provider's own claim and not verified behaviour. That is exactly what 14-22 is for.

## Task 1 verdict

**Nothing failed. The plan proceeds to the operator.**

## Tasks 2 and 3: not started

Both are `checkpoint:human-action`, `gate="blocking"`. No statement has been run against m1, no credential has been requested, and no connection to production was opened from here.

### One thing I could not verify and the operator must check

The plan says three older DDL files are "still waiting": `sepa-collection.sql`, `phase-12-billing.sql`, `app-handoff-codes.sql`. **I cannot confirm that from here**, because what is applied on m1 is only knowable on m1. `packages/db/sql/` holds eight files in total; the four not named by the plan (`formal-notice.sql`, `indexation-alerts.sql`, `payment-follow-up-templates.sql`, `payments-gc-unique-index.sql`) are presumably applied already, but that is an inference from the plan's silence, not a check. Each file should be confirmed against the live schema before it is applied or skipped.

## Follow-up for 14-22

`disconnect` does not clear `holosign_account_requests`. Disconnecting leaves a pending or declined request in place, and its thirty day lock will refuse the next ask. Plan 14-19 found this and each e2e case deletes those rows explicitly. In production there is no such cleanup, so a declined request means a thirty day wait on that address.
