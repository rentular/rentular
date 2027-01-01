---
phase: quick-270101-uoc
verified: 2027-01-01T00:00:00Z
status: human_needed
score: 15/16 must-haves verified (1 depends on production data)
has_blocking_gaps: false
overrides_applied: 0
human_verification:
  - test: "On m1, before writing the copy addresses, compare each intended cc_email with that tenant's own email and the co-tenants' emails (case-insensitive)"
    expected: "They differ. If cc_email equals the tenant's own email and the tenant is on SMS or WhatsApp, no email goes to that address"
    why_human: "Depends on production data"
  - test: "Check PAYMENT_EMAIL_TEST_PHASE in the m1 environment"
    expected: "Off. While it is on, no copy is sent for reminders, due-date nudges, landlord-link reminders or custom SMS"
    why_human: "Production configuration is not visible from the repo"
  - test: "Apply both SQL files on m1 after a mysqldump backup and before building and restarting"
    expected: "Three new nullable columns; lease and tenant pages load after the deploy"
    why_human: "DDL is applied by a human; no test ran against a real database"
  - test: "After deploy, send one reminder to a WhatsApp tenant with a copy address, then let the scheduled job run again"
    expected: "One copy email arrives at the administrator and no second one"
    why_human: "Real queue, bridge and MariaDB JSON behaviour are mocked in tests"
  - test: "In the browser, set, reload and clear the first indexation date on a contract, and the copy address on a tenant with no email"
    expected: "Values persist and clear; the indexation page shows 01/04/2029 for the deferred lease"
    why_human: "The web app has no test runner"
---

# Quick task 270101-uoc Verification Report

**Goal:** four additive changes so Rentular matches two Belgian lease contracts live in production.
**Status:** human_needed. No blocking gap found in the merged code at 9ecc9b0.
**Re-verification:** No, initial.

## Observable Truths

| # | Truth | Status | Evidence |
|---|---|---|---|
| 1 | No expected rent after endDate, last in-term month kept | VERIFIED | `expectedPayments.ts`: `due > saneEnd` breaks the loop; `lease.endDate` passed by `ensureExpectedPayments`; same guard in `ensureCurrentMonthPayment` |
| 2 | Null or pre-start endDate unchanged | VERIFIED | `saneEnd` is undefined in both cases |
| 3 | Draft leases not dunned, only draft; schedule empty; terminated and expired still dunned | VERIFIED | `reminderRows.ts` tests `=== "draft"` only; nudge selects `leases.status` and skips; `loadScheduledCommunications` returns [] |
| 4 | Apply gate refuses before 2029-04-01 | VERIFIED | Executed: `canApply:false, applicableFrom:'2029-04-01'` on 2028-04-01; apply route checks `canApply` |
| 5 | 2028-04-01 never announced | VERIFIED | `nextAnniversary`, `/upcoming`, contract schedule and the page's five date helpers all defer. No further independent computation that displays a date was found. `core.indexationDate` still holds 2028-04-01 before the deferral ends, but no web view renders it, and apply (which stores it) is refused then |
| 6 | Deferral retires after first indexation | VERIFIED | Gate is a max of the one-year gate and the first date |
| 7 | Form sets and clears the date; deferred message shown | VERIFIED | `leases/page.tsx`, `routes/leases.ts`, both message namespaces in four locales |
| 8 | One additive statement for the lease column | VERIFIED | `lease-indexation-first-date.sql` |
| 9 | Copy address and label editable in form and API | VERIFIED | `routes/tenants.ts`, `tenants/page.tsx` |
| 10 | Tenant with copy and no email can be saved; neither is refused | VERIFIED | PATCH and POST handlers (see warning 3 for a partial API patch) |
| 11 | Copy address served on every channel | UNCERTAIN | Holds when cc_email differs from every tenant's own address. Fails silently on phone channels when it equals one (warning 1) |
| 12 | Copy queued on failed phone send, once across retries | VERIFIED | `sendCopyOnce` in both success and error branches; `copyAlreadyQueued` parses string metadata with its own `asMeta`; `type` is per reminder level, so a friendly copy does not suppress a formal one |
| 13 | No-email tenant with copy gets email-only messages at the copy address | VERIFIED | Executed: `to` is promoted to the copy address |
| 14 | No empty or malformed To; bad stored copy ignored | VERIFIED | `isSinglePlainAddress`; guards in `sendReminder`, `sendReminderViaPreferredChannel`, `queueTenantCopy`; existing `!rec.to` guards |
| 15 | Previews list the copy only where an email is queued | VERIFIED | `leaseCommunications.ts`, `routes/indexation.ts` |
| 16 | Two additive statements for the tenant columns | VERIFIED | `tenant-cc-email.sql` |

## Specific review points

- **Deferred date in all listed places:** yes, all five.
- **deferAnniversary is numeric, no loop:** yes. `("2028-04-01","9999-12-31")` returned `10000-04-01` at once. The browser helper is also arithmetic.
- **copyAlreadyQueued parses JSON strings:** yes.
- **Empty To:** no path found, including a null own email with a copy address set.
- **Draft skip limited to draft:** yes.
- **Nullable and optional:** all three columns are nullable, new parameters are optional. With a null copy address `copyOnly` is null and dispatch is unchanged. The one difference is an extra recipient lookup in the due-date nudge.

## Warnings (not blocking)

1. **Copy address equal to a tenant's own address is dropped from phone-channel copies.** `pickLeaseRecipients` skips it (`ownEmails.has(key)`). Executed with own email and cc both `admin@law.be`, channel WhatsApp: `copyOnly: null`, so the administrator gets no email. This is plausible data, because email was required until now and a landlord may have entered the administrator's address as the tenant's email. The form hint promises the copy also applies on SMS and WhatsApp. The plan specified this dedupe, so it is a design point to decide. A fix would keep such an address in `copyOnly` (still deduped from Cc).
2. **A first date that is not an anniversary is shown late.** For start 04-01 and first date 2029-06-15, the apply gate and the alert open on 2029-06-15, while `nextAnniversary`, `/upcoming`, the contract schedule and the indexation page say 2030-04-01. As planned; the live contract (2029-04-01) is not affected.
3. **A partial API PATCH can leave a tenant with neither address.** Clearing only `ccEmail` on a tenant whose email is null is accepted. The web form always sends `email`, so it is refused there.
4. **A manual reminder can still be sent on a draft.** `manualReminder.ts` does not look at the lease status. The goal's automatic overdue path is covered.

## Housekeeping

| Check | Result |
|---|---|
| SQL files: only `ADD COLUMN IF NOT EXISTS`, no write statements | PASS |
| No drizzle-kit run in the diff (only a comment mentions it), no change under `drizzle/`, no new script, no package or lockfile change | PASS |
| No production data change | PASS |
| Em-dash or en-dash on added lines since 7d84f3f, and in commit messages | none |
| Co-Authored-By in commits since 7d84f3f | none |

## Behavioral checks

Ran `reminderRows`, `tenantCopyEmail`, `reminderChannel`, `indexationCalc` and `expectedPayments` tests: 5 files, 227 tests passed. The full suite and tsc were left to the orchestrator and are not confirmed here.

---

_Verifier: Claude (bm-verifier)_
