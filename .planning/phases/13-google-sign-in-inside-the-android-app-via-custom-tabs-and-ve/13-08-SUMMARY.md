---
phase: 13-google-sign-in-inside-the-android-app-via-custom-tabs-and-ve
plan: 08
status: complete
subsystem: testing
tags: [e2e, playwright, handoff, mariadb, csrf, app-links, regression]

# Dependency graph
requires:
  - 13-04, apps/web/public/.well-known/assetlinks.json, whose serving is asserted here off the production build
  - 13-05, the five route handlers, the store and the app-handoff provider
  - 13-06, the login page gating, the three app pages and the middleware exemption
provides:
  - e2e/src/suites/appHandoff.ts, fourteen scenarios over the whole server half of the handoff
  - e2e/src/suites/appHandoffGating.ts, nine scenarios over the login page, the public pages, the statement file and the password regression
  - a dummy Google provider credential in both e2e runners, so the provider is registered without any real secret
  - the first observed evidence that the fallback confirmation leg works at all, and the fix that made it work
affects: [13-09, 13-10, 13-11, 13-12]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "A suite that leans on an in memory rate limiter counts its own calls against it and waits out the window, so a limit never decides a test"
    - "A credential a test holds goes into a module level list and never into an assertion message, an artifact or a report field; the final scenario scans the log files for every value in that list"
    - "An HTTP contract scenario runs on one browser project and pushes a note on the others, because the limiters it leans on are per account and per address"
    - "A fixture account the suite creates is deleted both before and after, so a crashed run cannot poison the next one"

key-files:
  created:
    - e2e/src/suites/appHandoff.ts
    - e2e/src/suites/appHandoffGating.ts
  modified:
    - e2e/src/run.ts
    - e2e/run-local.sh
    - e2e/docker-compose.e2e.yml
    - apps/web/lib/appHandoffHttp.ts

key-decisions:
  - "The fallback leg was genuinely broken and is fixed here rather than reported: Referrer-Policy no-referrer makes a browser serialise Origin as the string null, which isSameOriginPost refused outright, so every confirmation answered 400. An opaque origin is now accepted only with Sec-Fetch-Site same-origin, which keeps both of D-32's defences"
  - "The expiry clause of MOB-04 is proven twice, once by pushing the stored instant into the past and once by waiting 61 real seconds, because the forced version says nothing about a clock"
  - "All fourteen round trip scenarios run on chromium-desktop only. The mint, confirm and exchange limiters are per account and per address, so a second project would spend the same budget again for the same answer"
  - "The suite never learns the link code on the fallback path, which is correct: it compares the hash the row held before the confirmation against the hash of the claimed code instead"
  - "The plan's criterion that the provider URL must not contain the string challenge is wrong as written and was replaced by the two checks it meant. NextAuth runs its own PKCE on the Google leg and sends code_challenge, which is its secret and not ours"

patterns-established:
  - "The e2e package can now spoof a user agent per context, which it could not before: ctx.context.browser().newContext({ userAgent }), closed in a finally"

requirements-completed: [MOB-02, MOB-03, MOB-04, MOB-06, MOB-07]

# Metrics
duration: 95min
completed: 2026-12-23
---

# Phase 13 Plan 08: The browser half of the handoff, observed Summary

**Twenty three Playwright scenarios over the whole web side of the handoff, run against the throwaway MariaDB stack: 23 passed and 0 failed on chromium, and the first run found that the fallback confirmation leg was unreachable in production, which is fixed in the same wave.**

## Status: complete

Both tasks done. Three commits. Every number below was read off a command's output or an artifact written by the run.

## Base commit

**BASE_STALE.** `git rev-parse HEAD` printed `a803941`, and
`git merge-base --is-ancestor 73afd4e HEAD` printed `BASE_STALE`. The tree was
clean, so `git reset --hard 73afd4e` ran and the check then printed `BASE_OK`
with `73afd4e chore(13): merge wave 2 worktree` at HEAD. Nothing was read or
built before that.

This is the eighth recorded occurrence in this project, and like the previous
seven it landed on `a803941`. On a stale base this plan would have had literally
nothing to test: every file it drives was written in waves 1 and 2.

## The headline: the fallback leg did not work

This is what the plan existed for, so it goes first.

