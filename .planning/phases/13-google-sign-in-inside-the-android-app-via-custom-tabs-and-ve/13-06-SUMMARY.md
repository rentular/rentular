---
phase: 13-google-sign-in-inside-the-android-app-via-custom-tabs-and-ve
plan: 06
status: complete
subsystem: web
tags: [auth, i18n, middleware, android, app-links, handoff, clickjacking]

# Dependency graph
requires:
  - 13-01, for the handoff constants this plan mirrors as literals
provides:
  - the two token gate on the login page, so the social buttons appear only where the handoff can work
  - the provider filter, one data driven mechanism with no per provider branch
  - the sentinel navigation a social tap performs inside the app
  - /app/auth/handoff, the fallback confirm page at the App Link URL
  - /app/handoff-done, the landing page for a confirmation and for a refusal
  - /app/social-signin, the harmless fallback outside the app
  - the three handoff pages as public, with no-store, no-referrer and both anti framing headers
  - eight auth strings in en, nl, fr and de
affects: [13-05, 13-07, 13-08]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "A public page under /app is one regular expression listing exact paths, never a prefix: a prefix would expose everything beneath it"
    - "Response headers for a group of pages are set once in middleware, so a later edit to one page cannot lose them"
    - "Client files copy the handoff constants as literals and name them in a comment; importing the shared module would pull node:crypto into the browser bundle"

key-files:
  created:
    - apps/web/app/app/social-signin/page.tsx
    - apps/web/app/app/auth/handoff/page.tsx
    - apps/web/app/app/auth/handoff/HandoffConfirmForm.tsx
    - apps/web/app/app/handoff-done/page.tsx
  modified:
    - apps/web/app/(auth)/login/page.tsx
    - apps/web/middleware.ts
    - apps/web/messages/en/common.json
    - apps/web/messages/nl/common.json
    - apps/web/messages/fr/common.json
    - apps/web/messages/de/common.json

key-decisions:
  - "The eight new keys sit immediately above appLoginHint rather than below it, because the line above already ends in a comma: the locale diff is then 32 insertions and zero deletions, which is what the plan's own criterion asks for and what makes it provable that no other namespace lost a key"
  - "The hint and the social block are gated on separate conditions rather than on one mode value, so the self-hosted case (RentularApp/ with no RentularAppLinks/1) keeps exactly today's rendering with no new branch of its own"
  - "The social block also waits for the provider list, so an unconfigured provider never flashes a button before the filter arrives; a failed provider request falls back to the three the web has always shown rather than to an empty page"
  - "The anti framing and no-store headers are set for all three handoff pages, not only the confirm page that needs them, so moving the button to a sibling page cannot silently drop the protection"
  - "The 21 mangled FR and DE repairs the plan ordered were already correct at the base commit, so Task 1 added keys and changed no existing value"

patterns-established:
  - "Social buttons are an array of (id, icon, label key) filtered against /api/auth/providers: adding a provider is an entry plus a translation key, never a branch"

requirements-completed: [MOB-02, MOB-06, MOB-07]

# Metrics
duration: 20min
completed: 2026-12-23
---

# Phase 13 Plan 06: Login page gating and the browser leg pages Summary

**Inside the app the login page now shows the social buttons only when the app says the handoff can work on this origin, routes a tap to the sentinel path instead of the client `signIn`, and hides any provider the server did not register. The three pages the browser tab needs exist, are reachable signed out, and are served unframeable and uncached, proven against a running `next start`.**

## Status: complete

Both tasks done, two commits, every verification command actually run against a built and running server.

## Base commit

**BASE_STALE, corrected before any work.** `git rev-parse HEAD` gave `a803941`, not the expected `bc2e72a`, which is the fourth recorded occurrence of this worktree defect in this project (12-01 and 13-01 both record it). The tree was clean, so `git reset --hard bc2e72a` fixed it and `git merge-base --is-ancestor bc2e72a HEAD` then printed `BASE_OK`. Nothing was built or committed before that.

## What was built

| File | What it does |
|------|--------------|
| `apps/web/app/(auth)/login/page.tsx` | Two user agent tokens decide what the page shows; one `startSocial(id)` decides where a tap goes; one array plus one filter decides which buttons exist |
| `apps/web/middleware.ts` | The three handoff paths are public, and get `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY` and `Content-Security-Policy: frame-ancestors 'none'` |
| `apps/web/app/app/auth/handoff/page.tsx` | The fallback confirm page at the App Link URL. Names the account, warns, and shows the button only with a session |
| `apps/web/app/app/auth/handoff/HandoffConfirmForm.tsx` | A plain form post to the confirm route, plus one effect that strips the URL fragment on mount |
| `apps/web/app/app/handoff-done/page.tsx` | The page after a confirmation, and the error page, deliberately not the App Link |
| `apps/web/app/app/social-signin/page.tsx` | Redirects to `/login` for anything that was not intercepted |

