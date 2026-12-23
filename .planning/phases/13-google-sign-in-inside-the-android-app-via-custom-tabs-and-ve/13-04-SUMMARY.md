---
phase: 13-google-sign-in-inside-the-android-app-via-custom-tabs-and-ve
plan: 04
status: complete
subsystem: mobile
tags: [android, app-links, assetlinks, nextjs, caddy, vitest]

# Dependency graph
requires: []
provides:
  - apps/web/public/.well-known/assetlinks.json, the Digital Asset Links statement for com.rentular.app with an empty fingerprint list
  - a shape test that rejects a lowercase, malformed or duplicated fingerprint before it can reach production
  - a measured answer to research assumption A5, that both production start modes serve the dot-directory as application/json
  - a measured answer to A6, that Caddy forwards /.well-known to the web app instead of answering it
  - a measured answer to A7, that a non-v1 /api path reaches the web app, which /api/app-handoff depends on
affects: [13-09, 13-10, 13-11, 13-12]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "A static artifact in another package is shape-tested from apps/api's vitest, resolved relative to the test file"
    - "A serving assumption is settled by starting the production start mode and reading the real response headers, not by reasoning about framework behaviour"

key-files:
  created:
    - apps/web/public/.well-known/assetlinks.json
    - apps/api/src/__tests__/assetlinks.test.ts
  modified: []

key-decisions:
  - "The fingerprint list ships empty. An empty list is valid Digital Asset Links and verifies nothing, which is the honest state while no real fingerprint is known. rob-rover has a ~/.android/debug.keystore but it is a different key from the Mac's, so any value computed here would be wrong as well as forbidden (D-10)"
  - "A5 passes, so no route handler and no next.config.ts rewrite was created. The defined fallback stays unbuilt because the measurement said it is not needed"
  - "A5 was measured in both production-shaped start modes, not one. next start prints a warning that it does not work with output: standalone, so the standalone server that the Dockerfile and e2e use was measured too. Both serve the file identically"
  - "The test asserts the uppercase rule twice, once through the pattern and once as its own expectation, because a lowercase fingerprint is the single most common cause of silent verification failure"
  - "The test forbids the strings rentular.com and http in the file, since the statement is about a package and the domain comes from where the file is served"

patterns-established:
  - "A measurement task records PASS or FAIL with the observed status line and content type, and names the later plan that inherits the fallback when it fails"

requirements-completed: []

# Metrics
duration: 11min
completed: 2026-12-23
---

# Phase 13 Plan 04: Digital Asset Links statement and the serving measurements Summary

**The Digital Asset Links statement for com.rentular.app is in the repository with a deliberately empty fingerprint list and a seven-assertion shape test, and all three of the research's unverified serving assumptions were measured rather than reasoned about: the dot-directory is served as application/json by both production start modes, Caddy forwards /.well-known to the web app, and a non-v1 /api path already reaches Next.**

## Assumption checks

**A5 (does the production start mode serve `public/.well-known/assetlinks.json` as `application/json`): PASS.**
Measured twice, in both production-shaped start modes, after a real
`next build` of this worktree on port 3499.

- `next start`, which is what `SELF-HOSTING.md`'s PM2 ecosystem file runs
  (`node node_modules/next/dist/bin/next start`) and what m1 runs today:
  `HTTP/1.1 200 OK`, `Content-Type: application/json; charset=UTF-8`,
  `Content-Length: 211`, `num_redirects=0`, and the body byte-for-byte the
  statement written in Task 1.
- the standalone server (`node .next/standalone/apps/web/server.js` with
  `.next/static` and `public` copied next to it, the Dockerfile and
  `e2e/run-local.sh` path): `HTTP/1.1 200 OK`,
  `Content-Type: application/json; charset=UTF-8`, `Content-Length: 211`,
  `num_redirects=0`, same body.

