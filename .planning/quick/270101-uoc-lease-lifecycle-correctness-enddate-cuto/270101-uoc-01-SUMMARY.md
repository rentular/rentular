---
phase: quick-270101-uoc
plan: 01
subsystem: payments
tags: [drizzle, mariadb, indexation, sepa, reminders, i18n, vitest]

# Dependency graph
requires:
  - phase: quick-270101-uoc
    provides: "Nothing. This is wave 1, plan 01 of 2, and runs first."
provides:
  - "Expected rent generation stops at the lease end date, keeping the last in-term month"
  - "No tenant message of any kind goes out for a draft lease (overdue reminder, due-date nudge, contract schedule)"
  - "leases.indexation_first_date: a contract may postpone its first indexation past the first anniversary"
  - "deferAnniversary, a pure helper every place that computes an anniversary now runs its result through"
affects: [quick-270101-uoc plan 02, indexation, payment follow-up, lease API]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "saneEnd: an end date earlier than its start date is ignored, matching contractBalance.ts, remainderRows.ts and routes/payments.ts"
    - "A deferral gate is a max(), so the new field can only delay indexation and retires itself once the one-year gate is later"
    - "An anniversary year is computed numerically, never by looping on date strings"

key-files:
  created:
    - packages/db/sql/lease-indexation-first-date.sql
  modified:
    - apps/api/src/services/expectedPayments.ts
    - apps/api/src/services/reminderRows.ts
    - apps/api/src/services/leaseCommunications.ts
    - apps/api/src/services/indexationCalc.ts
    - apps/api/src/services/indexationAlerts.ts
    - apps/api/src/jobs/paymentCheckWorker.ts
    - apps/api/src/routes/indexation.ts
    - apps/api/src/routes/leases.ts
    - packages/db/src/schema/leases.ts
    - apps/web/app/(dashboard)/leases/page.tsx
    - apps/web/app/(dashboard)/indexation/page.tsx
    - apps/web/messages/{en,nl,fr,de}/common.json

key-decisions:
  - "computeExpectedDueDates takes endDate as its LAST parameter, after count, so the one production call and all eleven positional test calls keep working"
  - "The draft skip covers every row on a draft lease, failed direct debits included, and only draft: terminated and expired leases stay dunned"
  - "The due-date nudge also skips drafts, a planner addition, so the emptied contract schedule is true for every tenant message"
  - "deferAnniversary computes the target year with numbers, because a string-comparison loop never terminates for a far-future date such as 9999-12-31"

patterns-established:
  - "Deferral by max(): a new date field raises a gate but can never lower it, and needs no clearing"
  - "Every place that computes 'the next anniversary' runs its result through one shared helper"

requirements-completed: [QUICK-270101-uoc-1, QUICK-270101-uoc-2, QUICK-270101-uoc-3]

# Metrics
duration: 44min
completed: 2027-01-01
---

# Quick task 270101-uoc Plan 01: Lease lifecycle correctness Summary

**Rent now stops at the lease end date, no tenant message ever goes out on a draft contract, and a contract can postpone its first indexation (the Brugge renovation lease: 1 April 2029, not 1 April 2028) across the gate, the offered dates, the upcoming list, the contract schedule and every date the web app computes itself.**

## DEPLOY ORDER: DDL FIRST, THEN CODE

`packages/db/sql/lease-indexation-first-date.sql` must be applied on m1 BEFORE the
code is deployed, after a `mysqldump rentular` backup.

Drizzle names every column declared in the schema file in its selects, so the
moment `indexationFirstDate` is in `packages/db/src/schema/leases.ts`, new code
against a database without `indexation_first_date` fails EVERY lease read with
"Unknown column". Old code on the new schema is safe: it is one nullable column
nobody reads. So the order is the project's usual one, and there is no way to
deploy code first.

