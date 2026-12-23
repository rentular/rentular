---
phase: 12-billing-and-plan-limits-aligned-with-the-public-pricing
plan: 05
status: complete
subsystem: billing
tags: [hono, drizzle, bullmq, vitest, smovin-import]

# Dependency graph
requires:
  - phase: 12-01
    provides: canAddProperty, the single property gate behind the Stripe enablement switch
  - phase: 03-smovin-import
    provides: importWriteWorker with its per-property loop and importedCounts
provides:
  - 402 PROPERTY_LIMIT on POST /properties, the server-side half of BILL-02
  - apps/api/src/services/importPlanLimit.ts, decidePropertySlot and planImportSlots
  - skippedPlanLimit in importSessions.importedCounts
affects: [12-10, 12-12]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Both insert paths gated, never the UI: the route and the import worker each ask canAddProperty"
    - "Slot arithmetic extracted to a pure module because the worker starts a BullMQ Worker on import"
    - "402 bodies branch on a code field, never on the message text"

key-files:
  created:
    - apps/api/src/services/importPlanLimit.ts
    - apps/api/src/services/__tests__/importPlanLimit.test.ts
    - apps/api/src/routes/__tests__/propertiesLimit.test.ts
  modified:
    - apps/api/src/routes/properties.ts
    - apps/api/src/jobs/importWriteWorker.ts

key-decisions:
  - "A duplicate costs no slot: the import reuses the row that is already there, so a Gratis landlord can still re-run an import to pick up new tenants and leases"
  - "A property with no slot left is skipped together with its tenants, leases and payments, because without a property row there is nothing to attach them to"
  - "The gate is read from the authenticated owner id, never from a body field, and it runs before any insert"
  - "An import where every property is over the limit still completes rather than fails, with all-zero counts and a message that explains why"

patterns-established:
  - "Pattern 1: canAddProperty(ownerId) right after getRequiredUserId and before getDb, so a refused create never opens a connection"
  - "Pattern 2: slots are computed once per import with canAddProperty(userId, 0) and spent by the pure helper in the loop"

requirements-completed: [BILL-02]

# Metrics
duration: 9min
completed: 2026-12-23
---

# Phase 12 Plan 05: Server-side property limit Summary

**Both property insert paths now refuse a 4th property on the free plan: POST /properties answers 402 with `code: "PROPERTY_LIMIT"` and inserts nothing, and the Smovin import spends a slot per genuinely new property while duplicates reuse rows for free, reporting `skippedPlanLimit` for the UI. 16 new tests, 1705 passing in the API suite.**

## Base commit