The three gating conditions, written out because they are the whole point of the plan:

| Situation | User agent | Hint | Social buttons |
|-----------|-----------|------|----------------|
| Plain browser | neither token | no | yes, filtered |
| App on a self hosted origin | `RentularApp/` only | yes | no |
| App on the canonical origin | both tokens | no | yes, filtered, routed to the sentinel |

`startSocial` calls the client `signIn` only when the handoff token is absent. Inside the app it sets `window.location.href` to the sentinel path, which is the navigation the app intercepts. That is T-13-41: a client `signIn` in the WebView is the 403 and the ejection to Chrome this phase exists to remove.

The confirm page reads nothing but `auth()`. It takes no search parameter, never reads or renders the fragment, and shows only the session's own email. The form component never reads the fragment's value either; it only replaces it, so the link code does not stay in the address bar or come back on a Back navigation (T-13-36b).

## Verification results, actually observed

Run from the worktree with its own `packages/` linked in (see Issues Encountered).

| Command | Result |
|---------|--------|
| `apps/api` `vitest run src/__tests__/i18n-completeness.test.ts` | **21 passed (21)**, 1 file, exit 0 |
| same plus `src/__tests__/appHandoff.test.ts` (regression on the pinned constants) | **61 passed (61)**, 2 files, exit 0 |
| `apps/web` `tsc --noEmit` (the `lint` script) | exit 0 |
| `apps/api` `tsc --noEmit` | exit 0 |
| `apps/web` `next build` | exit 0; `/app/auth/handoff`, `/app/handoff-done` and `/app/social-signin` all appear in the route manifest |
| `GET /app/auth/handoff` signed out | **200** |
| `GET /app/handoff-done` signed out | **200** |
| `GET /app/social-signin` signed out | **307** to `http://127.0.0.1:3498/login`, no `callbackUrl` (the page redirected, not the middleware) |
| `GET /properties` signed out | **307** to `/login?callbackUrl=%2Fproperties`, the existing gate intact |
| `GET /app/auth/handoff/extra` and `/app/other` signed out | **307** to `/login?callbackUrl=...`, so the new pattern exposed exactly three paths (T-13-39) |
| `curl -sI /app/auth/handoff` | `cache-control: no-store`, `referrer-policy: no-referrer`, `x-frame-options: DENY`, `content-security-policy: frame-ancestors 'none'` |
| same for `/app/handoff-done` and `/app/social-signin` | all three headers present |
| confirm page signed out | `<h1>Sign in to the Rentular app</h1>`, the no-session paragraph, and `grep -c "<form"` prints **0** |
| `/app/handoff-done` and `?error=1` | `You are signed in` and `Sign in to the Rentular app` respectively |
| `Accept-Language` negotiation | fr gives `Connexion à l'application Rentular`, nl gives `Je bent aangemeld`, de gives `Sie sind angemeldet` |
| robots meta on the confirm page | `noindex, nofollow` |
| `ss -ltn` for `:3498` after the run | **0** listeners |

Every grep acceptance criterion of both tasks was run and printed its required value, including `RentularAppLinks/1` (1), `/api/auth/providers` (1), `/app/social-signin?provider=` (1), literal social `signIn` calls (0), `signIn("credentials"` (1), `@rentular/shared/appHandoff` in the client files (0), `searchParams` in the confirm page (0), `action="/api/app-handoff/confirm"` (1), `method="post"` (1), `replaceState` (1), `fetch(`/`console.` in the form (0), `handoff-done` in middleware (1), and `matcher` in the middleware diff (0).

**Locale diff is insertions only.** `git diff --stat bc2e72a HEAD -- apps/web/messages` prints `4 files changed, 32 insertions(+)` with no deletions line, and `grep -c "^-[^-]"` over that diff prints **0**. Key sets compared programmatically against the base commit: every locale went from **1889 to 1897** flattened keys, **0 missing**, **8 added**, and every addition matches `^auth\.handoff`. The `billing` namespace phase 12 added is untouched.

`grep -c -P '\x{2014}|\x{2013}'` prints 0 for all four locale files, the login page, the middleware and all four new files.

## Out of scope, on purpose and not an oversight

