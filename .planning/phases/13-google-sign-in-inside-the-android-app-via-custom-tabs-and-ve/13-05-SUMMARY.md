---
phase: 13-google-sign-in-inside-the-android-app-via-custom-tabs-and-ve
plan: 05
status: complete
subsystem: auth
tags: [handoff, nextauth, drizzle, route-handlers, oauth, android, mariadb]

# Dependency graph
requires:
  - packages/shared/src/appHandoff.ts (13-01), the four algorithms and the store contract
  - packages/db/src/schema/appHandoffCodes.ts (13-02), the table and its unique keys
provides:
  - the five /api/app-handoff route handlers, the whole server half of the handoff
  - apps/web/lib/appHandoffStore.ts, the Drizzle implementation of AppHandoffStore
  - apps/web/lib/appHandoffHttp.ts, the response headers, redirect builder, request predicates and limiters
  - the app-handoff NextAuth credentials provider, which is what issues the WebView's session
  - socialProviderIds, the single source of which social providers this deployment configured
  - a recorded real-driver observation of the duplicate-key path and of every store guard
affects: [13-06, 13-08, 13-09]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Route handlers under /api answer with a relative Location built by hand, because NextResponse.redirect insists on an absolute URL and Caddy's internal host would leak into it"
    - "A credential leaves the server in a response body and enters the URL only as a fragment, written by script, never in a redirect header"
    - "Every refusal on an auth path is one identical answer, so no refusal says which check failed"
    - "Only an error name reaches a log line on a credential path; the driver puts request values in the message"
    - "Session, then parked cookie, then the database. Ordering is the security property, so it is stated as such in each handler"

key-files:
  created:
    - apps/web/lib/appHandoffStore.ts
    - apps/web/lib/appHandoffHttp.ts
    - apps/web/app/api/app-handoff/start/route.ts
    - apps/web/app/api/app-handoff/return/route.ts
    - apps/web/app/api/app-handoff/confirm/route.ts
    - apps/web/app/api/app-handoff/claim/route.ts
    - apps/web/app/api/app-handoff/exchange/route.ts
    - apps/api/src/__tests__/appHandoffMintRace.test.ts
  modified:
    - apps/web/lib/auth.ts

key-decisions:
  - "A8 variant used is the hand-built redirect, as 13-01 recorded against the installed next@15.5.26: both /start and /exchange call signIn with redirect false and return their own NextResponse, and Next merges the cookies signIn wrote into it"
  - "The /return interstitial carries no visible anchor, against the research's Pitfall 2 advice, because the plan supersedes the research here and the failure mode it warns about lands the browser on the confirm page, which is the fallback leg rather than a dead end"
  - "isSameOriginPost accepts a missing Origin header, because the app and the WebView are native HTTP clients that send none, and refuses the opaque origin string null outright"
  - "The exchange reads the pair from formData when the content type says so and from URLSearchParams over the raw text otherwise, which is the defined fallback for research assumption A9, and from the URL never"
  - "A Next redirect error is identified by its digest prefix rather than by importing an internal helper, so the check survives a Next upgrade"

patterns-established:
  - "First route handlers in apps/web: force-dynamic, named exports only, a header comment naming who may call and what authenticates, and every response through the hardened builders"

requirements-completed: [MOB-02, MOB-03, MOB-04, MOB-07]

# Metrics
duration: 50min
completed: 2026-12-23
---

# Phase 13 Plan 05: The server half of the handoff Summary

**Five route handlers under `/api/app-handoff`, the Drizzle store behind them and the `app-handoff` credentials provider that issues the WebView's session, with the duplicate-key path and every store guard observed against a real MariaDB rather than argued from the code.**

## Status: complete

All three tasks done, plus one test the coordinator assigned that the plan did not list. Four commits. Every number below was read off a command's output.

## Base commit

**BASE_STALE.** `git rev-parse HEAD` gave `a803941`, and
`git merge-base --is-ancestor bc2e72a HEAD` printed `BASE_STALE`: the worktree
was spawned on a ref that is not a descendant of the wave 1 merge. The tree was
clean, so `git reset --hard bc2e72a` ran as mandated and the check then printed
`BASE_OK`. `packages/shared/src/appHandoff.ts` and
`packages/db/src/schema/appHandoffCodes.ts` were both present afterwards.

