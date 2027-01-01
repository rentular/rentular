---
phase: quick-270101-uoc
plan: 02
subsystem: tenant-correspondence
tags: [bewindvoering, copy-address, reminders, whatsapp, ddl]
requires:
  - "270101-uoc-01 (merged: draft-lease dunning skip, deferred first indexation)"
  - "tenants.cc_email and tenants.cc_label applied on m1 BEFORE the code deploy"
provides:
  - "tenants.cc_email / tenants.cc_label (nullable) plus hand-written additive DDL"
  - "pickLeaseRecipients copyEmails, copyOnly, toIsCopy and the sole-recipient promotion"
  - "services/tenantCopyEmail.ts: copySubject, queueTenantCopy, copyAlreadyQueued"
  - "sendReminder copy mode (copyTo, copyOf)"
  - "a copy on every reminder, due-date nudge, landlord-link reminder and custom SMS"
affects:
  - "apps/api/src/jobs/paymentCheckWorker.ts (overdue ladder and due-date nudge)"
  - "apps/api/src/routes/landlordActions.ts (landlord email link)"
  - "apps/api/src/routes/communications.ts (custom SMS)"
  - "apps/api/src/routes/indexation.ts and services/leaseCommunications.ts (previews)"
tech-stack:
  added: []
  patterns:
    - "JSON metadata from MariaDB is parsed before it is read (asMeta pattern)"
    - "copy-mode reuse of sendReminder rather than a second email template"
key-files:
  created:
    - packages/db/sql/tenant-cc-email.sql
    - apps/api/src/services/tenantCopyEmail.ts
    - apps/api/src/services/__tests__/tenantCopyEmail.test.ts
  modified:
    - packages/db/src/schema/tenants.ts
    - apps/api/src/lib/leaseRecipients.ts
    - apps/api/src/routes/tenants.ts
    - apps/api/src/services/paymentFollowUp.ts
    - apps/api/src/services/reminderChannel.ts
    - apps/api/src/services/manualReminder.ts
    - apps/api/src/services/leaseCommunications.ts
    - apps/api/src/jobs/paymentCheckWorker.ts
    - apps/api/src/routes/landlordActions.ts
    - apps/api/src/routes/communications.ts
    - apps/api/src/routes/indexation.ts
    - apps/web/app/(dashboard)/tenants/page.tsx
    - apps/web/messages/{en,nl,fr,de}/common.json
decisions:
  - "The copy is queued once a phone send is ATTEMPTED, not once it succeeds, so a down WhatsApp bridge cannot block a formal demand"
  - "copyAlreadyQueued parses string metadata, because MariaDB JSON is LONGTEXT and Drizzle 0.36 does not parse it"
  - "copyAlreadyQueued takes an optional since, so a copy from before a reminder mute cannot suppress the copy of the restarted ladder"
  - "A copy address is promoted to the sole recipient when no tenant on the lease has an email of their own"
  - "An empty tenant email is accepted on PATCH only when a copy address remains; POST still requires one"
metrics:
  duration: ~35 min
  tasks: 4
  completed: 2027-01-01
---

# Phase quick-270101-uoc Plan 02: Tenant copy address Summary

A tenant can carry one copy address that receives every written communication, and that address is served on whatever channel the tenant is actually reached on: in Cc on an email, and as a standalone email when the tenant was reached (or an attempt was made to reach them) by SMS or WhatsApp.

## DEPLOY ORDER: DDL FIRST, THEN CODE

**Apply `packages/db/sql/tenant-cc-email.sql` on m1 before building and restarting.** Same reason as plan 01: Drizzle names every column declared in the schema file in its selects, so the moment `ccEmail` and `ccLabel` exist in `packages/db/src/schema/tenants.ts`, every `select()` against `tenants` fails with "Unknown column" on a database that lacks them. `getLeaseEmailRecipients` also selects `tenants.ccEmail` explicitly.

- Safe: DDL first, old code still running. Two nullable columns nobody reads.
- Not safe: new code first. This cannot be worked around with Drizzle.

The file holds exactly two `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS` statements, both nullable, both idempotent, and no `UPDATE`, `INSERT` or `DELETE`. Nothing in this plan ran drizzle-kit and nothing connected to m1.

## PRE-DEPLOY QUERY STILL OWED (checker warning W4)

The coordinator's read-only pre-deploy query on m1 must have been **run and read** before this deploys. It was not run here, by design: this plan never connects to the production host. The affected tenant rows (`cc_email`, `cc_label`) are written separately by the orchestrator, after the DDL.

