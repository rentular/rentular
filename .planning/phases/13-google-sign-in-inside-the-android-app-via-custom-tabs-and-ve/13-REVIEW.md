---
phase: 13-google-sign-in-inside-the-android-app-via-custom-tabs-and-ve
reviewed: 2026-12-23T18:39:46Z
depth: standard
files_reviewed: 45
files_reviewed_list:
  - android-app/app/build.gradle.kts
  - android-app/app/src/main/AndroidManifest.xml
  - android-app/app/src/main/java/com/rentular/app/Handoff.kt
  - android-app/app/src/main/java/com/rentular/app/HandoffActivity.kt
  - android-app/app/src/main/java/com/rentular/app/HandoffClient.kt
  - android-app/app/src/main/java/com/rentular/app/MainActivity.kt
  - android-app/app/src/main/java/com/rentular/app/ServerPrefs.kt
  - android-app/app/src/main/res/values-de/strings.xml
  - android-app/app/src/main/res/values-fr/strings.xml
  - android-app/app/src/main/res/values-nl/strings.xml
  - android-app/app/src/main/res/values/strings.xml
  - android-app/app/src/test/java/com/rentular/app/HandoffTest.kt
  - apps/api/src/__tests__/appHandoff.test.ts
  - apps/api/src/__tests__/appHandoffDdl.test.ts
  - apps/api/src/__tests__/appHandoffMintRace.test.ts
  - apps/api/src/__tests__/assetlinks.test.ts
  - apps/web/app/(auth)/login/page.tsx
  - apps/web/app/api/app-handoff/claim/route.ts
  - apps/web/app/api/app-handoff/confirm/route.ts
  - apps/web/app/api/app-handoff/exchange/route.ts
  - apps/web/app/api/app-handoff/return/route.ts
  - apps/web/app/api/app-handoff/start/route.ts
  - apps/web/app/app/auth/handoff/HandoffConfirmForm.tsx
  - apps/web/app/app/auth/handoff/page.tsx
  - apps/web/app/app/handoff-done/page.tsx
  - apps/web/app/app/social-signin/page.tsx
  - apps/web/lib/appHandoffHttp.ts
  - apps/web/lib/appHandoffStore.ts
  - apps/web/lib/auth.ts
  - apps/web/messages/de/common.json
  - apps/web/messages/en/common.json
  - apps/web/messages/fr/common.json
  - apps/web/messages/nl/common.json
  - apps/web/middleware.ts
  - apps/web/public/.well-known/assetlinks.json
  - e2e/docker-compose.e2e.yml
  - e2e/run-local.sh
  - e2e/src/run.ts
  - e2e/src/suites/appHandoff.ts
  - e2e/src/suites/appHandoffGating.ts
  - packages/db/sql/app-handoff-codes.sql
  - packages/db/src/schema/appHandoffCodes.ts
  - packages/db/src/schema/index.ts
  - packages/shared/package.json
  - packages/shared/src/appHandoff.ts
findings:
  critical: 1
  warning: 4
  info: 7
  total: 12
status: issues_found
---

# Phase 13: Code Review Report

**Reviewed:** 2026-12-23T18:39:46Z
**Depth:** standard
**Files Reviewed:** 45
**Status:** issues_found

## Summary

This is a careful implementation. The core state machine in
`packages/shared/src/appHandoff.ts` and its Drizzle adapter hold up under
adversarial reading: the exchange burns the row before it looks at the expiry
or the verifier, `findByCodeHash` can never match a released row because SQL
equality never matches NULL, and the two UPDATEs carry `IS NULL` / `IS NOT NULL`
guards so the affected-row count comes from the predicate and not from MySQL's
changed-rows semantics. I traced every store method and found no state
transition that can run twice, and no window in which one row is both claimable
and exchangeable. The unit, DDL, assetlinks and Kotlin suites run green (61
vitest cases), the cross-language test vector is correct
(`sha256("0123...ef" x4) = a8ae6e...7c8e`, verified independently), the DDL is
additive, idempotent and matches the Drizzle table, all nine new UI strings
exist in en, nl, fr and de, and no source file in the diff contains an em-dash
or an en-dash.

Several of the specific areas raised in the brief turned out to be sound, and I
say so below rather than manufacture a finding: the `isSameOriginPost` reasoning
holds, the SameSite=Lax parked cookie really is an independent second defence
(and the two defences are not redundant: a POST from a `*.rentular.com`
subdomain would carry the Lax cookie and is stopped only by the Origin check),
the duplicate-key path on `challenge` never half-completes, the middleware
exemption cannot be widened, and no code, verifier, challenge or session token
reaches a log line anywhere in the flow.

