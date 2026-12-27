---
phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-
plan: 16
subsystem: api
tags: [hono, routing, csrf, bullmq, holosign, wiring]

# Dependency graph
requires:
  - phase: 14-11
    provides: leaseSigningRouter (the lease signing routes)
  - phase: 14-12
    provides: holosignRouter and setupHolosignConnectPollSchedule
  - phase: 14-13
    provides: holosignWebhookRouter and setupHolosignReconcileSchedule
provides:
  - "/api/v1/holosign/* reachable behind requireAuth and requireWriteScope"
  - "/api/v1/leases/:id/signing* reachable on the existing /leases prefix"
  - "/api/v1/webhooks/holosign/:hookToken reachable outside session auth and outside CSRF"
  - "the connect poll and reconcile schedules registered at boot, each failing soft"
  - "the four HOLOSIGN_ facts documented in .env.example with no values"
affects: [14-15, 14-17, 14-18, 14-19, 14-21, 14-22]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "a specific webhook mount placed before the generic /webhooks mount"
    - "a wiring test that reads index.ts as text with comment lines stripped"

key-files:
  created:
    - apps/api/src/__tests__/holosignWiring.test.ts
  modified:
    - apps/api/src/index.ts
    - .env.example

key-decisions:
  - "Logged only safeErrorMessage(err) from the schedule catches, not the error object, because an error can carry a bearer key on a nested request-options property"
  - "Documented the HOLOSIGN_ variables as a commented block, following the Ponto precedent for an optional third-party integration"
  - "Proved the mount order, the session guard and the CSRF coverage by running real Hono requests, not by reading the plan"

patterns-established:
  - "Mount order as a guarded invariant: the /webhooks/holosign placement is asserted by index position in a test, so a later reorder fails loudly"
  - "A wiring test strips comment lines from index.ts before asserting, so the file's own prose cannot satisfy its assertions"

requirements-completed: [SIG-06, SIG-14, SIG-05, SIG-01]

# Metrics
duration: 15min
completed: 2026-12-27
---

# Phase 14 Plan 16: Mount the signing routes and schedule the workers Summary

**The three Holosign routers are reachable under /api/v1 with deliberate auth and CSRF coverage, both background schedules register at boot and fail soft, and csrfPolicy.ts was not touched.**

## Performance

- **Duration:** ~15 min
- **Started:** 2026-12-27T12:57Z
- **Completed:** 2026-12-27T13:11Z
- **Tasks:** 1
- **Files modified:** 3 (2 modified, 1 created)

## Accomplishments

- `holosignRouter`, `leaseSigningRouter` and `holosignWebhookRouter` mounted; the real route table resolves every path the UI plans fetch (verified by dumping `app.routes`, see below).
- `"/holosign"` added to `protectedPrefixes`, which puts both `requireAuth` and `requireWriteScope` in front of it. The lease signing routes needed no entry of their own: they ride the `/leases` prefix that was already there.
- `/webhooks/holosign` mounted on the line before the generic `/webhooks` mount.
- Both schedules registered with a `.catch` that logs the error's text only, so a Redis outage at boot cannot take the API down.
- `.env.example` documents the Holosign variables with empty values and a note that landlord keys and webhook secrets live encrypted in the database.

## Task Commits

1. **Task 1: Mount the routers, protect the prefix, register the schedules, document the env** - `f887a2b` (feat)

**Plan metadata:** see the `docs(14-16)` commit for this file.

## Files Created/Modified

- `apps/api/src/index.ts` - three router mounts, `"/holosign"` in `protectedPrefixes`, two schedule registrations with soft-fail catches, five new imports
- `.env.example` - a `Holosign digital signing (optional)` block: `HOLOSIGN_API_BASE`, `HOLOSIGN_PLATFORM_API_KEY`, `HOLOSIGN_PLATFORM_NAME`, all empty, plus the note that a landlord's own key and the webhook secret are stored encrypted in the database and are never environment variables
- `apps/api/src/__tests__/holosignWiring.test.ts` - 7 tests guarding the imports, the mounts, the protected prefix, the mount order and the two soft-fail catches, plus the real CSRF verdict for four paths

## Decisions Made

