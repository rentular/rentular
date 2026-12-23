---
phase: 13-google-sign-in-inside-the-android-app-via-custom-tabs-and-ve
plan: 07
status: complete
subsystem: android-app
tags: [kotlin, android, custom-tabs, app-links, oauth, webview, i18n]

# Dependency graph
requires:
  - phase: 13-03
    provides: object Handoff, every decision the app makes about the handoff
  - phase: android-app (pre-existing)
    provides: MainActivity's WebView and version gate, ServerPrefs, ServerUrl, VersionClient as the network-client pattern
provides:
  - HandoffClient, the claim poll that carries the fallback path
  - HandoffActivity, the no-UI trampoline behind the verified App Link
  - the autoVerify intent filter for www.rentular.com/app/auth/handoff
  - startHandoff, onHandoffCode, postExchange and resumeHandoff in MainActivity
  - applyUserAgent(), the single builder of the WebView user agent, called on every server switch
  - handoff_no_browser in EN, NL, FR and DE
affects: [13-10, 13-11, 13-12]

# Tech tracking
tech-stack:
  added:
    - "androidx.browser:browser:1.8.0 (not 1.10.0, see deviation 1)"
  patterns:
    - "The app holds no handoff logic of its own; every decision is a call into Handoff"
    - "Both delivery paths funnel through one onHandoffCode, and the pending handoff is the token that lets only the first one through"
    - "The code crosses from the trampoline to MainActivity in an explicit in-process intent extra that is removed on receipt"
    - "The user agent is built in one helper, so a new call site cannot forget the origin token"

key-files:
  created:
    - android-app/app/src/main/java/com/rentular/app/HandoffClient.kt
    - android-app/app/src/main/java/com/rentular/app/HandoffActivity.kt
  modified:
    - android-app/app/build.gradle.kts
    - android-app/app/src/main/AndroidManifest.xml
    - android-app/app/src/main/java/com/rentular/app/ServerPrefs.kt
    - android-app/app/src/main/java/com/rentular/app/MainActivity.kt
    - android-app/app/src/main/res/values/strings.xml
    - android-app/app/src/main/res/values-nl/strings.xml
    - android-app/app/src/main/res/values-fr/strings.xml
    - android-app/app/src/main/res/values-de/strings.xml

key-decisions:
  - "androidx.browser 1.8.0 instead of 1.10.0: 1.10.0 declares minSdk 23 and the manifest merger refuses it against minSdk 21. Raising minSdk would drop Android 5 and 6 devices, which is the owner's call, not this plan's"
  - "The pending handoff in SharedPreferences is the single-use token for the whole flow: whichever path delivers a code first clears it, so the link and the poll can never both exchange"
  - "openWebApp consumes a waiting exchange in place of the home-page load and the saved-state restore, so a handoff that completed while the version gate was still closed is not lost"
  - "HandoffClient treats Failed exactly like NotReady and keeps polling until the 10 minute window closes, because a single failed request says nothing about whether the browser leg will still deliver"
  - "The trampoline logs two booleans and never the link, so plan 13-11 can read codePresent out of logcat to measure research assumption A3 without the code ever reaching a log"

patterns-established:
  - "An exported activity in this app carries a manifest comment saying why it is exported, since every other non-launcher activity is not"

requirements-completed: [MOB-07]

# Metrics
duration: 25min
completed: 2026-12-23
---

# Phase 13 Plan 07: Android handoff wiring Summary

**The app now opens a Chrome Custom Tab for a social sign-in, watches for the result on both delivery paths at once, and finishes the sign-in with a POST body into the WebView. The user agent is built in one helper that is called again on every server switch, so the origin token can no longer go stale.**

## What was built

**The browser leg.** `shouldOverrideUrlLoading` asks `Handoff.handoffProvider` about
every navigation, before the existing `isInApp` branch. On the canonical origin a
`/app/social-signin?provider=P` link yields a provider and `startHandoff` takes over:
mint a verifier, save the pending handoff, open a Custom Tab at the start URL with
the challenge, and start the claim poll in the same breath. On a self-hosted origin
`handoffProvider` returns null and nothing in the old behaviour changes.

