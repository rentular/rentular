---
phase: 12-billing-and-plan-limits-aligned-with-the-public-pricing
plan: 01
status: paused
subsystem: billing
tags: [stripe, drizzle, mysql, mariadb, vitest, sms, timezone]

# Dependency graph
requires:
  - phase: 09-psd2-bank-connection-flow
    provides: bank_connections with its status enum, counted as monitored accounts
  - phase: 04-notifications-payment-follow-up
    provides: communications log with channel and status, the SMS fair-use count reads it
provides:
  - billing_accounts table mirroring the Stripe subscription, one row per user
  - users.billing_exempt, a per-user exemption from every limit and charge
  - communications index on (owner_id, channel, sent_at) for the SMS month count
  - hand-written idempotent DDL for m1 in packages/db/sql/phase-12-billing.sql
  - shared FREE_PROPERTY_LIMIT, SMS_FAIR_USE_LIMIT, public prices, BillingErrorCode
  - apps/api/src/lib/billing.ts, the single enablement switch and every plan gate
  - BILL-01 to BILL-06 in REQUIREMENTS.md with traceability rows
affects: [12-02, 12-03, 12-04, 12-05, 12-06, 12-07, 12-08, 12-09, 12-10, 12-11, 12-12, 15-tenant-accounts]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Single enablement switch: key AND both price ids, never isStripeConfigured alone"
    - "Plan state from one joined row per call, no in-memory cache"
    - "Calendar month boundary via Intl.DateTimeFormat, no date library"

key-files:
  created:
    - packages/db/src/schema/billing.ts
    - packages/db/sql/phase-12-billing.sql
    - packages/shared/src/constants/billing.ts
    - apps/api/src/lib/billing.ts
    - apps/api/src/lib/__tests__/billing.test.ts
  modified:
    - packages/db/src/schema/users.ts
    - packages/db/src/schema/communications.ts
    - packages/db/src/schema/index.ts
    - packages/shared/src/constants/index.ts
    - .env.example
    - .planning/REQUIREMENTS.md

key-decisions:
  - "Billing is on only when STRIPE_SECRET_KEY and both new price ids are set, so a deploy with the existing production key cannot switch limits on before checkout works"
  - "past_due counts as a live subscription: cutting a landlord off while Stripe is still retrying the card would punish a decline Stripe has not given up on"
  - "An errored bank connection stays billable, because the consent is still live and only the last sync failed"
  - "getSmsAllowance deliberately does not use isUnlimited: Onbeperkt is not unlimited for SMS, it still has the fair-use ceiling"
  - "The .env.example Stripe block was replaced rather than added to, because the old Starter/Standard/Professional price ids were already in it"

patterns-established:
  - "Pattern 1: isBillingEnabled is the one switch; every gate returns allowed when it is false"
  - "Pattern 2: getBillingState is one primary key lookup joined with the exemption flag, no cache"
  - "Pattern 7: monthStartInTz derives the UTC instant of local midnight on the first from Intl parts"

requirements-completed: []

# Metrics
duration: 12min
completed: 2026-12-23
---

# Phase 12 Plan 01: Billing foundation Summary

**billing_accounts plus users.billing_exempt, the shared 3-property and 50-SMS limits, and lib/billing.ts with 34 passing tests gating every limit behind one Stripe enablement switch. Paused before Task 1, which needs the owner's answers about the production Stripe key.**

## Status: paused at the owner checkpoint

Tasks 2 and 3 are complete and committed. Task 1 is the blocking checkpoint and
is **not** done: it needs four answers from the owner that no agent can produce.
Nothing was created, updated or archived in Stripe, and nothing in this plan
reads a Stripe key or talks to the Stripe API.

Task 1 was executed out of order on purpose. It gates everything that touches
Stripe, and none of the work in Tasks 2 and 3 does: the schema, the DDL, the
shared constants and the helper are all local. Doing them first means the owner
is not waiting on groundwork while the question sits unanswered.

### Stripe key verification

**Not yet answered. Awaiting the owner.** Plans 11 and 12 read this section, so
it must be filled in before either runs.