What I did find clusters on the fallback leg rather than the cryptography. The
confirm leg hands a full session to whoever holds the verifier after a single
tap, and the only thing standing between a lured user and account takeover is a
paragraph of warning text (CR-01). That path is not the exception it is designed
to be: `assetlinks.json` ships with an empty fingerprint list, so App Link
verification cannot succeed for any build and every real sign-in lands on the
confirm page (WR-01). The remaining findings are narrower: a state-changing GET
that a cross-site page can trigger with the Lax cookie attached (WR-02), an
exported activity that lets any installed app cancel an in-flight handoff
(WR-03), and rate limiter keys read from headers the client controls (WR-04).

## Critical Issues

### CR-01: One tap on a lured link hands a full session to a remote attacker (BLOCKER)

**File:** `apps/web/app/api/app-handoff/confirm/route.ts:60-107`, `apps/web/app/app/auth/handoff/page.tsx:42-51`, `apps/web/app/api/app-handoff/start/route.ts:50-68`

**Issue:** `/api/app-handoff/start` is unauthenticated and accepts any 64 hex
challenge, and nothing downstream proves the browser leg was begun by the app
rather than by a link the user was sent. The complete attack:

1. The attacker generates a verifier V locally and derives `C = sha256hex(V)`.
2. The attacker sends the victim `https://www.rentular.com/api/app-handoff/start?provider=google&challenge=C`. The link is on the real domain under the real certificate.
3. The victim signs in with Google, which is an ordinary, legitimate Google consent screen for their own account.
4. The browser lands on `/app/auth/handoff`. When Android does not intercept it (any desktop, any iOS, Android without the app, and today every device, see WR-01) the confirm page renders with the victim's own email and a "Continue to the app" button.
5. The victim taps. `releaseForClaim` clears the code hash; the attacker's poll on `/api/app-handoff/claim` with V returns a fresh code; the attacker exchanges code plus V and holds the victim's session.

No password, no second factor and no unusual user behaviour is involved. The
design names this lure (D-31) and answers it with two things: the verified App
Link, which takes the credential to the victim's own device, and the warning
paragraph on the confirm page. The first is inert as shipped. The second is
prose, and prose is not a control: it asks a user who has just completed a real
Google sign-in on the real domain to distrust the page in front of them.

I am grading this by effect rather than by spec coverage. The spec considered
this risk and accepted it, so this is not an oversight by the implementer, and
if the ruling is that it stays accepted that is a legitimate answer. But as
written the fallback leg is a one-click account takeover delivered from the
victim's own trusted domain, and that belongs at the top of this report rather
than in a footnote.

**Fix:** Give the confirm page something the attacker cannot reproduce. The
cheapest version that actually works is a pairing number, because the app and
the server both already hold the challenge and the attacker's challenge differs
from the app's:

```kotlin
// MainActivity.startHandoff, after savePendingHandoff
val pairing = Handoff.challengeFor(verifier).take(4).uppercase()
// show it next to the gate panel, e.g. "Confirmation code 7F3A"
```

```tsx
// apps/web/app/app/auth/handoff/page.tsx: render the same four characters from
// the parked challenge (read the cookie server side, it is not a secret), and
// require the user to type or match them before the button submits.
const pairing = parked.challenge.slice(0, 4).toUpperCase();
```

A victim lured with the attacker's challenge sees a number that does not match
the one their own app is showing, which turns a confirmation into a comparison.
If a pairing number is judged too costly for launch, the alternative rulings are
to ship the fallback leg disabled (confirm route returns 404, App Link only, at
the cost of every non-verified device) or to accept CR-01 explicitly and record
the acceptance. All three are decisions, not defaults.

## Warnings

### WR-01: assetlinks.json carries no fingerprints, so the verified App Link cannot verify (WARNING)

**File:** `apps/web/public/.well-known/assetlinks.json:7`

**Issue:** `"sha256_cert_fingerprints": []` is an empty list. Android's Digital
Asset Links verification matches the installing certificate against this list,
so with an empty list verification fails for every build (debug, upload and Play
app signing alike), `autoVerify="true"` in the manifest achieves nothing, and
every `https://www.rentular.com/app/auth/handoff` navigation stays in the
browser. The consequence is that the normal path of this phase, the one the
whole design rests on, never runs: 100 percent of sign-ins take the fallback
confirm tap, which is the leg carrying CR-01. `assetlinks.test.ts:16-20`
documents the empty list as the honest interim state and every assertion passes
over it, so nothing in the repository fails if the operator never fills it in,
and nothing in `deploy.sh` or `smoke.sh` checks it either.