**Two paths, one meeting point.** `HandoffActivity` receives the verified App Link,
reads the code out of the fragment and forwards it to `MainActivity` in an explicit
intent. `HandoffClient` polls the claim endpoint every two seconds from the moment
the tab opens. Both end at `onHandoffCode`, and the pending handoff is what keeps
them from colliding: the first arrival clears it, the second finds nothing and
returns. `postExchange` then does `webView.postUrl` with the code and verifier in
the body, with `clearHistoryOnNextPage` set so the POST leaves the back stack.

**Nothing is kept that should not be.** The verifier lives in the app's private
preferences and in one local variable, and is dropped on completion, on a server
change and on `ServerPrefs.clear()`. The code crosses one process boundary, inside
this app, and `handleHandoffReturn` removes the extra from the activity's intent on
receipt. Neither value reaches a log, a Toast or a URL anywhere in the three files.

**The stale user agent bug.** `applyUserAgent()` is now the only place the user
agent is built, and `reloadIfServerChanged()` calls it immediately after it
reassigns `origin`. Before this change, switching servers inside one process left
the previous origin's token in place, which showed social buttons on a self-hosted
server that cannot serve them (a direct MOB-06 failure).

## What was actually run

```
cd android-app && ./gradlew :app:testDebugUnitTest :app:assembleDebug
```

| Run | Result |
|-----|--------|
| Baseline, before any change | BUILD SUCCESSFUL, 52 tests, 0 failures, 0 errors |
| After Task 1 and Task 2, with `androidx.browser:browser:1.10.0` | BUILD FAILED, `:app:processDebugMainManifest`, "uses-sdk:minSdkVersion 21 cannot be smaller than version 23 declared in library [androidx.browser:browser:1.10.0]" |
| After the fallback to `1.8.0` | BUILD SUCCESSFUL, exit 0, APK packaged |
| Final, after the two acceptance-check fixes | BUILD SUCCESSFUL, exit 0 |

| Suite | Tests | Failures | Errors |
|-------|-------|----------|--------|
| HandoffTest | 26 | 0 | 0 |
| ServerUrlTest | 14 | 0 | 0 |
| VersionGateTest | 12 | 0 | 0 |
| **Total** | **52** | **0** | **0** |

Counts were read out of `app/build/test-results/testDebugUnitTest/*.xml`, not from
the console. The total is unchanged from the baseline on purpose: this plan adds no
JVM test, because every line it writes needs the Android framework. The rules it
depends on were already proved by plan 13-03's 26 `HandoffTest` cases.

### What was verified, and how

**By unit test (plan 13-03, re-run green here):** that the user agent carries the
token on a canonical origin and not on a self-hosted one, in either direction of a
switch; that `handoffProvider` refuses a self-hosted origin, a foreign host, an
unknown provider and a wrong path; that `codeFromReturnLink` accepts only a 64
lowercase hex fragment on `www.rentular.com/app/auth/handoff` and ignores a code in
the query string; that `isPendingFresh` rejects an expired handoff and a backwards
clock; that no URL builder output contains a verifier.

**By build and by source assertion only:** that `applyUserAgent()` is called from
both `onCreate` and `reloadIfServerChanged`, that the interception sits before the
`isInApp` branch, that the exchange goes out as a `postUrl`, that the manifest
merges with `autoVerify` on `www.rentular.com` at `/app/auth/handoff` with
`minSdkVersion` still 21, and that no `Log` or `Toast` line in the three touched
Kotlin files mentions a code or a verifier. **The applyUserAgent call sites are
covered by source assertion and device observation, not by a JVM test**, because
`MainActivity` needs the Android framework to instantiate.