The question exists because production (m1, `/var/www/rentular.com/.env`)
already has `STRIPE_SECRET_KEY` set with an `mk_` prefix, which Stripe's own key
documentation does not list, alongside the old `STRIPE_PRICE_STARTER`,
`STRIPE_PRICE_STANDARD` and `STRIPE_PRICE_PROFESSIONAL` ids and a
`STRIPE_WEBHOOK_SECRET`. If that key is live and limits switch on at deploy
while checkout cannot work, free accounts over 3 properties are stuck with no
upgrade path (RESEARCH Pitfall 1). Plan 01 removes the deploy-time half of that
risk by requiring both price ids as well, but it cannot tell what the key is.

**What is needed, four answers:**

1. **Is the key valid?** Stripe Dashboard, Developers, API keys. Is there a key
   matching the m1 value, and is it a standard secret key, a restricted key, or
   a platform managed key?
2. **Live or test?** Check the same page with test mode toggled.
3. **A test-mode key** (`sk_test_` or `rk_test_`) the executor may use for the
   Plan 11 test-mode setup and the Plan 12 UAT, or "use the existing key" if it
   already is a test key.
4. **Archive consent:** may the old Starter, Standard and Professional prices be
   archived (set inactive, never deleted) at go-live?

Read-only check from m1, which creates nothing and reports `livemode`:

```
ssh m1
cd /var/www/rentular.com/apps/api
set -a; . ../../.env; set +a
node -e "const S=require('stripe');new S(process.env.STRIPE_SECRET_KEY).balance.retrieve().then(b=>console.log('valid, livemode=',b.livemode)).catch(e=>console.error('INVALID:',e.message))"
```

Answer with the key's validity and mode, not the key value. Nothing in this
phase needs the secret written down anywhere outside m1's `.env`.

## Performance

- **Duration:** 12 min
- **Started:** 2026-12-23T02:20:00Z
- **Completed:** 2026-12-23T02:32:33Z
- **Tasks:** 2 of 3 (Task 1 is the blocking owner checkpoint)
- **Files modified:** 11

## Base commit