A visible "signing in" progress state on the login page while the browser tab is open is out of scope. The login page stays as it is behind the tab. If it is wanted later it needs its own strings in four languages.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] The build environment in the plan's verify block is not sufficient to build.**
- **Found during:** Task 2.
- **Issue:** `next build` with only `AUTH_SECRET`, `AUTH_TRUST_HOST` and `NEXT_TELEMETRY_DISABLED` fails at "Collecting page data" with `Error: DB_PASSWORD must be set; refusing to connect with a default password`, thrown while loading `/api/auth/[...nextauth]`. That fail-closed check is deliberate project behaviour, not a bug.
- **Fix:** Added the five `DB_*` placeholders the e2e environment also sets (`DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`), with obvious non-secret values. No database was contacted: nothing in the build opens a connection, and no migration or `db:push` was run.
- **Cost if wrong:** None to the product. It only means the verify command as written in the plan cannot be copied verbatim by the next agent; the working invocation is recorded here.
- **Files modified:** none.
- **Commit:** n/a, environment only.

**2. [Rule 1 - Correctness of the diff] The new keys went immediately above `appLoginHint`, not directly after it.**
- **Found during:** Task 1, on the first attempt, which placed them after.
- **Issue:** Adding keys after the last key of an object forces a comma onto that key's line, so the diff carried four removed lines. The plan's own acceptance criterion requires `grep -c "^-[^-]"` to print 0 for the en and nl diffs, and the standing instruction for this wave is insertions only.
- **Fix:** Reverted and inserted the block one line higher, where the preceding line already ends in a comma. No existing line is rewritten. The new keys are still adjacent to `appLoginHint` and every existing key keeps its position.
- **Cost if wrong:** None. JSON key order is cosmetic, the i18n test compares key sets rather than order, and `next-intl` looks keys up by name.
- **Files modified:** the four locale files.
- **Commit:** `e24110c`.

**3. [Rule 1 - Correctness] Two literals written inline rather than behind a named constant.**
- **Found during:** Task 1.
- **Issue:** The sentinel navigation was first built from a named constant and a template literal, and the comments named the shared module by its import path. Both broke acceptance criteria: the grep for `/app/social-signin?provider=` found nothing, and the grep that must prove the client never imports `@rentular/shared/appHandoff` counted the comment mentions as hits. The second one matters beyond the grep: a future reader greps that same string to audit what entered the client bundle, and a comment that mentions it is a false positive in that audit.
- **Fix:** The navigation concatenates the literal path, and the comments name the constants (`APP_UA_TOKEN`, `APP_HANDOFF_UA_TOKEN`, `APP_HANDOFF_SENTINEL_PATH`) without the module path.
- **Cost if wrong:** None. The literals are pinned by the 13-01 test, which fails first if any constant changes.
- **Files modified:** `apps/web/app/(auth)/login/page.tsx`.
- **Commit:** `e24110c`.

**4. [Rule 2 - Correctness] `type="button"` added to the social buttons.**
- **Found during:** Task 1.
- **Issue:** The three original buttons had no explicit type. They sit outside the credentials `<form>`, so nothing is broken today, but a future reflow that moves the block inside the form would turn each into a submit button.
- **Fix:** Explicit `type="button"` on the mapped button.
- **Cost if wrong:** None; it is the behaviour they already have.
- **Files modified:** `apps/web/app/(auth)/login/page.tsx`.
- **Commit:** `e24110c`.

## Assumption Drift (advisory)

**1. The 21 mangled FR and DE auth strings were already repaired at the base commit.**
- **Found during:** Task 1, before any edit.
- **Planned:** The plan devotes two tables and five acceptance criteria to repairing 14 French and 7 German `auth` values said to be written without accents (`lapplication`, `meme`, `reinitialisation`, `Schaltflaeche`, `Zuruecksetzen`, `ungueltigtes`).
- **Actual:** At `bc2e72a` all 21 values already match the plan's repaired column exactly, byte for byte, verified by comparing each against the table rather than by eye. The negative greps (`lapplication|meme compte`, `Schaltflaeche`, and the two regular expression sweeps over the whole namespace) all print 0 without any edit.
- **Why:** The repair landed on `main` between the plan being written and this wave starting. Nothing in this plan changed it.
- **Cost if wrong:** Low, and checked rather than assumed. If a value had differed, the exact comparison would have printed the difference and it would have been repaired. The consequence of the drift is only that the Task 1 commit contains no value change, which a reader comparing commit to plan would otherwise find surprising.