This is the fourth recorded occurrence in this project (12-01, 13-01, 13-02 and
now this one), and every one of the four landed on `a803941`.

## The four contracts from wave 1

**1. Lowercase hex, nothing re-cased.** Every hex value on this path comes out
of `randomHex32` or `sha256Hex`, both lowercase by construction, and is passed
through untouched. Proven by enumeration rather than by assertion: the only case
transforms anywhere in the five routes and the two new lib files are on
`content-type`, `x-forwarded-proto` and the session email.

```
apps/web/app/api/app-handoff/exchange/route.ts:73:  const contentType = (...).toLowerCase();
apps/web/lib/appHandoffHttp.ts:65:    .toLowerCase();                  (x-forwarded-proto)
apps/web/app/api/app-handoff/confirm/route.ts:67:  const email = ...toLowerCase();
apps/web/app/api/app-handoff/return/route.ts:89:   const email = ...toLowerCase();
```

The two places the Android side reads are built from the constants directly:
the fragment as `${APP_HANDOFF_RETURN_PATH}#${APP_HANDOFF_LINK_FRAGMENT_KEY}=${linkValue}`,
and the claim body as `handoffJson({ code: claimed })`. Checked against
`Handoff.kt` rather than against the plan: `BODY_CODE` is
`Regex("\"code\"\\s*:\\s*\"([0-9a-f]{64})\"")`, so the JSON key `code` and the
lowercase class both match, and `exchangeBody` posts `code=<hex>&verifier=<hex>`,
which is the pair `/exchange` reads. `/return` also re-checks the minted value
with `isHex64` before interpolating it into HTML, and `isHex64` rejects
uppercase, so a future change that re-cased a code would fail closed here
instead of silently reaching Kotlin.

**2. Duplicate key on `challenge`. Tested, and the test is the one 13-01 could
not write.** 13-01 left this because an in-memory fake cannot honestly fake a
MySQL duplicate-key error. I owned the real store, so I drove it against a real
driver instead of inventing the error: a throwaway MariaDB 11 container, the
project's own `packages/db/sql/app-handoff-codes.sql` applied with `mariadb`
(no `drizzle-kit` in any form), and two `mintLinkCode` calls on one challenge
with both deletes forced to land before either insert. Observed:

| Field | Value MariaDB actually raised |
|-------|-------------------------------|
| `name` | `"Error"` |
| `code` | `"ER_DUP_ENTRY"` |
| `errno` | `1062` |
| `sqlState` | `"23000"` |
| `message` | `Duplicate entry '<challenge>' for key 'app_handoff_codes_challenge_unique'` |

Exactly one mint resolved and exactly one rejected, and the loser produced no
code. `GET /api/app-handoff/return` answers that as a failed handoff: the
rejection propagates out of `mintLinkCode`, the handler's catch logs only the
error name and returns `handoffRedirect(APP_HANDOFF_DONE_PATH + "?error=1")`,
the same answer as every other refusal. Nothing is swallowed into a code no row
backs.

**The message carries the challenge.** That is the finding worth keeping. The
challenge is not a secret (it rides in the `/start` query string and is the hash
of the verifier), but it means logging a driver error object whole on this path
prints whatever the driver chose to put in a message, which is one schema change
away from printing something that is secret. Every log line in this plan prints
an error `name` or a user id and nothing else, and that is now a tested reason
rather than a convention.

The durable test is `apps/api/src/__tests__/appHandoffMintRace.test.ts`, which
pins the observed shape and the behaviour. It cannot import the store itself:
`apps/api/tsconfig.json` sets `rootDir: "src"`, so a file in `apps/web` is
outside this program and importing it would break `apps/api`'s own typecheck.
The end-to-end proof against a live driver stays with 13-08, as 13-01 assigned.

**3. Store guards. Implemented as documented, and the one that matters is
proven behaviourally.** `releaseForClaim` carries
`AND code_hash IS NOT NULL` and `armCode` carries `AND code_hash IS NULL`, both
as `isNotNull`/`isNull` in the WHERE clause, so the count comes from what
matched. Against the real driver:

| Guard | Observed |
|-------|----------|
| `armCode` on a minted but never confirmed row | 0, so the claim yields nothing (the D-31 lure defence) |
| `releaseForClaim` by a different user id | 0 |
| `releaseForClaim` after the claim window | 0 |
| `releaseForClaim` by the owner, first time | 1 |
| `releaseForClaim` by the owner, second time | 0 |
| second claim with the same verifier | nothing |
| `deleteByIdAndCodeHash`, replay of a consumed code | refuses |

Being straight about which half of this the run actually distinguishes: the
`armCode` guard is the security-relevant one and the run proves it, because
without `IS NULL` that update would overwrite a minted row's hash, report 1, and
hand a second code to a second poller. The `releaseForClaim` guard returns 0
either way under MariaDB's default flags, since the values it writes are already
`NULL`; the guard's value is that the 0 no longer depends on
`CLIENT_FOUND_ROWS` being off, and it is present in the source by construction.
That is the same distinction 13-01 drew, now with the behaviour confirmed rather
than reasoned about.

`affectedRowsOf` is used for all three counting methods and reads the real
mysql2 tuple correctly, which every row count above depends on.

**4. A8 variant: hand-built redirect.** Used as 13-01 recorded. `/start` calls
`signIn(provider, { redirect: false, redirectTo: "/api/app-handoff/return" })`
and returns its own `NextResponse.redirect(authorizeUrl, { status: 302, headers: HANDOFF_HEADERS })`;
`/exchange` calls `signIn(APP_HANDOFF_PROVIDER_ID, { code, verifier, redirect: false })`
and returns `handoffRedirect("/properties")`. Nothing relies on a thrown
redirect, and the cookies `signIn` wrote through `next/headers` reach the client
because Next merges them into the handler's own response. Confirmed against the
installed tree myself as well: `next-auth/lib/actions.js` writes the cookies
into the jar and returns the Location string when `redirect` is false, and the
installed `next` is 15.5.26 and `next-auth` is 5.0.0-beta.30.

## What was built

| File | What it is |
|------|------------|
| `apps/web/lib/appHandoffStore.ts` | The Drizzle `AppHandoffStore`. One statement per method, no raw SQL, no `NOW()`, every clock comparison against the `Date` the caller passed |
| `apps/web/lib/appHandoffHttp.ts` | `HANDOFF_HEADERS`, `handoffRedirect`, `handoffJson`, `isSecureRequest`, `isSameOriginPost`, five limiters, `clientKey`, and the parked-cookie codec |
| `apps/web/lib/auth.ts` | `socialProviderIds` plus the `app-handoff` credentials provider. Additive only |
| `start/route.ts` | Parks the challenge, hands over to the provider. Unauthenticated by necessity |
| `return/route.ts` | Mints for the signed-in user, answers 200 with an interstitial that puts the value in a fragment |
| `confirm/route.ts` | The fallback tap. Releases only the confirming user's own handoff, mints nothing |
| `claim/route.ts` | Trades the verifier for one fresh code after a confirmation, 204 for everything else |
| `exchange/route.ts` | Trades the pair for a session, through NextAuth's own `signIn` |

The hybrid delivery works out as D-32 intended. A minted row always holds a code
hash, so `/claim` answers 204 for the entire normal path and the app's polling
costs one cheap query every two seconds; the fallback opens only once `/confirm`
has cleared the hash, which simultaneously kills the code that went out through
the App Link.

## Verification results, actually observed

Run from the worktree with its own `packages/` linked in (see Issues
Encountered). Commands are written as they were run.

| Command | Result |
|---------|--------|
| `apps/web` `tsc --noEmit` (the `lint` script), baseline before any edit | exit 0 |
| `apps/web` `tsc --noEmit`, after each of the three tasks | exit 0, exit 0, exit 0 |
| `apps/api` `tsc --noEmit` | exit 0 |
| `next build` with the e2e-style env | **exit 0**, route table lists all five `/api/app-handoff/*` routes as dynamic |
| `vitest run src/__tests__/appHandoffMintRace.test.ts` | 1 file passed, **7 tests passed (7)** |
| `vitest run src/__tests__` (whole API suite, regression) | 10 files passed, **131 tests passed (131)** |
| Real-driver probe against MariaDB 11 | **23 checks, 23 PASS**, exit 0 |
| `prettier --check` on the new files | clean after one `--write` on the store |
| `grep -c -P '\x{2014}\|\x{2013}'` on all nine files | 0 on every one |
| `SHOW CREATE TABLE app_handoff_codes` on the throwaway database | matches the schema and contains no `ON UPDATE` |