Spawned at `a803941`, which is an **ancestor** of the expected base. The startup
check reset the worktree forward to `9eaa511` ("chore(12): merge wave 1 worktree
(12-02 bank tracking copy)") as instructed. The working tree was clean before
the reset, nothing was discarded, and `apps/api/src/lib/billing.ts` was present
afterwards, so `canAddProperty` was there to call. Third executor in this phase
to arrive at a stale base.

## Performance

- **Duration:** 9 min
- **Started:** 2026-12-23T02:38:40Z
- **Completed:** 2026-12-23T02:47:00Z
- **Tasks:** 2 of 2
- **Files modified:** 5 (3 created, 2 modified)

## Accomplishments

- **The limit holds where the data is written, not where it is displayed.**
  Both the HTTP route and the import worker call `canAddProperty` themselves.
  A Personal Access Token or the MCP server posting straight to
  `POST /api/v1/properties` hits the same gate as the dashboard, and so does a
  background import that has no request context at all (T-12-19).
- **The 402 body is machine-readable.** `code: "PROPERTY_LIMIT"` plus the
  caller's own `count`, `limit` and `upgradeUrl: "/settings?tab=billing"`, so
  Plan 10 can branch on the code and never has to match a message string.
- **Nothing existing is touched.** The gate sits only on create. Two tests pin
  that down: PATCH and DELETE on a property while the account reports
  `{ allowed: false, count: 9, limit: 3 }` both succeed and never consult
  `canAddProperty` (D-02, T-12-20).
- **Duplicates stay free in the import.** Re-running an import on an account
  with no slots left still reuses the existing property rows and imports their
  new tenants and leases. Only a genuinely new property can run into the limit.
- **A skipped property takes its children with it.** Without a property row its
  tenants, leases and payments have nothing to attach to, so the loop
  `continue`s past all of them rather than creating orphans.

## Task Commits

1. **Task 1: Gate POST /properties with canAddProperty** - `29dc5ae` (test, RED)
   then `07df027` (feat, GREEN)
2. **Task 2: Slot-aware Smovin import** - `11f3d5d` (test, RED) then `00f26eb`
   (feat, GREEN)

No refactor commits: neither implementation needed a cleanup pass.

## Files Created/Modified

- `apps/api/src/routes/properties.ts` - One `await canAddProperty(ownerId)` in
  the `POST "/"` handler, placed after `getRequiredUserId(c)` and **before**
  `getDb()`, so a refused create does not even open a connection. Returns the
  402 contract on `!gate.allowed`. No other route changed.
- `apps/api/src/routes/__tests__/propertiesLimit.test.ts` - 6 tests over a
  wrapper app that injects `userId` the way `authMiddleware` does, with
  `@rentular/db`, `drizzle-orm`, `../../lib/billing`, `../../lib/propertyAccess`
  and `brusselsEpcFactor` mocked.
- `apps/api/src/services/importPlanLimit.ts` - `decidePropertySlot`,
  `planImportSlots` and `PLAN_LIMIT_SKIP_MESSAGE`. Pure, no imports, so a test
  can load it without starting a worker.
- `apps/api/src/services/__tests__/importPlanLimit.test.ts` - 10 tests.
- `apps/api/src/jobs/importWriteWorker.ts` - `canAddProperty(session.userId, 0)`
  once before the loop turns into `slots`, `decidePropertySlot` once per
  property after the duplicate check and before the insert, `skippedPlanLimit`
  in `importedCounts` and appended to the result message and the completion log.
  The loop's step comments were renumbered (the new slot step is 4b, so tenants
  became 4d, leases 4e, payments 4f).

## Verification (actually run, with observed output)

| Check | Command | Observed |
|-------|---------|----------|
| Task 1 RED | `vitest run src/routes/__tests__/propertiesLimit.test.ts` before the fix | **2 failed, 4 passed** (402 came back 201; the gate was never called) |
| Task 1 GREEN | same, after the fix | 1 file passed, **6 tests passed** |
| Task 2 RED | `vitest run src/services/__tests__/importPlanLimit.test.ts` before the helper | 1 file failed, **no tests** (`Cannot find module '../importPlanLimit'`) |
| Task 2 GREEN | same, after the helper | 1 file passed, **10 tests passed** |
| Full API suite | `npx vitest run` in apps/api | **109 files passed, 1705 tests passed** |
| API typecheck | `npx tsc --noEmit` in apps/api | exit 0 |
| Web typecheck | `npx tsc --noEmit` in apps/web | exit 0 |
| One gate call in the route | `grep -c "canAddProperty(" src/routes/properties.ts` | 1 |
| Worker wiring | `grep -n` for each call | `canAddProperty(` at line 157 (before the loop), `decidePropertySlot(` at line 202 (inside it) |
| skippedPlanLimit present | `grep -c "decidePropertySlot\|skippedPlanLimit" src/jobs/importWriteWorker.ts` | 8 |
| No em or en dashes | `grep -nP "[\x{2013}\x{2014}]"` over all five files | no match |
| No accidental deletions | `git diff --diff-filter=D --name-only` per commit | none |

**Not verified, and cannot be here:** no real database, Redis or Stripe was
touched. The 402 has not been seen by a browser and no import has actually run
against MariaDB. Both gates are proven by mocked-boundary tests and by
typecheck, not by a live request. The end-to-end proof is Plan 12's UAT on m1,
after the Phase 12 DDL is applied; until then `billing_accounts` does not exist
in production and `getBillingState` would fail there, which is a Plan 11 and 12
concern, not a regression from this plan.

## Decisions Made

- **The gate runs before `getDb()`, not after.** The plan said "right after
  `const ownerId = getRequiredUserId(c)` and before any insert". Putting it
  ahead of `getDb()` as well means a refused create does no connection work at
  all. Behaviour is identical; it is only cheaper on the refusal path.
