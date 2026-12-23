---
phase: 13-google-sign-in-inside-the-android-app-via-custom-tabs-and-ve
plan: 03
status: complete
subsystem: android-app
tags: [kotlin, junit4, sha256, app-links, custom-tabs, oauth]

# Dependency graph
requires:
  - phase: android-app (pre-existing)
    provides: ServerUrl.isCanonical and ServerUrl.CANONICAL_ORIGIN, the canonical-origin test
provides:
  - object Handoff, the one place the app decides anything about the handoff
  - newVerifier and challengeFor, the Kotlin half of the cross-language sha256 vector
  - userAgent(base, versionName, origin), the single builder of the WebView user agent
  - handoffProvider(origin, url), the canonical-origin and known-provider gate on the sentinel link
  - startUrl, claimUrl, claimBody, codeFromClaimBody, exchangeUrl, exchangeBody
  - isReturnLink and codeFromReturnLink, the fragment-only reader for the App Link
  - isPendingFresh and the Pending holder, with PENDING_TTL_MS and POLL_INTERVAL_MS
  - 26 JVM unit tests that need no emulator
affects: [13-07]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Plain Kotlin on java.* only, so the logic is JVM unit testable like ServerUrl"
    - "Lowercase hex instead of the usual PKCE encoding, because one encoder is missing from JVM tests and the other needs API 26 against minSdk 21"
    - "One shared sha256 vector asserted in Kotlin and in TypeScript, so neither side can drift alone"
    - "The user agent is a pure function of the origin, so a server switch recomputes it"

key-files:
  created:
    - android-app/app/src/main/java/com/rentular/app/Handoff.kt
    - android-app/app/src/test/java/com/rentular/app/HandoffTest.kt
  modified: []

key-decisions:
  - "The canonical-origin check runs before anything else in handoffProvider, so a page served by a self-hosted install cannot make the app open a browser tab"
  - "codeFromReturnLink reads the fragment and deliberately ignores a code in the query string, because a query string reaches the Caddy access log and a fragment never leaves the device"
  - "codeFromClaimBody is one regex that only matches a code of exactly 64 lowercase hex, so no JSON library enters a file that has to stay plain Kotlin"
  - "isPendingFresh rejects a negative age, so a clock that went backwards is treated as stale rather than as fresh forever"
  - "isReturnLink accepts only www.rentular.com and not the bare domain, matching the single host the manifest will declare in 13-07"
  - "Requirements MOB-02, MOB-04 and MOB-06 are not marked complete by this plan: it ships only the pure logic, and nine plans in this phase share those three requirements"

patterns-established:
  - "Handoff.kt is the only place the app decides anything about the handoff; 13-07 calls it and holds no logic of its own"

requirements-completed: []

# Metrics
duration: 10min
completed: 2026-12-23
---

# Phase 13 Plan 03: Android handoff helpers Summary

**One plain Kotlin object holding every handoff decision the app makes, with 26 JVM unit tests that run with no emulator: the shared sha256 vector, the canonical-origin gate on social sign-in, the origin-driven user agent token, and a code reader that accepts only a 64 hex fragment on the one verified App Link.**

## What was built

`Handoff.kt` is `object Handoff` in `com.rentular.app`, importing nothing but
`java.net.URI`, `java.net.URISyntaxException`, `java.security.MessageDigest`,
`java.security.SecureRandom` and `java.util.Locale`. It has every member the
plan's interfaces block specified, with no additions.

The four things the plan set out to prove without a device, all proved:

1. **The hashing.** `challengeFor` is sha256 over the verifier string's UTF-8
   bytes, hex encoded by a private encoder. `challengeFor` of the shared
   verifier equals the shared challenge, and `challengeFor("abc")` equals the
   published sha256 of `abc`. Both literals were independently confirmed with
   `sha256sum` before the test was written, so the test is pinned to the real
   digest rather than to whatever the implementation happened to produce. Plan
   13-01 asserts the same two strings in TypeScript.
2. **The URL shapes.** `startUrl` is the only builder with a query string, and
   it carries the provider and the challenge. `claimUrl` and `exchangeUrl` have
   no query string at all. The verifier appears only in `claimBody` (JSON) and
   `exchangeBody` (form encoded), and `exchangeAndClaimUrlsCarryNoSecret`
   asserts no builder output contains a live verifier.
3. **The canonical-origin gate.** `handoffProvider` returns null before it
   parses anything when `ServerUrl.isCanonical(origin)` is false, then requires
   https, a `rentular.com` or `www.rentular.com` host, no port or 443, the exact
   sentinel path, and a provider inside the closed set. Eight rejection cases
   are tested, including `provider=github`, a missing provider, a path with an
   extra segment, http, a foreign host and a string that is not a URL.
4. **The user agent rule.** `userAgent` is a pure function of the origin and is
   the only place the user agent is built, so the stale-token bug cannot come
   back by omission. Tested on the canonical host, on the bare domain, on a
   self-hosted origin, and across a switch from one to the other.

The inbound code is read out of the fragment only. `codeFromReturnLink` first
requires `isReturnLink`, which accepts only https on `www.rentular.com` at
exactly `/app/auth/handoff`, and then requires the raw fragment to be exactly
`c=` plus 64 lowercase hex characters. A code in the query string of an
otherwise valid link returns null, which is asserted.