**2. `prettier --check` does not pass on the two modified files, and did not before this plan either.**
- **Found during:** Tasks 1 and 2.
- **Planned:** The project convention is Prettier, so the natural assumption is that touched files are clean.
- **Actual:** Both `apps/web/app/(auth)/login/page.tsx` and `apps/web/middleware.ts` fail `prettier --check` at the base commit, on pre-existing lines (the long `publicPatterns` array, the `mode` `useState`, the `Image` tags). The new files all pass.
- **Why:** Those two files were never formatted. `lint` in this project is `tsc --noEmit`, not Prettier, so nothing enforces it.
- **Cost if wrong:** Low. Reformatting either file would have buried a two line behaviour change in a 60 line whitespace diff, so the existing style was matched instead. If the project ever runs `pnpm format`, these two files will churn, with or without this plan.

## Known Stubs

None in this plan's files. One cross plan dependency is worth naming rather than discovering later: `HandoffConfirmForm` posts to `/api/app-handoff/confirm`, which plan 13-05 builds in this same wave. Until 13-05 lands, that post returns a 404 in a local build. The page itself, its copy, its headers and its gating are complete and were verified without the route.

## Threat Flags

None beyond the plan's own register. Every `mitigate` row has observed evidence above:

- **T-13-36** (lured confirmation): the warning copy is rendered in all four languages, unchanged from the agreed wording, and the page is only reachable on the fallback leg.
- **T-13-36b** (code lingering in the address bar): `replaceState` on mount, with the fragment value never read, sent or logged.
- **T-13-37** (clickjacking): `x-frame-options: DENY` and `frame-ancestors 'none'` observed on the live response.
- **T-13-38** (caching and referrer leak): `no-store` and `no-referrer` observed on the live response.
- **T-13-39** (the new public pattern over-exposing): `/app/auth/handoff/extra` and `/app/other` both still redirect to `/login`, and `/properties` still carries its `callbackUrl`.
- **T-13-40** (`node:crypto` in the client bundle): the shared subpath appears in no client file, and the web build passes.
- **T-13-41** (in-app tap navigating the WebView to the provider): no literal social `signIn` call remains; the one generic call runs only when the handoff token is absent.
- **T-13-SC**: nothing installed. `git status --porcelain package.json pnpm-lock.yaml` is empty.

The new pages add no network endpoint, no file access and no schema change. The one new POST target belongs to plan 13-05.

## Issues Encountered

**The worktree was spawned at a stale base.** Fourth recorded occurrence. See Base commit above.

**No `node_modules` in the worktree.** Rebuilt with the recipe in `12-01-SUMMARY.md` as extended by `13-01-SUMMARY.md`: top level, `packages/db` and `packages/shared` symlinked wholesale, but `apps/api/node_modules` and `apps/web/node_modules` built as real directories of per entry symlinks including the hidden `.bin`, with `@rentular/db` and `@rentular/shared` pointed at this worktree's own packages. `readlink -f` resolves all four to the worktree. Without that, the build and the type check would have read the main checkout's packages.

**Stopping `next start` needs the child process, not the one `$!` returns.** `node node_modules/next/dist/bin/next start` spawns a `next-server` child that holds the listening socket. Killing the recorded pid left the port bound. The listener's own pid came from `ss -ltnp`. Worth recording because `pgrep -f 'next start -p 3498'` also matches the shell running the `pgrep`, which is exactly the trap the plan warns about: the port was confirmed free with `ss -ltn | grep -c ':3498 '` printing 0, not by trusting a process list.

**The verify block's one-liner could not be run as written** in this environment: a compound command naming `git` is refused by the worktree isolation guard, and the build needs the `DB_*` variables. It was run as separate plain commands instead, each recorded above with its observed output.

## Next Phase Readiness

- **13-05** must answer `POST /api/app-handoff/confirm` with a 303 to `/app/handoff-done`, or to `/app/handoff-done?error=1` on refusal. Both pages exist and render the right copy for both outcomes, verified. The error page is not the App Link path, so a refusal cannot bounce a phone into the app.
- **13-07** can claim `/app/auth/handoff` as its App Link and intercept `/app/social-signin`. The sentinel carries `?provider=<id>` with the id percent encoded and the case untouched.
- **13-08** owns the deciding evidence for the user agent gating: the three rows of the gating table above are asserted here by code reading and by a live build, but only Playwright can spoof the two tokens and see what renders.
- The login page sends the user back with `?handoff=` on failure and shows `auth.handoffFailed`. Whoever builds that redirect in 13-05 or 13-07 should use that parameter name.

---
*Phase: 13-google-sign-in-inside-the-android-app-via-custom-tabs-and-ve*
*Plan 06 completed: 2026-12-23*

## Self-Check: PASSED

All four created files, the six modified files and this summary exist on disk. Both commit hashes (`e24110c`, `dad10ea`) resolve in `git log`, with `bc2e72a` as the parent of the first. `git status --porcelain package.json pnpm-lock.yaml` is empty, so nothing was installed.