- **A duplicate spends no slot.** Returning `{ allowed: false }` for duplicates
  once the slots run out would have been the simpler rule and the wrong one: a
  Gratis landlord with exactly 3 properties could then never re-run an import to
  pick up new tenants or leases, even though re-import creates no property row.
- **An all-skipped import completes rather than fails.** When every selected
  property is over the limit, `propCount`, `tenantCount`, `leaseCount` and
  `paymentCount` are all zero and `errors` is empty, so the worker falls through
  to the `completed` branch with zero counts, `skippedPlanLimit: <total>` and a
  message naming the limit. Marking it `failed` would have suggested something
  broke; the import did exactly what the plan allows.
- **`Math.max(0, limit - count)`.** An account already above the limit (which
  D-02 explicitly allows to exist) yields a negative difference. Clamping to 0
  keeps `decidePropertySlot` from ever seeing a negative remaining.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Standing rule] Removed a pre-existing em dash in properties.ts**
- **Found during:** Task 1
- **Issue:** `apps/api/src/routes/properties.ts` line 163 already carried an em
  dash in a comment from an earlier phase, at the end of "must become NULL for
  nullable columns". The standing project rule forbids em and en dashes in any
  output including code comments, and this plan touches that file.
- **Fix:** The dash became a comma. One character, comment only, in the PATCH
  handler that this plan does not otherwise change.
- **Cost if wrong:** None. Comment text, no behavior. The same fix was applied
  to `communications.ts` in Plan 01 for the same reason.
- **Files modified:** `apps/api/src/routes/properties.ts`
- **Verification:** `grep -nP "[\x{2013}\x{2014}]"` over the file returns nothing.
- **Committed in:** `07df027`

**2. [Rule 3 - Blocking] Renumbered the import loop's step comments**
- **Found during:** Task 2
- **Issue:** The new slot check belongs between the duplicate check (`4a`) and
  the property insert (then `4b`), so inserting it as `4b` left two `4c`
  comments in the same loop.
- **Fix:** Tenants `4c` to `4d`, leases `4d` to `4e`, payments `4e` to `4f`.
  Comments only, no code moved.
- **Cost if wrong:** None. If a later plan quotes the old letters from an
  interface block it will point one step off, which is a reading inconvenience
  and nothing more.
- **Files modified:** `apps/api/src/jobs/importWriteWorker.ts`
- **Verification:** `grep -n "// 4[a-f]\."` shows 4a through 4f once each.
- **Committed in:** `00f26eb`

### Assumption Drift (advisory)

