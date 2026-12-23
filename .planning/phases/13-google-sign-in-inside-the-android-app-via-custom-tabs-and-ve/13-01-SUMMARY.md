---
phase: 13-google-sign-in-inside-the-android-app-via-custom-tabs-and-ve
plan: 01
status: complete
subsystem: auth
tags: [handoff, crypto, sha256, vitest, nextauth, android, app-links]

# Dependency graph
requires: []
provides:
  - packages/shared/src/appHandoff.ts, every arithmetic and cryptographic decision of the handoff
  - the @rentular/shared/appHandoff subpath, node:crypto kept out of the client barrel
  - AppHandoffStore, the store contract plan 13-05 implements with Drizzle
  - mintLinkCode, confirmHandoff, claimHandoff and consumeHandoff, the four algorithms
  - affectedRowsOf, the driver-shape reader that is the single-use gate
  - the handoff constants the web routes, the login page and Handoff.kt all agree on
  - a recorded PASS for research assumptions A14 and A8
affects: [13-04, 13-05, 13-06, 13-08, 13-09]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "node builtins in packages/shared reach callers only through a subpath export, never through src/index.ts"
    - "Burn first, validate second: the row is deleted before expiry and challenge are looked at"
    - "One atomic row count decides every race; a read followed by a write decides none"
    - "Only SHA-256 digests cross into the store; plaintext stops at the module boundary"

key-files:
  created:
    - packages/shared/src/appHandoff.ts
    - apps/api/src/__tests__/appHandoff.test.ts
  modified:
    - packages/shared/package.json

key-decisions:
  - "A MINTED row always carries a code hash, so claimHandoff returns null until a confirmation clears it: that one invariant is the whole defence against the D-31 lure, and it needs no extra state column"
  - "releaseForClaim and armCode carry an explicit code_hash IS NOT NULL / IS NULL guard, so a second confirmation and a second claim report 0 by the WHERE clause rather than by MySQL's changed-rows semantics"
  - "consumeHandoff compares deleteByIdAndCodeHash against exactly 1, not against greater than 0, so an unrecognised driver shape (which affectedRowsOf reports as 0) refuses an exchange instead of honouring one twice"
  - "verifierMatchesChallenge hashes both sides a second time before timingSafeEqual, so a challenge of the wrong length returns false instead of throwing"
  - "affectedRowsOf is exported but not used inside this module: the store interface already promises a number, and the adapter in plan 13-05 is where a raw driver result appears"

patterns-established:
  - "The store is injected, so the logic is provable from apps/api's vitest while the routes stay in apps/web (D-28)"
  - "The in-memory fake records the name and the arguments of every call, which is what makes call order and the absence of plaintext assertable"

requirements-completed: [MOB-04, MOB-07]

# Metrics
duration: 15min
completed: 2026-12-23
---

# Phase 13 Plan 01: Handoff logic and assumption checks Summary

**`packages/shared/src/appHandoff.ts` behind the `./appHandoff` subpath: the four handoff algorithms over an injected store, with 40 passing tests proving single use, the 60 second expiry, the challenge binding and the D-31 lure defence. Research assumptions A14 and A8 both checked against the installed packages and both PASS.**

## Status: complete

Both tasks are done. Three commits, every verification command actually run.

## Assumption checks

- **A14 PASS.** The installed `drizzle-orm@0.36.4` declares the result as a tuple whose first element is the mysql2 header, so the count is at index 0 as `affectedRows`:
  `node_modules/.pnpm/drizzle-orm@0.36.4_.../drizzle-orm/mysql2/session.d.ts:11: export type MySqlRawQueryResult = [ResultSetHeader, FieldPacket[]];`
  The existing reads in `apps/api/src/lib/apiTokens.ts:194` (`result?.[0]?.affectedRows ?? 0`) and `apps/api/src/services/bankStatementRetention.ts:36` are therefore correct and `affectedRowsOf` reads the same position first. No fallback needed. `affectedRowsOf` still accepts the two bare-object spellings and returns 0 for anything else, and `consumeHandoff` requires exactly 1, so an unrecognised shape refuses an exchange rather than honouring one twice.