**Fix:** Before the app reaches a user, add the three real fingerprints and keep
a check that fails when the list is empty on a release build:

```json
"sha256_cert_fingerprints": [
  "AA:BB:...:FF"
]
```

```ts
// assetlinks.test.ts, once the first fingerprint lands
it("carries at least one fingerprint", () => {
  expect(statements[0].target.sha256_cert_fingerprints.length).toBeGreaterThan(0);
});
```
Verify with `https://digitalassetlinks.googleapis.com/v1/statements:list?source.web.site=https://www.rentular.com&relation=delegate_permission/common.handle_all_urls`
and with `adb shell pm get-app-links com.rentular.app` on a real device.

### WR-02: /api/app-handoff/return is a state-changing GET that a cross-site page can trigger (WARNING)

**File:** `apps/web/app/api/app-handoff/return/route.ts:84-128`, `apps/web/app/api/app-handoff/start/route.ts:82`

**Issue:** The parked cookie is SameSite=Lax and the session cookie is Lax, and
Lax cookies are sent on top-level cross-site GET navigations. So any page can
navigate a victim's browser to `/api/app-handoff/return` and both cookies will
be attached. The route then deletes and re-inserts the row for the parked
challenge (`mintLinkCode` is a delete plus an insert), which silently kills a
code already delivered to the device, and spends one of five mint slots per
minute. Five such navigations in a minute leave the victim unable to mint at all
for the rest of the window, and each one also re-renders the confirm page, which
gives an attacker a way to re-present the CR-01 tap on demand. The attacker
cannot read the response, so no code leaks; the harm is a handoff that fails for
no visible reason and a repeatable prompt.

**Fix:** This route is reached by a redirect from the provider, so `Sec-Fetch-Site`
is `cross-site` in both the legitimate and the hostile case and cannot separate
them. What does separate them is that the legitimate arrival is the first one
after a start: bind the parked cookie to a single mint by including a
one-time nonce in it and clearing it on the first successful mint, so a second
`/return` for the same start finds nothing parked and refuses before it touches
the database. The fallback confirmation then needs its own parked value written
at mint time rather than reusing the start cookie.

### WR-03: An exported MainActivity accepts the internal handoff action from any installed app (WARNING)

**File:** `android-app/app/src/main/AndroidManifest.xml:15-20`, `android-app/app/src/main/java/com/rentular/app/MainActivity.kt:270-277`, `android-app/app/src/main/java/com/rentular/app/MainActivity.kt:442-450`

**Issue:** `MainActivity` is `exported="true"` (it needs a LAUNCHER filter) and
declares no permission, so any app on the device can start it explicitly with
`action = "com.rentular.app.HANDOFF_RETURN"` and
`EXTRA_HANDOFF_CODE = <any 64 hex>`. `handleHandoffReturn` validates the shape
with `isHex64` but not the sender, and `onHandoffCode` then clears the pending
handoff, stops the poll loop and posts the foreign value with the victim's
verifier. The server refuses it (the verifier does not match that code's
challenge), so no session is handed over and nothing leaks; what a hostile app
gets is the ability to abort any in-flight sign-in at will and dump the user on
`/login?handoff=failed`. `ACTION_HANDOFF_FOREGROUND` is likewise acceptable from
anyone and skips `reloadIfServerChanged()`. `HandoffActivity` is exported for the
App Link and is the same story, bounded by its fresh-pending check.

**Fix:** Make the internal actions unforgeable by declaring a signature-level
permission and requiring it on MainActivity, so only the app's own components can
deliver them:

```xml
<permission android:name="com.rentular.app.permission.INTERNAL"
            android:protectionLevel="signature" />
<uses-permission android:name="com.rentular.app.permission.INTERNAL" />

<activity android:name=".MainActivity" android:exported="true"
          android:permission="com.rentular.app.permission.INTERNAL">
```
If that interferes with the launcher, the cheaper variant is to put a
process-local token in the Intent (a value generated at `startHandoff` and held
in memory) and ignore `ACTION_HANDOFF_RETURN` when it does not match.

### WR-04: Three of the five rate limiters key on headers the client chooses (WARNING)

**File:** `packages/shared/src/appHandoff.ts:233-242`, `apps/web/lib/appHandoffHttp.ts:165-167`