## NEW BEHAVIOUR FOR A TENANT WITH NO EMAIL OF THEIR OWN

A tenant without an email of their own was **never reached by the overdue ladder, on any channel**: three guards drop them (`paymentCheckWorker.ts` line 651, `manualReminder.ts` line 77, `landlordActions.ts` `loadReminderContext`). Those guards are unchanged, but `pickLeaseRecipients` now promotes a copy address into `to`, so they start passing. **From the moment a copy address is set on such a tenant the ladder runs**: on their phone channel with a copy to the administrator, or by email to the administrator alone when no phone channel is usable. This is intended (delivery rule 5) but it is a real change in who gets dunned, so it is worth knowing before the copy addresses are written on m1.

## What was built

| Task | What | Commits |
|---|---|---|
| 1 | Columns, DDL, recipients, tenant API, form in four languages | `d7f77a9` (RED), `af56a58` |
| 2 | `tenantCopyEmail` module and `sendReminder` copy mode | `e2e1b93` (RED), `42053d4` |
| 3 | Copy on every reminder, sent or attempted, once | `d82f644` (RED), `c8715bc` |
| 4 | Copy for the short-message sends, honest previews | `e5673f8` |

The six delivery rules each have a test. The two flagged in review as the real defects are pinned explicitly:

- `copyAlreadyQueued` parses metadata that arrives as a JSON string. A dedicated test feeds it `'{"paymentId":"pay-1","copyOf":"whatsapp"}'` as a string, so the check works on MariaDB and not only on object fixtures. Without this the administrator would receive a fresh copy every evening the bridge stayed down.
- The copy is queued once a phone send is **attempted**. Tests cover the WhatsApp bridge rejecting (copy still sent, original error still propagates) and the retry afterwards (no second copy).

## Verification actually run

All commands run from the worktree; results are the observed output, not a paraphrase.

| Check | Result |
|---|---|
| `pnpm --filter @rentular/api test` | **147 files / 2783 tests passed.** Plan 01 left it at 146 / 2716; this adds one file and 67 tests, no regressions |
| `pnpm --filter @rentular/api lint` (`tsc --noEmit`) | exit 0 |
| `pnpm --filter @rentular/web lint` (`tsc --noEmit`) | exit 0 |
| `tenant-cc-email.sql` ADD COLUMN count outside comments | `2` |
| `tenant-cc-email.sql` UPDATE/INSERT/DELETE/DROP count | `0` |
| Four locales carry `ccEmail`, `ccEmailHint`, `ccLabel`, `ccLabelPlaceholder` | all four present in all four files, JSON parses |
| Em-dash or en-dash on any added line (`git diff` base..HEAD, `+` lines) | none |
| `Co-Authored-By` in the seven commits | none |
| Untouched: `drizzle/`, `schema/leases.ts`, `lease-indexation-first-date.sql`, `emailQueueWorker.ts`, `lib/email.ts`, `src/scripts/` | none touched |
| Deleted files in any commit | none |

**Not verified, and cannot be from here:** nothing was exercised against a real database, a real mail queue, the WhatsApp bridge, or the production rows. Every result above is unit-level with the queue, bridge and database mocked. The DDL has not been applied anywhere, so no tenant read has ever run against a table that actually has these columns.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] Worktree base was behind the plan's base commit**
- **Found during:** startup branch check
- **Issue:** `git merge-base HEAD 4547fab` returned `167e39d`, so HEAD was a strict ancestor of the required base and did not contain plan 01's code.
- **Fix:** `git reset --hard 4547fab` as the startup check directs. Tree was clean and the reset was a fast-forward onto a commit containing plan 01, so nothing was discarded.
- **Cost if wrong:** would have built plan 02 on a tree without plan 01, producing conflicts in the five shared files on merge.
- **Commit:** n/a (pre-work)

**2. [Rule 1 - Bug] Whole-file JSON rewrite of the four locale files, reverted**
- **Found during:** Task 1
- **Issue:** the first attempt rewrote `common.json` with `JSON.stringify`, which reformatted all four files (9752 insertions / 9736 deletions) and re-escaped unicode.
- **Fix:** reverted with `git checkout --` on the four files and inserted the keys as text lines after `tenants.email`, then re-parsed each file to confirm valid JSON. Diff is now 4 added lines per file.
- **Cost if wrong:** an unreviewable 19k-line diff hiding the real change, plus possible mangling of the existing accented copy.
- **Files modified:** `apps/web/messages/{en,nl,fr,de}/common.json`
- **Commit:** `af56a58`