- **A8 PASS.** The installed `next@15.5.26` merges mutable cookies into whatever response a route handler returned, including a hand-built one. Two call sites, as expected:
  `dist/server/route-modules/app-route/module.js:482: if ((0, _requestcookies.appendMutableCookies)(headers, requestStore.mutableCookies)) {`
  preceded by the comment `// It's possible cookies were set in the handler, so we need to merge the modified cookies and the returned response here.` It builds `new Headers(res.headers)` from the handler's own response, appends the cookies, and returns a new `Response` carrying the merged headers. The second site (`:443`) does the same for a thrown `redirect()`.
- **A8 variant: hand-built redirect.** Plan 13-05 may return `NextResponse.redirect(...)` from the route handler and set the challenge cookie with `cookies().set(...)` in the same handler. It does not need `signIn(..., { redirect: true })` for the cookie to survive.

Neither check installed, upgraded or edited a package. `git status --porcelain package.json pnpm-lock.yaml` printed nothing before and after.

Note for the reader: the installed `next` is 15.5.26, not the 15.1.0 recorded in CLAUDE.md. The check was run against what is installed, which is what ships.

## What was built

`packages/shared/src/appHandoff.ts`, exported only as `@rentular/shared/appHandoff`. It holds the 13 constants of the flow, the five pure helpers (`sha256Hex`, `isHex64`, `randomHex32`, `verifierMatchesChallenge`, `affectedRowsOf`), the provider allow-list as data, the rate limiter and the client-address reader, the `AppHandoffStore` interface, and the four algorithms:

| Algorithm | What it guarantees |
|-----------|--------------------|
| `mintLinkCode` | Latest mint wins; the row is inserted with a code hash, a 60 second code life and a 10 minute claim window, then old rows are swept. The plaintext code is returned and never stored |
| `confirmHandoff` | True only on a row count of exactly 1, which kills the App Link code and makes the row claimable |
| `claimHandoff` | A code only for a confirmed row inside its claim window, armed through one atomic update, so the database decides a race between two polls |
| `consumeHandoff` | Shape gate, then look up by hash, then delete requiring exactly 1, and only then the expiry and the challenge. Any touch of a code kills it |

The `src/index.ts` barrel is untouched, which is what keeps `node:crypto` out of the browser bundle. `git diff --stat packages/shared/src/index.ts` prints nothing.

## Verification results, actually observed

Run from the worktree, with the worktree's own `packages/` linked in (see Issues Encountered):

| Command | Result |
|---------|--------|
| `apps/api/node_modules/.bin/vitest run src/__tests__/appHandoff.test.ts` (RED, before the module existed) | 1 failed suite, 0 tests: `"./appHandoff" is not exported under the conditions ["node", "development", "import"]` |
| same (GREEN, after the module) | **37 passed (37)**, 1 file passed |
| same (after the cross-plan pins) | **40 passed (40)**, 1 file passed |
| `apps/api` `tsc --noEmit` (the `lint` script) | exit 0 |
| `apps/web` `tsc --noEmit` (the `lint` script) | exit 0 |
| `apps/api/node_modules/.bin/vitest run src/__tests__/indexReferenceMonth.test.ts` (regression on the exports map) | 7 passed (7) |
| `prettier --check` on both new files | clean |
| `grep -c -P '\x{2014}\|\x{2013}'` on both new files | 0 and 0 |
| `grep -c '"./appHandoff": "./src/appHandoff.ts"' packages/shared/package.json` | 1 |
| `grep -c appHandoff packages/shared/src/index.ts` | 0 |
| `grep -c console.` on non-comment lines of appHandoff.ts | 0 |
| `grep -c timingSafeEqual packages/shared/src/appHandoff.ts` | 3 |

The three named roadmap properties each have their own test: single use (`refuses the same code a second time`), the 60 second expiry (`burns an expired code before it checks the expiry`, which also asserts the call order is `findByCodeHash` then `deleteByIdAndCodeHash` and nothing else), and the challenge binding (`burns the code when the verifier is wrong`). The lure defence has its own test too (`returns nothing to a claim on a row that was never confirmed`).

## Cross-plan contracts from the coordinator

All three arrived while Task 2 was being verified. Each was checked against these files:

1. **Hex case (from 13-03). Applied.** My module produces hex in two places, `randomBytes(32).toString("hex")` and `createHash(...).digest("hex")`, both lowercase by definition, and `isHex64` rejects uppercase (already tested). There is no format or encode helper here: the module exports `APP_HANDOFF_RETURN_PATH` and `APP_HANDOFF_LINK_FRAGMENT_KEY` and plan 13-05 assembles the link. Added the assertion the coordinator asked for rather than relying on the hex function: `emits lowercase hex from every producer, because Kotlin refuses uppercase` checks 20 minted codes and both digests against their own lowercasing. Added a doc note on `APP_HANDOFF_LINK_FRAGMENT_KEY` that whoever builds the link must not change the case of the code.
2. **The return-link shape (from 13-03). Applied as a pin, no change needed.** This module neither builds nor validates the link, but it owns the constants `isReturnLink` matches on, and the values were already right. Pinned them with `pins the paths and the fragment key the Android side matches on`: `/app/auth/handoff`, fragment key `c`, `/app/social-signin`, `/app/handoff-done`, `RentularApp/` and `RentularAppLinks/1`. If anyone edits one of those constants, this test fails before the Android side does. The origin itself (`www.rentular.com`) is not a constant here; `ServerUrl.CANONICAL_ORIGIN` on the Android side and the deployment own it.
3. **UNIQUE key on `challenge` (from 13-02). Applied as documentation.** The mint contract does live here, so it now says what a race does: `deleteByChallenge` and `insertMinted` are two statements, the UNIQUE key means a concurrent start on the same challenge can make the insert fail on a duplicate key, and that rejection must propagate. `mintLinkCode` therefore rejects rather than returning a code, and plan 13-05 must answer the start as a failure so the app retries with a fresh verifier, never swallow it into a code no row backs. No test here, because the fake store cannot fake a MySQL duplicate-key error honestly; the real-driver behaviour belongs to 13-05 or 13-08.

## Deviations from Plan

None that changed any behaviour the plan specified. Two things are worth recording because a later reader will wonder:

**1. [Rule 2 - correctness] The two release and arm updates carry an explicit null guard on the code hash.**
- **Found during:** Task 2, writing the fake store.
- **Issue:** The plan says `confirmHandoff` is true "once". Taken literally against `UPDATE ... SET code_hash = NULL`, a second confirmation of an already-released row would report 0 only because MySQL counts changed rows rather than matched rows, which is a connection flag (`CLIENT_FOUND_ROWS`) away from being wrong.
- **Fix:** The documented store contract now requires `AND code_hash IS NOT NULL` on `releaseForClaim` and `AND code_hash IS NULL` on `armCode`, so the count comes from the WHERE clause and not from driver semantics. The fake models the same guard.
- **Cost if wrong:** If plan 13-05 omits the guard and the driver ever reports matched rather than changed rows, a confirmed row could be re-released, which is a wasted update and no security change, or a claimed row could be re-armed, which would hand a second code to a second poller. Caught by the existing `returns nothing to a second claim with the same verifier` test only if 13-05's store is tested against a real database, which 13-08 does.
- **Files modified:** `packages/shared/src/appHandoff.ts` (doc contract only).
- **Commit:** `542015d`.

**2. [Rule 2 - correctness] `affectedRowsOf` is exported but not called inside the module.**
- **Found during:** Task 2.
- **Issue:** The plan lists it among the exports and the behavior block tests it, but every store method in the interface already returns a `number`, so there is no raw driver result inside this module to read.
- **Fix:** Left it exported and tested as specified, with a doc comment saying it is for the Drizzle adapter in plan 13-05. Not forced into the algorithms, where it would have added a cast and no safety.
- **Cost if wrong:** None to this plan. If 13-05 forgets to use it and reads `result.affectedRows` directly off the tuple, the count is `undefined`, the comparison against 1 fails, and every exchange is refused. A loud failure, not a silent one.
- **Files modified:** none beyond the module itself.
- **Commit:** `542015d`.

## Assumption Drift (advisory)

**`next` is 15.5.26, not the 15.1.0 the project context records.**
- **Found during:** Task 1, the A8 check.
- **Planned:** CLAUDE.md and the research both speak of Next 15.1.0.
- **Actual:** `node_modules/.pnpm/next@15.5.26_react-dom@19.2.4_react@19.2.4__react@19.2.4`.
- **Why:** The lockfile has moved since the context was written. Nothing in this plan pinned or changed it.
- **Cost if wrong:** Low for A8, because the check read the installed tree rather than the documented version, which is the stronger evidence either way. It matters for later plans only if one of them reasons from a 15.1 behaviour that 15.5 changed.