Started from `f2ab6b5` ("docs(14): poll the Holosign spec hourly instead of
every two hours"). The worktree was spawned at `a803941`, which is an **ancestor**
of the expected base, so the startup check reset the worktree forward to
`f2ab6b5` as instructed. Working tree was clean before the reset, nothing was
discarded.

## Accomplishments

- One authoritative enablement switch. `isBillingEnabled()` needs the secret key
  **and** both new price ids. With any of the three missing every gate returns
  allowed, which is what makes BILL-06 (self-hosted unlimited) true by
  construction rather than by remembering to check.
- The exemption is a per-user column, not an id in the code. `users.billing_exempt`
  defaults to false and has no API write path in this phase; the operator DDL is
  the only thing that sets it.
- `billing_accounts` mirrors the Stripe subscription and nothing more. Amounts,
  VAT, proration and invoices stay in Stripe.
- The property and SMS gates behave per the locked decisions: 3 active properties
  on Gratis with archived rows freeing a slot, SMS refused on plan before it is
  refused on count, 50 per calendar month in the account's timezone.
- Schema and DDL mirror each other and `drizzle-kit` was never run.

## Task Commits

1. **Task 1: Owner verifies the production Stripe key** - not executed, blocking checkpoint
2. **Task 2: Requirements, schema, DDL file, shared constants, env example** - `4050cee` (feat)
3. **Task 3: lib/billing.ts plan-check helper with unit tests** - `845416b` (test, RED) then `658c118` (feat, GREEN)

No refactor commit: the implementation needed no cleanup pass.

## Files Created/Modified

- `packages/db/src/schema/billing.ts` - `billingAccounts` table: customer and
  subscription ids, status, the two subscription item ids, the bank tracking
  quantity, period end and cancel flag.
- `packages/db/sql/phase-12-billing.sql` - Idempotent additive DDL for m1: the
  `billing_exempt` column, the `billing_accounts` table, the SMS count index, the
  one-off exemption UPDATE, and a closing `SHOW CREATE TABLE`. Carries the note
  about dropping the foreign key line if `users.id` collation refuses it.
- `packages/shared/src/constants/billing.ts` - `FREE_PROPERTY_LIMIT`,
  `SMS_FAIR_USE_LIMIT`, the two public prices, the VAT rate and `BillingErrorCode`.
- `apps/api/src/lib/billing.ts` - The switch, the state lookup and every gate.
- `apps/api/src/lib/__tests__/billing.test.ts` - 34 tests over a FIFO-queued fake
  query builder.
- `packages/db/src/schema/users.ts` - `billingExempt` column.
- `packages/db/src/schema/communications.ts` - `communications_owner_channel_sent_idx`.
- `packages/db/src/schema/index.ts`, `packages/shared/src/constants/index.ts` - Re-exports.
- `.env.example` - Stripe block rewritten for the new price ids.
- `.planning/REQUIREMENTS.md` - BILL-01 to BILL-06 and six traceability rows.

## Verification (actually run, with observed output)

| Check | Command | Observed |
|-------|---------|----------|
| Billing tests | `vitest run src/lib/__tests__/billing.test.ts` | 1 file passed, **34 tests passed** |
| Same, UTC process zone | `TZ=UTC vitest run src/lib/__tests__/billing.test.ts` | 1 file passed, 34 tests passed |
| Same, far-away zone | `TZ=America/Los_Angeles vitest run ...` | 1 file passed, 34 tests passed |
| Full API suite | `vitest run` | **107 files passed, 1682 tests passed** |
| Typecheck | `tsc --noEmit` in apps/api | exit 0 |
| New schema actually compiled | `tsc --noEmit --listFiles \| grep billing.ts` | both new files resolve **inside the worktree**, not the main checkout |
| Requirement entries | `grep -c "BILL-0[1-6]" .planning/REQUIREMENTS.md` | 12 |
| DDL idempotence | `grep -v '^--' phase-12-billing.sql \| grep -c "IF NOT EXISTS"` | 3 |
| Helper exports | per-name grep over the 12 required exports | 12 of 12 present |
| No Stripe client in the helper | `grep -n "isStripeConfigured\|from \"stripe\"\|new Stripe"` | no match |
| No em or en dashes | `grep -nP "[\x{2013}\x{2014}]"` over every touched file | no match |

**Not verified, and cannot be here:** the DDL has not been applied to any
database. It is hand-written for the operator to run on m1 after a backup, per
the standing rule, and the matching schema is only proven by typecheck. The
`UPDATE users SET billing_exempt = TRUE WHERE email = 'jnuyens@gmail.com'` has
not run anywhere.

## Decisions Made

- **`past_due` keeps the Onbeperkt plan.** Stripe is still retrying; dropping
  the landlord to Gratis mid-dunning would disable SMS over a card decline
  Stripe has not given up on. `canceled` drops to Gratis immediately.
- **`getSmsAllowance` does not call `isUnlimited`.** Exempt and billing-off
  accounts skip the count, but an Onbeperkt account must still be counted, so
  the two cases are handled separately with a comment saying why. This is the
  one place where reusing `isUnlimited` would silently remove the fair-use
  ceiling.
- **Queued SMS count by default**, with a `sentOnly` option for the worker's
  second check. A burst of 60 reminders in one evening run would otherwise all
  pass the gate while none is sent yet. Failed rows never count either way, so
  "counted on actually sent SMS" still holds.
- **The `.env.example` Stripe block was replaced, not appended to.** See
  deviation 1.
- **No prettier pass on the new files.** The repo has no prettier config, so
  running it would reformat to an 80-column default that does not match the
  surrounding code. Files follow the existing house style by hand.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] Replaced the existing .env.example Stripe block instead of adding a new one**
- **Found during:** Task 2
- **Issue:** The plan and RESEARCH both say `.env.example` has no Stripe entries
  today ("`.env.example` has no STRIPE entries today", RESEARCH Runtime State
  Inventory). It does: a `# ----- Stripe, for selling subscriptions (optional) -----`
  block with `STRIPE_PRICE_STARTER`, `STRIPE_PRICE_STANDARD` and
  `STRIPE_PRICE_PROFESSIONAL`. Appending a second block would have left the file
  with two Stripe sections and failed the plan's own acceptance criterion
  ("`.env.example` contains ... and not `STRIPE_PRICE_STARTER`").