- **Logged `safeErrorMessage(err)`, not `err`, in the schedule catches.** `lib/holosign.ts:144-154` states why: a bearer key can sit inside a nested request-options object on an error. The two older schedule catches in the same block log the whole error, which is the house style, but the Holosign path is the one with a key to leak. Reusing the existing exported helper rather than adding a local copy.
- **The `.env.example` block is fully commented out.** Nothing here is required for the API to boot, and the closest analog in the file (the Ponto integration) is commented the same way.
- **Nothing was asserted from the plan's word.** The mount order, the session guard and the CSRF coverage were each run against real Hono requests before being written down (evidence below).

## Evidence Actually Run

All commands run in the worktree root `/home/rob/src/rentular/source/.claude/worktrees/agent-a33683f31e954417a`, not the main checkout that the `<verify>` blocks name.

Acceptance criteria:

| Criterion | Observed |
|---|---|
| `pnpm --filter @rentular/api exec vitest run src/__tests__/holosignWiring.test.ts` | 1 file passed, 7 tests passed |
| `test -f apps/api/src/lib/csrfPolicy.ts` | exit 0 |
| `git diff --stat -- apps/api/src/lib/csrfPolicy.ts` | 0 bytes of output |
| `grep -c "HOLOSIGN_PLATFORM_API_KEY=$" .env.example` | `1` |
| `grep -c "hsk_live_" .env.example` | `0` |
| `pnpm --filter @rentular/api lint` | exit 0 |
| `pnpm --filter @rentular/api test` (full suite) | 144 files passed, 2650 tests passed (baseline before this plan: 143 / 2643) |
| `pnpm lint` (whole repo, turbo) | 4 successful, 4 total, exit 0 |

Mount order, against real Hono with the generic router's real shape (only `POST /gocardless`):

```
== A: generic /webhooks as it exists today ==
  specific-first: 200 {"hit":"holosign-webhook","token":"tok123"}
  generic-first : 200 {"hit":"holosign-webhook","token":"tok123"}
== B: hypothetical generic /webhooks with a catch-all ==
  specific-first: 200 {"hit":"holosign-webhook","token":"tok123"}
  generic-first : 200 {"hit":"generic:CATCH-ALL"}
```

So the order is not what makes it work today; it is what keeps it working if `webhooks.ts` ever gains a catch-all. Worth stating plainly rather than claiming the plan's reason.

Auth and CSRF coverage, with the real `shouldSkipCsrf` and the real `csrf()` middleware:

```
webhook, no Origin, no cookie        -> 200  trace=["csrf:SKIPPED"]
POST /holosign/connect               -> 401  trace=["csrf:ENFORCED","requireAuth:/holosign"]
POST /holosign/paste-key             -> 401  trace=["csrf:ENFORCED","requireAuth:/holosign"]
POST /leases/x/signing/agreement     -> 401  trace=["csrf:ENFORCED","requireAuth:/leases"]

CSRF gate alone, form content-type, attacker Origin:
  200  /api/v1/webhooks/holosign/tok          (exempt, signature-authenticated instead)
  403  /api/v1/holosign/connect
  403  /api/v1/holosign/paste-key
  403  /api/v1/leases/x/signing/agreement
```

The webhook sits outside session auth (no `requireAuth` in its trace) and outside CSRF, with `csrfPolicy.ts` unchanged: `/api/v1/webhooks/` was already an anchored prefix in the skip list.

Resolved route table for the three mounts, read off `app.routes` with the real routers:

```
GET  /api/v1/leases/:id/signing
POST /api/v1/leases/:id/signing/agreement
POST /api/v1/leases/:id/signing/key-receipt
POST /api/v1/leases/:id/signing/:documentId/send
POST /api/v1/leases/:id/signing/:documentId/withdraw
GET  /api/v1/leases/:id/signing/:documentId/pdf
POST /api/v1/webhooks/holosign/:hookToken
GET  /api/v1/holosign/connection
POST /api/v1/holosign/connect
POST /api/v1/holosign/disconnect
POST /api/v1/holosign/paste-key
GET  /api/v1/holosign/webhook-endpoint
```

The wiring test was mutation-checked: removing `"/holosign"` from `protectedPrefixes`, swapping the webhook mount order and dropping one `.catch` made exactly the three corresponding tests fail, then `index.ts` was restored byte-identical.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] The worktree was created from a base that predates waves 2 and 3**

- **Found during:** Task 1, before the first edit
- **Issue:** The worktree branch was cut from `a803941`, five commits behind `main` (`a4cef32`). None of the phase 14 API work existed in it: `routes/holosign.ts`, `routes/leaseSigning.ts`, `routes/holosignWebhook.ts` and both job workers were absent, so there was nothing to mount. `a803941` is an ancestor of `main`, so this was a stale cut, not a divergence.
- **Fix:** `git merge --ff-only main`, a clean fast-forward. No conflict, nothing rewritten.
- **Verification:** All five dependency modules present afterwards; the full API suite green at 143 files / 2643 tests before any edit of mine.
- **Committed in:** no commit of its own (a fast-forward moves the branch ref)