1. `mysqldump rentular > ~/backups/rentular-predeploy-<stamp>.sql`
2. Apply `packages/db/sql/lease-indexation-first-date.sql` (idempotent, one
   `ALTER TABLE leases ADD COLUMN IF NOT EXISTS indexation_first_date DATE NULL`)
3. `git pull --ff-only`, `pnpm install --frozen-lockfile`,
   `pnpm --filter @rentular/web build`, then `pm2 restart rentular-api rentular-web`

Nothing in this plan ran drizzle-kit, touched production data or connected to m1.

## PRE-DEPLOY SAFETY QUERY: ALREADY RUN, AND WHAT IT SAID

The coordinator ran the read-only query on the production host today, before
this plan executed. The executor did not re-run it and did not reach that host.
Results, which the operator must have read before deploying:

| Check | Count |
|---|---|
| Active leases already past their end date | 0 (so the cutoff stops billing nothing on deploy) |
| Leases with an end date earlier than their start date | 0 (the saneEnd rule is defensive only) |
| Active leases with no end date | 2 (unchanged, still unbounded) |
| Active leases ending within 12 months | 5 |

The five that will stop generating rent at their end date once this ships:

| Lease | End date | Rent | Property |
|---|---|---|---|
| 0ccf48a3 | 2027-08-31 | EUR 650.00 | (address withheld) |
| 7ea0acbf | 2027-08-31 | EUR 512.00 | (address withheld) |
| be98ff09 | 2027-08-31 | EUR 618.00 | (address withheld) |
| ea6ffe1b | 2027-08-31 | EUR 460.00 | (address withheld) |
| 84a6fe7d | 2027-09-18 | EUR 499.00 | (address withheld) |

Four are student lets ending on the usual 31 August rollover. **The failure mode
flips with this change**: a stale end date no longer over-bills, it silently
stops the rent. Those five need renewing, extending or replacing before
September 2027, or the rent simply stops being generated with no error anywhere.

## Performance

- **Duration:** 44 min
- **Started:** 2027-01-01T22:33:00Z
- **Completed:** 2027-01-01T23:17:00Z
- **Tasks:** 4 of 4
- **Files modified:** 19 modified, 1 created

## Accomplishments

- A lease with an end date gets no expected rent row due after it, and keeps its
  last in-term month: end 2027-08-31 with payment day 5 is still billed on
  2027-08-05 and not on 2027-09-05. An absent end date, or one earlier than the
  start date, generates rent exactly as before.
- Nothing is asked of a tenant on a draft contract: no overdue reminder (pending
  or failed), no due-date nudge, and the contract page no longer promises
  reminders that will never go out. Arrears on a terminated or expired lease are
  still dunned, which Belgian law requires, and that is pinned by tests.
- A contract can postpone its first indexation. The gate is the later of the
  one-year rule and the new date, so the field can only delay, never advance,
  and it retires itself once `last_indexation_date` puts the one-year gate later.
- The deferred date is honoured in all five places a date is shown, offered or
  scheduled: the apply gate, the effective-date options, `nextAnniversary`,
  `GET /indexation/upcoming`, the landlord alert in the contract schedule, and
  the indexation page's own in-browser date helpers.

## Task Commits

Each task was committed atomically. The three TDD tasks have a RED commit and a
GREEN commit, in that order.

1. **Task 1: Stop expected-rent generation after the lease end date**
   - `6d14470` (test, RED: 5 failures observed)
   - `47eca2e` (feat, GREEN: 39 of 39 pass)
2. **Task 2: Never dun a draft lease**
   - `752bd15` (test, RED: 4 failures observed)
   - `0959fc3` (feat, GREEN: 116 of 116 pass across three files)
3. **Task 3: Deferred first indexation in the schema, the calculation and the API**
   - `60eb43c` (test, RED: 13 failures observed)
   - `18a775c` (feat, GREEN: 179 of 179 pass across four files)
4. **Task 4: First indexation date in the contract form and on the indexation page**
   - `0853cd0` (feat)