The plan's acceptance greps, each run and observed:

| Gate | Expected | Observed |
|------|----------|----------|
| `export const socialProviderIds` | 1 | 1 |
| `socialProviderIds.push` | 3 | 3 |
| `APP_HANDOFF_PROVIDER_ID` in auth.ts | >= 1 | 2 |
| `NOW()` in the store | 0 | 0 |
| `` sql` `` in the store | 0 | 0 |
| `affectedRowsOf` in the store | >= 3 | 4 |
| `releaseForClaim` WHERE names `userId` | >= 1 | 2 |
| removed lines in `auth.ts` (`git diff \| grep -c "^-[^-]"`) | 0 | 0 |
| `no-store` / `no-referrer` in the http lib | >= 1 each | 1 / 1 |
| `socialProviderIds.includes` in start | 1 | 1 |
| provider literals in each of the five routes | 0 | 0 in all five |
| `sameSite: "lax"` / `httpOnly: true` in start | 1 / >= 1 | 1 / 1 |
| `mintLinkCode` in return, `confirmHandoff` in confirm | >= 1 each | 2 / 2 |
| `mintLinkCode\|claimHandoff\|armCode` in confirm | 0 | 0 |
| `Location` in return | 0 | 0 |
| `location.replace` in return | 1 | 1 |
| `maxAge: 0` in return | 0 | 0 |
| `dynamic = "force-dynamic"` / `export default` per route | 1 / 0 | 1 / 0 in all five |
| `searchParams` in claim and exchange | 0 each | 0 / 0 |
| `AuthError` in exchange | >= 2 | 3 |
| `jose\|SignJWT\|EncryptJWT\|authjs.session-token` in exchange | 0 | 0 |
| `handoff=[a-z]*` in exchange, unique | exactly `handoff=failed` | exactly `handoff=failed` |
| `grep -rL` hardened responses across the five routes | nothing | nothing |
| the no-log gate over the five routes and the three lib files | 0 | 0 |

Every console line that exists on this path, listed rather than summarised,
because the gate is only as good as what it is pointed at:

```
start/route.ts:108    console.error("[AppHandoff] start failed:", reason);
auth.ts:155           console.error("[AppHandoff] authorize error:", reason);
claim/route.ts:67     console.error("[AppHandoff] claim failed:", reason);
return/route.ts:118   console.log("[AppHandoff] link minted for user", userId);
return/route.ts:135   console.error("[AppHandoff] return failed:", reason);
exchange/route.ts:121 console.error("[AppHandoff] exchange failed:", reason);
confirm/route.ts:103  console.log("[AppHandoff] fallback confirmed for user", userId);
confirm/route.ts:110  console.error("[AppHandoff] confirm failed:", reason);
```

`reason` is `err instanceof Error ? err.name : "UnknownError"` in all six places.
A user id is the only identifier that ever appears.

### What was not verified here

The plan says so itself, and it is worth repeating rather than leaving implied.
Nothing below was executed as a request/response cycle in this plan: there is no
running web server, no browser and no device in a worktree. What is proven is
the store against a real driver, the bundle through a real build, both
typechecks, and the algorithms through the API suite. The round trip itself,
both delivery paths, the session cookie actually arriving in the WebView and the
refusal behaviour of each endpoint belong to plan 13-08, and the two device
paths to the D-33 checkpoint.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - blocking] The plan's build command is missing the database environment**
- **Found during:** Task 3, the build step.
- **Issue:** `AUTH_SECRET=... AUTH_TRUST_HOST=true NEXT_TELEMETRY_DISABLED=1 next build` failed at "Collecting page data" with `Error: DB_PASSWORD must be set; refusing to connect with a default password.`, raised from `buildPoolOptions` by the module-scope `const db = getDb()` at `apps/web/lib/auth.ts:12`. That line predates this plan and is reached by the pre-existing `/api/auth/[...nextauth]` route, so the build needed this before these routes existed; the plan's verify line cited `e2e/run-local.sh` lines 62 to 76, which do set `DB_PASSWORD`, but then did not carry it over.
- **Fix:** Added throwaway `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER` and `DB_PASSWORD` to the build environment. `mysql.createPool` opens no connection, so the build never contacts a database. No source change.
- **Cost if wrong:** None to the product. If a later plan copies the plan's literal verify line, its build fails the same way and the cause is one stack frame deep.
- **Files modified:** none.
- **Commit:** n/a (environment only).

**2. [Rule 2 - correctness] A test outside the plan's file list**
- **Found during:** Task 3, honouring the coordinator's second contract.
- **Issue:** 13-01 documented what a duplicate challenge must do and explicitly left the test to this plan. The plan's own task list has no test task, because `apps/web` has no runner (D-28).
- **Fix:** `apps/api/src/__tests__/appHandoffMintRace.test.ts`, 7 tests, pinning the behaviour and the error shape observed from the real driver. Placed in `apps/api` because that is where the handoff suite lives; it does not import the store, because `apps/api`'s `rootDir: "src"` would reject a path into `apps/web`.
- **Cost if wrong:** The test asserts a shape rather than producing the error itself, so a MariaDB upgrade that changed `code` or `errno` would leave the test green while the real path changed. The summary records where the shape came from so a reader can re-derive it, and 13-08 holds the live proof.
- **Files modified:** `apps/api/src/__tests__/appHandoffMintRace.test.ts`.
- **Commit:** `53ce631`.

**3. [Rule 1 - gate defeated by its own comment] `NOW()` in a doc comment**
- **Found during:** Task 1, running the acceptance greps.
- **Issue:** `grep -c "NOW()" apps/web/lib/appHandoffStore.ts` must print 0, and printed 1: the comment explaining that the store never uses `NOW()` contained the string it forbids, which would have made the gate permanently useless.
- **Fix:** Reworded to "never the database server's own clock". Behaviour unchanged.
- **Cost if wrong:** The gate stops detecting a real `NOW()` ever being introduced.
- **Files modified:** `apps/web/lib/appHandoffStore.ts`.
- **Commit:** `fff55a7`.

**4. [judgement call] `auth.ts` was not reformatted**
- **Found during:** Task 1.
- **Issue:** `prettier --check` on `auth.ts` at `bc2e72a` already exits 1; the file predates the formatter being applied to it. Formatting it would have rewritten existing lines and broken the plan's additive-only criterion.
- **Fix:** Left alone. The added block is written in prettier's style, so `git diff` is additions only and `grep -c "^-[^-]"` is 0 as required. The two new lib files and the five routes are prettier-clean.
- **Cost if wrong:** `auth.ts` stays outside `pnpm format`'s clean set, exactly as it was.
- **Files modified:** none.

## Assumption Drift (advisory)

**1. An error name is all a reader of the production log will get**
- **Planned:** every catch logs only `err.name`, stated five times in the plan and enforced by its gates.
- **Actual:** mysql2 errors have `name === "Error"`, as the probe observed. So a duplicate-key failure at `/return` logs `[AppHandoff] return failed: Error` and nothing distinguishing.
- **Why:** the plan made this call deliberately and the probe shows why it was right: the `message` quotes the challenge. Following the plan rather than widening the line.
- **Cost if wrong:** an operator debugging a failed handoff learns only that one failed. A safe follow-up, if someone wants it, is to log the mysql2 `code` as well, which is a fixed vocabulary (`ER_DUP_ENTRY`) and carries no request data. Not done here, because it would weaken the gate the plan relies on.

**2. The interstitial has no visible anchor, which the research advised against**
- **Planned (by the plan):** a minimal page, no visible text, `location.replace` plus a `noscript` meta refresh.
- **Planned (by the research, Pitfall 2):** always render a visible anchor, because Chrome's external-intent heuristics want a user gesture and the already-consented user comes back without one.
- **Actual:** the plan's version, since the plan supersedes the research.
- **Why:** under D-32 the failure Pitfall 2 describes is not a dead end. If Chrome declines to launch the intent, the same navigation loads the confirm page at the same path, which is the fallback leg, and the app's poll is already running.
- **Cost if wrong:** the normal path silently degrades to the fallback, costing one tap, for a class of user (already consented, second sign-in) rather than at random. The D-33 checkpoint exercises both paths on a device, so this is observable there.

**3. `next` is 15.5.26, not the 15.1.0 in CLAUDE.md**
- Confirmed again from the installed tree (`next@15.5.26`, `next-auth@5.0.0-beta.30`). Already recorded by 13-01; repeated only because this plan checked the `signIn` and `cookies()` behaviour against what is installed, including that `cookies()` returns a promise in 15, which it did not in 14.
- **Cost if wrong:** none observed; both behaviours this plan depends on were read out of the installed packages, not out of the documented version.

**4. The plan's ordering gate reads the import block, not the execution order**
- **Planned:** "the line number of the first `await auth()` is smaller than the line number of the first use of `getDb`, `appHandoffStore`, `mintLinkCode` or `confirmHandoff`".
- **Actual:** taken over the whole file, the gate cannot pass for any file that imports those symbols, because the import block is above the handler. Taken over the handler body, which is the thing the gate is about, it passes clearly: in `return/route.ts` `await auth()` is at line 88 and the first `getDb()` at 101; in `confirm/route.ts`, 66 and 84.
- **Why:** the criterion was written as a `grep -n` over the file, which cannot tell an import from a statement.
- **Cost if wrong:** none to the code. A later reader running the gate literally will see it "fail" and should read the body instead.

## Known Stubs

None. All eight files are complete and nothing on this path renders a
placeholder or returns hardcoded data. The one thing deliberately left to
another plan is the page at `APP_HANDOFF_RETURN_PATH`: these routes send the
browser there, and 13-06 builds it. That is the plan's own division, not a stub
here.

## Threat Flags

None beyond the plan's register, and the `mitigate` rows it assigns to this
plan's files are all in place:

- **T-13-23** (the D-31 lure): a minted row always holds a code hash, so
  `armCode` matches nothing until `/confirm` clears it. Observed returning 0 on
  a never-confirmed row against the real driver.
- **T-13-24** (forged cross-site confirm): `isSameOriginPost` plus the
  SameSite=Lax parked cookie, and the page is not frameable.
- **T-13-25** (the `bankAccounts.ts` class of cross-user leakage): the user id
  comes from a `users` lookup by the session email at `/return` and `/confirm`
  and from the consumed row at the exchange. No endpoint accepts a user id.
  `releaseForClaim` matches challenge AND user id, observed returning 0 for
  another user. Session and cookie are checked before any database access in
  both handlers.
- **T-13-26, T-13-27, T-13-28** (replay, code in a logged URL, code in a log):
  the code leaves in a response body and enters the URL only as a fragment; the
  word `Location` does not occur in `return/route.ts`; every log line carries an
  error name or a user id.
- **T-13-29** (provider injection, open redirect): the provider must pass
  `isAllowedSocialProvider` AND be in `socialProviderIds`; `redirectTo` is a
  module constant.
- **T-13-30** (login CSRF at the exchange): the `RentularApp/` user-agent token
  is required.
- **T-13-32** (floods): five limiters at 20, 5, 5, 90 and 10 per minute.
- **T-13-33b** (XSS through the interpolated code): re-checked with `isHex64`
  and wrapped in `JSON.stringify` before it reaches the script, and nothing from
  the request is echoed on the page.

New surface introduced: five public endpoints, which the register already
covers. No schema change, no file access, no new dependency. `git status` on
`package.json` and `pnpm-lock.yaml` is clean; this plan installed nothing.

## Issues Encountered

**The worktree was spawned at a stale base, for the fourth recorded time.**
Covered under Base commit above. All four occurrences landed on `a803941`.

**No `node_modules` in the worktree.** Rebuilt per the recipe in `12-01-SUMMARY.md`
with 13-01's addition: root, `packages/db` and `packages/shared` symlinked
wholesale, but `apps/api/node_modules` and `apps/web/node_modules` built as real
directories of per-entry symlinks including the hidden `.bin`, with
`@rentular/db` and `@rentular/shared` pointed at **this worktree's** packages.
Proven before any work started:

```
$ readlink -f apps/web/node_modules/@rentular/{db,shared} apps/api/node_modules/@rentular/{db,shared}
.../worktrees/agent-a279d221ef942d2ef/packages/db
.../worktrees/agent-a279d221ef942d2ef/packages/shared
.../worktrees/agent-a279d221ef942d2ef/packages/db
.../worktrees/agent-a279d221ef942d2ef/packages/shared
```

This mattered more than usual here: a wholesale symlink would have resolved
`@rentular/shared/appHandoff` and `appHandoffCodes` to the main checkout, where
wave 1's files do not exist, and the typecheck and the build would have failed
confusingly or, worse, compiled against the wrong schema.

These symlinks are build environment only and are in no commit. As both wave 1
summaries note, the root `.gitignore` has `node_modules/` with a trailing slash,
which does not match a symlink, so the three wholesale links show as untracked.
Nothing was staged with `git add -A`.

**The throwaway database was torn down.** `docker rm -f` on the container, and
the probe script that drove it was deleted before the first commit. Neither is
in any commit; `git status` shows no trace of either. No `drizzle-kit` command
was run in any form: the schema came from
`packages/db/sql/app-handoff-codes.sql` applied with the `mariadb` client, which
is what the operator does.

**One pre-existing build warning, left alone.** `next build` prints
`Failed to copy traced files for .../(marketing)/page.js [ENOENT ... page_client-reference-manifest.js]`
while collecting build traces. It concerns a marketing page this plan does not
touch, the build exits 0 regardless, and it is out of scope by the
scope-boundary rule. Recorded here rather than in a tracking file, because the
coordinator owns the planning tree at wave boundaries.

## Next Phase Readiness

- **13-06** (the confirm page and the login page) has everything it needs: the
  page at `APP_HANDOFF_RETURN_PATH` posts to `POST /api/app-handoff/confirm`,
  which answers `{ ok: true }` to an `Accept: application/json` request and
  otherwise redirects to `APP_HANDOFF_DONE_PATH`; refusals answer `{ ok: false }`
  with 400, or `?error=1` on the redirect. The login page needs one retryable
  message for `?handoff=failed`, which is the single URL every exchange refusal
  lands on. `socialProviderIds` is exported from `lib/auth.ts` for the
  data-driven button filter that D-29 asks for.
- **13-08** (e2e) owns the deciding evidence for the round trip, both delivery
  paths and the session cookie. It inherits a real-driver confirmation of the
  store, so those become confirmations rather than discoveries. Its harness
  bootstrap must not be rewritten (D-30), and it will need `DB_PASSWORD` in the
  build environment, as deviation 1 records.
- **13-09** (the operator) applies `packages/db/sql/app-handoff-codes.sql`
  before this code deploys. Worth telling them: the file applied cleanly to a
  fresh MariaDB 11 here and `SHOW CREATE TABLE` contained no `ON UPDATE`, which
  is the check the file's own footer asks for.
- **Outstanding on the owner, unchanged:** the three keystore fingerprints
  (D-10, D-26) and the two device checkpoints (D-18, D-33, both App Link paths).

---
*Phase: 13-google-sign-in-inside-the-android-app-via-custom-tabs-and-ve*
*Plan 05 completed: 2026-12-23*

## Self-Check: PASSED

All nine files exist on disk (eight in `files_modified` plus the added test).
All four commit hashes resolve in `git log` with `bc2e72a` as the parent of the
first:

```
53ce631 test(13-05): pin what a duplicate challenge does to a mint
cc961b2 feat(13-05): claim and exchange for the app handoff
b36c81f feat(13-05): start, return and confirm for the app handoff
fff55a7 feat(13-05): the handoff store, the HTTP helpers and the app-handoff provider
bc2e72a chore(13): merge wave 1 worktree
```

Neither `STATE.md`, `ROADMAP.md` nor `REQUIREMENTS.md` was touched;
`requirements-completed` in this file's frontmatter is where MOB-02, MOB-03,
MOB-04 and MOB-07 are recorded for the coordinator.
