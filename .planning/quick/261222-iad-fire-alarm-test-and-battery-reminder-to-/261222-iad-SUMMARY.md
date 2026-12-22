---
phase: quick-261222-iad
plan: 01
subsystem: api
tags: [operator-script, email, communications, i18n, drizzle, vitest]

# Dependency graph
requires:
  - phase: existing
    provides: sendEmailLogged and the communications row it writes, the per-landlord SMTP transport, the tenants/leases/properties schema
provides:
  - One-off operator script that mails every tenant on an active lease a smoke alarm test reminder in their own language
  - Campaign-tagged idempotency through communications.metadata, so a rerun after a partial failure only mails whoever is left
  - A counts-only run report safe to read and paste from a shared box
affects: [phase-15 NTF-08 recurring annual version of this reminder]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Explicit Drizzle column maps on every select that touches leases, pinned by a test on the emitted SQL"
    - "Operator script shape: dry run by default, pure functions plus an injectable run(), entrypoint guard"

key-files:
  created:
    - apps/api/src/scripts/fireAlarmReminder.ts
    - apps/api/src/scripts/__tests__/fireAlarmReminder.test.ts
    - apps/api/src/scripts/__tests__/fireAlarmReminderSql.test.ts
    - .planning/todos/pending/2026-12-22-communication-log-prints-the-whole-db-error.md
  modified: []

key-decisions:
  - "Reply-To is the landlord's own users.email, read in the same owner-scoped join, because the copy tells the tenant to contact their landlord and the owner has no guaranteed smtp_settings row"
  - "The report names per owner whether that landlord has its own smtp_settings row, the fact only, so the operator knows before --apply whether mail leaves as the landlord or as Rentular"
  - "lib/communicationLog.ts was left untouched; its whole-error console.error is an accepted risk for this run and is recorded as a todo"
  - "The mode and scope print before getDb(), so a run that dies on the environment still says what it was going to do"

patterns-established:
  - "LEASE_COLUMNS as the single place lease columns are named, with RECIPIENT_COLUMNS composed from it so a bare select cannot creep back in"
  - "coarseCode(err): failures report an error code of capitals, digits and underscores or UNKNOWN, never the error text"

requirements-completed: [QUICK-261222-iad]

# Metrics
duration: 22min
completed: 2026-12-22
---

# Quick task 261222-iad: fire alarm test and battery reminder Summary

**A one-off, operator-run script that mails every tenant on an active lease, in nl, fr, de or en, asking them to test their smoke alarms and replace a replaceable battery, with a dry run as the default and a report carrying counts, owner ids and language codes only.**

## Performance

- **Duration:** 22 min
- **Started:** 2026-12-22T13:16Z
- **Completed:** 2026-12-22T13:38Z
- **Tasks:** 2 of 2
- **Files created:** 3 code files plus 1 planning todo
- **Files modified:** 0 existing runtime files

## Accomplishments

### Task 1: pure parts (commits `f2a6501` RED, `1840817` GREEN)

- `parseArgs`: dry run is the default and needs no scope. `--apply` is refused unless the landlord is named with `--owner <id>` or `--all-owners`, with an error that says why. Both scope flags together, a valueless `--owner` and any unknown argument are refused too.
- `resolveLanguage`: nl, fr, de, en pass through, everything else including null, undefined, empty and `es` falls back to nl.
- `buildMessage`: the four-language copy from the plan, verbatim, plain text only, no html part. The address list is sorted and one per line.
- `formatAddress`: `bus` / `bte` / `Bfk.` / `box` per language, and no box segment at all when the field is empty.
- `groupRecipients`: one entry per tenant, so a tenant on two active leases gets one mail naming both addresses. A repeated property is listed once. A tenant whose email is null, empty or whitespace is counted once under `noEmail` and never reaches the send list.
- `LEASE_COLUMNS`: the explicit `id, ownerId, propertyId, status` map, carrying the mandated comment about `sepa_lead_days` being absent from production.

### Task 2: run() and main() (commits `5240a1d` RED, `1aaebb8` GREEN)