The very first run failed on scenario 3, the fallback path, with the browser
sitting on `/app/handoff-done?error=1`. The trace Playwright captured holds the
answer, and it is worth quoting the request as it arrived:

```
URL: http://localhost:3410/api/app-handoff/confirm POST
   > Origin : null
   > Sec-Fetch-Site : same-origin
   > Cookie : rentular_app_handoff=...; authjs.csrf-token=...
   STATUS: 303
   < location : /app/handoff-done?error=1
```

`Origin: null` on a same-origin form post from our own page. The cause is two
separately correct decisions that are incompatible:

- 13-06 sets `Referrer-Policy: no-referrer` on all three handoff pages, as the
  T-13-38 mitigation.
- Fetch serialises a request's origin as the literal string `null` for any
  non-GET request whose referrer policy is `no-referrer`. The confirm form post
  is exactly that.
- 13-05's `isSameOriginPost` refused the string `null` outright, as the opaque
  origin defence, which is a sandboxed frame or a `data:` document.

So **every fallback confirmation on every browser answered 400 and sent the user
to the error page.** The claim never opened, the app never got a code, and
sign-in failed for precisely the users the fallback exists for: the ones whose
App Link verification has not completed or was denied, which D-33 says must
still work. Nothing before this plan could have seen it. 13-05 has no browser,
13-06 had no confirm route to post to, and the shared unit tests call
`confirmHandoff` directly, below the HTTP layer where the header lives.

The fix, in `apps/web/lib/appHandoffHttp.ts`: an opaque origin is accepted only
when `Sec-Fetch-Site` is `same-origin`. That header is computed by the browser
and is a forbidden header name, so neither a form nor page script can set it. A
cross-site post carries `cross-site` and is still refused, a request carrying no
`Sec-Fetch-Site` at all is refused, and the sandboxed frame and `data:` document
the check was written for are cross-site and stay refused. The `SameSite=Lax`
parked cookie is untouched, so D-32's two independent defences both remain.

After the fix the same scenario passes, with a real button press in a real
browser. Three assertions now pin the new predicate: the browser form post is
accepted (scenario 3), an `Origin: null` with `Sec-Fetch-Site: cross-site` is
refused, and an `Origin: null` with no `Sec-Fetch-Site` is refused (both in
scenario 12), and after each refusal the claim still answers 204.

## The three research assumptions this plan owed an answer on

**A14, single use on the real mysql2 driver: OBSERVED PASSING.** Scenario
"handoff: two simultaneous exchanges, one winner" sends the same code and
verifier from two fresh app contexts with `Promise.all`. Exactly one Location
was `/properties` and exactly one was `/login?handoff=failed`, every run. Two
further scenarios come at the same gate from other sides: "a code works exactly
once" (a replay from a second context is refused and that context has no
session) and "wrong verifier is refused and burns the code" (the right pair
after a wrong guess is refused, and the row is gone). 13-05 proved the duplicate
key on the mint against a real container; this is the delete, through the whole
stack.

**A8, NextAuth setting a cookie on a response a route handler built itself:
OBSERVED PASSING.** Scenario "normal path, the link code signs the app context
in with no confirmation" posts the pair to `/api/app-handoff/exchange` from a
context with no cookies at all, and afterwards that context holds a cookie whose
name contains `session-token` and `GET /api/auth/session` returns a user. The
hand-built `NextResponse` really does carry the cookies `signIn` wrote through
`next/headers`. The fallback scenario shows the same thing on the claimed code.

**A5, the statement file served as JSON by the production build: OBSERVED
PASSING.** Scenario "assetlinks.json is served as JSON" fetched
`/.well-known/assetlinks.json` off the standalone server the harness runs:
status 200, content type starting `application/json`, body parsing to a one
entry array whose `target.package_name` is `com.rentular.app`. 13-04 measured
this by hand; it is now a test that runs on every e2e run.

## MOB-04, clause by clause

The plan asks for this to be stated plainly, including what was not proven.