## What was actually run

```
cd android-app && ./gradlew :app:testDebugUnitTest
```

| Run | Result |
|-----|--------|
| Baseline, before any change | BUILD SUCCESSFUL, 26 tests (ServerUrlTest 14, VersionGateTest 12), 0 failures |
| After `HandoffTest.kt`, before `Handoff.kt` (RED) | BUILD FAILED, `compileDebugUnitTestKotlin`, "Unresolved reference 'Handoff'" |
| After `Handoff.kt` (GREEN), `--tests HandoffTest --tests ServerUrlTest` | BUILD SUCCESSFUL, HandoffTest 26 passed, ServerUrlTest 14 passed, 0 failures, 0 errors, 0 skipped |
| Full suite | BUILD SUCCESSFUL, HandoffTest 26, ServerUrlTest 14, VersionGateTest 12, total 52, 0 failures |

Counts were read out of `app/build/test-results/testDebugUnitTest/*.xml`, not
inferred from the console.

Acceptance criteria, each checked by running the command:

| Check | Result |
|-------|--------|
| `grep -cE "^import (android\|androidx\|org\.json)" Handoff.kt` | 0 |
| `grep -c "Base64" Handoff.kt` | 0 |
| shared challenge literal present in `HandoffTest.kt` | 1 |
| `grep -c "fun codeFromReturnLink" Handoff.kt` | 1 |
| `grep -n "rawQuery\|\.query" Handoff.kt` | one line only, line 103, inside `handoffProvider` |
| `git diff --stat android-app/app/build.gradle.kts` | empty, no dependency added |
| `grep -c "@Test" HandoffTest.kt` | 26, against a floor of 19 |
| `grep -P '[en dash or em dash]' on both files` | no match |

## Deviations from Plan

### Judgement calls, no plan change needed

**1. [Rule 2 - Correctness] MOB-02, MOB-04 and MOB-06 were not marked complete**
- **Found during:** the state update step after Task 1
- **Issue:** the plan frontmatter lists those three requirements, and the
  standard executor step marks a plan's requirements complete. Nine of the
  twelve plans in this phase list the same three. MOB-02 is a signed-in app, and
  this plan ships no wiring at all; 13-07 does that, and the device checkpoint
  confirms it.
- **Fix:** `requirements-completed: []`. The traceability belongs to the phase,
  not to this plan, and marking them here would record a working sign-in that
  does not exist yet.
- **Cost if wrong:** a later audit has to re-check three requirement rows that
  the phase's own closing plan was going to tick anyway. Nothing downstream
  reads this field as a gate.
- **Files modified:** none
- **Commit:** n/a

**2. [Rule 3 - Mechanics] STATE.md, ROADMAP.md and REQUIREMENTS.md were left alone**
- **Found during:** the state update step
- **Issue:** this plan ran in a wave worktree alongside sibling plans. Every
  prior wave in this repo (phases 11.2 and 12) has the executor commit only its
  own SUMMARY.md, with the orchestrator updating tracking after the merge.
- **Fix:** followed the repo's existing convention. Writing tracking files from
  a parallel worktree produces a merge conflict on every sibling.
- **Cost if wrong:** the orchestrator's tracking commit has to pick up one more
  plan, which is what it already does for a whole wave.
- **Files modified:** none
- **Commit:** n/a

### Assumption Drift (advisory)

None. The plan's interfaces block was implemented member for member, and every
line of the behavior block became a passing assertion.

## Known Stubs

None. Every function in the file is fully implemented and exercised.

## Threat Flags

None. This plan adds no network call, no endpoint, no storage and no
dependency. It only decides what the later plans are allowed to do.

## What the next plan needs to know

- `Handoff` holds the logic; `MainActivity`, `HandoffClient` and
  `HandoffActivity` in 13-07 should call it and keep none of their own. In
  particular `MainActivity.kt:132` currently builds the user agent inline and
  must switch to `Handoff.userAgent(...)`, recomputed after a server switch.
- The manifest in 13-07 must declare `www.rentular.com` and only that host, at
  path `/app/auth/handoff`, because `isReturnLink` rejects the bare domain.
- The server must deliver the code in the App Link fragment as `#c=<64 hex>`,
  and in the claim response as a JSON `code` key of 64 lowercase hex. Uppercase
  hex from either side is rejected on purpose, so plan 13-01 and plan 13-04 have
  to emit lowercase.
- `newVerifier` takes a `SecureRandom` so a caller can inject one; the default
  argument is a fresh `SecureRandom()`.

## Self-Check: PASSED

- `android-app/app/src/main/java/com/rentular/app/Handoff.kt` FOUND
- `android-app/app/src/test/java/com/rentular/app/HandoffTest.kt` FOUND
- commit `8ef4999` FOUND
- commit `0e6bc3e` FOUND
- no tracked file was deleted by either commit

## Commits

| Commit | Gate | Message |
|--------|------|---------|
| `8ef4999` | RED | test(13-03): add failing JVM tests for the Android handoff helpers |
| `0e6bc3e` | GREEN | feat(13-03): hold the app side of the handoff in one plain Kotlin object |

No REFACTOR commit: the object came out at the shape `ServerUrl` already set,
so there was nothing to clean up afterwards.