**Issue:** `clientKeyFromHeaders` prefers `cf-connecting-ip`, then `x-real-ip`,
then the first element of `x-forwarded-for`. Production serves this app through
Caddy (`reverse_proxy`), which sets `X-Forwarded-For` by appending the peer to
whatever the client sent, does not set `X-Real-IP` at all, and does not strip
`Cf-Connecting-Ip`. The web app is not behind Cloudflare. So a direct caller
picks its own bucket with one header, and the start, claim and exchange limits
become advisory. The docker and self-host path (`deploy/nginx/rentular.conf:61`)
overwrites `X-Real-IP` but still forwards a client-supplied `Cf-Connecting-Ip`.
Nothing in the flow is brute-forceable (every secret is 256 bits), and the two
limiters that guard credential production, mint and confirm, key on the
session's email and are not affected, so this is a defence-in-depth gap rather
than an exploit. It is worth stating because the file comments present these
limits as a control.

**Fix:** Only trust a forwarded header the local proxy actually writes. Either
drop `cf-connecting-ip` and `x-real-ip` from the precedence on the web side and
read the LAST element of `x-forwarded-for` (the hop the proxy appended), or have
Caddy write a header the client cannot smuggle:

```caddyfile
reverse_proxy web:3000 {
    header_up X-Real-IP {remote_host}
    header_up -Cf-Connecting-Ip
}
```
The shared helper mirrors `apps/api/src/routes/inbound.ts`, so a change here
should be made in both places or the divergence documented.

## Info

### IN-01: The confirm page offers a button that cannot work when nothing is parked (CONVENTION)

**File:** `apps/web/app/app/auth/handoff/page.tsx:42-51`

**Issue:** The page renders the warning and the confirm button for any signed-in
visitor, without reading the parked cookie. A stray visit (a bookmark, a Back
navigation, a shared link) therefore shows a live-looking button whose POST is
refused and lands on `/app/handoff-done?error=1` with a message about a sign-in
that never started. The route is correct; the page is misleading.

**Fix:** Read the cookie in the server component and render the
`handoffConfirmNoSession` branch when `decodeParked` returns null, which also
removes one way to reach the generic error page.

### IN-02: The failure state of the done page is titled "Sign in to the Rentular app" (CONVENTION)

**File:** `apps/web/app/app/handoff-done/page.tsx:37-40`

**Issue:** `failed` reuses `handoffConfirmTitle` as the heading over the
`handoffConfirmNoSession` body, so every refusal (bad provider, rate limit,
missing cookie, database error) is headed with an invitation to sign in and
followed by a sentence saying it did not complete. The two read as if they
belong to different pages.