**1. The plan's test counts were floors, and the real counts are higher**
- **Found during:** Both tasks
- **Planned:** "at least 4 passing tests" for Task 1, "at least 5" for Task 2.
- **Actual:** 6 and 10.
- **Why:** The D-02 half of the truth ("existing properties are never deleted,
  hidden or archived by this code") is only provable by exercising PATCH and
  DELETE with a refusing gate, which the plan's behaviour list named but its
  count did not budget for. The slot helper also needed the boundary case where
  the last slot is spent and the next call must not go negative.
- **Cost if wrong:** None. More coverage than asked for.

**2. The plan's verify commands name a path that does not exist on this machine**
- **Found during:** Task 1
- **Planned:** `cd /Users/jnuyens/src/rentular/source/apps/api && ... && pnpm lint`.
- **Actual:** The repo lives at `/home/rob/src/rentular/source` and this agent
  ran in its worktree. `pnpm lint` also cannot run in a worktree without a
  lockfile install, so the same check was run as `npx tsc --noEmit`, which is
  verbatim what the `lint` script is.
- **Why:** The plan was written on the owner's Mac and carries macOS paths
  throughout, including in its `execution_context` block.
- **Cost if wrong:** None. The commands run were equivalent, and the drift is
  only in how the result was obtained.

**3. `findExistingProperty` does not filter on `isArchived`, while the slot count does**
- **Found during:** Task 2
- **Planned:** Nothing in the plan says either way.
- **Actual:** The duplicate check matches archived rows too, but
  `countActiveOwnedProperties` counts only non-archived ones. So an archived
  property at a matching address is treated as a duplicate (costing no slot) and
  reused, staying archived.
- **Why:** The duplicate rule is D-06 from the import phase and predates any
  notion of slots.
- **Effect:** Not a bypass. The reused row stays archived, so the active count
  does not rise and the limit is still true. What the landlord gets is tenants
  and leases attached to an archived property, which was already the behaviour
  before this plan.
- **Cost if wrong:** Low. If it is ever considered wrong, the fix is a
  `isArchived` filter in `findExistingProperty`, which is an import-phase
  decision and out of scope here.

---

**Total deviations:** 2 auto-fixed (1 standing-rule compliance, 1 blocking
comment collision).
**Assumption drift:** 3 advisory, none blocking.
**Impact on plan:** None on scope. Both gates are where the plan put them.

## Issues Encountered

**The worktree was spawned at a stale base, again.** `git merge-base HEAD 9eaa511`
returned `a803941`, meaning this worktree started two commits behind the expected
base. Resolved by the mandated `git reset --hard 9eaa511` with a clean working
tree. Plan 01's summary flagged the same thing; it is now three for three in
this phase.

**No `node_modules` in the worktree.** Built per the Plan 01 recipe: per-entry
symlinks in `apps/api/node_modules` with `@rentular/db` and `@rentular/shared`
pointed at the **worktree's** packages, confirmed with `readlink -f`. The
main checkout's `apps/api/node_modules/.vite` symlink was removed so vitest
would not write its dependency cache into the main checkout. The same recipe was
applied to `apps/web/node_modules` for the web typecheck. All of these symlinks
are build environment only, were removed before this summary was committed, and
appear in no commit.

## Known Stubs

None. Both gates are wired to the real `canAddProperty` and both are exercised
by tests. This plan renders no UI, so there is no placeholder copy and no
translation work: the 402 message is an API string the web replaces with its own
translated copy in Plan 10, and `skippedPlanLimit` is a number the import page
will read there.

## Threat Flags

None. The plan's register covers what this plan introduces:

- **T-12-19** (elevation, limit bypass via PAT, MCP or import): mitigated at
  both insert paths, in the route handler and in the worker, never in the UI.
  Covered by 4 route tests and the whole slot helper suite.
- **T-12-20** (tampering, over-limit data): mitigated. Nothing added here
  deletes, hides or archives a property. The PATCH and DELETE tests assert the
  gate is not even consulted for those verbs.
- **T-12-21** (disclosure, the 402 body): accepted as planned. The body carries
  only `count` and `limit` for the authenticated caller's own account, read from
  `getRequiredUserId(c)`, never from a body field. A test posts
  `ownerId: "someone-else"` in the JSON and asserts `canAddProperty` was called
  with `"owner-free"`.
- **T-12-SC** (npm installs): no packages were added.

No new endpoint, no new auth path, no file access and no schema change. The
`importedCounts` JSON column gained one additive integer field; the column is
untyped `json` in the schema and the web reads it defensively, so no migration
and no DDL.

## User Setup Required

None from this plan. The limit only becomes visible once billing is enabled,
which needs `STRIPE_SECRET_KEY` plus both new price ids (Plan 01's switch) and
the Phase 12 DDL applied on m1. Both are owned by Plans 11 and 12. Until then
`canAddProperty` returns `{ allowed: true, limit: null }` everywhere and this
plan changes nothing observable.

## Next Phase Readiness

Plan 10 (the web hint) has everything it consumes: the 402 contract with
`code: "PROPERTY_LIMIT"`, `count`, `limit` and `upgradeUrl`, and
`importedCounts.skippedPlanLimit` on the import session. Both need translated
copy in EN, NL, FR and DE, which is Plan 10's work, not this one's.

Plan 12's UAT can exercise the real refusal path once the DDL is applied and the
price ids are set.

---
*Phase: 12-billing-and-plan-limits-aligned-with-the-public-pricing*
*Plan 05 completed: 2026-12-23*

## Self-Check: PASSED

All five source files exist on disk. All four commit hashes (`29dc5ae`,
`07df027`, `11f3d5d`, `00f26eb`) resolve in `git log 9eaa511..HEAD`, in RED then
GREEN order per task, on `9eaa511` as the parent of the first. `STATE.md` and
`ROADMAP.md` are untouched.