## Known Stubs

None. Every export is implemented and tested. Nothing in this plan renders UI or touches a database.

## Threat Flags

None. The plan's register covers everything this plan introduces, and every `mitigate` row has a test behind it:

- **T-13-01** (replay): `refuses the same code a second time`, plus the delete-count-of-exactly-1 gate.
- **T-13-02** (stolen code without the verifier): `burns the code when the verifier is wrong`, which also proves the attempt kills the code.
- **T-13-03b** (the D-31 lure): `returns nothing to a claim on a row that was never confirmed`.
- **T-13-03** (claim race): `returns nothing to a second claim with the same verifier`, and `refuses when a concurrent exchange won the delete race`.
- **T-13-04** (logging): `writes nothing to the console on any path, success or refusal`, which asserts both that no argument carries a secret and that the call count is zero.
- **T-13-05** (provider string): `refuses any other provider id`.
- **T-13-06** (unbounded limiter map): pruning at 10000 keys, copied from `inbound.ts`.
- **T-13-07** (`node:crypto` in a client bundle): subpath only, barrel unchanged, both type checks green.
- **T-13-SC**: nothing installed.

No new network endpoint, file access or schema change: this plan is pure logic behind an interface.

## Issues Encountered

**The worktree was spawned at a stale base, again.** `git rev-parse HEAD` gave `a803941`, two commits behind the expected `ca931a4`, exactly the defect the prompt and the 12-01 summary both warn about. Resolved by the mandated `git reset --hard ca931a4` on a clean tree, then `git merge-base --is-ancestor` printed `BASE_OK`. Third recorded occurrence in this project.

**No `node_modules` in the worktree.** Rebuilt with the recipe written up in `12-01-SUMMARY.md`: top-level, `packages/db` and `packages/shared` symlinked wholesale, but `apps/api/node_modules` and `apps/web/node_modules` built as real directories of per-entry symlinks (including the hidden `.bin`) with `@rentular/db` and `@rentular/shared` pointed at **this worktree's** packages. Confirmed with `readlink -f`, which resolves both to the worktree. Without that, `@rentular/shared/appHandoff` would have resolved to the main checkout, where the file does not exist, and the RED step would have looked identical while proving nothing. `apps/web/node_modules` had to be built the same way for the web type check, which the 12-01 recipe did not cover; that addition is the only change to the recipe.

These symlinks are build environment only and are in no commit. Note for whoever writes the next one: the root `.gitignore` has `node_modules/` with a trailing slash, which matches directories and **not** symlinks, so the three wholesale symlinks show up in `git status` as untracked. Do not `git add -A` in a worktree.

## Next Phase Readiness

The contract the rest of the phase imports now exists and is proven. Plans that consume it can proceed:

- **13-05** (web route handlers) has its store interface, its four algorithms, its constants, `affectedRowsOf` for the Drizzle result, and a recorded A8 answer telling it to use a hand-built redirect. It owns three things this plan deliberately left to it: the SQL behind `releaseForClaim`, `armCode` and `deleteByIdAndCodeHash` with the exact guards documented on the interface; the duplicate-key path on the UNIQUE challenge; and assembling `/app/auth/handoff#c=<code>`.
- **13-04** and **13-06** (login page and sentinel) have `APP_UA_TOKEN`, `APP_HANDOFF_UA_TOKEN`, `APP_HANDOFF_SENTINEL_PATH` and the provider allow-list.
- **13-08** (e2e) still owns the deciding evidence for the single-use gate against the real driver. A14 passing by inspection makes that a confirmation rather than a discovery.
- **13-03** (Kotlin) already landed and agrees: the cross-language vector in its tests and in `appHandoff.test.ts` is the same pair, and the lowercase-hex contract is now pinned on both sides.

Nothing here is blocked on the owner. The keystore fingerprints (D-10) and the device checkpoints (D-18, D-33) remain outstanding for later plans in the phase.

---
*Phase: 13-google-sign-in-inside-the-android-app-via-custom-tabs-and-ve*
*Plan 01 completed: 2026-12-23*

## Self-Check: PASSED

Both created source files, the modified `packages/shared/package.json` and this
summary all exist on disk. All three commit hashes (`6363194`, `542015d`,
`811304e`) resolve in `git log`, with `ca931a4` as the parent of the first.