**Plan metadata:** handled by the orchestrator (this SUMMARY and STATE.md are not
committed here, per the dispatch constraints).

## Verification, as actually run

Every figure below is observed output, not an expectation.

| Check | Command | Result |
|---|---|---|
| Whole API suite | `pnpm --filter @rentular/api test` | **146 files, 2716 tests, all passed** |
| API types | `pnpm --filter @rentular/api lint` (tsc --noEmit) | clean, no output |
| Web types | `pnpm --filter @rentular/web lint` (tsc --noEmit) | clean, no output |
| Task 1 | `vitest run src/services/__tests__/expectedPayments.test.ts` | 39 passed |
| Task 2 | `vitest run reminderRows + sepaCollection + leaseCommunications` | 116 passed |
| Task 3 | `vitest run indexationCalc + indexationAlerts + leaseCommunications + routes/indexation` | 179 passed |
| Task 4 grep | no single-argument call of the five date helpers | count 0 |
| Task 4 i18n | the three keys in `leases` and one in `indexation`, four locales | all present, JSON parses |
| SQL file | exactly one `ADD COLUMN`, no UPDATE/INSERT/DELETE | confirmed |
| Dashes | no em-dash or en-dash on any added line in the whole range | none found |
| Forbidden paths | `git diff --stat` against the base | no `packages/db/drizzle/`, no `schema/tenants.ts`, no `emailQueueWorker.ts`, no `sepaCollection.ts`, no new script |

**Not verified, and cannot be here:** nothing in this plan was exercised against a
real database or a browser. The DDL has not been applied anywhere; the contract
form and the indexation page were type-checked and grepped, not clicked. The web
app has no test runner, so Task 4's behaviour rests on tsc plus the greps.

## Files Created/Modified

- `packages/db/sql/lease-indexation-first-date.sql` (new) - the one additive
  statement for a human to run on m1, with the deploy order in its header
- `packages/db/src/schema/leases.ts` - `indexationFirstDate`, nullable, no
  default, directly after `lastIndexationDate`
- `apps/api/src/services/expectedPayments.ts` - optional `endDate` last in
  `computeExpectedDueDates`, the loop cutoff (break, not continue), the
  pass-through in `ensureExpectedPayments`, the mirror guard in
  `ensureCurrentMonthPayment`
- `apps/api/src/services/reminderRows.ts` - the draft skip at the top of
  `isOverdueReminderRow`, plus the header paragraph explaining the one exception
- `apps/api/src/services/leaseCommunications.ts` - an empty schedule for a draft,
  and `deferAnniversary` around the landlord indexation alert date
- `apps/api/src/services/indexationCalc.ts` - `indexationFirstDate` in the
  applicability gate and the core, the new `deferAnniversary` export, the option
  filtering, the deferred `nextAnniversary`
- `apps/api/src/services/indexationAlerts.ts` - the field passed at the alert
  call site (`isAlertDue` already refuses when `canApply` is false)
- `apps/api/src/jobs/paymentCheckWorker.ts` - the due-date nudge reads
  `leases.status` and skips a draft. The overdue pass is untouched
- `apps/api/src/routes/indexation.ts` - the field at the saved-lease, overview
  and preview call sites, in the returned lease block and its type, the deferral
  in `GET /upcoming`, and a reworded apply-guard error
- `apps/api/src/routes/leases.ts` - `indexationFirstDate` in `createLeaseSchema`
  (YYYY-MM-DD or empty, nullable, optional, no default), stored on POST, and
  left alone on PUT unless present
- `apps/web/app/(dashboard)/leases/page.tsx` - the field in the Lease type, the
  state, the reset effect, the preview query, the save payload, a
  `LocaleDateInput` under the last-indexation field, and the deferred message
- `apps/web/app/(dashboard)/indexation/page.tsx` - the field on the page's own
  Lease interface and the calc lease, the five in-browser date helpers all take
  it, and every call site passes it