**Not verified, and not verifiable without a phone (all of it belongs to plan
13-11):** that the Custom Tab actually opens; that Android verifies the App Link
against `assetlinks.json` and routes it to `HandoffActivity`; that the intent still
carries the URL fragment (research assumption A3, which the trampoline's
`codePresent` log line exists to measure); that `FLAG_ACTIVITY_CLEAR_TOP` removes
the tab from the task (A2); that Chrome hands a script-initiated navigation over
without a user gesture (A4); that `postUrl` sends
`application/x-www-form-urlencoded` (A9); that the poll completes a sign-in when
verification is denied; and that the toast appears on a phone with no browser. **No
claim is made here that sign-in works on a device.** Nothing in this plan was run
on an emulator or a handset.

### Acceptance criteria

Every criterion in both tasks was checked by running its command.

| Check | Expected | Got |
|-------|----------|-----|
| `implementation("androidx.browser:browser:` in build.gradle.kts | 1 | 1 |
| `android:host=` in the manifest | 1, and `www.rentular.com` | 1, `www.rentular.com` |
| `android:path="/app/auth/handoff"` | 1 | 1 |
| `android:scheme=` | 1, and `https` | 1, `https` |
| `android:launchMode="singleTop"` | 1 | 1 |
| `android:autoVerify="true"` | 1 | 1 |
| `minSdk = 21` | 1 | 1 |
| `putExtra` in HandoffActivity.kt | 1 | 1 |
| `setData\|.data = \|setPackage\|sendBroadcast` in HandoffActivity.kt | 0 | 0 |
| `Intent(this, MainActivity::class.java)` in HandoffActivity.kt | 1 | 1 |
| `ServerPrefs.pendingHandoff` in HandoffActivity.kt | at least 1 | 1 |
| `"RentularHandoff"` in HandoffActivity.kt | at least 1 | 1 |
| secret-bearing identifiers on a `Log` line in the two new files | 0 | 0 |
| `clearPendingHandoff` in ServerPrefs.kt | at least 3 | 3 |
| `git diff --stat android-app/settings.gradle.kts` | empty | empty |
| `./gradlew :app:testDebugUnitTest :app:assembleDebug` | exit 0 | exit 0 |
| `userAgentString =` in MainActivity.kt | 1 | 1 |
| `applyUserAgent()` in MainActivity.kt | at least 3 | 3 |
| `applyUserAgent()` inside `reloadIfServerChanged` | 1 | 1 |
| handoffProvider line before isInApp line | ordered | 167 before 174 |
| `postUrl(Handoff.exchangeUrl()` | at least 1 | 1 |
| `CustomTabsIntent` | at least 1 | 2 |
| `addJavascriptInterface\|resolveActivity\|queryIntentActivities` | 0 | 0 |
| `putExtra` in MainActivity.kt | unchanged (was 0) | 0 |
| `removeExtra(EXTRA_HANDOFF_CODE)` | at least 1 | 1 |
| code or verifier on a `Log` or `Toast` line in MainActivity.kt | 0 | 0 |
| `name="handoff_no_browser"` in each of the four strings files | 1 each | 1, 1, 1, 1 |
| `été trouvé` in values-fr, `für die Anmeldung` in values-de | 1 each | 1, 1 |
| `versionCode = 3` | 1 | 1 |
| em-dash or en-dash in any touched file | 0 | 0 in all 10 |

## Deviations from Plan

### Auto-fixed issues

**1. [Rule 3 - Blocking] androidx.browser dropped from 1.10.0 to 1.8.0**
- **Found during:** Task 2, the first `:app:assembleDebug`
- **Issue:** `:app:processDebugMainManifest` failed with "uses-sdk:minSdkVersion 21
  cannot be smaller than version 23 declared in library
  [androidx.browser:browser:1.10.0] ... Suggestion: use a compatible library with a
  minSdk of at most 21, or increase this project's minSdk version to at least 23,
  or use tools:overrideLibrary". The research audited 1.10.0 from Google's Maven
  index but did not read the AAR's own minSdk.