- **Fix:** Rewrote the existing block in place with the Phase 12 heading, the six
  new variables and the enablement comment. The three old price ids are gone.
- **Cost if wrong:** A self-hoster copying `.env.example` would not see the old
  variable names. Nothing reads them after Plan 04 removes `PLANS` from
  `routes/stripe.ts`, and m1's own `.env` is edited by hand in Plan 12, so the
  cost is a doc-only inconsistency for one plan's duration.
- **Files modified:** `.env.example`
- **Verification:** `grep` confirms both new ids present and `STRIPE_PRICE_STARTER` absent.
- **Committed in:** `4050cee`

**2. [Rule 1 - Standing rule] Removed a pre-existing em dash in communications.ts**
- **Found during:** Task 2
- **Issue:** The plan's acceptance criterion is "No U+2013 or U+2014 characters
  in any file touched". `packages/db/src/schema/communications.ts` line 20 already
  carried one in a comment from an earlier phase, so touching the file to add the
  index would have failed that check.
- **Fix:** The dash in `(optional ... some communications are property-wide)`
  became a colon. One character, comment only.
- **Cost if wrong:** None. Comment text, no behavior.
- **Files modified:** `packages/db/src/schema/communications.ts`
- **Verification:** `grep -nP "[\x{2013}\x{2014}]"` over every touched file returns nothing.
- **Committed in:** `4050cee`

### Assumption Drift (advisory)

**1. The communications channel enum is wider than the plan's interface block says**
- **Found during:** Task 3
- **Planned:** The plan quotes `channel enum("email","sms","letter","whatsapp")`.
- **Actual:** It is `("email","sms","letter","whatsapp","signal","internal")`.
- **Why:** The interface block was extracted before the Signal and internal-note
  work landed.
- **Effect:** None on this plan. Every query here filters `channel = "sms"`, so a
  wider enum changes nothing. Flagged because later plans in the phase may reuse
  that same quoted snippet when writing channel fallback logic, and "fall back to
  WhatsApp then email" (BILL-03) now has two more channel values to not fall into.
- **Cost if wrong:** Low. A later plan could write a channel switch that misses
  `signal` or `internal`, which would show up as an unhandled branch rather than
  as wrong billing.

**2. Neither @rentular/db nor @rentular/shared has a lint script**
- **Found during:** Task 2
- **Planned:** `pnpm --filter @rentular/db lint && pnpm --filter @rentular/shared lint`.
- **Actual:** Neither package has a `lint` script or its own `tsconfig.json`. Only
  `@rentular/api` has `lint: tsc --noEmit`.
- **Why:** The packages are source-imported workspace deps, typechecked by whoever
  consumes them.