**2. [Rule 3 - Blocking] No node_modules in the worktree**

- **Issue:** Nothing could be typechecked or tested.
- **Fix:** Real directories named `node_modules` (so `.gitignore` matches them) filled with symlinks to the main checkout's entries, except `@rentular/db` and `@rentular/shared`, which were re-pointed with relative links so they resolve to this worktree's `packages/`, not the main checkout's. Removed afterwards; `git status --porcelain --untracked-files=all` prints nothing.
- **Verification:** `readlink -f apps/api/node_modules/@rentular/db` resolved inside the worktree.

### Documented, not fixed

**3. The plan's frontmatter says "the four HOLOSIGN_ variables"; only three exist.**

`grep -rn "HOLOSIGN_" apps/api/src packages --include=*.ts` finds exactly three environment reads: `HOLOSIGN_API_BASE`, `HOLOSIGN_PLATFORM_API_KEY`, `HOLOSIGN_PLATFORM_NAME`. The plan's own `<action>` body also names three plus the note about encrypted storage, so the frontmatter count is the outlier. Three documented, plus the note. No fourth variable was invented.

---

**Total deviations:** 2 auto-fixed (both Rule 3 blocking), 1 documented
**Impact on plan:** No scope creep. Both fixes were environmental, neither changed what was built.

## Assumption Drift (advisory)

**The mount order's purpose is forward-proofing, not present-day correctness.**

- **Planned:** the plan and threat T-14-102 read as though the generic `/webhooks` router would otherwise answer the holosign path with a weaker handler.
- **Actual:** `webhooks.ts` defines exactly one route, `POST /gocardless`, so it cannot match `/webhooks/holosign/:token` in either order (proof A above). The order only matters if that router ever gains a catch-all (proof B).
- **Why it matters:** the guard is still worth keeping and is still asserted, but a reader should not believe it is closing a live hole today.
- **Cost if wrong:** none in either direction. The mount is placed as the plan asked; only the stated reason is narrowed.

## Issues Encountered

- `vitest --reporter=basic` does not exist in vitest 4 and `console.log` from a passing test is not printed by the default reporter, so the empirical proofs were run as throwaway `tsx` scripts under `apps/api/src/scripts/` and deleted immediately. Nothing from them is committed.

## Cross-plan Notes

- **`14-PATTERNS.md` lists `apps/api/src/lib/csrfPolicy.ts` as modified in this phase.** It is not, and must not be: plans 14-15, 14-16 and 14-21 each gate on its diff being empty. The pattern map row is stale guidance; no code acted on it.
- **Plan 14-15's upload route lands inside both guards.** `POST /:id/signing/agreement/upload` is added inside `leaseSigning.ts`, which is mounted on `/leases`, so it inherits `requireAuth`, `requireWriteScope` and the full CSRF check. That matches what 14-15's plan says it wants ("Never add an upload path to `shouldSkipCsrf`"), so no coordination is needed.
- **The webhook URL contract checks out end to end.** `routes/holosign.ts:152` hands the landlord `${webhookBase()}/api/v1/webhooks/holosign/${token}`, which is exactly what this mount plus the router's `/:hookToken` resolves to. A mount at any other path would have silently handed out a dead URL.
- **Every path the parallel UI plans fetch exists.** 14-17 names `/api/v1/holosign/{connection,connect,disconnect,paste-key,webhook-endpoint}`, all five present; 14-18 names `/api/v1/leases/:id/signing`, present.

## Known Stubs

None.

## User Setup Required

The Holosign connect flow needs `HOLOSIGN_PLATFORM_API_KEY` set in the production environment before a landlord can be asked for a connection. `.env.example` documents it; the API does not read `.env` in development, so this is a production environment entry, not a file change. `HOLOSIGN_API_BASE` and `HOLOSIGN_PLATFORM_NAME` both have working defaults.

## Next Phase Readiness

- The API side of phase 14 is reachable and scheduled. Plans 14-19 (browser run), 14-21 (verification) and 14-22 (production UAT) can now exercise it.
- No blockers introduced.

---
*Phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-*
*Completed: 2026-12-27*

## Self-Check: PASSED