- Three reads, each with an explicit column map: the recipients, the tenants already mailed under this campaign, and which of those landlords has its own SMTP settings.
- The recipient read pins `tenants.owner_id` and `properties.owner_id` to the lease's own `owner_id` inside the joins, so nothing belonging to another landlord can ride along on a lease (T-iad-04). Email is deliberately not filtered in SQL, because the tenants without one have to be counted.
- The skip read extracts `metadata.$.tenantId` in SQL and filters on `status = sent` plus `metadata.$.campaign = fire-alarm-2026-12`. A row still queued or failed is retried (T-iad-06).
- The loop runs in a stable order (owner id, then tenant id), paced at the `EMAIL_RATE_LIMIT` rate, sleeping between sends and never after the last. A failed send is counted under a coarse code and the run carries on; `main` then returns 1.
- The report prints the mode, the scope, recipient and per-language and per-owner counts, both skip counts, the per-owner SMTP fact, the no-reply-to count, and in apply mode the pacing line followed by sent and failed with a per-code breakdown.

## Addendum decisions, as implemented

1. **Reply-To.** `EmailOptions` in `apps/api/src/lib/email.ts` already has a `replyTo` field (line 48, documented as the contract reply address), so nothing was added to the shared type. The recipient read now joins `users` on `leases.ownerId` and selects `users.email` as `ownerEmail` in the same owner-scoped query, and every send sets `replyTo` to it. A landlord with no address on file is still mailed for, and those recipients are counted under `no reply-to`, printed as its own report line.
2. **SMTP visibility.** The third read selects exactly `{ ownerId: smtpSettings.ownerId }` and nothing else. The report prints `own smtp settings: owner-1 yes, owner-2 no` plus an aggregate `senders:` line. A test asserts the column map equals that single key, so the read cannot grow a host, port or username later.
3. **Older checkout on the box.** The script imports only `fileURLToPath`, `and`/`eq`/`sql` from drizzle-orm, seven long-standing tables plus `getDb` from `@rentular/db`, and `sendEmailLogged` from `lib/communicationLog`. Nothing from phase 11.1 or 11.2 is imported. The explicit `LEASE_COLUMNS` map and its comment are kept regardless, because they also have to be correct on current main, where `sepa_lead_days` does exist.
4. **Name leak.** `lib/communicationLog.ts` was not touched. Recorded as an accepted risk below and written up at `.planning/todos/pending/2026-12-22-communication-log-prints-the-whole-db-error.md`, matching the `YYYY-MM-DD-slug.md` convention already in that directory.

## Verification (actually run, with the observed result)

| Check | Command | Result |
| --- | --- | --- |
| Plan's test gate | `pnpm --filter @rentular/api exec vitest run src/scripts/__tests__/fireAlarmReminder.test.ts src/scripts/__tests__/fireAlarmReminderSql.test.ts` | **2 files, 38 tests passed** |
| Whole API suite | `pnpm --filter @rentular/api exec vitest run` | **106 files, 1648 tests passed** |
| Type check | `pnpm --filter @rentular/api lint` | **passed, no output** |
| Dash rule | `grep -cP '[\x{2013}\x{2014}]'` on the three files | **0, 0, 0** |
| Worker imports | grep for `emailQueueWorker` / `reminderChannel` in script and tests | **no match** |
| Bare select | `grep -nE '\.select\('` on the script | **3 call sites, all with a column map**; the only `.select()` is inside the mandated comment (see deviations) |
| Working tree | `git status --porcelain` | **only the three new files plus the planning artifacts** |
| Refusal path, real process | `pnpm --filter @rentular/api exec tsx src/scripts/fireAlarmReminder.ts --apply` | **printed the refusal and the usage line, exit code 2, process exited immediately (no worker started)** |
| Dry run, real process | `pnpm --filter @rentular/api exec tsx src/scripts/fireAlarmReminder.ts` | **printed `DRY RUN: nothing will be sent` then `scope: all owners`, then failed on the absent DB env with the coarse code and the env hint, exit 1** |

### What was NOT verified