| Clause | Status | What showed it |
|--------|--------|----------------|
| single use | **PROVEN** | Two simultaneous exchanges leave exactly one winner on the real driver; a replay from a fresh context is refused and gets no session; a touch with the wrong verifier burns the row, so the right pair afterwards is refused too |
| expires within 60 seconds | **PROVEN** | The stored TTL read straight off the row is exactly 60000ms (`code_expires_at` minus `created_at`); a code whose stored expiry was pushed to 2000-01-01 is refused and its row is gone; and a code exchanged **61 real seconds** after it was minted is refused |
| bound to an app-generated challenge | **PROVEN for the binding, with one honest caveat** | An exchange with a different random verifier is refused; the row stores `sha256(code)` rather than the code; the cross language vector the Kotlin side pins is asserted in scenario 1. The caveat: the challenge is generated by the suite acting as the app, not by a device. `Handoff.kt` generating it is 13-03's and the device checkpoint's business |
| never appears in a log | **PROVEN for this stack's logs** | The last scenario holds every verifier and code the run used, 30 values, and asserts none of them occurs in `web.log` or `api.log`. Both files existed and were scanned. What it does **not** cover: Caddy's access log, because `run-local.sh` has no proxy in front, and production's own log pipeline. The design argument that a fragment and a POST body reach no access log is 13-05's, and it stands untested here |

## Observed results

Three runs, each one a full `e2e/run-local.sh` against its own throwaway stack.

| Run | Command | Result | Wall time |
|-----|---------|--------|-----------|
| Baseline, taken before any edit at `73afd4e` | `e2e/run-local.sh` | 48 passed, 2 failed | 466s |
| Task 1 and 2 suites, first attempt | `E2E_GREP=handoff E2E_PROJECTS=chromium-desktop e2e/run-local.sh` | 21 passed, **2 failed** | 184s |
| Same, after the two fixes | `E2E_GREP=handoff E2E_PROJECTS=chromium-desktop e2e/run-local.sh` | **23 passed, 0 failed** | 187s |
| The complete suite, all tests, all four projects | `E2E_SKIP_BUILD=1 e2e/run-local.sh` | **94 passed, 2 failed** | 502s |

The complete run, by project, read out of `results.json`:

| Project | Passed | Failed |
|---------|--------|--------|
| chromium-desktop | 47 | 0 |
| chromium-mobile | 47 | 0 |
| webkit-desktop | 0 | 1 |
| webkit-mobile | 0 | 1 |

46 of those 94 results are this plan's scenarios, 23 per chromium project.
**No pre-existing test failed in any project**: the only two failures in the
whole run are the webkit `launch browser` entries, and they are identical to the
baseline taken before a line was written. See the next section.

Other numbers off the final runs:

| Thing | Observed |
|-------|----------|
| `pnpm --filter @rentular/e2e lint` | exit 0, before and after every commit |
| `apps/web` `tsc --noEmit` after the fix | exit 0 |
| `apps/api` `vitest run appHandoff.test.ts appHandoffMintRace.test.ts` after the fix | 2 files, **47 tests passed (47)** |
| Values scanned by the log test | 30, against 2 log files, 0 hits |
| The Google authorize URL's parameters | `response_type, client_id, redirect_uri, code_challenge, code_challenge_method, scope`, and no `challenge` |
| `/api/auth/providers` in this stack | `google, credentials, app-handoff` |
| Limiter waits the suites needed | one, 59s, before the simultaneous exchange |
| Containers after the last run (`docker ps -a --filter name=rentular-e2e -q \| wc -l`) | **0** |
| Listeners on 3410, 4410, 33306, 36379, 31025, 38025 after the run | **0** |
| `grep -c -P '\x{2014}\|\x{2013}'` on all four changed and created files | 0 on each |

The plan's acceptance greps, each run and observed:

| Gate | Expected | Observed |
|------|----------|----------|
| `AUTH_GOOGLE_ID` in `run-local.sh` | 1 | 1 |
| `AUTH_GOOGLE_ID` in `docker-compose.e2e.yml` | 1 | 1 |
| `drizzle` in the `run-local.sh` diff | 0 | 0 |
| `appHandoffTests` in `run.ts` | >= 2 | 2 |
| `appHandoffGatingTests` in `run.ts` | >= 2 | 2 |
| `Promise.all` in `appHandoff.ts` | >= 1 | 1 |
| `no claim before a confirmation` | 1 | 1 |
| `normal path` | >= 1 | 3 |
| `fallback path` | >= 1 | 1 |
| `skip: (cfg) => cfg.remote` in `appHandoff.ts` | equals the test count | 14, and the file has 14 tests |
| `googleonly@e2e.local` in `appHandoffGating.ts` | >= 1 | 1 |
| `RentularAppLinks/1` in `appHandoffGating.ts` | >= 1 | 1 |