The second mode was measured because `next start` prints
`"next start" does not work with "output: standalone" configuration` on this
config. It serves the file anyway, but that warning meant one mode was not
enough to settle the assumption. The `cp -R apps/web/public` step was also
checked to carry the dot-directory across, and it does.

Consequence: **the defined fallback was not built.**
`apps/web/app/api/well-known/assetlinks/route.ts` does not exist and
`apps/web/next.config.ts` is untouched, as the plan requires when A5 passes.
No process is left on port 3499.

**A6 (does Caddy shadow `/.well-known`): PASS.**
`curl -sI https://www.rentular.com/.well-known/assetlinks.json` returned
`HTTP/2 404` carrying `x-powered-by: Next.js`, `via: 1.1 Caddy`,
`vary: rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch, Accept-Encoding`
and a `link:` preload header for a `/_next/static/media` font. The control
request for `https://www.rentular.com/this-path-does-not-exist.json` returned a
header set identical in every one of those fields. So the 404 is the web app's
own not-found page, which is what the 404 had to be: the file is not deployed
yet, and the question was only who answered. Caddy forwarded the path. No
redirect anywhere in the chain for that exact URL.

Recorded for information, as the plan asks: the bare domain redirects to www.
`https://rentular.com/.well-known/assetlinks.json` returned `HTTP/2 301` with
`location: https://www.rentular.com/.well-known/assetlinks.json` and
`server: Caddy` with no `x-powered-by`, so Caddy itself answers the apex and
Next never sees it. That is fine and expected, and it is exactly why the
manifest must declare only `www.rentular.com` (D-26): Google's troubleshooting
guidance is that an apex-to-www redirect makes Android verify nothing, which is
harmless only as long as Android is never pointed at the apex.

**No fallback needed.** Plan 13-12 does not have to add a Caddy `handle` block
for `/.well-known/assetlinks.json`. Had this failed, that block was the fallback
it would have inherited.

**A7 (does a non-v1 `/api` path reach the web app): PASS.**
`curl https://www.rentular.com/api/auth/providers` returned `status=200`,
`content_type=application/json`, `num_redirects=0`, and a body that parses as
JSON with the keys `google` and `credentials`. NextAuth lives in the web app, so
a 200 with real provider JSON proves `/api/*` reaches Next rather than Hono, and
that is the same routing guarantee `/api/app-handoff/*` needs.

**No fallback needed.** Plan 13-09's operator checkpoint does not have to open
with a Caddy route sending `/api/app-handoff/*` to port 3100 ahead of an `/api`
catch-all. Had this failed, that route was the fallback it would have inherited.

Every production request in this plan was a plain read-only GET or HEAD with no
cookie, credential or identifying header. Nothing was sent to m1 over ssh and
nothing was deployed.

## What Was Built

### Task 1: the statement file and its shape test

`apps/web/public/.well-known/assetlinks.json` is a one-element JSON array: the
relation is exactly `["delegate_permission/common.handle_all_urls"]` and the
target names namespace `android_app`, package `com.rentular.app` (confirmed
against `applicationId` in `android-app/app/build.gradle.kts:28`) and an empty
`sha256_cert_fingerprints` array. Two-space indentation, trailing newline.

This is the first dot-directory ever served from `apps/web/public/`, which is
why A5 existed as a question at all.

`apps/api/src/__tests__/assetlinks.test.ts` holds seven assertions in a
`describe("assetlinks")` block, reading the file with
`fileURLToPath(import.meta.url)` plus a `resolve` hop, the
`formalNoticeDdl.test.ts` form rather than the `process.cwd()` form, so the test
reads the same file whatever directory vitest is invoked from:

1. parses as JSON and is an array of length 1
2. the relation is exactly the single `handle_all_urls` string
3. namespace `android_app` and package `com.rentular.app`
4. at most three fingerprints (debug, upload, Play app signing per D-26)
5. every fingerprint is 32 uppercase hex byte pairs joined by colons, 95
   characters, asserted both by pattern and by an explicit
   `toBe(toUpperCase())`