Nothing in this task ran the script against a database. There is no DB_PASSWORD in this environment, so the three reads, the joins and the campaign skip have never executed against real data; they are covered only by the fake-db tests and, for the lease read's emitted SQL, by `QueryBuilder` against the real schema. **The first real exercise is the operator's dry run on m1, which is the acceptance test.** No email has been sent to anyone.

The RED gates were observed failing before each implementation: task 1 failed with `Cannot find module .../fireAlarmReminder` on both files, task 2 with `run is not a function` on 18 new tests while the 18 task 1 tests still passed.

## Deviations from Plan

### Auto-fixed issues

**1. [Rule 3 - Blocking] The worktree was created at the wrong base commit**

- **Found during:** the mandatory branch check, before any work
- **Issue:** `git merge-base HEAD 59602c8` returned `a803941`, not `59602c8`. The worktree had been created at an older commit, in which `apps/api/src/scripts/mergeCollectDuplicates.ts` (the plan's style model) and `leases.sepaLeadDays` (the whole point of `LEASE_COLUMNS`) do not exist. Writing against that tree would have produced a script whose control test could not fail.
- **Fix:** `git reset --hard 59602c8`, exactly as the branch check prescribes for this case, then re-read the context files.
- **Cost if wrong:** nothing was written yet, so the cost was a few wasted reads; had it gone unnoticed, the SQL control test would have passed vacuously and the sepa_lead_days protection would have been unverified.
- **Commit:** none, pre-work

**2. [Rule 3 - Blocking] No node_modules in the worktree**

- **Found during:** before the first test run
- **Issue:** the worktree had no dependencies installed, so no test could run.
- **Fix:** `pnpm install --frozen-lockfile --ignore-scripts`. `--ignore-scripts` then left bcrypt without its native binding, which failed the unrelated `bootstrap.test.ts`; `pnpm rebuild --filter @rentular/api` fixed that and the full suite went green. The lockfile is unchanged.
- **Cost if wrong:** none to the product; this is environment setup inside a throwaway worktree.
- **Commit:** none, no tracked file changed

**3. [Rule 1 - Bug] The dry-run header printed after the connection was opened**

- **Found during:** Task 2, running the script for real
- **Issue:** `run()` called `getDb()` before its first `log()`, so a run with no database environment printed only an error and never said it was a dry run. The plan's own must-have is that the first output line says it is a dry run.
- **Fix:** moved `getDb()` below the mode and scope lines.
- **Cost if wrong:** low. The reordering only changes when the connection is opened within `run()`; no read happens before it either way.
- **Commit:** `1aaebb8`

**4. [Rule 2 - Missing operability] UNKNOWN on its own tells the operator nothing**

- **Found during:** Task 2, running the script for real
- **Issue:** a missing-environment failure is a plain `Error` with no `code`, so the entrypoint catch printed `error code UNKNOWN` and nothing else. On the box, where the dry run IS the acceptance test, that is close to useless.
- **Fix:** added one further fixed line naming the four env vars to check. It is a constant string and contains no part of the error, so the output rule is intact. The plan said the catch prints the prefix and the coarse code only, so this is a deliberate, documented widening.
- **Cost if wrong:** very low. One extra constant line on a failure path; it leaks nothing because it interpolates nothing.
- **Commit:** `1aaebb8`

### Plan-internal contradiction, resolved not fixed

**5. The plan's own verify gate forbids text the plan mandates**

The `<action>` requires the comment above `LEASE_COLUMNS` to say *exactly* `... so a bare db.select().from(leases) makes Drizzle emit that column and the query fails on m1 ...`. The `<verify>` block then requires `! grep -nE '...|\.select\(\)' fireAlarmReminder.ts` to succeed. The mandated comment matches that pattern, so the two cannot both hold.

Resolved in favour of the comment, because the comment is the mitigation for T-iad-05 and the grep's evident intent is about code, not prose. The gate was instead run against code lines only (`grep -nE '\.select\(\)' | grep -v '^\s*[0-9]+:\s*(//|\*|/\*)'`), which found nothing, and every one of the three `.select(` call sites was listed and confirmed to carry a column map. If the gate is ever automated, it needs to exclude comment lines.

## Assumption Drift (advisory)

**1. The copy block's `{addresses}` placeholder implied the addresses were pre-sorted by the caller**

- **Found during:** Task 1
- **Planned:** the plan describes `{addresses}` as "one line per property, sorted", with sorting left ambiguous between `groupRecipients` and `buildMessage`.
- **Actual:** `groupRecipients` returns properties in first-seen row order, and `buildMessage` sorts the formatted address strings. Sorting after formatting is what actually makes the output deterministic, since the sort key is the rendered line.
- **Why:** sorting raw property records would sort on whichever field was picked, not on what the tenant reads, and the plan's behaviour test is written against the rendered lines.
- **Cost if wrong:** cosmetic only. A tenant on several properties could see the lines in an order the operator did not expect.

**2. "Totals per language and per owner" turned out to need a stated denominator**

- **Found during:** Task 2
- **Planned:** the report lists "recipients total; totals per language; totals per owner" without saying whether the per-language and per-owner totals count all recipients or only those about to be mailed.
- **Actual:** they count the send set, that is recipients minus the already-sent, and the lines are labelled `to send by language` and `to send by owner` so the denominator is explicit on screen.
- **Why:** the operator's question before `--apply` is how many mails go out, not how many tenants exist; on a rerun after a partial failure the two numbers differ and an unlabelled total would be read wrong.
- **Cost if wrong:** the operator misreads how much mail a rerun will produce. Low, because the skip counts are printed on their own lines right above.

## Accepted risks for the 2026-12-23 run

- **T-iad-09, the name leak.** `logCommunication` and `markCommunication` in `lib/communicationLog.ts` print the whole Drizzle error on failure, and an insert error carries the row's parameters: tenant name, email and message body. It only fires if the communications insert or update itself fails, but when it does it breaks this script's counts-only output on a shared box. Not changed, per the addendum. Written up at `.planning/todos/pending/2026-12-22-communication-log-prints-the-whole-db-error.md`.
- **T-iad-08, double send.** Because those two functions swallow their own errors, a mail can go out with no `sent` row behind it, and a rerun will mail that tenant again. Worst case is a second smoke alarm reminder.
- **Regional and commercial leases.** The script does not filter on `leases.region` or `leases.type`, so tenants in Wallonia and Brussels and tenants on commercial leases get the same text. The copy was checked against the Flemish split of duties.
- **Platform sender.** A landlord with no `smtp_settings` row still sends through the platform transport, so their tenants see the Rentular address in From. The Reply-To now points at the landlord, and the report says per owner which case applies, so the operator can decide before applying.

## Known Stubs

None. No placeholder values, no TODO markers and no unwired data paths were introduced.

## Threat Flags

None. The script adds no network endpoint, no auth path and no schema change. It reads four existing tables and writes only through the existing `sendEmailLogged` path.

## Self-Check: PASSED

- `apps/api/src/scripts/fireAlarmReminder.ts` FOUND
- `apps/api/src/scripts/__tests__/fireAlarmReminder.test.ts` FOUND
- `apps/api/src/scripts/__tests__/fireAlarmReminderSql.test.ts` FOUND
- `.planning/todos/pending/2026-12-22-communication-log-prints-the-whole-db-error.md` FOUND
- Commit `f2a6501` FOUND
- Commit `1840817` FOUND
- Commit `5240a1d` FOUND
- Commit `1aaebb8` FOUND

## TDD Gate Compliance

Both tasks ran RED then GREEN, and the gate commits are in the log in order: `f2a6501` (test) then `1840817` (feat) for task 1, `5240a1d` (test) then `1aaebb8` (feat) for task 2. No REFACTOR commit was needed.

## For the operator, on m1

```
pnpm --filter @rentular/api exec tsx src/scripts/fireAlarmReminder.ts
```

Read the counts, in particular `own smtp settings` and `no reply-to`. Then mail your own tenants with:

```
pnpm --filter @rentular/api exec tsx src/scripts/fireAlarmReminder.ts --owner <your-user-id> --apply
```

The dry run prints the owner ids. Exit codes: 0 finished, 1 at least one send failed, 2 bad arguments or a refused scope. Rerunning after a failure only mails whoever has no `sent` row for campaign `fire-alarm-2026-12`.
