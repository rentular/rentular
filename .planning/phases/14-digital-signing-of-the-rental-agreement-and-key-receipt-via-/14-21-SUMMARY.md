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

## Task 2: schema applied to m1 on 2026-12-28

The owner instructed "you do it", which overrides this plan's own "do not connect to m1" constraint. Steps 1 to 5 and step 9's health check are done. Steps 6, 7 and 8 are not, for the reasons below.

### The plan's premise about the waiting DDL was wrong

The plan named three files as "still waiting". **Six were waiting.** Verified not by reading the plan but by diffing every column the drizzle schema declares against `information_schema` on m1:

| File | State found on m1 |
|---|---|
| `sepa-collection.sql` | waiting (as the plan said) |
| `phase-12-billing.sql` | waiting (as the plan said) |
| `app-handoff-codes.sql` | waiting (as the plan said) |
| `formal-notice.sql` | **waiting, not named by the plan** |
| `payment-follow-up-templates.sql` | **waiting, not named by the plan** |
| `payments-gc-unique-index.sql` | **waiting, not named by the plan** |
| `indexation-alerts.sql` | already applied, correctly skipped |
| `holosign-signing.sql` | waiting (this phase's own) |

Production code was at `7d258c9` (2026-11-14), **459 commits behind main**, so phases 11.2, 12, 13 and 14 were all undeployed and their DDL all unapplied. The plan was written as if only phase 14 were outstanding.

### What was run

1. `max_allowed_packet` = **67108864** (64 MiB), over the 16777216 the plan requires. No server-wide change needed, so nothing shared with the other databases on the box was touched.
2. Backup: `mysqldump -urentular --single-transaction --hex-blob --routines --events rentular`, gzipped to `/home/jnuyens/db-backups/`, **733K**, "Dump completed" marker present.
3. Precondition for the unique index: the duplicate `gocardless_payment_id` query returned **zero rows**, so the index was safe to create.
4. All seven waiting files applied with `--database=rentular`, each reporting APPLIED, in the order above.
5. Verification, counts and statuses only: `holosign_%` = 2 tables, `lease_documents` = 1, columns **16 / 14 / 29** matching the operator header, `source_pdf` and `completed_pdf` both `longblob NULL`, status enum `('pending','processing','processed','failed','skipped','rejected')` with `rejected` last, `NOT NULL DEFAULT 'pending'` preserved, `payments_gc_payment_id_uniq` present and unique, `billing_accounts` and `app_handoff_codes` created.
6. **Schema drift re-checked after applying: 0 tables with gaps.** Every column the code declares now exists on m1.
7. Live app unaffected: `/api/v1/health` returns `database: ok`, `redis: ok`; both PM2 processes still online with 0 restarts and unchanged 2 day uptime, because DDL needs no restart. The `ECONNREFUSED 127.0.0.1:6379` lines in the error log are from 2026-12-26, when the box rebooted and redis came up after the API; redis answers PING now.

One intentional data statement ran: `phase-12-billing.sql` line 48 sets `billing_exempt = TRUE` for the owner's own account. One user row now has `billing_exempt = 1`.

### Landmine found and avoided

`indexation-alerts.sql` says "Idempotent: safe to run more than once" in its own header. **It is not, any more.** Its `MODIFY COLUMN channel ENUM('email','sms','letter','whatsapp')` would now drop `'signal'` and `'internal'`, which m1 has acquired since. It was skipped because the column check proved it already applied. Re-running it would silently truncate any `communications` row on those two channels. Recorded as a todo.

### Steps 6, 7 and 8: not done

- **Step 6 (`HOLOSIGN_PLATFORM_API_KEY`)**: **done 2026-12-28.** The owner generated the key on Rentular's own Holosign account and wrote it into the box `.env` directly, so it was never seen from here or carried through chat. Verified without printing it: one matching line, 52 characters, `hsk_live_` prefix, unquoted, no stray whitespace or carriage return. A read-only `GET /api/v1/documents?limit=1` from m1 returned **HTTP 200**, the same call `HolosignClient.verifyKey()` makes. The API was deliberately not restarted: the code on the box is from 2026-11-14 and has no Holosign support at all, so a restart would interrupt production for nothing, and the deploy in step 8 restarts it anyway. While checking, `.env` was found at mode **664**, world readable on a box shared with about 40 sites, holding the DB password, `AUTH_SECRET` and live Stripe keys; tightened to **600**, owner `jnuyens`, which is the user PM2 runs as. Still open: `API_URL` is absent from the box `.env` (only `NEXT_PUBLIC_API_URL` and `WEB_URL` are set).
- **Step 7 (confirmed Holosign account email)**: needs the provider account. Not reachable from here.
- **Step 8 (deploy)**: deliberately not run. It would ship 459 commits and four undeployed phases to seven live users at once, while this phase's own feature stays inert for want of step 6. That is a materially larger change than the plan describes and is the owner's call. Two pre-flight facts for whoever runs it: `apps/api/src/scripts/fireAlarmReminder.ts` sits untracked on the box and is tracked in main, so `git pull` will abort until it is removed (the box copy is byte-identical to main's, sha256 `ebfe620c9232769e...`, so deleting it loses nothing); and the box runs Node v22.23.4 against a repo that pins volta node 20.19.0.

## Task 3: restore check for rows that hold PDFs, done 2026-12-28

Done now with a test row, which the plan's own step 1 allows, and done **entirely inside scratch databases** so no row was ever written to production `lease_documents`. It still reads 0 rows.

The test row carries a real generated PDF, `key-receipt-en-in.pdf` from the 2026-12-27 sample set: 23833 bytes, sha256 `0f32ee378c717698...`.

Method: create `rentular_blobchk_src_20261228` with `CREATE TABLE lease_documents LIKE rentular.lease_documents`, so the structure is production's own, insert the PDF as a `0x...` literal with `completed_pdf_bytes` set to its true length, then dump and restore into two further scratch databases, one dump per variant.

### The three numbers

`SELECT COUNT(*), SUM(completed_pdf_bytes = LENGTH(completed_pdf)), SUM(LEFT(completed_pdf,5) = '%PDF-')`:

| Restored from | count / length match / PDF prefix | sha256 vs source |
|---|---|---|
| dump **with** `--hex-blob` | **1 / 1 / 1** | matches |
| dump **without** `--hex-blob` | **1 / 1 / 1** | matches |

All three numbers equal in both cases, and the restored blob is byte-identical to the source, not merely the right length. Dump sizes: 51857 bytes hex-encoded, 28874 bytes escaped.

**Scratch dropped.** `SHOW DATABASES LIKE 'rentular_blobchk%'` returns 0 rows.

So this MariaDB restores a binary column faithfully either way, for this sample. That is one 23 KB PDF, not a proof over all byte sequences, so `--hex-blob` stays the right default and the manual backup taken in task 2 used it.

### The real backup finding, which matters more than the flag

Step 1 asks how the regular backup of `rentular` is taken. The answer is that **it is not being taken.** Root's crontab on m1 holds:

```
0 7 1,3,5 * * mysqldump --all-databases --user root | gzip -c - > /backup/all-databases-$(date +%Y%m%d).sql.gz > /dev/null 2>&1
```

Three faults, in order of severity:

1. **It has never produced a file.** The three `%` characters are unescaped, and cron treats the first unescaped `%` as end of command, sending the rest to the command's stdin. What cron runs therefore ends at `> /backup/all-databases-$(date +`, an unterminated command substitution, so the shell aborts. Confirmed by `od -c` on the crontab line (3 bare `%`, 0 escaped) and by searching the whole filesystem: the only whole-server dump on the box is `/root/scripts/all-databases-20220403.sql`, from **April 2022**. `/backup/` holds no `all-databases` file at all.
2. **No `--hex-blob`.** Harmless on the evidence above, but it is the documented flag for binary columns and costs nothing.
3. **No `--single-transaction`**, and it runs on the 1st, 3rd and 5th of the month, not nightly. The plan's phrase "the nightly dump" describes something that does not exist.

This is a shared box with about 40 unrelated databases, so **the gap was theirs too, not only Rentular's**.

**Fixed the same day, on the owner's instruction.** `/root/scripts/db-backup.sh` now runs daily at 03:20 from root's crontab, dumping all databases and `rentular` separately to the off-box `bigbak` mount with `--single-transaction --hex-blob --routines --events`, writing `.part` and renaming only once the completion marker is confirmed, mode 0600, 30 day retention. The broken line is commented out in place with a note; the crontab was backed up first and every other line is byte-identical afterwards. Because cron mail here goes to a `/var/mail/root` that does not exist, the script reports for itself: syslog under the tag `db-backup`, a `LAST-RUN` file on success, and mail to the admin on failure. All three paths were tested, including a restore of the produced dump into a scratch database under a least-privilege user, where every row count matched production. Details in `.planning/todos/done/2026-12-28-m1-has-had-no-working-database-backup-since-2022.md`.

The signed leases this phase introduces therefore have a real backup behind them, not only the manual one taken in task 2.

## Follow-up for 14-22

`disconnect` does not clear `holosign_account_requests`. Disconnecting leaves a pending or declined request in place, and its thirty day lock will refuse the next ask. Plan 14-19 found this and each e2e case deletes those rows explicitly. In production there is no such cleanup, so a declined request means a thirty day wait on that address.