6. no fingerprint appears twice
7. the raw file contains neither `rentular.com` nor `http`

### Task 2: the measurements

Recorded above. The only artifact this task produced is this summary, because
the measurement that could have produced code (A5) passed.

## Verification Results

Every number below came from running the command, not from reading the code.

- `apps/api` assetlinks test alone: **7 passed, 1 file passed, exit 0.**
- `apps/api` full suite (`vitest run`): **1861 passed, 117 files passed, exit 0**,
  16.16s. No pre-existing test was touched.
- `pnpm --filter @rentular/web lint` (`tsc --noEmit`): **exit 0.**
- `apps/api` `tsc --noEmit`: **exit 0.**
- `next build` of `apps/web`: **exit 0**, which is also what A5 was measured on.
  Typecheck and build were both run, not one in place of the other.
- `node -e` on the statement file: fingerprint count **0**.
- `grep -c "[0-9A-F][0-9A-F]:[0-9A-F][0-9A-F]:" apps/web/public/.well-known/assetlinks.json`:
  **0**. No fingerprint from this machine is in the file.
- `git check-ignore apps/web/public/.well-known/assetlinks.json`: printed
  nothing, **exit 1**. The dot-directory is not ignored and is committed.
- `ss -ltn | grep -c ':3499 '`: **0** after both probes.

### The test was proved to fail, not only to pass

A test that only ever runs against a correct file proves nothing about what it
rejects, so the file was temporarily mutated twice and the test re-run:

- with two identical lowercase `aa:bb:...` entries: **2 failed, 5 passed.** The
  uppercase assertion and the duplicate assertion both fired.
- with three distinct shape-valid uppercase 95-character placeholders:
  **7 passed.** This is the plan's requirement that the test keeps passing once
  13-10 or 13-12 adds the real fingerprints.

Both mutations were reverted from a backup before the commit, and the committed
file carries an empty list. Verified by `grep -c` above.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] The worktree was spawned at a stale base, again**
- **Found during:** before Task 1, from the mandated base assertion
- **Issue:** `git rev-parse HEAD` was `a803941`, and
  `git merge-base --is-ancestor ca931a4 HEAD` reported BASE_STALE. The worktree
  started behind the expected base rather than on it. This is the third phase in
  a row where it has happened (12-01 recorded the same thing).
- **Fix:** `git reset --hard ca931a4271b3e18b47064f16ca0e4850134c746d` with a
  clean tree, then re-asserted: BASE_OK.
- **Cost if wrong:** the plan would have been executed against a tree missing
  phase 11.2's wave 4, and the merge back would have looked like a revert of it.
- **Files modified:** none
- **Commit:** n/a, before the first commit

**2. [Rule 3 - Blocking] No node_modules in the worktree**
- **Found during:** before Task 1
- **Issue:** a worktree gets no dependencies, so nothing could be run or built.
- **Fix:** followed the recipe in `12-01-SUMMARY.md`: per-entry symlinks for
  `apps/api/node_modules` and `apps/web/node_modules` including the hidden
  `.bin`, with `@rentular/db` and `@rentular/shared` pointed at this worktree's
  own packages. Confirmed with `readlink -f` that both resolve inside the
  worktree. These are build environment only and are in no commit.
- **Cost if wrong:** a wholesale symlink would have resolved `@rentular/db` to
  the main checkout, so every test would have passed while proving nothing
  about this worktree.
- **Files modified:** none
- **Commit:** n/a

**3. [Rule 2 - Missing coverage] A5 measured in two start modes rather than one**
- **Found during:** Task 2
- **Issue:** the plan names one start mode. On this config `next start` prints
  `"next start" does not work with "output: standalone" configuration`, so a
  single measurement in that mode would have left the honest answer open.
- **Fix:** measured the standalone server as well, the mode the Dockerfile and
  `e2e/run-local.sh` use. Both return 200 and `application/json`.