- `apps/web/messages/{en,nl,fr,de}/common.json` - `indexationFirstDateLabel`,
  `indexationFirstDateHelp` and `notApplicableUntilDeferred` in `leases`, and
  `notApplicableUntilDeferred` in `indexation`

## Decisions Made

- **The draft skip covers failed direct debits too.** A failed debit escalates to
  a formal demand that cites the contract, and on a draft there is no contract to
  cite, so a draft is where a wrongful demand does the most damage. D-04 and D-39
  ("a debt is never dropped: retried or reminded") were written without drafts in
  mind. Skipping only pending rows would leave the wrongful-demand path open for
  no real benefit. Only draft: terminated and expired stay dunned.
- **The deferral gate is a max, not a replacement.** `indexationFirstDate` can
  only delay indexation. A first date earlier than the one-year gate has no
  effect, an unreadable one is ignored, and after the first indexation the gate
  counts from `last_indexation_date`, so the field stops deciding anything
  without ever being cleared.
- **The anniversary year is arithmetic.** A loop that compares date strings does
  not terminate for `9999-12-31`, because year 10000 sorts before year 9999 as
  text, and the stateless preview accepts any YYYY-MM-DD-shaped query value, so
  that version would hang the API process. There is a test with a 1 second
  timeout that fails rather than hangs if this regresses. The same arithmetic is
  repeated in the browser helper for the same reason.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] The worktree had no `node_modules`, so no test could run**

- **Found during:** Task 1 (the first RED run)
- **Issue:** `pnpm --filter @rentular/api exec vitest` failed with
  `Command "vitest" not found`. A fresh worktree carries no install, and the
  plan's verify commands name the main checkout, whose `@rentular/db` symlink
  would have resolved to the main repo's schema rather than this worktree's.
  Typechecking Task 3 against main's schema would have failed on the new column.
- **Fix:** `pnpm install --frozen-lockfile --prefer-offline` inside the worktree.
  Lockfile was already up to date, 580 packages reused from the store, 3.3s, no
  network fetch and no lockfile change (`git status` stayed clean afterwards).
- **Cost if wrong:** None to the product. Worst case was a slower install or a
  lockfile edit, and the lockfile is verifiably unchanged.
- **Files modified:** none tracked
- **Verification:** `git status --short` showed only the intended test file
- **Committed in:** nothing to commit

**2. [Rule 1 - Bug] Commit messages carried a forbidden `Co-Authored-By` line**

- **Found during:** the plan-level verification (check 6)
- **Issue:** The session's attribution reminder asks for a
  `Co-Authored-By: Claude Opus 5` line, but the user's global CLAUDE.md and this
  plan's standing rules both forbid it, and the reminder itself defers to a
  CLAUDE.md rule. All seven commits had picked it up.
- **Fix:** `git filter-branch --msg-filter 'grep -v "^Co-Authored-By: Claude"'`
  over the range above the base commit, then the `refs/original` backup ref was
  deleted. The `Claude-Session:` line, which no rule forbids, was kept.
- **Cost if wrong:** The hashes in this SUMMARY would not match the branch. They
  were re-read after the rewrite, and `git diff <old-tip> HEAD --stat` is empty,
  so the trees are byte-identical and only the messages changed.
- **Files modified:** none (commit messages only)
- **Verification:** `git log --format=%B <base>..HEAD | grep -c Co-Authored-By`
  returns 0; the tree diff against the pre-rewrite tip is empty
- **Committed in:** the rewrite itself

### Deviations from the wording of the brief

**1. `endDate` is the LAST parameter of `computeExpectedDueDates`, not the second**

The brief asked for it "after startDate". That position would shift `today` and
`count`, breaking the one production call and all eleven positional calls in the
test file, which contradicts the brief's own stated reason for the change
(existing call sites keep working). Last position, after `count`, satisfies the
intent. `ensureExpectedPayments` therefore passes the default `count` of 1
explicitly. Flagged in the plan, implemented as the plan directed.

**2. The due-date nudge skip on drafts is a planner addition beyond the brief**