**3. [Rule 1 - Bug] Two type errors in my own new test code**
- **Found during:** Task 3
- **Issue:** `tsc` failed with TS2493/TS2532 on `mock.calls[0][0]`, because the `vi.fn(async () => ...)` stubs are typed as taking no arguments, so `calls[0]` is an empty tuple.
- **Fix:** cast the call tuple through `as unknown[]` in `manualReminder.test.ts` and `reminderChannel.test.ts`.
- **Cost if wrong:** `pnpm lint` stays red and the plan's own done criteria fail.
- **Commit:** `c8715bc`

### Assumption Drift (advisory)

**1. Plan 01's SUMMARY.md does not exist in the repo**
- **Planned:** the prompt told me to read `270101-uoc-01-SUMMARY.md` to avoid contradicting plan 01.
- **Actual:** the quick-task directory holds only the two PLAN files; the orchestrator has not committed plan 01's docs. I read plan 01's four commits (`0959fc3..4547fab`) and its SQL file instead.
- **Why:** docs commits are held by the orchestrator by design, and this plan's own SUMMARY is likewise uncommitted here.
- **Cost if wrong:** a decision recorded only in plan 01's SUMMARY and not in its code could have been contradicted. The shared files (`paymentCheckWorker.ts`, `leaseCommunications.ts`, `routes/indexation.ts`, the four message files, the schema package) were each read before editing, so this is low.

**2. `since` is compared in TypeScript, not in SQL**
- **Planned:** the plan said `since` "narrows the check to rows whose createdAt is on or after that day" without fixing where.
- **Actual:** the lease/type/channel filter is in SQL and the `since` bound is applied in TypeScript on the parsed row, alongside the metadata match.
- **Why:** the plan requires the day comparison to be on the calendar day, and the metadata match is already in TypeScript, so one pass over the same 200 rows does both.
- **Cost if wrong:** none functionally. If a lease ever exceeds 200 email rows of one type, a copy older than the 200th would not be seen and a duplicate copy could go out. That errs toward sending, which is the intended direction.

## Note on the test mocks (plan task 3, checker blocker B2)

All three mocks named in the plan were rebuilt on `importOriginal`, so a new export can never again turn up `undefined` inside these tests: `../../lib/leaseRecipients` in `manualReminder.test.ts`, `manualReminderSmsFallback.test.ts` and `landlordActionsSmsFallback.test.ts` (real `mergeCc`), and `../reminderChannel` in `manualReminder.test.ts`. Importing the real `reminderChannel` in that test starts no queue and opens no connection (the email and SMS queue workers were already mocked there, and `getDb` is lazy), so no factory had to stay bare.

## Documented limits (carried from the plan, not fixed)

1. The ingebrekestelling from `services/formalNotice.ts` is a printed letter with no email leg. The copy address does not apply to it. The emailed formal and final reminders are covered.
2. The landlord email link cannot remind a tenant who has neither an email of their own nor a copy address: `loadReminderContext` returns null and the page shows notfound. That path was unreachable before this plan and stays so.
3. A tenant with **no email and no copy address** is still skipped by the overdue ladder whatever their channel. The due-date nudge does reach them. This is a planning finding outside the brief; **the orchestrator should decide whether to fix it.**

## Known Stubs

None. No placeholder values, no hardcoded empties flowing to UI, no TODO or FIXME added.

## Threat Flags

None. The plan's threat model covers every surface this touches, and each `mitigate` disposition is implemented: single-address validation in the route (T-uoc-01, T-uoc-02), `isSinglePlainAddress` dropping a hand-written bad row in `pickLeaseRecipients` (T-uoc-07), empty-To guards in both `sendReminder` and `sendReminderViaPreferredChannel` plus `queueTenantCopy` returning early (T-uoc-08), test-phase suppression in copy mode and in `queueTenantCopy` (T-uoc-09), `copyAlreadyQueued` with string-metadata parsing (T-uoc-11) and its `since` bound (T-uoc-13), nullable additive DDL applied before the deploy (T-uoc-05). No package added or upgraded (T-uoc-SC).

## Self-Check: PASSED

All three created files exist on disk. All seven commits resolve in `git log`. No untracked files. No deletions in any commit.