- **Cost if wrong:** a start-mode change on m1, or a self-hoster on the Docker
  path, could have silently stopped serving the statement and disabled App Link
  verification with nothing failing loudly.
- **Files modified:** none
- **Commit:** covered by this summary

**4. [Rule 3 - Blocking] The probe's child process outlived the kill**
- **Found during:** Task 2, both probes
- **Issue:** both start modes fork a `next-server` child that keeps the listener
  on 3499 after the parent pid is killed, so the acceptance criterion "no
  process left listening" was not satisfied by killing the parent alone.
- **Fix:** read the owning pid out of `ss -ltnp` and killed that pid directly.
  `pkill -f` was deliberately not used, per the plan, because it would also
  match the shell running the probe.
- **Cost if wrong:** a stray production-mode Next server left listening on a
  shared box.
- **Files modified:** none
- **Commit:** n/a

### Assumption Drift (advisory)

**1. "Production starts the standalone server" turned out to be "production runs `next start`"**
- **Found during:** Task 2, reading `SELF-HOSTING.md:150-180`
- **Planned:** the plan allowed for `SELF-HOSTING.md` showing the standalone
  server and told me to copy `.next/static` and `public` next to it in that case.
- **Actual:** the PM2 ecosystem file runs
  `node_modules/next/dist/bin/next start`, so the primary measurement did not
  need the copy step. The copy step was still exercised, for the standalone
  measurement.
- **Why it matters:** `next.config.ts` says `output: "standalone"` while the
  documented production start mode is `next start`, and Next warns that the
  combination is unsupported. It works today for static files, so nothing in
  this plan is at risk, but the mismatch is real and a later Next upgrade could
  turn the warning into a refusal.
- **Cost if wrong:** nothing in this plan. Noted for whoever next touches the
  deployment: the Docker path and the PM2 path are not the same start mode.

## Known Stubs

The empty `sha256_cert_fingerprints` array is a deliberate, planned stub, not an
oversight.

| File | What is absent | Who resolves it |
|------|----------------|-----------------|
| `apps/web/public/.well-known/assetlinks.json` | all three SHA-256 fingerprints (debug, upload, Play app signing) | the operator, at the plan 13-10 checkpoint, from a Mac; 13-12 appends the Play app-signing value before any Play rollout |

No fingerprint was computed on this machine and none was invented. `~/.android/debug.keystore`
exists on rob-rover but it is not the key that signs the installed app, so a
value from it would have been confidently wrong, which is worse than absent.
Until the real values land, App Link verification simply does not succeed, and
under D-33 that degrades the experience rather than breaking sign-in, because
the fallback claim path covers it.

## What Plans 13-09, 13-10 and 13-12 Inherit

- **13-10 and 13-12:** the file is in place and the shape test is the gate. Paste
  the fingerprints in uppercase, at most three, no duplicates, and the test
  passes. A lowercase or truncated paste fails it immediately rather than in
  production on a device nobody can debug.
- **13-09:** `/api/app-handoff/*` will reach the web app. A7 proved it with a
  real 200. No Caddy change is needed before the handoff routes can be built.
- **13-12:** no Caddy change is needed for `/.well-known` either. A6 proved
  Caddy forwards it. What 13-12 still has to confirm after deploying is that the
  404 has turned into a 200, since this measurement could only prove who answers,
  not that the file is there.
- **Everyone:** declare only `www.rentular.com` in the intent filter. The apex
  301 to www is live and measured, and Android verifies nothing through a
  redirect.

## Self-Check: PASSED

- `apps/web/public/.well-known/assetlinks.json`: FOUND
- `apps/api/src/__tests__/assetlinks.test.ts`: FOUND
- `apps/web/app/api/well-known/assetlinks/route.ts`: correctly ABSENT (A5 passed)
- commit `8b7cd60`: FOUND in `git log`