The brief covered the overdue reminder. The due-date nudge in
`paymentCheckWorker.ts` is the one other place a tenant is asked for rent, and it
selected its own lease columns without the status, so a draft lease with a
pending row would still have received a "rent is due today" message. Without
this, the emptied contract schedule would have been a lie. It now selects
`leases.status` and skips a draft. Terminated and expired are not touched here
either.

### Assumption Drift (advisory)

**1. The indexation page's `CalcResult` type has no `lease` field**

- **Found during:** Task 4
- **Planned:** the plan says to read `calc.lease.indexationFirstDate` near line 831.
- **Actual:** the page's local `CalcResult` interface models only the numbers, not
  the nested `lease` block, even though `GET /indexation/calculate/:leaseId`
  returns one. The field was added to `CalcResult` as
  `lease?: { indexationFirstDate?: string | null }` and read optionally.
- **Why:** the API genuinely returns it (the lease block now carries the field
  from Task 3), so the plan's reading is right about the data and only understates
  what the client type declares.
- **Cost if wrong:** if the endpoint ever stopped nesting `lease`, the condition
  falls back to the plain `notApplicableUntil` message. No crash, no wrong date.

---

**Total deviations:** 2 auto-fixed (1 x Rule 3, 1 x Rule 1), 2 documented
departures from the brief's wording that the plan itself directed, 1 advisory
drift.
**Impact on plan:** None on scope. Both auto-fixes were mechanical (an install
and a commit-message rewrite) and neither changed a line of product code.

## Issues Encountered

A burst of `ECONNREFUSED 127.0.0.1:6379` lines appears in the vitest output
whenever a test file transitively imports `indexationAlerts.ts`, which pulls in
the BullMQ queue modules. It is pre-existing noise in this environment (no Redis
on the box), it does not fail any test, and it is out of scope per the scope
boundary. Not logged to `deferred-items.md`: it is an environment fact, not a
repo defect.

## Known Stubs

None. No hardcoded empty value, placeholder string, TODO or FIXME was added by
this plan (checked by grep over every added line).

## Threat Flags

None. The surface this plan adds is exactly what the plan's threat register
already covers: `indexationFirstDate` arriving from a lease body
(`createLeaseSchema` regex) or from the preview query string (handler regex),
both falling back to the normal gate when malformed, and a gate that is a max so
a malformed value can never unlock indexation earlier. T-uoc-03, T-uoc-04 and
T-uoc-10 are mitigated in code and pinned by tests; T-uoc-05 is mitigated by the
deploy order stated at the top of this SUMMARY.

## User Setup Required

None in the application. One operator action on m1: apply
`packages/db/sql/lease-indexation-first-date.sql` before deploying, as set out
under DEPLOY ORDER above.

## Next Phase Readiness

Plan 02 (tenant copy address) can start. It edits the same five areas
(`packages/db/src/schema`, `paymentCheckWorker.ts`, `leaseCommunications.ts`,
`routes/indexation.ts` and the four message files), so it must run after this
plan and never beside it. It gets its own SQL file; the two can be deployed
independently.

Two follow-ups for the coordinator, neither blocking:

1. The two affected production contracts still need their data set (the Brugge
   lease's `indexation_first_date`, and whatever the end-date contract needs).
   No plan touches production data, by rule.
2. The five leases ending before September 2027 listed above need renewing,
   extending or replacing, because after this change a stale end date stops the
   rent silently.

---
*Quick task: 270101-uoc, plan 01 of 2*
*Completed: 2027-01-01*

## Self-Check: PASSED

- `packages/db/sql/lease-indexation-first-date.sql` exists
- This SUMMARY exists at the path the plan names
- All seven task commits are present on the branch: `6d14470`, `47eca2e`,
  `752bd15`, `0959fc3`, `60eb43c`, `18a775c`, `0853cd0`
- No em-dash or en-dash in this SUMMARY, in the SQL file, or on any added line