- **Effect:** Typechecking was done by running the API's `tsc --noEmit`, which
  compiles both packages' sources. Confirmed with `--listFiles` that both new
  files are in the program, so the acceptance criterion ("db and shared packages
  typecheck, exit 0") is genuinely met, just not by the command the plan names.
- **Cost if wrong:** None observed. If a future plan adds a db-only or shared-only
  type error in code the API never imports, no check would catch it.

---

**Total deviations:** 2 auto-fixed (1 blocking, 1 standing-rule compliance).
**Assumption drift:** 2 advisory, neither blocking.
**Impact on plan:** None on scope. Both fixes were needed to satisfy the plan's
own acceptance criteria.

## Issues Encountered

**The worktree was spawned at a stale base.** `git merge-base HEAD f2ab6b5`
returned `a803941`, meaning the worktree started two commits *behind* the
expected base rather than on it. Resolved by the mandated
`git reset --hard f2ab6b5` with a clean working tree. Worth noting because the
prompt flags this as a repeat occurrence in this project, and it happened again.

**No `node_modules` in the worktree, and the obvious fix was wrong.** A worktree
gets no dependencies. Symlinking the main checkout's `apps/api/node_modules`
wholesale looked fine but is a trap: its `@rentular/db` link resolves to
`/home/rob/src/rentular/source/packages/db`, so every test and typecheck would
have run against the **main checkout's schema**, which has no `billing.ts`. The
tests would have passed while proving nothing about the worktree's code.
Resolved by building `apps/api/node_modules` as a real directory of per-entry
symlinks (including `.bin`, which `ls` hides) with `@rentular/db` and
`@rentular/shared` pointed at the worktree's own packages, then confirming with
`readlink -f` and `tsc --listFiles` that compilation reads worktree files.

If a later agent needs to run these tests in a fresh worktree, the recipe is:

```
ln -s <main>/node_modules node_modules
ln -s <main>/packages/db/node_modules packages/db/node_modules
ln -s <main>/packages/shared/node_modules packages/shared/node_modules
mkdir -p apps/api/node_modules/@rentular
for e in $(ls -a <main>/apps/api/node_modules | grep -v '^\.\.\?$' | grep -v '^@rentular$'); do
  ln -s "<main>/apps/api/node_modules/$e" "apps/api/node_modules/$e"
done
ln -s ../../../../packages/db apps/api/node_modules/@rentular/db
ln -s ../../../../packages/shared apps/api/node_modules/@rentular/shared
```

These symlinks are build environment only, were removed before this summary was
committed, and are not part of any commit.

## Known Stubs

None. Every export in `lib/billing.ts` is implemented and tested. Nothing in
this plan renders UI, so there is no placeholder copy to wire up.

## Threat Flags

None. The plan's threat register covers everything this plan introduces:

- **T-12-01** (elevation, `isBillingEnabled`): mitigated. The switch requires the
  key and both price ids, so the existing production key alone cannot turn limits
  on. Covered by three tests.
- **T-12-02** (tampering, `users.billing_exempt`): mitigated. No route in the
  codebase writes the column. Set only by the operator DDL.
- **T-12-03** (disclosure, `logBillingBootState`): mitigated. A test asserts the
  warning contains `[Billing]` and does **not** contain the key value.
- **T-12-04** (DoS, `countSmsThisMonth`): mitigated. The `(owner_id, channel,
  sent_at)` index exists in both the schema and the DDL.
- **T-12-SC** (npm installs): no packages were added.

No new network endpoint, auth path, file access or trust-boundary schema change
beyond the register. `billing_accounts` holds Stripe ids and a status, no card
data, no PII beyond the user id it is keyed on.

## User Setup Required

**Blocking, from the owner, before Plan 11 or Plan 12 can run:** the four Stripe
key answers in the "Stripe key verification" section above.

**Operator work, later in the phase, not now:** `packages/db/sql/phase-12-billing.sql`
must be applied to the `rentular` MariaDB on m1 after a `mysqldump` backup, DDL
before deploy. Plan 11 owns that checkpoint. Verify afterwards with:

```
SHOW COLUMNS FROM users LIKE 'billing_exempt';
SHOW CREATE TABLE billing_accounts;
SHOW INDEX FROM communications WHERE Key_name = 'communications_owner_channel_sent_idx';
```

## Next Phase Readiness

Every contract the rest of the phase imports now exists and is tested:
`isBillingEnabled`, `getBillingState`, `isUnlimited`, `canAddProperty`,
`getSmsAllowance`, `countSmsThisMonth`, `countMonitoredAccounts`,
`monthStartInTz`, `SmsNotAllowedError`, `LIVE_SUBSCRIPTION_STATUSES`, and the
shared limits and error codes. Plans that only consume these can proceed.

**Blocked until the owner answers:** anything that creates or changes a Stripe
object, which is Plan 11 (the setup script run) and Plan 12 (the m1 rollout and
UAT). Plan 03 may write the setup script, since writing it creates nothing.

**Also outstanding:** `.env.production.example` still names the three old price
ids. Logged in `deferred-items.md`, out of scope here.

---
*Phase: 12-billing-and-plan-limits-aligned-with-the-public-pricing*
*Plan 01 paused at the owner checkpoint: 2026-12-23*

## Self-Check: PASSED

All five created source files and both planning files exist on disk. All three
commit hashes (`4050cee`, `845416b`, `658c118`) resolve in `git log`, on
`f2ab6b5` as the parent of the first.