- **Fix:** exactly what the plan's action block pre-authorised for this case:
  dropped to `1.8.0`, which carries `CustomTabsIntent` and supports minSdk 21. Did
  not raise minSdk (that drops Android 5 and 6 devices and is the owner's call) and
  did not use `tools:overrideLibrary` (which the merger itself warns "may lead to
  runtime failures"). The merged manifest still reports `minSdkVersion="21"`. 1.8.0
  comes from the same Google Maven group index as 1.10.0, so the supply-chain
  disposition (T-13-SC) is unchanged; no repository was added.
- **Cost if wrong:** `AuthTabIntent`, the optional refinement in the research's
  alternatives table, is not available at 1.8.0. It was already recorded as
  follow-up work rather than part of this phase, and the Custom Tab plus App Link
  path it would sit on top of is what this plan builds either way.
- **Files modified:** android-app/app/build.gradle.kts
- **Commit:** 6dc22af

**2. [Rule 1 - Bug] A finished handoff could strand when the gate was closed but the page was already loaded**
- **Found during:** Task 2, writing `openWebApp`
- **Issue:** the plan has `postExchange` park the pair in `pendingExchange`
  whenever `gateAllowed` or `webLoaded` is false, and has `openWebApp` consume it
  "instead of its normal load or state restore", which in the existing code only
  runs inside the `if (!webLoaded)` branch. `gateAllowed == false` with
  `webLoaded == true` is reachable (the hourly recheck blocks after a page has
  loaded), and on that path the parked pair would never have been consumed: the
  user would have signed in in the browser and landed back on a signed-out app with
  nothing pending and no way to retry but tapping the button again.
- **Fix:** `openWebApp` now takes `pendingExchange` before the `!webLoaded` branch
  rather than inside it, and returns after posting. The `consumeWebViewClear` block
  was lifted out with its `!webLoaded` guard intact, so behaviour with no pending
  exchange is byte-for-byte what it was.
- **Cost if wrong:** the restructure touches the gate's load path, which no JVM
  test covers. If it is wrong, the symptom is a wrong page after the version gate
  opens (home page instead of a restored page, or the reverse), visible immediately
  on the device run in plan 13-11 and reversible on its own.
- **Files modified:** android-app/app/src/main/java/com/rentular/app/MainActivity.kt
- **Commit:** 6dc22af

**3. [Rule 3 - Blocking] Two acceptance-check fixes after the first green build**
- **Found during:** Task 2, running the acceptance greps
- **Issue:** a comment explaining why there is no package-manager pre-check used
  the word `resolveActivity`, which tripped the criterion forbidding that API; and
  the exchange `postUrl` was wrapped across three lines, so the literal
  `postUrl(Handoff.exchangeUrl()` grep found nothing.
- **Fix:** reworded the comment to describe the behaviour without naming the API,
  and put the call on one line. `openWebApp` now routes through `postExchange`
  rather than repeating the call, which left exactly one `postUrl` site in the file.
- **Cost if wrong:** none beyond cosmetics; the build was re-run green afterwards.
- **Files modified:** android-app/app/src/main/java/com/rentular/app/MainActivity.kt
- **Commit:** 6dc22af

**4. [Rule 3 - Mechanics] The worktree was created at a stale base**
- **Found during:** before any work, on the base-commit assertion
- **Issue:** the worktree arrived at `a803941` (phase 11.2 tracking) rather than
  `bc2e72a`, the wave 1 merge this plan depends on. `Handoff.kt` does not exist at
  `a803941`, so nothing in this plan would have compiled. This is the same plugin
  defect that hit all four wave 1 executors.
- **Fix:** `git reset --hard bc2e72a` on a clean tree, then re-asserted with
  `git merge-base --is-ancestor`.
- **Cost if wrong:** had the tree not been clean, the reset would have discarded
  work; it was clean, and `git status` was checked first.
- **Files modified:** none
- **Commit:** n/a

**5. [Rule 3 - Mechanics] STATE.md, ROADMAP.md and REQUIREMENTS.md were left alone**
- **Found during:** the state update step
- **Issue:** this plan ran in a wave worktree alongside siblings. Writing tracking
  files from a parallel worktree conflicts with every sibling, and the repo's
  convention through phases 11.2, 12 and 13 wave 1 is that the orchestrator writes
  tracking at the wave boundary.
- **Fix:** committed only this SUMMARY from the planning tree, and recorded
  `requirements-completed` in the frontmatter instead.
- **Cost if wrong:** the orchestrator's tracking commit picks up one more plan,
  which is what it already does for the wave.
- **Files modified:** none
- **Commit:** n/a

### Assumption Drift (advisory)

**1. The approved dependency version did not fit the app's minSdk**
- **Found during:** Task 2, the first assemble
- **Planned:** the research's Package Legitimacy Audit approved
  `androidx.browser:browser:1.10.0`, and both the plan and the patterns document
  name that coordinate.
- **Actual:** 1.10.0 cannot be used at all at minSdk 21. The audit verified the
  coordinate's provenance from two official Google sources but not its
  `minSdkVersion`, which is a different question from legitimacy.
- **Why:** a Maven coordinate audit answers "is this the real artifact", not "does
  this artifact fit this app".
- **Cost if wrong:** none here, because the plan had already decided the fallback.
  It is worth carrying forward that a future androidx bump in this app needs the
  AAR's minSdk read before the version is written into a plan.

## Known Stubs

None. Every function written in this plan is fully implemented. What is untested
rather than unwritten is the device behaviour, listed above and owned by plan 13-11.

## Threat Flags

None beyond the plan's own register. The one new network call
(`POST /api/app-handoff/claim`) and the one new exported surface
(`HandoffActivity`) are both already in the plan's `<threat_model>` as T-13-42
through T-13-49, and each mitigation named there is in the code: www-only
autoVerify with no custom scheme (T-13-42), a code accepted only as a 64 hex
fragment on the exact host and path and only against a fresh pending handoff
(T-13-43), `postUrl` plus `removeExtra` plus `clearHistoryOnNextPage` with no
secret on any log line (T-13-44), `isCanonical` gates in both `handoffProvider` and
`startHandoff` (T-13-45), `applyUserAgent` in `reloadIfServerChanged` (T-13-46), no
`addJavascriptInterface` (T-13-47), and a poll that stops on the TTL, on a code, on
`stop()` and in `onDestroy` (T-13-49).

## What the next plan needs to know

- **13-10 (APK rebuild):** the dependency is `androidx.browser:browser:1.8.0`, not
  the 1.10.0 the research named. No APK was built into the repo here; the debug
  APK was assembled only as a build check and left in `app/build/`. `versionCode`
  is still 3 and this plan did not touch it.
- **13-11 (device checkpoint):** `HandoffActivity` logs
  `App Link return, matched=<bool>, codePresent=<bool>` at info level under the tag
  `RentularHandoff`. `codePresent=false` with `matched=true` on a verified phone is
  the measurement that research assumption A3 failed, which is a D-34 defect and
  the trigger for the query-parameter variant in 13-RESEARCH.md. `HandoffClient`
  logs `Claim answered HTTP <status>` under the same tag. Both paths must be
  exercised per D-33, and the fallback can be forced by denying verification.
- **13-12 (logcat check):** the tag to filter on is `RentularHandoff`, and the
  property to assert is that no 64 hex string ever appears under it.
- The claim endpoint must answer 204, 404 or 429 for "nothing yet" and 200 with a
  JSON `code` of 64 **lowercase** hex when a code is ready. `codeFromClaimBody`
  rejects uppercase on purpose, and `HandoffClient` neither re-cases nor
  normalises anything it receives or forwards.

## Self-Check: PASSED

- `android-app/app/src/main/java/com/rentular/app/HandoffClient.kt` FOUND
- `android-app/app/src/main/java/com/rentular/app/HandoffActivity.kt` FOUND
- commit `bc250f9` FOUND
- commit `6dc22af` FOUND
- no tracked file was deleted by either commit
- no untracked file was left behind, and no APK was committed

## Commits

| Commit | Message |
|--------|---------|
| `bc250f9` | feat(13-07): receive the sign-in return link and poll for the code |
| `6dc22af` | feat(13-07): open the sign-in tab from the app and finish it in the WebView |