## What could not be run here

**The two webkit projects cannot start a browser on this machine.** Both fail
with `browserType.launch:` and, read directly, with Playwright's own message:

```
Host system is missing dependencies to run browsers.
    sudo apt-get install libevent-2.1-7t64 libgstreamer-plugins-bad1.0-0 \
        libflite1 libavif16 libwoff1
```

The webkit build itself is downloaded (`~/.cache/ms-playwright/webkit-2248`);
what is missing is five system libraries, and installing them needs root, which
on this VM belongs to the owner and not to the agent. The baseline run taken at
`73afd4e` before any edit shows the same two failures with the same message, so
this is the environment and not this plan. The plan's criterion "exits 0 in all
four projects" is therefore **not met and cannot be met here**: it is met in
both chromium projects, and the two webkit projects did not run a single test
either before or after the change. That is also why the final run exits 1.

**The compose runner was not executed.** `docker-compose.e2e.yml` got the same
two variables and its diff is five added lines, but `run-compose.sh` builds
three Docker images and the plan's verification only names `run-local.sh`, so
the compose path is covered by the grep the plan asks for and by nothing else.

**Nothing on a device.** No App Link was intercepted, no Custom Tab was opened
and no `postUrl` was issued, by design (D-18, D-33). The normal path is
exercised by doing what the app does rather than by being the app.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] The fallback confirmation was refused by the server, in every browser**
- **Found during:** Task 1, scenario 3, on the first run.
- **Issue:** Covered in full above. `Referrer-Policy: no-referrer` on the confirm page makes a browser send `Origin: null`, which `isSameOriginPost` refused, so every fallback confirmation answered 400 and redirected to `/app/handoff-done?error=1`.
- **Fix:** `isSameOriginPost` accepts the opaque origin only when `Sec-Fetch-Site` is `same-origin`. Three new assertions pin both the accept and the refuse side.
- **Cost if wrong:** This is the one change here that is not a test, and it is on an auth path, so it deserves the plain statement. If `Sec-Fetch-Site` were forgeable by a web page the Origin check would be weaker than before; it is a forbidden header name, so it is not, and a cross-site post cannot carry the `SameSite=Lax` parked cookie either way, which is the second defence D-32 asked for. The alternative fix, relaxing the page's referrer policy, would have undone a mitigation 13-06 recorded as observed. If the call is judged wrong, the other option is on the record.
- **Files modified:** `apps/web/lib/appHandoffHttp.ts` (outside this plan's declared file list, which is noted for the coordinator below).
- **Commit:** `bd2f13e`.

**2. [Rule 1 - Bug in the plan's own criterion] The provider URL legitimately contains the word "challenge"**
- **Found during:** Task 1, scenario 13, on the first run.
- **Issue:** The plan requires that the authorize URL "contains neither the string challenge nor the challenge value". The first half is false by construction: NextAuth runs its own PKCE on the Google leg, so the URL carries `code_challenge` and `code_challenge_method`. Observed parameter list: `response_type, client_id, redirect_uri, code_challenge, code_challenge_method, scope`.
- **Fix:** The assertion is now that the URL carries no query parameter literally named `challenge` and that our challenge value does not appear anywhere in the Location. That is what the criterion was protecting, and parsing the parameters is stricter than a substring search.
- **Cost if wrong:** None to the product. A reader running the plan's literal criterion will see it fail and should read this entry.
- **Files modified:** `e2e/src/suites/appHandoff.ts`.
- **Commit:** `7e17ee5`.

**3. [judgement call] All fourteen round trip scenarios are chromium-desktop only**
- **Found during:** Task 1, while counting limiter budgets.
- **Issue:** The plan says HTTP contract scenarios return early off chromium-desktop, and leaves which ones to judgement. Scenario 3 presses a real button, so it is arguably a rendering test.
- **Fix:** All fourteen are gated. The mint, confirm and exchange limiters are per account and per address, so a second project spends the same budget for the same answer, and the suite already has to wait out a window once. The gating suite's rendering scenarios do run on every project, which is where a second browser engine actually earns its keep.
- **Cost if wrong:** A browser specific difference in the confirm page's form post would be seen on chromium only. The gating suite covers that page's rendering on every project, and webkit cannot run here at all.
- **Files modified:** `e2e/src/suites/appHandoff.ts`.

**4. [Rule 3 - Blocking] No node_modules in the worktree**
- **Found during:** Before Task 1.
- **Issue:** A fresh worktree has no dependencies, and a wholesale symlink of `apps/web/node_modules` resolves `@rentular/shared` to the main checkout, where this phase's files do not exist.
- **Fix:** The recipe from `12-01-SUMMARY.md` as extended by 13-01: root, `packages/db`, `packages/shared` and `e2e` symlinked wholesale, but `apps/api/node_modules` and `apps/web/node_modules` rebuilt as real directories of per entry symlinks including `.bin`, with `@rentular/db` and `@rentular/shared` pointed at this worktree. `readlink -f` resolves all four to this worktree.
- **Cost if wrong:** The build and the tests would have read the main checkout's packages, and would have passed while proving nothing.
- **Files modified:** none. Build environment only, in no commit.

## Assumption Drift (advisory)

**1. The Origin header is a reliable same-origin signal for a form post**
- **Planned:** 13-05 took it as given that a cross-site post is the only thing that arrives without a matching Origin, and that the string `null` means an opaque origin. The plan inherited that and asked only for the cross-site case to be asserted.
- **Actual:** `no-referrer` makes a browser send `Origin: null` for every non-GET request from the page, same-origin or not, so `null` means "opaque origin **or** no-referrer" and the two cannot be told apart from the Origin header alone.
- **Why:** it is a Fetch rule that only shows up when both mitigations are on the same page, which is exactly the shape of this phase.
- **Cost if wrong:** low now that it is measured, but it was high before: the feature's fallback leg was dead. Anything else in this codebase that pairs `no-referrer` with an Origin check has the same bug, and the project has exactly one such pairing today.

**2. The cross-language vector would need its own test**
- **Planned:** the plan treats the vector as "one sanity assertion only".
- **Actual:** done exactly as asked, inside scenario 1, and it costs nothing. Recorded only because it means the TypeScript half of the vector is now asserted in two places (here and `apps/api`'s suite) while the Kotlin half is asserted in one.
- **Cost if wrong:** none.

**3. WebKit coverage was assumed available**
- **Planned:** the plan's acceptance criterion asks for all four projects green, so it assumed four working browsers.
- **Actual:** two. The baseline proves this predates the plan.
- **Cost if wrong:** the gating scenarios are asserted on chromium only, so an iOS Safari rendering difference on the login page would not be caught. Not a regression: no webkit test has run on this machine at any point in this phase.

## Known Stubs

None. Both suite files are complete, every scenario the plan lists exists and
runs, and nothing returns a placeholder.

The one thing deliberately not built: no scenario exercises the claim endpoint's
429, the mint limiter's refusal or the start limiter's refusal. The suites are
built to stay under those limits rather than to trip them, which is what the
plan asks for; asserting a limiter's refusal would mean spending a whole window
to set it up. If anyone wants it, it belongs in its own scenario with its own
account.

## Threat Flags

None beyond the plan's register, and every `mitigate` row it assigns has
observed evidence:

- **T-13-50** (replay, expiry bypass, verifier bypass): scenarios 4 to 11, each
  asserting one refusal and that no session results.
- **T-13-50b** (the D-31 lure): scenario 2 holds the right verifier and gets 204
  twice before any confirmation; scenario 12 shows another signed-in user cannot
  confirm it either.
- **T-13-51** (the race on the single-use delete): scenario 6, exactly one winner.
- **T-13-52** (a credential in a log): scenario 14, 30 values against 2 files.
- **T-13-53** (forged or cross-site confirmation): scenario 12, refused without
  the cookie, signed out, from a foreign Origin, from an opaque origin with a
  cross-site fetch site, from an opaque origin with no fetch site at all, and by
  another user.
- **T-13-54** (cross-account handoff): scenario 1 asserts the app session's user
  id equals the id of the browser session that confirmed it.
- **T-13-55** (the tests pointed at a real database): every database-touching
  test carries `skip: (cfg) => cfg.remote`, and `config.ts` refuses
  `rentular.com` outright.
- **T-13-56** (dummy provider strings): the values are `e2e-not-a-real-client`
  and `e2e-not-a-real-secret`, in the e2e environment only.
- **T-13-SC**: nothing installed. `git status --porcelain package.json pnpm-lock.yaml` is empty.

**New surface:** none. This plan adds no endpoint, no page and no schema change.
The one product change narrows and then re-widens a single request predicate on
one existing endpoint, and the e2e harness gained two placeholder strings.

**The scoped drizzle-kit exception was honoured.** `e2e/run-local.sh:93` still
reads `app_env development pnpm --filter @rentular/db exec drizzle-kit push
--force` exactly as it did at `73afd4e`; `git diff e2e/run-local.sh | grep -c
drizzle` prints 0. No drizzle-kit command was run by hand, and the only database
any of it touched is the tmpfs container the harness creates and destroys.

## Issues Encountered

**The worktree was spawned at a stale base, for the eighth recorded time.**
Covered under Base commit.

**Playwright's `maxRedirects: 0` does not throw, it returns the redirect.**
Worth recording because the documentation reads the other way. In
`playwright-core` 1.58.2's `server/fetch.js` the value 0 is rewritten to -1 and
the follow branch is guarded by `>= 0`, so the 3xx comes back as a normal
response. Every "redirects not followed" assertion in both suites depends on
that, and it was checked in the installed source before anything was written.

**A `BrowserContext`'s request context inherits the context's user agent.**
Also checked in the installed source (`fetch.js:478`), because the whole app
versus plain browser distinction in the exchange scenarios rests on it.

**The suite needs several minutes and that is by design.** Thirteen mints for one
account against a limit of five a minute, plus one 61 second wait for the real
clock expiry. The run wound up needing exactly one 59 second limiter wait;
chromium-desktop's share of the complete run is around 230 seconds.

**One pre-existing build warning, left alone.** `next build` still prints
`Failed to copy traced files ... page_client-reference-manifest.js` for a
marketing page. Out of scope, as 13-05 also recorded.

## Next Phase Readiness

- **13-09 (the operator):** nothing changes for the DDL. What does change is
  that `apps/web/lib/appHandoffHttp.ts` moved after wave 2, so whatever is
  deployed must include `bd2f13e` or the fallback sign-in will fail in
  production exactly as it failed here. That is the single most important line
  in this summary for whoever deploys.
- **13-10 to 13-12:** the e2e suites are registered and run on every
  `e2e/run-local.sh`, so a later change that breaks the gating, the middleware
  exemption, the statement file or the round trip fails the existing command
  with no new setup.
- **The device checkpoint (D-18, D-33)** still owns everything in the plan's
  own "genuinely device-only" list, and now starts from a fallback leg that is
  known to work in a browser rather than one that was never tried.
- **For the coordinator:** `apps/web/lib/appHandoffHttp.ts` is outside this
  plan's declared `files_modified` and belongs to 13-05. It was changed because
  the plan's own must-have ("the fallback runs confirm, claim and exchange")
  could not be delivered otherwise. Commit `bd2f13e` is separate from the two
  test commits so it can be reviewed or reverted on its own.
- **Unchanged and still outstanding on the owner:** the three keystore
  fingerprints (D-10, D-26) and the two device paths (D-33). Also, if anyone
  wants webkit coverage on this VM, five system libraries need a root apt
  install.

---
*Phase: 13-google-sign-in-inside-the-android-app-via-custom-tabs-and-ve*
*Plan 08 completed: 2026-12-23*

## Self-Check: PASSED

All six files named in the frontmatter exist on disk, plus this summary. All
three commit hashes resolve in `git log` with `73afd4e` as the parent of the
first:

```
0529be5 test(13-08): login page gating, the public app pages and the password regression
7e17ee5 test(13-08): the handoff round trip and its refusals against the real driver
bd2f13e fix(13-08): let our own confirm post through, it carries an opaque origin
73afd4e chore(13): merge wave 2 worktree
```

`git diff --diff-filter=D --name-only 73afd4e HEAD` is empty, so nothing was
deleted. `e2e/run-local.sh:93` still runs the harness's own
`drizzle-kit push --force` untouched. Neither `STATE.md`, `ROADMAP.md` nor
`REQUIREMENTS.md` was touched; `requirements-completed` in this file's
frontmatter is where MOB-02, MOB-03, MOB-04, MOB-06 and MOB-07 are recorded for
the coordinator.