**Fix:** Add a `handoffFailedTitle` key in all four locales ("Sign-in did not
complete") and use it for the `failed` branch.

### IN-03: socialProviderIds is an exported mutable array used as an allow-list (CONVENTION)

**File:** `apps/web/lib/auth.ts:27`, `apps/web/app/api/app-handoff/start/route.ts:67`

**Issue:** The second provider gate in `/start` reads a module-level
`export const socialProviderIds: string[] = []` that any importer can push to.
The array is written once at module init today, so this is a shape issue and not
a live defect, but an allow-list that consumers can extend is an odd thing to
export from the auth module.

**Fix:** Freeze it on export (`export const socialProviderIds: readonly string[] = Object.freeze(ids)`)
or expose a `isConfiguredProvider(id)` predicate and keep the array private.

### IN-04: The login page can offer a provider the server did not register (CONVENTION)

**File:** `apps/web/app/(auth)/login/page.tsx:20`, `apps/web/app/(auth)/login/page.tsx:85-89`

**Issue:** When `/api/auth/providers` fails, `SOCIAL_FALLBACK` restores all three
buttons. In a browser that only produces a NextAuth error page, but inside the
app it produces a handoff that `/start` refuses at the
`socialProviderIds.includes` check, so the user watches a tab open and close
onto `/app/handoff-done?error=1`. A network hiccup becomes a dead end rather
than a missing button.

**Fix:** Keep the fallback for the browser and suppress it in the app
(`if (appHandoff) setConfiguredProviders([])` on failure, with a retry), or let
the failure render no social block at all inside the app.

### IN-05: Handoff.claimBody builds JSON by string interpolation (CONVENTION)

**File:** `android-app/app/src/main/java/com/rentular/app/Handoff.kt:119`

**Issue:** `"{\"verifier\":\"$verifier\"}"` is safe today because every caller
passes either `newVerifier()` output or a value `ServerPrefs.pendingHandoff`
re-validated with `isHex64`, but `claimBlocking(verifier: String)` is public and
performs no shape check of its own, so the guarantee lives entirely in the
callers.

**Fix:** Have `claimBody` (or `claimBlocking`) refuse a value that is not
`isHex64`, which costs one line and makes the file true on its own terms.

### IN-06: The user-agent gate on /exchange is not a boundary for a non-browser caller (CONVENTION)

**File:** `apps/web/app/api/app-handoff/exchange/route.ts:68-71`

**Issue:** The comment is accurate about what the check buys (page script cannot
set a user agent) and the code says it is not relied on for anything else, which
is the right posture. Worth recording that the body is also accepted with any
content type through the `URLSearchParams(await request.text())` fallback, which
makes a cross-origin `fetch` with `text/plain` a simple request needing no
preflight. A caller that can choose its user agent therefore faces no origin
check at all on this route, and because the WebView accepts third-party cookies
(`MainActivity.kt:133`) a page served by a self-hosted origin inside the app
could, if it already held a valid pair, drop a `www.rentular.com` session cookie
into the shared jar (login CSRF). Holding a valid pair is the hard part, and
`ServerPrefs.switchTo` wipes cookies on a server change, so the practical
exposure is small.

**Fix:** No change required for the UA check. If you want the surface closed,
require `application/x-www-form-urlencoded` and drop the permissive fallback,
which the Android client already satisfies (`exchangeBody` is form encoded and
`postUrl` sets that content type).

### IN-07: Convention rule pack output (CONVENTION)

**File:** various (see below)

**Issue:** `gsd-tools verify conventions` reported ten items across the changed
TypeScript files. Nine are framework contracts rather than deviations and must
not be changed: the uppercase `GET` and `POST` exports in the five route
handlers are Next.js route-handler names, and the PascalCase
`HandoffConfirmPage`, `HandoffConfirmForm`, `HandoffDonePage` and
`SocialSigninPage` are React components, which `CLAUDE.md` names as PascalCase
by convention. The tenth, a swallowed catch at `apps/web/lib/auth.ts:225`, is
pre-existing code outside this diff (the onboarding re-check in the jwt
callback) and is a deliberate keep-current-value-on-database-failure.

**Fix:** None recommended. Recorded so the next reviewer does not re-derive it.

## Set aside (needs ruling)

### SA-01: allowDangerousEmailAccountLinking on Facebook and Twitter

**Where:** `apps/web/lib/auth.ts:35`, `apps/web/lib/auth.ts:46`, `apps/web/lib/auth.ts:57`
**Why excluded:** The three flags pre-date this phase and the diff does not touch
them. I am raising them anyway because this phase is what makes social sign-in
reachable from the Android app and ties a handoff to a `users` row resolved by
email.
**Effect if left as is:** A provider that does not guarantee a verified email
(Facebook, and Twitter where an email is returned at all) can be linked onto an
existing Rentular account that shares that address, which is the classic
pre-registration takeover. Google is the one of the three where the email is
reliably verified.
**Needs:** A ruling: keep the flag for Google only and drop it for the other two,
or confirm that Facebook and Twitter will not be configured in production (the
e2e stack configures Google alone).

### SA-02: allowBackup="true" with a verifier now stored in SharedPreferences

**Where:** `android-app/app/src/main/AndroidManifest.xml:7`
**Why excluded:** The attribute is unchanged, and the WebView cookie store it
already covered is the more valuable target. This phase adds a second credential
under the same umbrella.
**Effect if left as is:** On a device where backup extraction is possible, the
pending verifier (ten minutes, and useless unless the matching row has been
confirmed) and the session cookie leave the device.
**Needs:** A ruling on whether to set `allowBackup="false"` or an
`android:dataExtractionRules` exclusion for the `rentular` preferences file.

### SA-03: In-memory rate limiters assume a single web process

**Where:** `apps/web/lib/appHandoffHttp.ts:127-162`
**Why excluded:** The constraint is documented twice in the code and is true of
the current PM2 deployment (web:3100, one process).
**Effect if left as is:** The day a second web instance or a cluster mode is
added, the mint and confirm limits, which are the two that bound credential
production, silently double per instance and no test fails.
**Needs:** A ruling on whether to move these to Redis now (ioredis is already a
dependency on the API side) or to record the single-instance assumption as a
deployment invariant somewhere the deploy script can check.

---

_Reviewed: 2026-12-23T18:39:46Z_
_Reviewer: Claude (bm-code-reviewer)_
_Depth: standard_
