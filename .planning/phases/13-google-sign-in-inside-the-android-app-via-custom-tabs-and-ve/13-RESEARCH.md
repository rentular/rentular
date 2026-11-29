# Phase 13: Google sign-in inside the Android app - Research

**Researched:** 2026-11-29
**Domain:** Native-app OAuth (RFC 8252), Chrome Custom Tabs, Android App Links / Digital Asset Links, NextAuth v5 (Auth.js) credentials handoff, MariaDB short-lived token table
**Confidence:** HIGH on the browser policies, App Link mechanics and NextAuth API shapes (all read from primary sources or from the installed package source). MEDIUM on Custom Tab dismissal and on whether Chrome reliably hands a redirect off to a verified App Link without a user gesture. LOW on nothing material, but several items are explicitly unresolved and listed at the end.

---

<user_constraints>
## User Constraints (from CONTEXT.md)

### Locked Decisions

Copied from `13-CONTEXT.md`. These are settled. Research below either confirms them or flags a conflict explicitly.

- **D-01:** Three independent causes stack up, and a fix that addresses only one of them does not work:
  1. Google answers `403 disallowed_useragent` for OAuth from an embedded WebView. Policy since 2016, no opt-out flag.
  2. `MainActivity.shouldOverrideUrlLoading` keeps only same-origin URLs in the WebView and fires `ACTION_VIEW` for everything else, so `accounts.google.com` leaves the app for the default browser.
  3. `AndroidManifest.xml` declares only a LAUNCHER intent filter, and there is no `apps/web/public/.well-known/assetlinks.json`, so nothing can route the OAuth callback back into the app.
- **D-02:** The current hiding of the buttons is not a bug to delete. It is the correct behaviour for every origin this phase does not fix, and it stays in place for those.
- **D-03:** A Chrome Custom Tab shares Chrome's cookie jar, not the WebView's. A session established in the Custom Tab therefore does not sign the WebView in. An explicit handoff is mandatory.
- **D-04:** The OAuth leg runs in a Chrome Custom Tab (`androidx.browser`, a new dependency). Not in the WebView and not via a bare `ACTION_VIEW`.
- **D-05:** Handoff shape: the app generates a random verifier, sends only `S256(verifier)` as a challenge when it opens the Custom Tab. After NextAuth's normal provider flow completes in the tab, the server mints a single-use code bound to that challenge and to the authenticated user, and redirects to an App Link carrying the code. The app receives the code, then loads a WebView URL carrying code plus verifier. The server recomputes `S256(verifier)`, compares it to the stored challenge, consumes the code, and issues the session.
- **D-06:** The session is issued by a new NextAuth Credentials provider (working name `app-handoff`) which verifies and consumes the code. Do not hand-forge a JWT and do not hand-write the session cookie.
- **D-07:** The challenge has to survive a round trip out to Google and back, so the planner must decide where it is parked across the redirect. The OAuth `state` parameter belongs to NextAuth and should not be hijacked.
- **D-08:** The return path is a verified Android App Link on the canonical origin, not a custom scheme such as `rentular://`.
- **D-09:** `assetlinks.json` is served from `apps/web/public/.well-known/assetlinks.json` as `application/json` over https. It must list both signing-key SHA-256 fingerprints: the debug keystore and the Play app-signing key. Caddy's own use of `/.well-known` for ACME must be checked so it does not shadow the path.
- **D-10:** Obtaining those fingerprints is a human checkpoint. Claude must not ask for the keystore password.
- **D-11:** The handoff code is single-use, expires 60 seconds after it is minted, is deleted the moment it is consumed, and expired rows are swept. It appears in no log line.
- **D-12:** The handoff codes need a new table. Hand-written additive DDL only, applied by the operator on m1 after a backup. Do not run `drizzle-kit push` or `db:generate` anywhere.
- **D-13:** Social buttons show inside the app only when `ServerUrl.isCanonical(origin)` is true.
- **D-14:** The default approach is for the app to add a second UA token (for example `RentularAppLinks/1`) only when `isCanonical(origin)` is true, and for the login page to require both tokens before showing the social block. The planner may choose a cleaner signal, but must not make the web app guess.
- **D-15:** Facebook and Twitter ride the same provider-agnostic handoff with no provider-specific code.
- **D-16:** Rejected for this phase: native Google Sign-In via Credential Manager.
- **D-17:** Email and password must keep working exactly as now, including for an account that has only ever used Google.
- **D-18:** Claude cannot verify MOB-02 or MOB-05 end to end. Both are human checkpoints. `adb shell pm get-app-links <pkg>` is the check for verification status.
- **D-19:** Shipping the fix needs an APK rebuild on jnuyens' Mac with the same debug key and a bumped `versionCode`.

### Claude's Discretion

CONTEXT.md leaves these open:

- Where the challenge is parked across the Google round trip (D-07, explicitly flagged for research). Answered in [Research Question 2](#rq2).
- The exact signal the web app uses to decide the social block is safe to show (D-14 gives a default and permits a cleaner one). Answered in [The gating signal](#gating).
- The internal shape of the handoff table beyond the four locked properties of D-11.

### Deferred Ideas (OUT OF SCOPE)

- Native Google Sign-In through Credential Manager (D-16, recorded as a later UX upgrade).
- The Play Store release itself.
- iOS.
- Replacing the WebView with native screens.
- The separate Android download-button defect (`DownloadManager` cannot handle `blob:`).
- Enterprise SSO.
</user_constraints>

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| MOB-02 | Tapping "Continue with Google" in the Android app on the canonical origin signs the app itself in, not just the phone's browser | [Recommended flow](#flow) steps 1 to 11; Custom Tab policy confirmed in [RQ1](#rq1); tab dismissal in [RQ5](#rq5) |
| MOB-03 | The session reached that way is the same account as the web Google login and as an email/password login on the same address | Falls out of D-06: the `jwt` callback in `apps/web/lib/auth.ts:107` is email-canonical and is reached identically from any provider. Confirmed by reading the installed `@auth/core` callback route, which calls `callbacks.jwt` for credentials providers exactly as for OAuth ([Code example 3](#ex3)) |
| MOB-04 | The handoff code is single-use, expires within 60 seconds, is bound to an app-generated challenge, and never appears in a log | [Security model](#security) and the [consume algorithm](#consume). Delete-on-consume rather than an `UPDATE` also sidesteps a MariaDB TIMESTAMP hazard ([Pitfall 6](#pitfall6)) |
| MOB-05 | assetlinks.json is served over https from the canonical origin and Android reports the App Link verified for both the debug and the Play signing key | [RQ4](#rq4): multiple fingerprints confirmed supported by Google's own docs. [RQ3](#rq3) for the verification lifecycle and `adb` checks. [RQ6](#rq6) for the serving checks |
| MOB-06 | On a self-hosted origin the app shows no social buttons and keeps email and password, attempting no App Link | [The gating signal](#gating) and [Failure mode F6](#failures) |
| MOB-07 | Facebook and Twitter ride the same handoff with no provider-specific code, and stay hidden when their credentials are unset | The handoff takes `provider` as an opaque string and calls `signIn(provider, ...)`. Provider registration already env-gated at `apps/web/lib/auth.ts:15/:25/:35`. Policy for Facebook confirmed, for X unresolved ([RQ1](#rq1)) |
</phase_requirements>

---

## Summary

The phase is three separable pieces of work that only deliver value together: a browser leg that Google will actually serve, a cryptographically gated transfer of the resulting identity from Chrome's cookie jar into the WebView's, and a verified App Link so the transfer lands in the app instead of in Chrome.

All three locked root causes check out against primary sources. Google's own blog announcing the embedded-webview block names Android Custom Tabs as the alternative, and RFC 8252 requires an external user agent and recommends in-app browser tabs for exactly this case. Nothing in Google's current policy pages restricts Custom Tabs. The critical and easily missed point is that the OAuth client here stays a **Web** client: the Custom Tab renders the ordinary `rentular.com` web login, Google sees a normal browser, and the existing Google Cloud Console configuration needs no Android OAuth client and no new redirect URI. That removes a whole class of imagined work from the plan.

The part that needs the most care is not the crypto, it is the return trip. There is credible evidence that Chrome sometimes declines to hand a redirect off to an App Link when the navigation has no user gesture, which is precisely the already-consented case where Google bounces straight back. The design therefore must not rely on a bare `302` to the App Link: the server renders a small interstitial page in the tab with a real, tappable link, and the Android side keeps a resume-time claim path so that a device whose browser never hands off (older Firefox, an unverified App Link on a fresh install, no Custom Tabs provider at all) still completes instead of dead-ending. That claim path is the single most important addition this research recommends on top of the locked decisions, and it is additive, not contradictory.

**Primary recommendation:** Build the flow as `app -> /api/app-handoff/start (sets a challenge cookie, calls NextAuth signIn) -> Google -> NextAuth callback -> /api/app-handoff/return (mints a 60-second single-use code, renders an interstitial with the App Link) -> verified App Link into a no-UI trampoline activity -> MainActivity via FLAG_ACTIVITY_CLEAR_TOP (which dismisses the tab) -> webView.postUrl to /api/app-handoff/exchange, which calls NextAuth's server-side signIn("app-handoff") so NextAuth itself sets the session cookie in the WebView`. Use hex, not base64url, for verifier, challenge and code. Put every endpoint under `/api/` so the existing middleware matcher skips it, and never put the code or the verifier in a query string.

---

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|------------|-------------|----------------|-----------|
| Deciding the origin can do App Links | Android app (`ServerUrl.isCanonical`) | Frontend server (reads the UA token) | Only the app knows which origin it was pointed at. The web app is origin-agnostic by design (D-14) |
| Generating the verifier, computing the challenge | Android app (`java.security`) | none | The verifier must never leave the device except in a POST body to our own origin |
| Launching the browser leg | Android app (`androidx.browser`) | none | Only the app can start a Custom Tab |
| Running the OAuth dance with Google | Frontend server (NextAuth route handlers) | Browser (Chrome, as the external user agent) | NextAuth already owns the provider flow; D-06 forbids duplicating it |
| Parking the challenge across the Google round trip | Frontend server (httpOnly cookie) | none | A cookie set by our origin is the only thing that survives a cross-site top-level redirect without touching `state` (D-07) |
| Minting the handoff code | Frontend server | Database (storage) | Mint must happen in the session-bearing leg, which is the Next.js app |
| Storing and consuming the code | Database (MariaDB) | Frontend server | Single-use needs an atomic row operation, which only the DB can give |
| Issuing the WebView session cookie | Frontend server (NextAuth credentials provider) | none | D-06: NextAuth sets the cookie so the email-canonical `jwt` callback is reused |
| Dismissing the Custom Tab | Android app (intent flags) | none | No browser API exists for this ([RQ5](#rq5)) |
| Declaring the app/domain association | CDN / static (served from `apps/web/public`) | Caddy (must not shadow or redirect it) | Android fetches it over plain https with no app involvement |
| Showing or hiding the social buttons | Browser (React, `apps/web/app/(auth)/login/page.tsx`) | Android app (supplies the UA token) | The decision is presentational; the security gate is the handoff itself (D-14) |

Note the deliberate split: the gating signal lives in the presentation tier and is spoofable, while every security property lives in the frontend-server plus database tiers. A spoofed UA token reveals a button that cannot produce a session.

---

## Standard Stack

### Core

| Library | Version | Purpose | Why Standard |
|---------|---------|---------|--------------|
| `androidx.browser:browser` | **1.10.0** (stable, released 2026-03-25) | `CustomTabsIntent` for the OAuth leg; also carries the newer `AuthTabIntent` | The only maintained Custom Tabs API. `[VERIFIED: Google Maven group-index.xml via curl + developer.android.com/jetpack/androidx/releases/browser]` |
| `next-auth` | **5.0.0-beta.30** (installed; `apps/web/package.json` declares `^5.0.0-beta.25`, pnpm-lock resolves beta.30) | The credentials provider and the server-side `signIn` that sets the cookie | Already the project's auth layer. `[VERIFIED: pnpm-lock.yaml line 3056 + node_modules inspection]` |
| `@auth/core` | **0.41.1** (and 0.41.0 also present in the store) | Underlying implementation of the callback route that `signIn` drives | Transitive. `[VERIFIED: pnpm-lock.yaml lines 318/332]` |
| `node:crypto` | built in | `randomBytes`, `createHash("sha256")`, `timingSafeEqual` | Already the house pattern for tokens (`apps/api/src/routes/auth.ts:5`, `apps/api/src/lib/apiTokens.ts`) |
| `java.security.SecureRandom` / `MessageDigest` | JDK 17 | Verifier and challenge on the Android side | Available in plain JVM unit tests, unlike `android.util.*` ([Pitfall 4](#pitfall4)) |

**No new npm package is needed.** Verified: `npm view` was not run because nothing new is proposed. See [Package Legitimacy Audit](#pkgaudit).

### Supporting

| Library | Version | Purpose | When to Use |
|---------|---------|---------|-------------|
| `zod` | ^3.24.0 (already a dependency of `apps/web`) | Validating the `code`, `verifier`, `challenge` and `provider` inputs | On every handoff endpoint |
| `AuthTabIntent` (inside `androidx.browser` 1.10.0) | n/a | Purpose-built auth tab that returns the redirect URI straight to the app via `ActivityResultCallback` | Optional refinement, see [Alternatives](#alt-authtab) |

### Alternatives Considered

<a id="alt-authtab"></a>

| Instead of | Could Use | Tradeoff |
|------------|-----------|----------|
| `CustomTabsIntent` + App Link intent filter | `AuthTabIntent` (androidx.browser 1.9+, non-experimental in 1.10.0) | Auth Tab is Google's purpose-built API for exactly this flow. It delivers the redirect URI to an `ActivityResultCallback` and closes the tab itself, which removes the whole task/back-stack problem of [RQ5](#rq5). It needs **Chrome 137 or later**; on older or non-Chrome browsers an Auth Tab intent silently falls back to a plain Custom Tab, and then the App Link filter is what saves you. So Auth Tab is strictly additive work on top of the Custom Tab path, not a replacement for it. `[CITED: developer.chrome.com/docs/android/custom-tabs/guide-auth-tab]`. **Recommendation: build the Custom Tab plus App Link path in this phase (it is required as the fallback regardless), and record Auth Tab as a follow-up.** For the https-redirect form it also uses Digital Asset Links, so the same `assetlinks.json` is likely sufficient, but whether it needs the same `delegate_permission/common.handle_all_urls` relation is `[ASSUMED]` and unverified. |
| An httpOnly challenge cookie | Encoding the challenge in NextAuth's `callbackUrl` | Also survives the round trip (the callback URL is itself cookie-backed) and adds no new cookie. Rejected because it makes `/return` mintable by any navigation, which turns a CSRF-shaped lure into a code-minting endpoint. The dedicated cookie makes "a `/start` happened in this browser" a precondition. See [RQ2](#rq2). |
| Verified App Link | Custom scheme `rentular://` | Rejected by D-08 and independently by Google: "Custom URI schemes are no longer supported on Android and Chrome apps ... due to the risk of app impersonation" `[CITED: developers.google.com/identity/protocols/oauth2/native-app]`. Any app can register a scheme. |
| `webView.postUrl` for the exchange | `webView.loadUrl` with code and verifier in the query string | Rejected. A query string lands in WebView history, in `Referer` on subsequent requests, in the Caddy access log and in any error report. `postUrl` sends an `application/x-www-form-urlencoded` body instead. See [Security model](#security). |
| Hex encoding | base64url (literal PKCE encoding) | base64url on Android needs either `android.util.Base64` (not available in plain JVM unit tests) or `java.util.Base64` (API 26+, while `minSdk = 21`). Hex is pure Kotlin, testable, and already the codebase convention (`randomBytes(32).toString("hex")`, `char(64)` in `api_tokens`). D-05 specifies `S256(verifier)`, not an encoding, so this is not a deviation from substance. |

**Installation:**

```kotlin
// android-app/app/build.gradle.kts, dependencies block (currently line 96)
implementation("androidx.browser:browser:1.10.0")
```

No change to `apps/web/package.json` or `apps/api/package.json`.

<a id="pkgaudit"></a>

## Package Legitimacy Audit

This phase installs **one** external package, from Google's own Maven repository (not npm, not PyPI).

| Package | Registry | Age | Downloads | Source Repo | slopcheck | Disposition |
|---------|----------|-----|-----------|-------------|-----------|-------------|
| `androidx.browser:browser:1.10.0` | Google Maven (`dl.google.com/dl/android/maven2`) | first release 1.0.0 in the androidx line; 1.10.0 published 2026-03-25 | n/a (Maven does not publish counts) | `android.googlesource.com/platform/frameworks/support/+/.../browser` (linked from the official release notes) | not applicable | Approved |

`slopcheck` targets npm/PyPI-style registries and was not run: the coordinate was resolved directly from `https://dl.google.com/dl/android/maven2/androidx/browser/browser/group-index.xml`, which is Google's authoritative artifact index, and cross-checked against `developer.android.com/jetpack/androidx/releases/browser`. Two independent official sources agree on `1.10.0`. `[VERIFIED: Google Maven + developer.android.com]`

**Packages removed due to slopcheck [SLOP] verdict:** none.
**Packages flagged as suspicious [SUS]:** none.

Gradle supply-chain note for the plan: `android-app/build.gradle.kts` and `settings.gradle.kts` should already pin `google()` ahead of `mavenCentral()`; the planner should confirm no new repository is added.

---

## Project Constraints (restated so the planner inherits them)

These are not negotiable and the plan must carry them verbatim into task text.

1. **Hand-written additive DDL only.** The operator applies it on m1 after a backup. **Never run `drizzle-kit push`, `pnpm db:push`, `pnpm db:generate` or `turbo db:generate` anywhere.** `db:push` throws `TypeError: reading 'checkConstraint'` on this MariaDB, and `db:generate` replays a stale `0000` baseline (`packages/db/drizzle/0000_futuristic_the_initiative.sql`). The house pattern is a `prod-ddl.sql` beside the phase docs; see `.planning/quick/261107-rpl-tenant-reply-address/prod-ddl.sql` for the exact style, including the "apply after a backup, BEFORE deploying the code" header and the `-- Check afterwards:` footer. MariaDB enum values, if any are involved, append LAST. This phase can avoid enums entirely ([Schema](#schema)).
2. **Never ask for or echo a password or secret.** The keystore SHA-256 fingerprints are not secrets and may be pasted. The keystore passwords are root-only in `/etc/rentular` on m1 and on jnuyens' Mac, and must stay there. The `keytool` invocation in [RQ4](#rq4) is run by the operator, who pastes back only the fingerprint lines.
3. **No em-dashes or en-dashes** anywhere in code, comments, commit messages, docs or UI copy. Use periods, commas, colons, parentheses or reword.
4. **All user-facing strings exist in EN, NL, FR and DE.** `apps/web/messages/{en,nl,fr,de}/common.json`, under `auth.*`. Key-set parity is enforced by `apps/api/src/__tests__/i18n-completeness.test.ts`, which flattens all four locale files and compares key sets. Any new key must be added to all four in the same commit or that test fails.
5. **The Android app supports arbitrary self-hosted https origins** (`ServerUrl.normalize` accepts any https host, including an IPv4 literal and a non-443 port). Every change must degrade cleanly on an origin that cannot verify an App Link: no App Link attempted, no Custom Tab, no social buttons, email and password unchanged.
6. **GSD workflow**: no direct repo edits outside a GSD command (project `CLAUDE.md`).
7. **House conventions** the plan should follow without being told: `camelCase` for service files, `[Context]` log prefixes, named exports, Zod validation at the boundary, `getRequiredUserId`-style helpers, fail-fast on DB errors with a 500 and a prefixed `console.error`.

---

<a id="flow"></a>

## The Recommended Flow, Hop by Hop

What is stored and what is verified at each hop. `O` is the canonical origin, `https://www.rentular.com`.

**Notation:** `V` = verifier (32 random bytes, lowercase hex, 64 chars). `C = sha256hex(V)` = challenge (64 chars). `K` = handoff code (32 random bytes, lowercase hex, 64 chars). `Kh = sha256hex(K)`.

| # | Where | Action | Stored | Verified |
|---|-------|--------|--------|----------|
| 1 | App (WebView) | User taps "Continue with Google" on `/login`. The button navigates the WebView to `O/app/social-signin?provider=google` | nothing | The page only renders this button when both UA tokens are present |
| 2 | App (`shouldOverrideUrlLoading`) | Intercepts that exact path before the `isInApp` branch, returns `true` so the WebView never loads it | `V` in memory **and** in `ServerPrefs` (process can be killed while the tab is open), with a started-at timestamp and the provider | `ServerUrl.isCanonical(origin)` is true and the URL is on the current origin and the path matches exactly. Otherwise fall through to existing behaviour |
| 3 | App | Computes `C = sha256hex(V)`. Launches a Custom Tab at `O/api/app-handoff/start?provider=google&challenge=C` | nothing new | `provider` is one of a fixed allow-list in Kotlin too, so a compromised page cannot make the app open an arbitrary provider string |
| 4 | Server, `GET /api/app-handoff/start` | Validates `provider` against the registered provider ids and `challenge` against `/^[0-9a-f]{64}$/`. Sets the handoff cookie. Calls NextAuth `signIn(provider, { redirect: false, redirectTo: "/api/app-handoff/return" })` and redirects the tab to the returned Google URL | **Cookie** `rentular_app_handoff` = `C` (httpOnly, Secure, SameSite=Lax, Path=`/api/app-handoff`, Max-Age=600). NextAuth also sets its own `state` / `pkce` / `nonce` / `callback-url` cookies | Input shape only. This endpoint is unauthenticated by necessity |
| 5 | Chrome (Custom Tab) | Google account chooser and consent | Google's own cookies | Google verifies the client id and the registered **web** redirect URI `O/api/auth/callback/google`. Nothing new to register |
| 6 | Server, `GET /api/auth/callback/google` | NextAuth's existing handler. Creates or links the user through `DrizzleAdapter`, runs the email-canonical `jwt` callback, sets the session cookie **in Chrome's jar**, redirects to `redirectTo` | `users` / `accounts` rows as today | NextAuth verifies `state` and PKCE. Untouched by this phase |
| 7 | Server, `GET /api/app-handoff/return` | `await auth()` for the session. Reads and immediately clears the handoff cookie. Mints `K`, inserts the row, sweeps expired rows. Returns **HTML**, `Cache-Control: no-store`, `Referrer-Policy: no-referrer` | Row: `{ id, code_hash: Kh, challenge: C, user_id, provider, expires_at: now+60s, created_at }`. Cookie cleared | A session exists; the handoff cookie exists and is a valid 64-hex challenge; a per-user mint rate limit. If any check fails, render a plain error page and mint nothing |
| 8 | Chrome (Custom Tab) | The interstitial shows "Returning to the Rentular app" plus a real anchor to `O/app/auth/handoff#c=K`, and also attempts `location.replace` on load | nothing | The visible anchor is what guarantees a user gesture ([Pitfall 2](#pitfall2)). The code travels in the **fragment**, which is never sent to a server |
| 9 | Android OS | The verified App Link routes `O/app/auth/handoff` to `HandoffActivity` (no UI, `noHistory`, `excludeFromRecents`) | nothing | Android verified the package signature against `assetlinks.json` at install time. No other app can claim this URL |
| 10 | App, `HandoffActivity` | Extracts `K` from `intent.data.fragment`. Starts `MainActivity` with `FLAG_ACTIVITY_CLEAR_TOP or FLAG_ACTIVITY_SINGLE_TOP` and the code as an extra, then `finish()` | nothing persisted; the code stays in memory | `K` matches `/^[0-9a-f]{64}$/` and a pending handoff exists (a `V` stored in step 2, not older than 10 minutes). If no pending handoff, **drop it silently** and just bring the app forward |
| 11 | OS | `CLEAR_TOP` destroys everything above `MainActivity` in the task, which includes the Custom Tab. `MainActivity.onNewIntent` fires | nothing | See [RQ5](#rq5) for the exact documented semantics |
| 12 | App, `MainActivity` | `webView.postUrl("$origin/api/app-handoff/exchange", "code=$K&verifier=$V")`. Clears `V` from `ServerPrefs`. Sets `clearHistoryOnNextPage = true` | nothing | Reuses the existing `clearHistoryOnNextPage` mechanism (MainActivity:162) so the POST entry leaves the WebView history |
| 13 | Server, `POST /api/app-handoff/exchange` | Reads `code` and `verifier` from the form body. Calls `signIn("app-handoff", { code, verifier, redirect: false, redirectTo: "/properties" })`. Catches `AuthError`. Returns a `303` to `/properties` on success, to `/login?handoff=failed` on failure | NextAuth sets the session cookie **in the WebView's jar** | Inside `authorize`: [the consume algorithm](#consume). Five separate checks, each of which independently refuses |
| 14 | App (WebView) | Follows the `303`, lands on `/properties` (or `/onboarding` via middleware) signed in. `onPageFinished` flushes `CookieManager` | Session cookie persisted by `CookieManager` | Done |

### Fallback branch: resume-time claim

<a id="claim"></a>

Steps 9 to 11 can fail for reasons outside the app's control (App Link not yet verified on a fresh install, a non-Chrome Custom Tabs provider that stays on the redirect URI, the user dismissing the tab manually). Without a second channel the user is signed into Chrome only and has no path forward. Recommended addition:

- **9a.** `MainActivity.onResume`: if a pending handoff exists (a `V` in `ServerPrefs`, started less than 10 minutes ago) and no code arrived, `POST {verifier: V}` as JSON to `O/api/app-handoff/claim` from Kotlin (`HttpURLConnection`, same style as `VersionClient`).
- **9b.** `POST /api/app-handoff/claim`: computes `C = sha256hex(V)`, finds the single unexpired row with that challenge, and returns `{ code: K }` once. Rate limited. Returns `204` when there is nothing to claim, so a stale pending handoff is cheap and silent.
- **9c.** The app then continues at step 12 unchanged.

This keeps D-05's exchange exactly as locked (the exchange always takes code plus verifier). It does mean the verifier alone is enough to obtain the code, which is a deliberate trade: the verifier never appears in any URL, log, history entry or `Referer`, so it is strictly better protected than the code is. See [Security model](#security) for the full argument. **This is the one design element that goes beyond the locked decisions and the user should confirm it.**

---

## Research Questions Answered

<a id="rq1"></a>

### RQ1. Current Google, Facebook and X policy on OAuth from a Chrome Custom Tab

**Google: embedded WebView blocked, Custom Tabs explicitly named as the alternative. Confirmed.**

- "All embedded webviews will be blocked starting on September 30, 2021." "All non-compliant authorization requests will display a `disallowed_useragent` error." For Android, "Apps may alternatively open general links to third-party sites in" Android Custom Tabs, and the post names Custom Tabs directly. `[CITED: developers.googleblog.com/en/upcoming-security-changes-to-googles-oauth-20-authorization-endpoint-in-embedded-webviews/]`
- The current policy page states the rule as a prohibition on developer-controlled embedded agents only: "A developer must not direct a Google OAuth 2.0 authorization request to an embedded user-agent under the developer's control", and "All browsing environments must allow the user to verify the current connection." It contains **no** allow-list or deny-list of specific browsers and does not name Custom Tabs. `[CITED: developers.google.com/identity/protocols/oauth2/policies]`
- A Custom Tab satisfies both clauses: it is the user's own browser with its own cookie jar and its own origin indicator in the toolbar, and the host app cannot inject script into it.
- Negative claim, stated carefully: **I found no current Google document that restricts or deprecates OAuth from a Chrome Custom Tab.** That is the absence of a prohibition on two policy pages plus an affirmative recommendation in Google's own announcement, not an explicit "Custom Tabs are supported" sentence. Confidence HIGH, but the affirmative wording lives in a 2021 blog post rather than in the policy reference.
- **Load-bearing clarification for the plan:** the OAuth client stays a **Web application** client. The Custom Tab loads `rentular.com`, the authorization request originates from our server, and the redirect URI remains `https://www.rentular.com/api/auth/callback/google`. Google's native-app page says "Custom URI schemes are no longer supported on Android and Chrome apps" and "The loopback IP address redirect option is DEPRECATED for Android, Chrome app and iOS OAuth client types" `[CITED: developers.google.com/identity/protocols/oauth2/native-app]`, but neither applies, because this phase creates no Android OAuth client. **No Google Cloud Console change is needed.** This is worth a sentence in the plan so nobody opens the console looking for one.

**RFC 8252 backs the shape directly.**

- Section 5: "To conform to this best practice, native apps MUST use an external user-agent to perform OAuth authorization requests."
- Section 8.12: "This best current practice requires that native apps MUST NOT use embedded user-agents to perform authorization requests."
- Section 6: "it is RECOMMENDED, for usability reasons, that apps use in-app browser tabs for the authorization request."
- Appendix B.2 names "the Android Custom Tab feature, which implements the in-app browser tab pattern."
- Section 7.2 on claimed https scheme redirection: "the identity of the destination app is guaranteed to the authorization server by the operating system", and "native apps SHOULD use them over the other options where possible." This is the specification-level endorsement of D-08's App Link choice over a custom scheme.
- `[CITED: rfc-editor.org/rfc/rfc8252.html]`

**Facebook: Android WebView login blocked, Chrome Custom Tabs named as the alternative. Confirmed.**

- Meta's 2021 developer blog post states it will no longer support FB Login authentication in embedded browsers (webviews) on Android, effective from August 2021, and names "Chrome Custom Tabs" as a recommended alternative, linking to the Custom Tabs documentation. The canonical doc page `developers.facebook.com/docs/facebook-login/android/deprecating-webviews` now returns 404 for an unauthenticated fetch, so the blog post is the citation. `[CITED: developers.facebook.com/blog/post/2021/06/28/deprecating-support-fb-login-authentication-android-embedded-browsers/]`
- Secondary reports put the enforcement date at 2021-10-05 and name `LoginBehavior=WEB_VIEW_ONLY` as the setting to avoid. That date is `[ASSUMED]`; it does not affect the design.

**X / Twitter: no official embedded-webview prohibition found.** `[ASSUMED]`

- X's OAuth 2.0 PKCE documentation describes the authorize endpoint and parameters and says nothing about user agents. `[CITED: developer.x.com/en/docs/authentication/oauth-2-0/user-context]`
- The only X-specific statement found is an old Twitter developer forum reply from the OAuth 1.0a era saying "we have not actively blocked access to the OAuth screens in any context or browser", which is too old to rely on.
- Recent community reports describe *redirect* problems when the X app is installed, not a block.
- **Practical consequence: none.** The Custom Tab is a real browser, so all three providers are served normally. D-15 holds: the handoff is provider-agnostic. The only honest caveat is that X's current behaviour inside a WebView is unverified, which is why the WebView path stays closed for every provider rather than being opened selectively.

<a id="rq2"></a>

### RQ2. NextAuth v5 mechanics: a credentials provider reachable only by the handoff, and where to park the challenge

Everything below was read out of the **installed** packages, so it is version-exact for `next-auth@5.0.0-beta.30` and `@auth/core@0.41.1`. Where online v4 advice differs it is called out.

#### Giving the credentials provider a distinct id

`@auth/core/providers/credentials` returns a fixed object and stuffs your config into `options`:

```js
// node_modules/.../@auth/core/providers/credentials.js  [VERIFIED: read from node_modules]
export default function Credentials(config) {
  return { id: "credentials", name: "Credentials", type: "credentials",
           credentials: {}, authorize: () => null, options: config };
}
```

and `next-auth` resolves the id as `options?.id ?? defaults.id`:

```js
// node_modules/next-auth/lib/actions.js  [VERIFIED: read from node_modules]
const { options, ...defaults } = typeof providerConfig === "function" ? providerConfig() : providerConfig;
const id = options?.id ?? defaults.id;
```

So passing `id` inside the config is the supported way to run a second credentials provider alongside the existing `"credentials"` one. **v4 advice online that tells you to pass `id` is correct here too; what differs is everything about how you invoke it.**

#### `authorize` receives the whole POST body, not only the declared fields

```js
// @auth/core/lib/actions/callback/index.js, around line 227  [VERIFIED: read from node_modules]
else if (provider.type === "credentials" && method === "POST") {
    const credentials = body ?? {};
    const userFromAuthorize = await provider.authorize(credentials,
        new Request(url, { headers, method, body: JSON.stringify(body) }));
    const user = userFromAuthorize;
    if (!user) throw new CredentialsSignin();
    ...
    const account = { providerAccountId: user.id, type: "credentials", provider: provider.id };
    ...
    const token = await callbacks.jwt({ token: defaultToken, user, account, isNewUser: false, trigger: "signIn" });
```

Three consequences the plan depends on:

1. The `credentials: { ... }` declaration is only for rendering the built-in sign-in page. Declaring `code` and `verifier` is documentation, not validation. **Validate with Zod inside `authorize`.**
2. `authorize` gets the original `Request` as its second argument, so headers are readable if you ever want them. (You should not want them here; see [bindings](#bindings).)
3. `account.provider` becomes `"app-handoff"`, so the existing `jwt` callback at `apps/web/lib/auth.ts:107` sets `token.provider = "app-handoff"` and then looks `onboardingComplete` up **by email**. That is exactly why MOB-03 needs no extra code: the token is built from the same `users` row whichever door the user came through.

#### Hiding it from the visible sign-in options

Three layers, in order of how much they actually matter:

1. **The built-in sign-in page is never rendered.** `apps/web/lib/auth.ts:99` sets `pages.signIn: "/login"`, so Auth.js redirects to the custom page instead of drawing a form from the provider list. Nothing in the project calls `getProviders()`. **This alone satisfies "not offered as a visible sign-in option".** `[VERIFIED: apps/web/lib/auth.ts:99]`
2. `GET /api/auth/providers` will list `app-handoff` to anyone who asks. That is information disclosure of a provider id, not a vulnerability: the provider cannot mint a session without a code and a matching verifier. Do not try to suppress it; there is no supported hook for doing so and a custom route would shadow the catch-all handler.
3. The login page's own rendering is a hand-written list of three buttons (`apps/web/app/(auth)/login/page.tsx:265`), not a loop over providers, so the new provider cannot leak into the UI by accident.

#### The exchange must use server-side `signIn`, not a direct POST

A browser POST straight to `/api/auth/callback/app-handoff` fails the CSRF check. `skipCSRFCheck` is only applied by the server-side action path:

```js
// node_modules/next-auth/lib/actions.js  [VERIFIED: read from node_modules]
if (foundProvider.type === "credentials") { url = url.replace("signin", "callback"); }
headers.set("Content-Type", "application/x-www-form-urlencoded");
const body = new URLSearchParams({ ...rest, callbackUrl });
const req = new Request(url, { method: "POST", headers, body });
const res = await Auth(req, { ...config, raw, skipCSRFCheck });
const cookieJar = await cookies();
for (const c of res?.cookies ?? []) cookieJar.set(c.name, c.value, c.options);
const responseUrl = res instanceof Response ? res.headers.get("Location") : res.redirect;
const redirectUrl = responseUrl ?? url;
if (shouldRedirect) return redirect(redirectUrl);
return redirectUrl;
```

This is **the v5 shape and has no v4 equivalent.** In v4 you called `signIn` from `next-auth/react` and the library fetched a CSRF token first. In v5 the `signIn` exported from your `NextAuth({...})` call runs on the server, bypasses CSRF deliberately, and writes the cookies through `next/headers`. Because it calls `cookies().set(...)`, it may only run in a **Route Handler or a Server Function**: "HTTP does not allow setting cookies after streaming starts, so you must use `.set` in a Server Function or Route Handler." `[CITED: nextjs.org/docs/app/api-reference/functions/cookies]`

**A failed `authorize` throws.** With `raw` set and no `X-Auth-Return-Redirect` header, `@auth/core` rethrows:

```js
// @auth/core/index.js  [VERIFIED: read from node_modules]
const isRaw = config.raw === raw;
...
catch (e) { const error = e; logger.error(error);
  const isAuthError = error instanceof AuthError;
  if (isAuthError && isRaw && !isRedirect) throw error;
```

So the exchange route must wrap `signIn` in try/catch and treat a thrown `CredentialsSignin` as a clean refusal. Online v4 answers that check `result.error` on a returned object do not apply.

**Note the `logger.error(error)` on that line.** It prints the `CredentialsSignin`. That is fine for MOB-04 **provided `authorize` never embeds the code or the verifier in a thrown error's message or in a `console.*` call.** Make that an explicit review point. `debug` is not enabled in `apps/web/lib/auth.ts`, so `logger.debug` output does not apply.

#### Where to park the challenge (answers D-07)

**Recommendation: a dedicated httpOnly cookie set by `/api/app-handoff/start`.**

```
Name:     rentular_app_handoff
Value:    the 64-hex challenge
httpOnly: true
secure:   true
sameSite: "lax"
path:     "/api/app-handoff"
maxAge:   600
```

Why this works and why each attribute is chosen:

- **It survives the Google round trip.** The return from Google is a cross-site **top-level GET navigation**, which is exactly the case `SameSite=Lax` permits. This is the same reason Auth.js's own `state`, `pkce` and `callback-url` cookies are `Lax`, so the mechanism is already proven in this deployment every time someone signs in with Google on the web. `SameSite=None` is unnecessary and strictly worse.
- **`state` is not touched**, honouring D-07. NextAuth owns `state` and PKCE for the Google leg; this cookie is a parallel, independent channel.
- **`path` scoping** means the cookie is not attached to ordinary page loads, only to `/api/app-handoff/*`.
- **`httpOnly`** keeps it out of reach of any script on the page, including a hypothetical XSS on `/login`.
- **10 minutes** is long enough for a slow sign-in (choosing an account, a 2FA prompt, a password manager) and short enough to be uninteresting. The 60-second clock in D-11 starts later, at mint time, not here.

Rejected alternative: carrying the challenge in `redirectTo` / `callbackUrl`. It also survives, and it adds no cookie, but it makes `GET /api/app-handoff/return` mint a code for whatever challenge the URL carries. The dedicated cookie makes "a `/start` ran in this browser" a precondition for minting, which closes a CSRF-shaped lure. Cost: one cookie.

**Do not store the challenge in `sessionStorage` or `localStorage`.** The tab navigates cross-origin to Google and back; `sessionStorage` survives that in practice, but the interstitial is server-rendered and the challenge must be readable by the server at step 7, so a cookie is the only fit.

#### Version-correct code shapes

See [Code Examples](#examples) below for the provider registration, the start route, the return route and the exchange route, written against beta.30.

<a id="rq3"></a>

### RQ3. Android App Link verification on Android 12+

All quotes `[CITED: developer.android.com/training/app-links/verify-android-applinks]` unless noted.

**`autoVerify` and what triggers verification.** "When `android:autoVerify="true"` is present in at least one of your app's intent filters, installing your app on a device that runs Android 6.0 (API level 23) or higher causes the system to automatically verify the hosts associated with the URLs in your app's intent filters."

The system inspects intent filters that include action `android.intent.action.VIEW`, categories `android.intent.category.BROWSABLE` **and** `android.intent.category.DEFAULT`, and data scheme `http` or `https`. "For each unique hostname found in the intent filters, Android queries the corresponding websites for the Digital Asset Links file at `https://hostname/.well-known/assetlinks.json`."

**It is asynchronous.** "Wait at least 20 seconds for the asynchronous verification process to complete." On a fresh install the App Link is therefore **not** immediately usable. The plan must treat "not yet verified" as a normal state, not an error ([Failure mode F3](#failures)).

**Android 11 and lower are all-or-nothing.** "On Android 11 (API level 30) and lower, the system establishes your app as the default handler for the specified URL patterns only if it finds a matching Digital Asset Links file for *all* hosts in the manifest." `minSdk` is 21, so this matters: **declare exactly one host, `www.rentular.com`, and no test or placeholder hosts.** The troubleshooting page repeats the warning: "on Android 11 and lower, these links cause the system to not verify **all** Android App Links for your app." `[CITED: developer.android.com/training/app-links/troubleshoot]`

**Retry and re-verification behaviour.**
- Android 12+ supports manual re-verification: `adb shell pm set-app-links --package PACKAGE_NAME 0 all` to reset, then `adb shell pm verify-app-links --re-verify PACKAGE_NAME`, then wait "a few minutes".
- For apps that do not target Android 12: `adb shell am compat enable 175408749 PACKAGE_NAME` enables the updated process. This app targets 36, so it is unnecessary.
- **There is no app-triggered retry API.** Verification happens at install or update, and on Android 15+ periodically in the background.
- Update latency differs sharply by OS version: "**Android 15 (API level 35) and higher:** The system periodically re-verifies domains in the background. Changes can take up to seven days to propagate." "**Android 14 (API level 34) and lower:** The system does not perform periodic background re-verification. Updates to the file are typically only picked up when the app is installed or updated."
- **Operational consequence that belongs in the plan:** `assetlinks.json` must be live on `www.rentular.com` **before** the new APK is installed on any device, and before any Play rollout. Publishing it afterwards means every Android 14-or-lower device needs a reinstall to pick it up. This reorders the plan's waves: serve the file first, build the APK second.

**Confirming status on a device.**

```bash
# the headline check (D-18)
adb shell pm get-app-links com.rentular.app

# per-user view, including the user's own selection state
adb shell pm get-app-links --user cur com.rentular.app

# reset, then force a re-verify (Android 12+), then re-read after a few minutes
adb shell pm set-app-links --package com.rentular.app 0 all
adb shell pm verify-app-links --re-verify com.rentular.app

# does the OS actually route the URL to us?
adb shell am start -a android.intent.action.VIEW \
    -c android.intent.category.BROWSABLE \
    -d "https://www.rentular.com/app/auth/handoff"
```

Expected output shape:

```
com.rentular.app:
    ID: ...
    Signatures: [***]
    Domain verification state:
      www.rentular.com: verified
```

States and what each means: `verified` (good), `none` ("the verification agent might not have completed the verification process yet", wait and re-run), `approved` / `denied` (forced by a shell command), `migrated`, `restored`, `legacy_failure` ("rejected by a legacy verifier", reason unknown), `system_configured`, and any numeric code `1024` or greater (device-specific verifier error; check the network and re-run).

**The user-approval escape hatch, worth knowing but not worth building.** `Settings.ACTION_APP_OPEN_BY_DEFAULT_SETTINGS` with `Uri.parse("package:$packageName")` opens the "Open by default" screen where the user can associate domains manually, and `DomainVerificationManager.getDomainVerificationUserState()` reports `DOMAIN_STATE_VERIFIED` / `DOMAIN_STATE_SELECTED` / `DOMAIN_STATE_NONE` at runtime (both API 31+). Using `DomainVerificationManager` to pre-flight the state before launching the Custom Tab would let the app skip the App Link path on an unverified device and go straight to the claim fallback. **That is a genuinely useful refinement but it is API 31+ only, so it is a nice-to-have, not the mechanism.** The resume-time claim covers the same ground on every API level.

**Also confirmed:** "On a given device, only one app at a time can be associated with a particular domain. If another app is already verified for the domain, the user must first disassociate that other app." Combined with signature verification, this is what makes the malicious-app race ineffective ([Security model](#security)).

<a id="rq4"></a>

### RQ4. `assetlinks.json` format, content type, multiple fingerprints, and the `keytool` invocation

All `[CITED: developer.android.com/training/app-links/configure-assetlinks]`.

**Multiple fingerprints for one package: yes, confirmed, and this is exactly the stated use case.** On `sha256_cert_fingerprints`: "This field supports multiple fingerprints, which can be used to support different versions of your app, such as debug and production builds." That resolves RQ6 of CONTEXT.md affirmatively from a primary source.

Also confirmed for Play App Signing: "If you're using Play App Signing for your app, then the certificate fingerprint produced by running `keytool` locally will usually not match the one on users' devices. You can verify whether you're using Play App Signing for your app in your Play Console developer account under `Release > Setup > App signing`; if you do, then you'll also find the correct Digital Asset Links JSON snippet for your app on the same page."

**The file for this project** (both fingerprints in one statement, which is the simplest correct form; a second statement object would also work but is only needed for a second package name):

```json
[
  {
    "relation": ["delegate_permission/common.handle_all_urls"],
    "target": {
      "namespace": "android_app",
      "package_name": "com.rentular.app",
      "sha256_cert_fingerprints": [
        "AA:BB:...:FF",
        "11:22:...:99"
      ]
    }
  }
]
```

Colon-separated uppercase hex, 32 bytes, 95 characters each. The troubleshooting page is explicit about case: "Having a lower case signature in `assetlinks.json`. The signature should be in upper case." `[CITED: developer.android.com/training/app-links/troubleshoot]`

**Hosting requirements, verbatim:**

- "You must publish your JSON verification file at the following location: `https://domain.name/.well-known/assetlinks.json`"
- "The `assetlinks.json` file is served with content-type `application/json`."
- "The `assetlinks.json` file must be accessible over an HTTPS connection, regardless of whether your app's intent filters declare HTTPS as the data scheme."
- "The `assetlinks.json` file must be accessible without any redirects (no 301 or 302 redirects)."
- "If your app links support multiple host domains, then you must publish the `assetlinks.json` file on each domain."
- "Don't publish your app with test URLs in the manifest file that may not be accessible to the public."

**The redirect rule is the sharpest trap for this deployment.** The troubleshooting page says the system "doesn't verify **any** Android App Links for your app if you set up a redirect such as `http://example.com` to `https://example.com`" or "`example.com` to `www.example.com`", and adds "This behavior protects your app's security." Rentular's canonical origin is `https://www.rentular.com` and Caddy serves the apex too. **Mitigation: declare only `www.rentular.com` in the intent filter.** A `rentular.com -> www.rentular.com` redirect is then harmless, because Android never queries the apex. Do **not** add a second `<data android:host="rentular.com">` entry unless the apex serves the file itself with a 200 and no redirect. The page also says to check that "`example.com.` (with the trailing period) serves the same content as `example.com`".

**Conflicting file-size limits found:** one source says under 128 KB, another 64 KB. Unresolved and irrelevant here (the file is roughly 300 bytes). `[ASSUMED]`

**The `keytool` invocation for the operator (D-10).** Google's documented form reads the whole keystore:

```bash
keytool -list -v -keystore my-release-key.keystore
```

For this project, the two concrete runs are below. **The operator runs these and pastes back only the `SHA256:` lines. Claude must not request or receive a keystore password.**

```bash
# 1. The debug key, on jnuyens' Mac (the DEBUG build is the installable one, per project memory).
#    The Android debug keystore password is the fixed, published default, so there is
#    nothing secret to type; the command is given here only for completeness.
keytool -list -v -alias androiddebugkey -keystore ~/.android/debug.keystore \
  | grep -A1 "SHA256"

# 2. The upload key in ~/.rentular (password is root-only in /etc/rentular; the
#    operator supplies it interactively, never in a transcript and never to Claude).
keytool -list -v -keystore ~/.rentular/<upload-keystore-file> -alias <alias> \
  | grep -A1 "SHA256"

# 3. Scriptable alternative, same output, less noise:
keytool -list -v -keystore <path> -alias <alias> 2>/dev/null \
  | sed -n 's/^ *SHA256: //p'
```

**Three fingerprints may be needed, not two.** D-09 says "both". In reality:
- the debug key on jnuyens' Mac (what people install today),
- the **upload** key in `~/.rentular` (what signs the AAB),
- and, once Play App Signing is active, the **Play app-signing** key, which is what reaches devices and is the one that matters. Play Console shows it under `Release > Setup > App signing` together with a ready-made JSON snippet.

Since nothing is on Play yet (project memory: the developer account is not verified), the plan should seed the file with the debug fingerprint plus the upload fingerprint, and add a checkpoint to append the Play app-signing fingerprint before any Play rollout. Adding a fingerprint later is an edit to a static file, but remember the Android-14-or-lower propagation rule from [RQ3](#rq3): devices pick up the change on app install or update, not immediately.

**Any local fingerprint computed on this machine is the wrong one.** `~/.android/debug.keystore` exists on rob-rover, but it is a different key from the Mac's. Do not paste a fingerprint from this host into the file.

<a id="rq5"></a>

### RQ5. Dismissing the Custom Tab when the App Link brings `MainActivity` to the front

**There is no API to close a Custom Tab.** This is a negative claim and I could not verify it against a positive statement in official documentation; what I have is the absence of any such method on `CustomTabsIntent` / `CustomTabsSession` in the reference, a Chromium issue concluding that "everything is managed by Android once we call the `launchUrl` API", and the consistent community answer that no such support exists. The 1.10.0 release notes list close-button *icon* and *position* customisation, ephemeral browsing, and minimize signals, but no programmatic close. `[ASSUMED, MEDIUM confidence: developer.android.com/reference/androidx/browser/customtabs/CustomTabsIntent + androidx browser release notes + issues.chromium.org/issues/332587540]`

**The supported mechanism is intent flags, and the documented semantics are exactly what is needed.** All quotes `[CITED: developer.android.com/guide/components/activities/tasks-and-back-stack]`:

- `FLAG_ACTIVITY_CLEAR_TOP`: "If the activity being started is already running in the current task, then, instead of launching a new instance of that activity, the system destroys all the other activities on top of it. The intent is delivered to the resumed instance of the activity, now on top, through `onNewIntent()`." And: "There is no value for the `launchMode` attribute that produces this behavior."
- `FLAG_ACTIVITY_CLEAR_TOP` "is most often used in conjunction with `FLAG_ACTIVITY_NEW_TASK`. When used together, these flags locate an existing activity in another task and put it in a position where it can respond to the intent."
- `FLAG_ACTIVITY_SINGLE_TOP`: "If the activity being started is the current activity, at the top of the back stack, then the existing instance receives a call to `onNewIntent()` instead of creating a new instance."
- `singleTop` (MainActivity's current mode): "If an instance of the activity already exists **at the top of the current task**, the system routes the intent to that instance." With a Custom Tab sitting above it, MainActivity is **not** at the top, so a plain `singleTop` delivery would create a *second* MainActivity on top of the tab. That is the failure this question is really about.
- `singleTask`: "If an instance of the activity already exists, the system routes the intent to the existing instance through a call to its `onNewIntent()` method ... Meanwhile all of the other activities on top of it are destroyed."

**Recommended shape: a no-UI trampoline activity, keeping `MainActivity` on `singleTop`.**

```xml
<!-- android-app/app/src/main/AndroidManifest.xml -->
<activity
    android:name=".HandoffActivity"
    android:exported="true"
    android:noHistory="true"
    android:excludeFromRecents="true"
    android:theme="@android:style/Theme.NoDisplay">
    <intent-filter android:autoVerify="true">
        <action android:name="android.intent.action.VIEW" />
        <category android:name="android.intent.category.DEFAULT" />
        <category android:name="android.intent.category.BROWSABLE" />
        <data android:scheme="https"
              android:host="www.rentular.com"
              android:path="/app/auth/handoff" />
    </intent-filter>
</activity>
```

```kotlin
// HandoffActivity.onCreate, after extracting and validating the code
startActivity(
    Intent(this, MainActivity::class.java).apply {
        action = MainActivity.ACTION_APP_HANDOFF
        putExtra(MainActivity.EXTRA_HANDOFF_CODE, code)
        addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    }
)
finish()
```

Why a trampoline rather than putting the filter on `MainActivity` and switching it to `singleTask`:

- `singleTask` on `MainActivity` would also work for the dismissal, and is fewer files. But `MainActivity` is the LAUNCHER activity and the docs warn: "only use the two launch modes that mark activities as always initiating a task, `singleTask` and `singleInstance`, when the activity has an `ACTION_MAIN` and a `CATEGORY_LAUNCHER` filter" (it does, so that caveat is satisfied), while separately "`singleTask` and `singleInstancePerTask` remove all activities that are on top of the starting activity." That second property would also destroy `ServerSetupActivity` whenever it sits above `MainActivity`, changing the existing change-server flow. The trampoline keeps the blast radius to one new file.
- `android:theme="@android:style/Theme.NoDisplay"` plus `noHistory` plus `excludeFromRecents` means the user never sees it and it never appears in the back stack or Recents.
- `taskAffinity` is left at the default (the package name) so that Chrome's `FLAG_ACTIVITY_NEW_TASK` launch lands the trampoline in the **existing** app task: "if there's an existing task with the same affinity as the new activity, the activity is launched into that task."

**Resulting task and back-stack behaviour (MEDIUM confidence, device checkpoint required):**

- Before: task = `[MainActivity, CustomTabActivity]` (a Custom Tab joins the launching activity's task by default because `CustomTabsIntent.launchUrl` adds no `NEW_TASK` flag when called from an Activity context).
- Chrome fires the App Link intent with `NEW_TASK`; same affinity, so the existing task is brought forward and `HandoffActivity` is pushed: `[MainActivity, CustomTabActivity, HandoffActivity]`.
- `HandoffActivity` starts `MainActivity` with `CLEAR_TOP or SINGLE_TOP`: `CustomTabActivity` and `HandoffActivity` are destroyed, `MainActivity.onNewIntent` fires, task = `[MainActivity]`.
- Back from there behaves exactly as today: the existing `OnBackPressedCallback` (MainActivity:211) walks WebView history, then defers to the system, which on Android 12+ "moves the activity and its task to the background instead of finishing".
- The one thing to watch on device: whether `CLEAR_TOP` reliably finishes an activity **owned by another app** (Chrome) that is in our task. The documentation says "all the other activities on top of it" without qualification, and this is the mechanism AppAuth has used for years, but it is not a sentence that says "including activities from other packages". Verify on a device and on at least one non-Chrome default browser.

**`MainActivity.onNewIntent` already exists** (line 230) and currently handles `ACTION_CHANGE_SERVER` then calls `reloadIfServerChanged()`. The handoff branch must be added **before** `reloadIfServerChanged()` and must return early, otherwise a server-change check could race the exchange.

**If you adopt Auth Tab later**, this whole question disappears: Auth Tab "returns the authentication result to your app through a callback rather than an intent" and the result codes are `RESULT_OK`, `RESULT_CANCELED`, `RESULT_VERIFICATION_FAILED`, `RESULT_VERIFICATION_TIMED_OUT`. `[CITED: developer.chrome.com/docs/android/custom-tabs/guide-auth-tab]`

<a id="rq6"></a>

### RQ6. Can Caddy's ACME handling shadow `/.well-known/assetlinks.json`?

**Answer: almost certainly not, but the honest answer is "here is what to check", because I could not find a Caddy document that states the scope of its ACME route, and I cannot see this deployment's Caddyfile.**

What the primary source does say `[CITED: caddyserver.com/docs/automatic-https]`:

- "Automatic HTTPS never overrides explicit configuration, it only augments it."
- The HTTP challenge "requires port `80` to be externally accessible" and "is enabled by default and does not require explicit configuration."
- "If you already have a server listening on the HTTP port, the HTTP->HTTPS redirect routes will be inserted after your routes with a host matcher, but before a user-defined catch-all route."
- The page **does not mention** `/.well-known/acme-challenge/` at all, and says nothing about `/.well-known` generally.

Reasoning from that: the HTTP-01 challenge is served on port 80 under `/.well-known/acme-challenge/<token>` only, while `assetlinks.json` is fetched by Android over **https on port 443** at a different path. Two different ports, two different paths, and Caddy's own rule is that it augments rather than overrides. Community reports also describe Caddy **passing through** challenge requests it did not initiate. So shadowing is implausible. But that is inference, not a cited guarantee. `[ASSUMED]`

**What the operator should actually check on m1.** The deployment is a containerized Caddy fleet reverse-proxying to PM2 (web on 3100, api on 4100), with `/api/v1` preserved (project memory). The real risks are in that config, not in ACME.

```bash
# 1. The file is reachable, 200, correct content type, no redirect.
curl -sS -D- -o/dev/null https://www.rentular.com/.well-known/assetlinks.json
#    Expect: HTTP/2 200 and "content-type: application/json".
#    A 404 means Next is not serving the dot-directory (see below).
#    A 301/308 means verification will fail for every App Link.

# 2. No redirect anywhere in the chain for that exact URL.
curl -sS -o/dev/null -w '%{http_code} %{num_redirects} %{url_effective}\n' \
  https://www.rentular.com/.well-known/assetlinks.json

# 3. The apex, for information only. A redirect here is fine as long as the
#    manifest declares only www.
curl -sS -o/dev/null -w '%{http_code} -> %{redirect_url}\n' \
  https://rentular.com/.well-known/assetlinks.json

# 4. The trailing-dot form, which Google's troubleshooting page asks about.
curl -sS -o/dev/null -w '%{http_code}\n' \
  https://www.rentular.com./.well-known/assetlinks.json

# 5. Valid JSON and the expected shape.
curl -sS https://www.rentular.com/.well-known/assetlinks.json | python3 -m json.tool

# 6. In the Caddyfile: look for any of these, which WOULD shadow or break it.
grep -nE 'well-known|handle_path|redir|rewrite|tls ' /path/to/Caddyfile
#    handle_path strips the matched prefix. redir/rewrite on /.well-known/* would
#    break verification. A `tls { dns ... }` block means DNS-01 is in use, in which
#    case the HTTP challenge is not even active.

# 7. Confirm the API prefix really is /api/v1 and not /api, because this phase adds
#    /api/app-handoff/* which MUST reach the web app, not Hono.
grep -nE 'handle +/api' /path/to/Caddyfile
curl -sS -o/dev/null -w '%{http_code}\n' https://www.rentular.com/api/auth/providers
#    A 200 here proves /api/* already reaches Next (NextAuth lives there), which is
#    the same guarantee /api/app-handoff/* needs.
```

**Two deployment-shape findings the planner must not miss.**

1. **The Next.js middleware already skips the path, by luck.** `apps/web/middleware.ts` ends with `matcher: ["/((?!api|_next|_vercel|.*\\..*).*)"]`. `/.well-known/assetlinks.json` contains dots, so `.*\..*` excludes it, and anything under `/api` is excluded too. So `assetlinks.json` is not auth-gated and neither are the new `/api/app-handoff/*` routes. **Corollary: if the planner puts any handoff endpoint on a non-`/api` path with no dot (for example `/app-signin`), middleware will run and redirect it to `/login`, because `publicPatterns` does not include it.** Either keep everything under `/api/`, or add the path to `publicPatterns`. Keeping it under `/api/` is cleaner and is the recommendation.
2. **Whether Next serves `public/.well-known/` is unverified.** `[ASSUMED]` Production on m1 runs `next start` from `apps/web` (see the `ecosystem.config.cjs` in `SELF-HOSTING.md:150-180`), which serves `public/` from disk, and `apps/web/public/rentular.apk` is demonstrably downloadable in production, so `public/` serving works. A dot-prefixed subdirectory is a separate question and I found no official Next.js statement either way. The Docker path is fine: `apps/web/Dockerfile:50` is `COPY --from=builder /app/apps/web/public ./apps/web/public`, and a directory copy includes dotfiles.
   **Decision tree for the plan:** put the file at `apps/web/public/.well-known/assetlinks.json`, then run check 1 above against the deployed origin. If it 404s, fall back in this order: (a) a `headers`/`rewrites` entry in `apps/web/next.config.ts` mapping `/.well-known/assetlinks.json` to a route handler under `app/api/`, or (b) a Caddy block `handle /.well-known/assetlinks.json { header Content-Type application/json; respond `<json>` 200 }`, noting that (b) takes the file out of the repo for self-hosters and so is the last resort. Do not guess which is needed; check first.

---

<a id="gating"></a>

## Where the Buttons Appear (D-13, D-14, MOB-06)

**Recommended signal: keep D-14's default.** It is the right trade and I found nothing cleaner that does not make the web app guess.

`MainActivity:132` currently sets:

```kotlin
userAgentString = "$userAgentString RentularApp/${BuildConfig.VERSION_NAME}"
```

Change to append a second token only on a canonical origin:

```kotlin
userAgentString = buildString {
    append(settings.userAgentString)
    append(" RentularApp/${BuildConfig.VERSION_NAME}")
    if (ServerUrl.isCanonical(origin)) append(" RentularAppLinks/1")
}
```

Note this must be recomputed on a server switch. `reloadIfServerChanged()` (line 269) reassigns `origin` but does not touch the user agent, so the token would be stale after switching from the canonical origin to a self-hosted one inside one process. **That is a real bug the plan must handle**: set the UA inside a small helper and call it from `reloadIfServerChanged()` too, then `webView.loadUrl("about:blank")` and reload (which that method already does).

Login page, `apps/web/app/(auth)/login/page.tsx`:

```tsx
const [isApp, setIsApp] = useState(false);
const [appHandoff, setAppHandoff] = useState(false);

useEffect(() => {
  if (typeof navigator === "undefined") return;
  const ua = navigator.userAgent;
  setIsApp(/RentularApp\//i.test(ua));
  setAppHandoff(/RentularAppLinks\/1\b/.test(ua));
}, []);

// line 246: the hint shows only when in the app AND the handoff is unavailable
{isApp && !appHandoff && (mode === "login" || mode === "register") && ( ... )}

// line 252: the social block shows on the web, or in the app when the handoff works
{mode !== "reset" && (!isApp || appHandoff) && ( ... )}
```

**The three buttons must not call `signIn(provider)` when `appHandoff` is true.** `signIn("google")` navigates the WebView itself to `accounts.google.com`, which is both the `403` and the ejection-to-Chrome bug. Route them through the sentinel path instead:

```tsx
const startSocial = (provider: "google" | "facebook" | "twitter") => {
  if (appHandoff) {
    // Intercepted by MainActivity.shouldOverrideUrlLoading; never actually loaded.
    window.location.href = `/app/social-signin?provider=${provider}`;
    return;
  }
  signIn(provider, { callbackUrl: redirectTo });
};
```

Add a real page at `/app/social-signin` that redirects to `/login`, so a stray navigation in a plain browser (or in the app on a non-canonical origin, where the interception does not fire) is harmless rather than a 404.

**Why the sentinel path and not a JavaScript bridge.** `addJavascriptInterface` opens a native surface to every script in the WebView and would be a new, permanent attack surface in a WebView that loads a full web app. A URL interception is pure Kotlin, has no injected object, and the predicate is JVM unit testable. A custom scheme (`rentular://signin`) would also work and is not a security problem here (it carries no credential), but it needs a manifest change and would be the only custom scheme in the app, so the sentinel path is tidier.

**Spoofing.** A page served from the canonical origin can read the UA but cannot forge it, and any other origin cannot show the buttons at all because the app only adds the token on the canonical origin. Even on a spoofed token the user gets a button that opens a Custom Tab whose handoff requires a verifier the attacker does not have. D-14 is right that this is not a security boundary.

---

<a id="schema"></a>

## Schema and DDL

Drizzle definition, following `packages/db/src/schema/apiTokens.ts` conventions (which is the closest existing analogue: a hashed single-purpose credential with a unique hash index):

```ts
// packages/db/src/schema/appHandoffCodes.ts
import { mysqlTable, varchar, char, timestamp, uniqueIndex, index } from "drizzle-orm/mysql-core";
import { users } from "./users";

// One-shot codes that carry an already-authenticated identity from a Chrome
// Custom Tab into the Android app's WebView (MOB-04). Only the SHA-256 hash of
// the code is stored; the plaintext exists for at most 60 seconds and only in a
// URL fragment and a POST body. A row is DELETEd on consumption, so single use
// is enforced by the delete being atomic.
export const appHandoffCodes = mysqlTable(
  "app_handoff_codes",
  {
    id: varchar("id", { length: 36 }).primaryKey().notNull(),
    codeHash: char("code_hash", { length: 64 }).notNull(),
    // sha256hex of the app-generated verifier, parked in a cookie across the
    // Google round trip and recomputed at exchange time.
    challenge: char("challenge", { length: 64 }).notNull(),
    userId: varchar("user_id", { length: 255 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // varchar, not an enum: a new provider must never need a MariaDB ALTER.
    provider: varchar("provider", { length: 32 }).notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => ({
    codeHashUnique: uniqueIndex("app_handoff_codes_hash_unique").on(table.codeHash),
    challengeIdx: index("app_handoff_codes_challenge_idx").on(table.challenge),
    expiresIdx: index("app_handoff_codes_expires_idx").on(table.expiresAt),
  }),
);
```

Add `export * from "./appHandoffCodes";` to `packages/db/src/schema/index.ts`.

Hand-written DDL, in the house style (`.planning/quick/261107-rpl-tenant-reply-address/prod-ddl.sql`):

```sql
-- Phase 13: handoff codes for Google sign-in inside the Android app.
-- Apply on prod (database `rentular`) after a backup, BEFORE deploying the code.
-- Purely additive: one new table, no change to any existing table, no enum touched.

CREATE TABLE IF NOT EXISTS app_handoff_codes (
  id varchar(36) NOT NULL,
  code_hash char(64) NOT NULL,
  challenge char(64) NOT NULL,
  user_id varchar(255) NOT NULL,
  provider varchar(32) NOT NULL,
  expires_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY app_handoff_codes_hash_unique (code_hash),
  KEY app_handoff_codes_challenge_idx (challenge),
  KEY app_handoff_codes_expires_idx (expires_at),
  CONSTRAINT app_handoff_codes_user_id_users_id_fk
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);
-- If the foreign key is rejected (errno 150, charset or collation of users.id
-- differs), run the CREATE TABLE again without the CONSTRAINT line. The code
-- does not depend on it; expired rows are swept on every mint.

-- expires_at carries an explicit DEFAULT on purpose. In MariaDB with
-- explicit_defaults_for_timestamp OFF, the FIRST timestamp column in a table
-- that has no NULL, DEFAULT or ON UPDATE attribute silently gains
-- "DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP". The explicit DEFAULT
-- suppresses that. The code always sets expires_at on insert and never UPDATEs
-- a row, so this is belt and braces, but anyone who later adds a consumed_at
-- column and an UPDATE would otherwise silently extend every code's lifetime.

-- Check afterwards:
-- SHOW CREATE TABLE app_handoff_codes;
-- SELECT COUNT(*) FROM app_handoff_codes;
```

**Sweep:** on every mint, `DELETE FROM app_handoff_codes WHERE expires_at < NOW() - INTERVAL 1 HOUR`. Cheap (indexed), needs no cron, and satisfies "expired rows are swept" from D-11. The table will normally hold zero to a handful of rows.

---

<a id="security"></a>

## Security Model of the Handoff Code

The code is a bearer credential for a full session for 60 seconds. Treat it like a password-reset token that expires in a minute.

### Recommended parameters

| Parameter | Recommendation | Why this value |
|-----------|---------------|----------------|
| Verifier `V` | 32 bytes from `SecureRandom`, lowercase hex, 64 chars | 256 bits. RFC 7636 wants 43 to 128 characters of entropy-bearing text; 64 hex chars is 64 characters and 256 bits. Hex keeps the Android side pure Kotlin and JVM-testable ([Pitfall 4](#pitfall4)) |
| Challenge `C` | `sha256hex(V)`, 64 chars | D-05. One-way, so a leaked challenge (it appears in the `/start` query string and therefore in the access log) reveals nothing |
| Code `K` | 32 bytes from `crypto.randomBytes`, lowercase hex, 64 chars | 256 bits. Guessing is not a threat model at any plausible rate |
| At rest | `sha256hex(K)` in `char(64)`, unique index | Matches `api_tokens.tokenHash`. A DB dump yields nothing usable |
| Pepper | **None.** Plain SHA-256 | `api_tokens` peppers because those tokens are long-lived. A 256-bit random value with a 60-second TTL has no preimage risk, and `apps/web` has no pepper machinery. Adding one means a new env var that every self-hoster must set and a new fail-closed path that could break sign-in. Not worth it. If the reviewer disagrees, reuse the `apps/api/src/lib/apiTokens.ts` pattern exactly rather than inventing a second one |
| Code TTL | **60 seconds** from mint | Locked by D-11 and MOB-04. Comfortable for a tap plus an App Link plus one POST; too short to be stolen out of a log and replayed by hand |
| Challenge cookie TTL | 600 seconds | Covers account choice, 2FA, a password manager. The 60-second clock starts after Google returns |
| Pending-handoff TTL on the app | 600 seconds | Matches the cookie. Past that, the app discards `V` and stops claiming |
| Single use | `DELETE ... WHERE code_hash = ?`, require `affectedRows === 1` | The DB is the only thing that can decide a race. No read-then-write window |
| Uses per mint | 1 | A second attempt gets `affectedRows === 0` |
| Mint rate limit | 5 per user per minute at `/return`; 20 per IP per minute at `/start` | Bounds table growth and bot noise |
| Exchange rate limit | 10 per IP per minute, plus a short backoff after 5 failures | The code is unguessable, so this is anti-noise, not anti-brute-force |
| Transport | https only, `Secure` cookies, `usesCleartextTraffic="false"` already set in the manifest | Already true |
| Response headers on every handoff response | `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `Pragma: no-cache` | Keeps the interstitial out of caches and keeps the fragment-bearing URL out of any `Referer` |

### Attack by attack

**1. Interception of the App Link URL by another app.** Mitigated structurally. Android verifies the App Link against `assetlinks.json` using the **package name plus the signing certificate fingerprint**, so only a build signed with one of the listed keys can claim `https://www.rentular.com/app/auth/handoff`. "On a given device, only one app at a time can be associated with a particular domain." A custom scheme would have given no such guarantee, which is why D-08 is right. **Residual risk:** on a device where verification has not completed or failed, Android may show a disambiguation chooser or just open the browser. If another app has declared the same URL with a `BROWSABLE` filter and no verification, it can appear in that chooser. What the code binding buys you here: the intercepting app gets a code but not the verifier, so it cannot exchange it. **This is the single most important reason the challenge binding exists.**

**2. Replay.** Mitigated twice over: the 60-second TTL and the atomic delete. An attacker who captures the code after a successful exchange finds the row gone; one who captures it before the legitimate exchange and uses it first burns the code, **and still cannot use it without the verifier**. Observable symptom of that case: the user's exchange fails and they are returned to `/login`. The plan should make that error path land on a retryable state, not a dead end.

**3. A malicious app racing App Link verification.** An attacker app can declare the same intent filter with `autoVerify="true"`, but verification will fail for it because its signature does not match any fingerprint in `assetlinks.json`. It can still declare the filter **without** `autoVerify`, which on an unverified-for-us device puts it in the chooser. Two mitigations, in order of value: (a) the challenge binding, which makes a stolen code useless; (b) the resume-time claim path, which does not use the App Link at all and so cannot be raced. No additional work is warranted.

**4. Referrer and history leakage of the code in the WebView URL.** This is why the design deliberately avoids a URL for the code on the WebView side:
- The code travels into the app in a **fragment** (`#c=...`). Fragments are never sent to a server, never appear in an access log, and are not included in a `Referer`.
- The exchange is a **`webView.postUrl`**, so the code and the verifier are in a form body, not a query string. Nothing lands in WebView history, in `document.referrer` on the next page, or in Caddy's log.
- `clearHistoryOnNextPage` (MainActivity:162) is reused so the POST entry leaves the WebView back stack and a back gesture cannot re-POST.
- `Referrer-Policy: no-referrer` on the interstitial means the App Link navigation carries no referrer either.
- **Caveat on fragment delivery:** that Android passes the fragment through intact in the App Link intent, and that `Uri.getFragment()` returns it, is `[ASSUMED]`. It is standard `Uri` behaviour and the intent carries the full URI, but I did not find a sentence in the App Links documentation that says so. **Device checkpoint, with a query-parameter fallback** (`?c=...`) if it turns out not to hold. If you fall back to a query parameter, the leak surface grows to "our own access log, but only on the devices where the App Link did not fire", which is acceptable but worse, and MOB-04's "appears in no log line" then depends on a Caddy log-redaction rule rather than on structure.

**5. The code landing in a server access log or an error report.** Structurally avoided for the happy path (fragment plus POST body). What still needs discipline:
- `authorize` must never `console.log` or `console.error` the code or the verifier, and must never put either in a thrown error's message. Remember that `@auth/core` calls `logger.error(error)` on the throw path.
- The `/return` interstitial must not be cached and must not be logged with a response body. Caddy's default access log records the request line only.
- Next.js logs unhandled route-handler errors with the request URL. The code is never in a URL on the server side, so this is safe, but the plan should include "grep the diff for the code variable appearing in any log call" as a verification step.
- If an error page is rendered, it must not echo inputs.

**6. CSRF-shaped minting.** `GET /api/app-handoff/return` mints a credential for the current session, which is the shape of a dangerous endpoint. Mitigated by requiring the `rentular_app_handoff` cookie, which only `/start` sets. Even if an attacker lures a signed-in victim through `/start` with the attacker's own challenge, the minted code is delivered only into the victim's own browser page and then into the victim's own app, and the attacker cannot read a cross-origin HTML response.

**7. Open-redirect / provider injection at `/start`.** `provider` must be validated against the actual registered provider ids, not passed through. Otherwise `signIn(unknownProvider)` falls through to next-auth's "provider not found" branch, which redirects to the sign-in URL with a `callbackUrl` taken from the request. The existing `redirect` callback (`apps/web/lib/auth.ts:158`) already refuses off-origin URLs, so this is contained, but validate anyway.

<a id="bindings"></a>

### Should the code be bound to anything beyond the challenge?

| Binding | Verdict | Reasoning and cost |
|---------|---------|--------------------|
| User agent | **No.** Impossible by construction | The mint leg runs in Chrome and the exchange leg runs in the WebView. The two UA strings are different by design (the WebView's carries `RentularApp/...`). Binding here would reject 100 percent of legitimate flows |
| IP address | **No** | Mobile devices switch between cellular and Wi-Fi mid-flow, and a CGNAT pool rotates addresses. False-rejection rate would be low but non-zero and completely undiagnosable for the user. Buys almost nothing against an attacker who is already positioned to read the App Link URL on the same device |
| Device identifier | **No** | There is no stable, policy-clean device id to use, and the verifier already *is* a per-flow device secret, held in the same process. A device id would add a Play policy question for zero security gain |
| Nonce in the initiating request | **Already present, free** | The challenge cookie set by `/start` *is* that nonce. It costs nothing extra and it is what closes attack 6 |
| Provider | **Yes, record it; do not enforce it at exchange** | Store `provider` for diagnostics and to satisfy "no provider-specific code" by making the column the only provider-aware thing in the flow. Enforcing a match at exchange adds nothing: the app already knows which provider it asked for |
| User id | **Yes, intrinsically** | The row carries `user_id`; that *is* the identity being transferred |
| Session cookie of the minting browser | **No** | Would require the exchange to present Chrome's session cookie, which the WebView does not have. That is the whole problem this phase exists to solve |

**Summary: challenge plus cookie-nonce plus TTL plus single-use. Nothing else earns its false-rejection cost.**

<a id="consume"></a>

### The consume algorithm, in order

Order matters. Burn first, then validate, so that a code touched by anyone is dead.

```
1. Zod-validate: code and verifier both /^[0-9a-f]{64}$/. Reject on shape alone, cheapest check.
2. kh = sha256hex(code)
3. SELECT id, user_id, challenge, expires_at FROM app_handoff_codes WHERE code_hash = kh LIMIT 1
   -> no row: refuse. (Covers never-existed, already-consumed and swept.)
4. DELETE FROM app_handoff_codes WHERE id = ? AND code_hash = kh
   -> affectedRows !== 1: refuse. This is the single-use gate and the only
      race-safe point in the flow. The code is now dead whatever happens next.
5. now > expires_at: refuse. (Checked after the delete on purpose.)
6. timingSafeEqual(Buffer(sha256hex(verifier)), Buffer(row.challenge)): false -> refuse.
7. SELECT id, name, email, image FROM users WHERE id = row.user_id
   -> no row: refuse.
8. return { id, name, email, image }   // NextAuth takes it from here
```

Every refusal returns `null` from `authorize`, which makes `@auth/core` throw `CredentialsSignin`, which the exchange route catches and turns into a `303` to `/login?handoff=failed`. **No refusal path may distinguish which check failed in its response**, and none may log the code or the verifier. Success criterion 3 in the roadmap ("works exactly once, refused after 60 seconds, refused when the verifier does not hash to the challenge, none of the three signs anyone in") maps one to one onto steps 4, 5 and 6, which is also how to structure the tests.

---

<a id="failures"></a>

## Failure Modes and Their Defined Behaviour

Every one of these needs a defined behaviour, not a crash. All user-visible strings need EN, NL, FR, DE.

| # | Failure | Detection | Defined behaviour |
|---|---------|-----------|-------------------|
| F1 | **No Custom Tabs provider and/or no browser installed.** `CustomTabsIntent.launchUrl` throws `ActivityNotFoundException` | `runCatching { intent.launchUrl(...) }` returning a failure | Show the existing `auth.appLoginHint` style message as a toast or inline notice ("sign in with your email and password in the app"), clear the pending verifier, do not navigate the WebView anywhere. Note Chrome's documented fallback: "if no installed browser supports Custom Tabs, the intent opens the user's default browser instead" `[CITED: developer.chrome.com/docs/android/custom-tabs/guide-get-started]`, so the throwing case is only "no browser at all", which is rare but real on stripped devices. **Do not pre-detect with `resolveActivity`**: on Android 11+ that needs a `<queries>` element for package visibility and returns null without it, so a pre-flight check would report "no browser" on a device that has one. `startActivity` itself is unaffected by package visibility. Use try/catch |
| F2 | **User backgrounds the app mid-flow** (Home, task switch, a phone call) | `onResume` with a pending verifier and no code | Run the [claim](#claim) path. If it returns `204`, do nothing at all: the user may still have the tab open. Keep the verifier until its 10-minute TTL expires. Never show an error for this |
| F3 | **App Link not yet verified** (fresh install, verification is asynchronous and takes at least 20 seconds; or the file was published after install on Android 14 or lower) | The tab stays on the interstitial; the app sees no App Link | The interstitial already shows a visible, tappable "Open the Rentular app" link, so the user can retry. Independently, the `onResume` claim path completes the sign-in as soon as the user returns to the app by any means. This is the main reason the claim path is recommended. Optionally, on API 31+, pre-check `DomainVerificationManager` and skip straight to the claim-only flow |
| F4 | **User cancels in the tab** (taps the X, or denies consent at Google) | No code arrives; `onResume` fires; the claim returns `204` because no row was ever minted | Silence. Return to whatever page the WebView was on. Clear the pending verifier after its TTL. **Do not** show "sign-in failed": the user chose to stop |
| F5 | **Code expired because the user took too long** between the interstitial and the app coming forward | Step 5 of the consume algorithm | `303` to `/login?handoff=expired`, which renders a retryable message ("That took too long, please try again") and leaves the social buttons visible. The user taps once more and the whole flow reruns. Mint a fresh code; never extend the TTL |
| F6 | **Self-hosted origin** (MOB-06) | `ServerUrl.isCanonical(origin)` is false, so the second UA token is absent | No social buttons, the existing `auth.appLoginHint` shows, no Custom Tab is ever launched, no App Link is attempted, no new network call is made. Also: the sentinel path interception must be gated on `isCanonical`, so even a spoofed page cannot make the app open a tab for a self-hosted origin |
| F7 | **Session already live in Chrome, so Google returns instantly with no user gesture** | Hard to detect server side | The interstitial must not depend on an automatic redirect. Render a real anchor plus an automatic `location.replace` attempt. This is the documented failure in several AppAuth reports: with no user gesture in the Custom Tab, the redirect may not hand off to the app. The AppAuth demo uses exactly this interstitial-page workaround `[ASSUMED, from community reports, not an official statement]`. The claim path is the second net |
| F8 | **A non-Chrome Custom Tabs provider that stays on the redirect URI** (older Firefox for Android had this; a Mozilla bug was marked fixed in 2023) | The interstitial stays open | Same as F3 and F7: the visible anchor plus the claim path. Worth one explicit device test with a non-Chrome default browser |
| F9 | **The exchange `postUrl` fails** (no network, 500) | `onPageFinished` never reaching a signed-in page, or an error page | The WebView shows whatever the server returned. Fail to `/login?handoff=failed`. The code is already burned, so the user must retry from the start. Clear the pending verifier so `onResume` does not loop |
| F10 | **The process is killed while the tab is open** | `MainActivity.onCreate` with no in-memory verifier | This is why `V` goes in `ServerPrefs` as well as memory. On `onCreate`, if a pending handoff exists and is under 10 minutes old, the claim path picks it up. Note `onSaveInstanceState` (line 240) already persists WebView state; the pending handoff needs its own storage because it must survive a full process death, not just a rotation |
| F11 | **A crafted App Link with no pending handoff** (someone sends the user a link) | `HandoffActivity` finds no stored verifier | Drop the code silently, start `MainActivity` normally with no handoff extra. Do not exchange, do not show an error, do not log the code |
| F12 | **Two concurrent handoffs** (the user taps Google, backgrounds, taps Facebook) | Two verifiers | Keep only the most recent pending handoff; overwrite on each `/start`. An orphaned code simply expires in 60 seconds. Do not try to track a set |

---

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---------|-------------|-------------|-----|
| Setting the session cookie in the WebView | A hand-forged JWT written with `jose`, or a manual `Set-Cookie` | NextAuth's server-side `signIn("app-handoff", ...)` | D-06. The cookie name, the `salt` used for JWE encryption (`options.cookies.sessionToken.name`), the `maxAge`, the `secure` prefix and the encoding all come from Auth.js internals that change between betas. Getting one wrong produces a cookie the middleware's `getToken` silently ignores. Reusing `signIn` also runs the existing `jwt` callback, which is what makes MOB-03 free |
| PKCE and `state` for the Google leg | Anything | NextAuth's existing Google provider | Already working in production on the web |
| Routing the callback back to the app | A custom scheme, or polling an unauthenticated endpoint keyed on a guessable value | A verified App Link plus Digital Asset Links | D-08, and Google: custom schemes "are no longer supported ... due to the risk of app impersonation" |
| Closing the Custom Tab | A `CustomTabsCallback` hack, `FLAG_ACTIVITY_NO_HISTORY` guesswork, or `finishAndRemoveTask` | `FLAG_ACTIVITY_CLEAR_TOP or FLAG_ACTIVITY_SINGLE_TOP` from a trampoline | The only documented mechanism. `NO_HISTORY` reports in the wild are contradictory |
| Timing-safe comparison | `===` on the challenge | `crypto.timingSafeEqual` | Already the house pattern (`apps/api/src/lib/apiTokens.ts:154`). Cheap and removes an argument |
| Single-use enforcement | `SELECT` then `UPDATE consumed = true` | A single `DELETE` with an `affectedRows` check | A read-then-write has a race window; two concurrent exchanges could both pass. Also satisfies D-11's "deleted the moment it is consumed" literally |
| base64url on Android | `android.util.Base64` (not available in JVM unit tests) or `java.util.Base64` (API 26+, `minSdk` is 21) | Lowercase hex | See [Pitfall 4](#pitfall4) |
| Locale strings | English-only with a TODO | All four files in the same commit | `apps/api/src/__tests__/i18n-completeness.test.ts` fails the build otherwise |
| The DDL | `drizzle-kit push` / `db:generate` | A hand-written `prod-ddl.sql` applied by the operator | `db:push` throws `TypeError: reading 'checkConstraint'` on this MariaDB and `db:generate` replays a stale baseline |

**Key insight:** every hand-rolled shortcut in this phase lands in either cookie cryptography or activity task management, and both are areas where the failure mode is silent: a cookie that looks fine but does not authenticate, or an activity stack that looks fine until the user presses back. Lean on the library and on the documented intent flags.

---

## Common Pitfalls

<a id="pitfall1"></a>
### Pitfall 1: Assuming the Custom Tab's session reaches the WebView
**What goes wrong:** the flow is built without a handoff, it appears to work during manual testing (because the tester was already signed in in the WebView), and ships broken.
**Why it happens:** both are "the browser on this phone".
**How to avoid:** D-03. Test on a device where the WebView has no session, by clearing app data first (`adb shell pm clear com.rentular.app`).
**Warning signs:** the Custom Tab reaches `/properties` and shows the dashboard, while the WebView is still on `/login`.

<a id="pitfall2"></a>
### Pitfall 2: Relying on a `302` to the App Link
**What goes wrong:** sign-in works when the user picks an account (there is a tap, so there is a user gesture) and fails silently for the already-consented user (Google bounces straight back with no gesture, and Chrome declines to launch the external intent).
**Why it happens:** Chrome's external-intent heuristics require a user gesture in some redirect cases. Multiple AppAuth reports describe exactly this, and the AppAuth demo's answer is an interstitial page.
**How to avoid:** always render an interstitial with a visible anchor, attempt `location.replace` as a convenience, and keep the claim path as a net. Test the second sign-in on the same device, not just the first.
**Warning signs:** "it works the first time and never again."
`[ASSUMED, from community reports: stackoverflow question 71917296, issues.chromium.org]`

<a id="pitfall3"></a>
### Pitfall 3: Putting a handoff endpoint on a non-`/api` path
**What goes wrong:** `apps/web/middleware.ts` matches it, finds no token, and redirects to `/login` with a `callbackUrl`. The flow dies with no error.
**Why it happens:** the matcher `/((?!api|_next|_vercel|.*\..*).*)` is easy to read as "only pages".
**How to avoid:** keep everything under `/api/app-handoff/`, or add the path to `publicPatterns`.
**Warning signs:** a `307` to `/login` in the Caddy log for a handoff URL.

<a id="pitfall4"></a>
### Pitfall 4: `android.util.Base64` or `java.util.Base64` in code you want to unit test
**What goes wrong:** `android.util.Base64` throws "not mocked" in a plain JVM unit test, and `java.util.Base64` requires API 26 while `minSdk = 21`. `ServerUrl` is deliberately plain Kotlin on `java.net.URI` so it runs in JVM tests; putting base64 next to it breaks that property.
**Why it happens:** base64url is the PKCE convention, so it is the reflex choice.
**How to avoid:** use lowercase hex. `MessageDigest.getInstance("SHA-256")` and `SecureRandom` are both plain JDK and work in JVM tests and on API 21.
**Warning signs:** a new Robolectric dependency appearing in `android-app/app/build.gradle.kts`, or `testOptions { unitTests.isReturnDefaultValues = true }`.

<a id="pitfall5"></a>
### Pitfall 5: Declaring the apex host as well as `www`
**What goes wrong:** `rentular.com` redirects to `www.rentular.com`, and Android then verifies **nothing** for the app. Google: the system "doesn't verify any Android App Links for your app if you set up a redirect such as `example.com` to `www.example.com`."
**Why it happens:** `ServerUrl.isCanonical` accepts both spellings, so declaring both feels symmetric.
**How to avoid:** one `<data>` entry, host `www.rentular.com`. `ServerUrl.CANONICAL_ORIGIN` is already `https://www.rentular.com`, so the App Link only ever needs to be minted on that host. Make the `/return` route build the App Link from the canonical host explicitly, not from the request's `Host` header.
**Warning signs:** `pm get-app-links` showing both hosts with one `verified` and one not, or both unverified.

<a id="pitfall6"></a>
### Pitfall 6: MariaDB's implicit `ON UPDATE CURRENT_TIMESTAMP` on the first TIMESTAMP column
**What goes wrong:** if the table were later given a `consumed_at` column and consumption became an `UPDATE`, MariaDB would silently rewrite `expires_at` to `NOW()` on that update, extending every code's life.
**Why it happens:** with `explicit_defaults_for_timestamp` off, the first TIMESTAMP column with no NULL, DEFAULT or ON UPDATE attribute gains both automatically. `password_reset_tokens.expires` almost certainly carries this today; it is harmless there because the row is never updated.
**How to avoid:** the explicit `DEFAULT CURRENT_TIMESTAMP` in the DDL, plus delete-on-consume so there is no `UPDATE` at all. Verify with `SHOW CREATE TABLE app_handoff_codes` after applying.
**Warning signs:** `ON UPDATE CURRENT_TIMESTAMP` appearing in the `SHOW CREATE TABLE` output for `expires_at`.

<a id="pitfall7"></a>
### Pitfall 7: Publishing `assetlinks.json` after the APK is installed
**What goes wrong:** on Android 14 and lower the system "does not perform periodic background re-verification. Updates to the file are typically only picked up when the app is installed or updated." Every existing install needs a reinstall.
**How to avoid:** sequence the plan so the file is live on `www.rentular.com` before the APK is built and distributed.
**Warning signs:** `pm get-app-links` reporting `none` or a numeric error long after install, on a device where the file is demonstrably reachable by `curl`.

<a id="pitfall8"></a>
### Pitfall 8: A stale user agent after a server switch
**What goes wrong:** the user switches from the canonical origin to a self-hosted one without the process restarting. `origin` is reassigned in `reloadIfServerChanged()` (MainActivity:269) but `webView.settings.userAgentString` is not, so the self-hosted login page still sees `RentularAppLinks/1` and shows social buttons that cannot work.
**How to avoid:** set the UA from a single helper and call it from `reloadIfServerChanged()` as well as `onCreate`.
**Warning signs:** social buttons visible on a self-hosted origin in the app, which is a direct MOB-06 failure.

<a id="pitfall9"></a>
### Pitfall 9: Logging the code by accident
**What goes wrong:** MOB-04's "never appears in a log" is violated by a single `console.error("[AppHandoff] exchange failed", { code })`, or by a thrown error whose message includes the code (remember `@auth/core` calls `logger.error(error)` on the throw path).
**How to avoid:** the only identifier allowed in a log line is the row `id` or a user id. Add an explicit verification step: `grep -n` the diff for the code and verifier variable names inside any `console.*` or `throw new`.
**Warning signs:** 64 hex characters in a PM2 log.

### Anti-Patterns to Avoid

- **A JavaScript bridge (`addJavascriptInterface`) to trigger the Custom Tab.** Permanent native attack surface in a WebView that loads a whole web app, for no gain over a URL interception.
- **Trusting `navigator.userAgent` for anything but presentation.** D-14 is explicit; keep it that way.
- **Making `/api/app-handoff/claim` keyed on anything that appears in a URL.** It must be keyed on the verifier, which never does.
- **A `consumed_at` flag instead of a delete.** See Pitfall 6 and D-11.
- **Showing "sign-in failed" when the user simply cancelled.** F4.
- **Adding a second `<data>` host "just in case".** Pitfall 5, and on Android 11 and lower a single unverifiable host poisons every App Link for the app.

---

<a id="examples"></a>

## Code Examples

Written against `next-auth@5.0.0-beta.30`, `@auth/core@0.41.1`, Next 15.5, `androidx.browser:browser:1.10.0`, `minSdk 21` / `targetSdk 36`, Kotlin on JVM 17. These are shapes for the planner, not finished files.

<a id="ex1"></a>
### 1. The credentials provider (`apps/web/lib/auth.ts`, after the existing `Credentials` push at line 79)

```ts
// Source: provider id resolution verified in node_modules/next-auth/lib/actions.js
import { appHandoffCodes, users } from "@rentular/db";
import { createHash, timingSafeEqual } from "node:crypto";
import { and, eq, lt } from "drizzle-orm";

const HEX64 = /^[0-9a-f]{64}$/;
const sha256hex = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

providers.push(
  Credentials({
    // Not an option on any sign-in page: `pages.signIn` points at /login, which
    // renders three hand-written buttons. Reachable only from
    // POST /api/app-handoff/exchange via the server-side signIn().
    id: "app-handoff",
    name: "Rentular app handoff",
    credentials: { code: {}, verifier: {} },
    async authorize(credentials) {
      // The whole POST body arrives here regardless of the declaration above,
      // so validate rather than trust (verified in @auth/core callback route).
      const code = String(credentials?.code ?? "");
      const verifier = String(credentials?.verifier ?? "");
      if (!HEX64.test(code) || !HEX64.test(verifier)) return null;

      const codeHash = sha256hex(code);
      const rows = await db
        .select({
          id: appHandoffCodes.id,
          userId: appHandoffCodes.userId,
          challenge: appHandoffCodes.challenge,
          expiresAt: appHandoffCodes.expiresAt,
        })
        .from(appHandoffCodes)
        .where(eq(appHandoffCodes.codeHash, codeHash))
        .limit(1);

      const row = rows[0];
      if (!row) return null;

      // Burn it first. Single use is whatever the DB says, not what we read.
      const deleted = await db
        .delete(appHandoffCodes)
        .where(and(eq(appHandoffCodes.id, row.id), eq(appHandoffCodes.codeHash, codeHash)));
      // mysql2 returns a ResultSetHeader; drizzle surfaces it as the first element.
      const affected = (deleted as unknown as Array<{ affectedRows: number }>)[0]?.affectedRows ?? 0;
      if (affected !== 1) return null;

      if (row.expiresAt.getTime() <= Date.now()) return null;

      const expected = Buffer.from(sha256hex(verifier), "utf8");
      const stored = Buffer.from(row.challenge, "utf8");
      if (expected.length !== stored.length || !timingSafeEqual(expected, stored)) return null;

      const userRows = await db
        .select({ id: users.id, name: users.name, email: users.email, image: users.image })
        .from(users)
        .where(eq(users.id, row.userId))
        .limit(1);

      const user = userRows[0];
      if (!user) return null;

      // No log line anywhere in this function mentions code or verifier.
      return { id: user.id, name: user.name, email: user.email, image: user.image };
    },
  }),
);
```

<a id="ex2"></a>
### 2. The start route (`apps/web/app/api/app-handoff/start/route.ts`)

```ts
// Source: cookies() set-in-Route-Handler per nextjs.org/docs/app/api-reference/functions/cookies
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { signIn } from "@/lib/auth";

const HEX64 = /^[0-9a-f]{64}$/;
const ALLOWED = new Set(["google", "facebook", "twitter"]);
export const HANDOFF_COOKIE = "rentular_app_handoff";

export async function GET(req: NextRequest) {
  const provider = req.nextUrl.searchParams.get("provider") ?? "";
  const challenge = req.nextUrl.searchParams.get("challenge") ?? "";

  if (!ALLOWED.has(provider) || !HEX64.test(challenge)) {
    return NextResponse.redirect(new URL("/login?handoff=failed", req.nextUrl.origin), 303);
  }

  const jar = await cookies();
  jar.set(HANDOFF_COOKIE, challenge, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",     // survives the cross-site top-level GET back from Google
    path: "/api/app-handoff",
    maxAge: 600,
  });

  // redirect:false returns the provider authorization URL instead of throwing
  // NEXT_REDIRECT. signIn() also sets the state / pkce / nonce / callback-url
  // cookies through cookies(), which Next merges into this response.
  const url = await signIn(provider, {
    redirect: false,
    redirectTo: "/api/app-handoff/return",
  });

  return NextResponse.redirect(url, 303);
}
```

<a id="ex3"></a>
### 3. The return route (`apps/web/app/api/app-handoff/return/route.ts`)

```ts
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { randomBytes, createHash } from "node:crypto";
import { lt } from "drizzle-orm";
import { auth } from "@/lib/auth";
import { getDb, appHandoffCodes } from "@rentular/db";
import { HANDOFF_COOKIE } from "../start/route";

const CANONICAL_ORIGIN = "https://www.rentular.com";
const APP_LINK_PATH = "/app/auth/handoff";
const TTL_MS = 60_000;
const HEX64 = /^[0-9a-f]{64}$/;

export async function GET(req: NextRequest) {
  const jar = await cookies();
  const challenge = jar.get(HANDOFF_COOKIE)?.value ?? "";
  // Clear it whatever happens: one start, one mint.
  jar.set(HANDOFF_COOKIE, "", { path: "/api/app-handoff", maxAge: 0 });

  const session = await auth();
  if (!session?.user?.id || !HEX64.test(challenge)) {
    return htmlResponse(failurePage(), 400);
  }

  const db = getDb();
  const code = randomBytes(32).toString("hex");

  try {
    await db.delete(appHandoffCodes).where(lt(appHandoffCodes.expiresAt, new Date(Date.now() - 3600_000)));
    await db.insert(appHandoffCodes).values({
      id: crypto.randomUUID(),
      codeHash: createHash("sha256").update(code, "utf8").digest("hex"),
      challenge,
      userId: session.user.id,
      provider: String(session.user ? (session as { provider?: string }).provider ?? "unknown" : "unknown"),
      expiresAt: new Date(Date.now() + TTL_MS),
    });
  } catch (err) {
    console.error("[AppHandoff] mint failed:", err); // no code, no verifier
    return htmlResponse(failurePage(), 500);
  }

  // The code travels in the FRAGMENT: never sent to a server, never logged,
  // never in a Referer. The anchor guarantees a user gesture for the handoff.
  const appLink = `${CANONICAL_ORIGIN}${APP_LINK_PATH}#c=${code}`;
  return htmlResponse(interstitial(appLink), 200);
}

function htmlResponse(body: string, status: number) {
  return new NextResponse(body, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate",
      "Referrer-Policy": "no-referrer",
    },
  });
}
```

The interstitial body, kept minimal and translated (four locales):

```html
<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"></head><body>
  <p id="msg">Returning to the Rentular app...</p>
  <p><a id="go" href="https://www.rentular.com/app/auth/handoff#c=...">Open the Rentular app</a></p>
  <script>
    // Convenience only. The visible link above is what works when the browser
    // refuses to hand a gesture-less redirect off to an App Link.
    setTimeout(function () { location.replace(document.getElementById('go').href); }, 150);
  </script>
</body></html>
```

<a id="ex4"></a>
### 4. The exchange route (`apps/web/app/api/app-handoff/exchange/route.ts`)

```ts
import { NextRequest, NextResponse } from "next/server";
import { AuthError } from "next-auth";
import { signIn } from "@/lib/auth";

export async function POST(req: NextRequest) {
  const form = await req.formData();          // webView.postUrl sends
  const code = String(form.get("code") ?? ""); // application/x-www-form-urlencoded
  const verifier = String(form.get("verifier") ?? "");

  try {
    // Server-side signIn uses skipCSRFCheck and writes the session cookie
    // through cookies(). A failed authorize() THROWS here in v5 (verified in
    // @auth/core/index.js: `if (isAuthError && isRaw && !isRedirect) throw error`).
    const url = await signIn("app-handoff", {
      code,
      verifier,
      redirect: false,
      redirectTo: "/properties",
    });

    // Belt and braces: next-auth can also hand back an error URL.
    if (typeof url === "string" && url.includes("error=")) {
      return NextResponse.redirect(new URL("/login?handoff=failed", req.nextUrl.origin), 303);
    }
    return NextResponse.redirect(new URL("/properties", req.nextUrl.origin), 303);
  } catch (err) {
    if (err instanceof AuthError) {
      console.error("[AppHandoff] exchange refused:", err.type); // type only, never inputs
      return NextResponse.redirect(new URL("/login?handoff=failed", req.nextUrl.origin), 303);
    }
    throw err;
  }
}
```

<a id="ex5"></a>
### 5. Android: pure, JVM-testable handoff helpers (`android-app/app/src/main/java/com/rentular/app/Handoff.kt`)

```kotlin
package com.rentular.app

import java.security.MessageDigest
import java.security.SecureRandom

/**
 * Handoff crypto and URL plumbing. Plain Kotlin on java.security so it runs in
 * JVM unit tests, like [ServerUrl]. Hex rather than base64url on purpose:
 * android.util.Base64 is not available in JVM tests and java.util.Base64 needs
 * API 26 while minSdk is 21.
 */
object Handoff {
    private const val SENTINEL_PATH = "/app/social-signin"
    private const val APP_LINK_PATH = "/app/auth/handoff"
    private val HEX64 = Regex("^[0-9a-f]{64}$")
    private val PROVIDERS = setOf("google", "facebook", "twitter")

    fun newVerifier(): String = ByteArray(32).also { SecureRandom().nextBytes(it) }.toHex()

    fun challengeFor(verifier: String): String =
        MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.UTF_8)).toHex()

    /** The provider to hand off, or null when [url] is not the sentinel on a canonical origin. */
    fun handoffProvider(origin: String, url: String): String? {
        if (!ServerUrl.isCanonical(origin)) return null
        if (!ServerUrl.isInApp(origin, url)) return null
        val uri = runCatching { java.net.URI(url) }.getOrNull() ?: return null
        if (uri.path != SENTINEL_PATH) return null
        val provider = uri.query
            ?.split('&')
            ?.firstOrNull { it.startsWith("provider=") }
            ?.removePrefix("provider=")
            ?: return null
        return provider.takeIf { it in PROVIDERS }
    }

    fun startUrl(origin: String, provider: String, challenge: String): String =
        "$origin/api/app-handoff/start?provider=$provider&challenge=$challenge"

    fun exchangeUrl(origin: String): String = "$origin/api/app-handoff/exchange"

    fun exchangeBody(code: String, verifier: String): String = "code=$code&verifier=$verifier"

    /** The code out of an App Link's fragment, or null when the link is not ours or is malformed. */
    fun codeFromAppLink(origin: String, url: String): String? {
        if (!ServerUrl.isCanonical(origin)) return null
        val uri = runCatching { java.net.URI(url) }.getOrNull() ?: return null
        if (uri.path != APP_LINK_PATH) return null
        val code = uri.fragment?.removePrefix("c=") ?: return null
        return code.takeIf { HEX64.matches(it) }
    }

    private fun ByteArray.toHex(): String {
        val out = StringBuilder(size * 2)
        for (b in this) {
            val v = b.toInt() and 0xff
            out.append("0123456789abcdef"[v ushr 4]).append("0123456789abcdef"[v and 0x0f])
        }
        return out.toString()
    }
}
```

<a id="ex6"></a>
### 6. Android: launching the tab and handling the return

```kotlin
// In shouldOverrideUrlLoading, BEFORE the existing ServerUrl.isInApp branch (MainActivity:152)
val provider = Handoff.handoffProvider(origin, url.toString())
if (provider != null) {
    startSocialHandoff(provider)
    return true
}

private fun startSocialHandoff(provider: String) {
    val verifier = Handoff.newVerifier()
    HandoffPrefs.setPending(this, verifier, provider, System.currentTimeMillis())
    val intent = CustomTabsIntent.Builder()
        .setShowTitle(true)
        .build()
    val started = runCatching {
        intent.launchUrl(this, Uri.parse(Handoff.startUrl(origin, provider, Handoff.challengeFor(verifier))))
    }.isSuccess
    if (!started) {
        // F1: no browser at all on the device.
        HandoffPrefs.clearPending(this)
        Toast.makeText(this, R.string.handoff_no_browser, Toast.LENGTH_LONG).show()
    }
}

// In onNewIntent, BEFORE reloadIfServerChanged() (MainActivity:237)
if (intent.action == ACTION_APP_HANDOFF) {
    val code = intent.getStringExtra(EXTRA_HANDOFF_CODE)
    val pending = HandoffPrefs.pending(this)
    if (code != null && pending != null) {
        HandoffPrefs.clearPending(this)
        clearHistoryOnNextPage = true
        webView.postUrl(
            Handoff.exchangeUrl(origin),
            Handoff.exchangeBody(code, pending.verifier).toByteArray(Charsets.UTF_8),
        )
    }
    return   // F11: no pending handoff means drop it silently
}
```

`WebView.postUrl(String url, byte[] postData)` is documented as "Loads the URL with postData using \"POST\" method into this WebView." `[CITED: developer.android.com/reference/android/webkit/WebView]`. It sends `application/x-www-form-urlencoded`; that the javadoc does not state the content type explicitly is `[ASSUMED]` and should be confirmed once on device by checking that `req.formData()` parses (a single e2e-equivalent device check).

---

## State of the Art

| Old Approach | Current Approach | When Changed | Impact |
|--------------|------------------|--------------|--------|
| OAuth in an embedded WebView | External user agent, in-app browser tab | RFC 8252 (2017); Google blocked webviews 2021-09-30; Meta 2021-08 | The entire reason this phase exists |
| Custom URI scheme redirect (`myapp://cb`) | Claimed https scheme (App Links / Universal Links) | RFC 8252 s7.2; Google "no longer supported on Android" | D-08. A custom scheme is now actively discouraged by Google for Android clients |
| Loopback redirect on mobile | n/a for mobile | Google: "DEPRECATED for Android, Chrome app and iOS OAuth client types" | Not an option to consider |
| Hand-rolled Custom Tab plus redirect plumbing for auth | `AuthTabIntent` (androidx.browser 1.9+, stable in 1.10.0, Chrome 137+) | 2025 to 2026 | A simpler future path; still needs a Custom Tab fallback |
| App Links verified only at install | Android 15+ re-verifies periodically in the background | Android 15 (API 35) | Changes to `assetlinks.json` propagate within about seven days on 15+, and only on install or update on 14 and lower |
| Static intent-filter path matching | Dynamic App Links via `dynamic_app_link_components` in `assetlinks.json` | Android 15 (API 35) | Not needed here (one fixed path), but worth knowing the field exists so nobody is surprised by it in the docs |
| NextAuth v4 `signIn` from the client with a fetched CSRF token | v5 server-side `signIn` with `skipCSRFCheck`, writing cookies through `next/headers` | Auth.js v5 beta | Most v4 advice online about credentials providers is wrong for this repo |
| Google Sign-In for Android (`GoogleSignInClient`) | Credential Manager | 2024 to 2025 | Relevant only to D-16, which is deferred |

**Deprecated / outdated, do not use:**
- `com.android.support:customtabs` (the pre-AndroidX artifact).
- `android.support.customtabs.*` package names.
- `GoogleSignInClient` / `GoogleSignInOptions`, superseded by Credential Manager (and out of scope by D-16).
- Any v4-era `signIn` pattern for credentials.

---

## Runtime State Inventory

Not a rename or migration phase, so most categories are empty, but the phase does touch live runtime state outside the repo and that is worth enumerating.

| Category | Items Found | Action Required |
|----------|-------------|------------------|
| Stored data | New table `app_handoff_codes` only. No existing row in any table is read differently or rewritten. `users`, `accounts` and `sessions` behave exactly as they do for a web Google login | Operator-applied additive DDL |
| Live service config | **Google Cloud Console: no change.** The OAuth client stays a Web client and the redirect URI stays `https://www.rentular.com/api/auth/callback/google` (confirmed in [RQ1](#rq1)). **Caddy: must be inspected**, not changed blindly, for `/.well-known` handling, redirects and the `/api` prefix boundary ([RQ6](#rq6)). **Play Console:** nothing yet, but the app-signing fingerprint must be read from `Release > Setup > App signing` before any Play rollout | Inspect Caddy. Read the Play fingerprint at rollout time |
| OS-registered state | **Android App Link verification is per device and per install.** It is OS state that no amount of server deployment changes: devices with the current APK will not verify the new domain until they install the new APK. Also `pm set-app-links` / `pm verify-app-links` state on any test device | Publish `assetlinks.json` first, then build and distribute the APK (Pitfall 7) |
| Secrets / env vars | **No new secret and no new env var.** No pepper (see [Security parameters](#security)), no new provider credentials, `AUTH_SECRET` unchanged. Keystore passwords stay root-only in `/etc/rentular` and on jnuyens' Mac | None |
| Build artifacts | The installable APK at `apps/web/public/rentular.apk` is stale the moment this phase lands. The feature is not live until a rebuild on jnuyens' Mac with the same debug key and a bumped `versionCode` (D-19). `versionCode` must stay equal to `REQUIRED_APP_VERSION` in `packages/shared/src/constants/appVersion.ts` (a test checks this, per the comment at `build.gradle.kts:31`), so bumping it is a two-file change plus the version gate's expectations | APK rebuild checkpoint. Bump `versionCode` and `REQUIRED_APP_VERSION` together |

---

## Environment Availability

Probed on this host (rob-rover) on 2026-11-29.

| Dependency | Required By | Available | Version | Fallback |
|------------|------------|-----------|---------|----------|
| `node` | web and api builds, vitest | yes | v20.19.0 | n/a |
| `pnpm` | monorepo | yes | 9.15.0 | n/a |
| `java` | Gradle, JVM unit tests, `keytool` | yes | OpenJDK 17.0.21.1 | n/a |
| Android SDK | Gradle build | yes | `ANDROID_HOME=/home/rob/Android/Sdk`, platform `android-36`, build-tools `36.1.0` (matches `compileSdk 36` / `buildToolsVersion 36.1.0`) | n/a |
| `gradle` | Android build | wrapper only | `android-app/gradlew` present; no system `gradle` | Use `./gradlew` (correct anyway) |
| `adb` | App Link verification checks, `pm clear` | yes | 1.0.41 | n/a |
| `keytool` | reading a fingerprint | yes | bundled with JDK 17 | n/a |
| `curl`, `openssl`, `sqlite3` | serving checks, ad hoc | yes | 8.5.0 / OpenSSL 3.0.13 / 3.50.6 | n/a |
| **A physical device or emulator** | MOB-02, MOB-05, [RQ5](#rq5), fragment delivery | **no** | n/a | **None. Human checkpoint (D-18)** |
| **The Mac debug keystore** | the debug SHA-256 fingerprint | **no** | n/a | **None. Operator pastes the fingerprint (D-10).** `~/.android/debug.keystore` exists here but is a different key and must not be used |
| **The upload keystore** | the upload SHA-256 fingerprint | **no** | n/a | **None. Operator (D-10)** |
| **Play Console** | the app-signing fingerprint | **no** | n/a | **None. Operator, at rollout** |
| **m1 Caddy config** | [RQ6](#rq6) answers | **no** | n/a | **None. Operator runs the listed `curl` and `grep` checks** |
| **Production MariaDB** | applying the DDL | **no** (by policy, not by access) | n/a | **None. Operator applies after a backup (D-12)** |

**Missing dependencies with no fallback (all are human checkpoints, all already anticipated by D-10, D-18 and D-19):** device verification, the three fingerprints, the Caddy inspection, the DDL application, the APK rebuild.

**Missing dependencies with fallback:** none.

---

## Validation Architecture

### Test Framework

| Property | Value |
|----------|-------|
| Framework (TypeScript) | `vitest` ^4.1.2, **only in `apps/api`** and `apps/mcp-server`. **`apps/web` has no test runner at all** |
| Config file | `apps/api/vitest.config.ts` (`include: ["src/**/__tests__/**/*.test.ts"]`, `environment: "node"`) |
| Framework (Android) | JUnit 4.13.2, JVM unit tests. `android-app/app/src/test/java/com/rentular/app/{ServerUrlTest,VersionGateTest}.kt` |
| Framework (browser) | `@rentular/e2e`, Playwright 1.58.2, driven by `e2e/src/run.ts` (`pnpm --filter @rentular/e2e test`), with `e2e/run-local.sh` / `run-compose.sh` / `run-remote.sh` |
| Quick run command | `pnpm --filter @rentular/api test` and `cd android-app && ./gradlew :app:testDebugUnitTest` |
| Full suite command | the two above plus `pnpm lint` (which is `tsc --noEmit` per package) plus the e2e run |
| Phase gate | all green before `/bm:verify-work`, plus the device checkpoints |

**The `apps/web` gap is the single most important fact in this section.** Every piece of handoff logic that must be unit tested has to live somewhere a test runner can reach it. The project already has a precedent for reaching across packages: `apps/api/src/__tests__/i18n-completeness.test.ts` reads `../web/messages`. Recommended split:

- **Pure logic to `packages/shared/src/appHandoff.ts`**: `sha256hex`, `isHex64`, `HANDOFF_TTL_MS`, `handoffCookieName`, the allowed-provider set, the App Link builder, and a `verifyChallenge(verifier, challenge)` helper. Tested from `apps/api/src/__tests__/appHandoff.test.ts`. This keeps `apps/web` route handlers thin, which is also better for review.
- **Route handlers in `apps/web`** stay as thin adapters: parse, call shared helpers, call `signIn`, respond. Their behaviour is covered end to end by Playwright, not by unit tests.

### Phase Requirements to Test Map

| Req ID | Behavior | Test Type | Automated Command | File Exists? |
|--------|----------|-----------|-------------------|-------------|
| MOB-04 | `sha256hex` matches known SHA-256 vectors, and the Kotlin and TypeScript implementations agree on the same fixed verifier | unit (both sides) | `pnpm --filter @rentular/api test -t appHandoff` and `./gradlew :app:testDebugUnitTest --tests '*HandoffTest*'` | no, Wave 0 |
| MOB-04 | A code works exactly once: second exchange refused | integration (mocked db) | `pnpm --filter @rentular/api test -t "handoff single use"` | no, Wave 0 |
| MOB-04 | A code older than 60s is refused | integration (fake timers) | `pnpm --filter @rentular/api test -t "handoff expiry"` | no, Wave 0 |
| MOB-04 | A verifier that does not hash to the challenge is refused | unit | same file | no, Wave 0 |
| MOB-04 | No log call in the handoff diff mentions `code` or `verifier` | static check | `grep -nE 'console\.(log|error|warn).*(code|verifier)' apps/web/app/api/app-handoff packages/shared/src/appHandoff.ts` returning nothing | no, Wave 0 |
| MOB-04 | The code is never in a URL on the exchange leg | unit | assert `Handoff.exchangeUrl` contains no `?`, and `exchangeBody` contains both values | no, Wave 0 |
| MOB-02, MOB-03 | Full web-side round trip: start sets the cookie, return mints, exchange sets a session cookie, the session resolves to the same `users.id` as an email login on the same address | e2e (Playwright, no device) | `pnpm --filter @rentular/e2e test` with a new handoff scenario | no, Wave 0 |
| MOB-02 | The sentinel URL is recognised only on a canonical origin and only for an allowed provider | unit (Kotlin) | `./gradlew :app:testDebugUnitTest --tests '*HandoffTest*'` | no, Wave 0 |
| MOB-02 | `codeFromAppLink` accepts a well-formed fragment and rejects a wrong path, a wrong host, a non-hex code and a missing fragment | unit (Kotlin) | same | no, Wave 0 |
| MOB-05 | `assetlinks.json` parses, has exactly one statement for `com.rentular.app`, lists at least two uppercase colon-separated 95-char fingerprints, and uses the `delegate_permission/common.handle_all_urls` relation | unit (reads the static file, same pattern as the i18n test) | `pnpm --filter @rentular/api test -t assetlinks` | no, Wave 0 |
| MOB-05 | Served at the canonical origin as `application/json` with no redirect | manual / ops | the `curl` block in [RQ6](#rq6) | n/a, operator |
| MOB-05 | Android reports `verified` for a debug build and for a Play-signed build | **device, human checkpoint** | `adb shell pm get-app-links com.rentular.app` | n/a, D-18 |
| MOB-06 | On a self-hosted origin the UA carries no `RentularAppLinks` token and `handoffProvider` returns null | unit (Kotlin) | `./gradlew :app:testDebugUnitTest` | no, Wave 0 |
| MOB-06 | The login page shows the hint and no social block when `RentularApp` is present without `RentularAppLinks/1` | e2e (Playwright with a spoofed UA) | `pnpm --filter @rentular/e2e test` | no, Wave 0 |
| MOB-07 | `/start` accepts `facebook` and `twitter` with no provider-specific branch, and rejects an unknown provider | unit (shared) + e2e | `pnpm --filter @rentular/api test -t appHandoff` | no, Wave 0 |
| MOB-07 | Unset credentials keep the button hidden | regression, already true | existing behaviour at `apps/web/lib/auth.ts:25/:35`; assert in the e2e scenario | no, Wave 0 |
| MOB-03, D-17 | Email and password still sign in, including for a Google-only account after a reset | e2e | existing e2e flows plus one new assertion | partially exists |
| all | Four-locale key parity for every new `auth.*` key | unit, already enforced | `pnpm --filter @rentular/api test -t i18n` | **yes**, `apps/api/src/__tests__/i18n-completeness.test.ts` |
| D-19 | `versionCode` equals `REQUIRED_APP_VERSION` | unit, already enforced | existing test referenced at `build.gradle.kts:31` | yes |

### The test boundary, stated plainly

**Automatable with `vitest` in `apps/api` (reaching into `packages/shared` and reading static files):** every arithmetic and cryptographic property of the handoff. Hashing, hex validation, TTL arithmetic, challenge comparison, the single-use `affectedRows` contract against a mocked `db` (follow the existing mocking style in `apps/api/src/services/__tests__/`), the `assetlinks.json` shape, locale parity, and the provider allow-list. This covers all of MOB-04's four properties except "appears in no log line", which is a grep.

**Automatable with JUnit in `android-app` (no device, no Robolectric):** everything in `Handoff.kt`, because it is deliberately plain Kotlin on `java.security` and `java.net.URI`, exactly as `ServerUrl` is. Verifier length and charset, `challengeFor` against known SHA-256 vectors, `handoffProvider` for canonical versus self-hosted versus wrong path versus unknown provider, `codeFromAppLink` for a good fragment and four bad ones, `startUrl` / `exchangeUrl` / `exchangeBody` construction. Add a **cross-language vector test**: the same fixed verifier string hashed in Kotlin and in TypeScript must produce the same 64-char hex. That one test catches the entire class of encoding mismatch that would otherwise only show up on a device.

**Automatable with Playwright in `e2e` (no device):** the whole web half of the flow, by driving a browser with a spoofed `RentularApp ... RentularAppLinks/1` user agent. Playwright can set the UA per context, follow the redirect chain to a stubbed or real Google (for a real Google run, use the existing session fixture and hit `/api/app-handoff/return` directly with a session cookie and the handoff cookie set), scrape the code out of the interstitial's anchor `href`, `POST` the exchange as `application/x-www-form-urlencoded`, and then assert: a session cookie is present, a second exchange with the same code fails, an exchange with a mismatched verifier fails, and an exchange after 61 seconds fails. **This is the highest-value automated test in the phase and it needs no Android at all.** It is also the only place the `signIn`-sets-cookies-in-a-route-handler behaviour gets exercised, which is the one NextAuth mechanic rated MEDIUM confidence.

**Genuinely device-only (human checkpoints, D-18):**
1. App Link verification status (`adb shell pm get-app-links`), for the debug key and later the Play key.
2. That Chrome actually hands the interstitial's link off to the app rather than loading it.
3. That `FLAG_ACTIVITY_CLEAR_TOP` dismisses the Custom Tab, and that back behaves sanely afterwards.
4. That the fragment survives the App Link intent (`Uri.getFragment()` is non-null).
5. The already-consented second sign-in (Pitfall 2 / F7).
6. At least one non-Chrome default browser (F8).
7. A device with no browser, if one can be contrived (F1), otherwise code review only.
8. `webView.postUrl` producing a body that `request.formData()` parses.
9. The real Google account chooser and the resulting dashboard (MOB-02 success criterion 1).

### Sampling Rate

- **Per task commit:** `pnpm --filter @rentular/api test` plus, for Android tasks, `./gradlew :app:testDebugUnitTest`.
- **Per wave merge:** both of the above plus `pnpm lint`.
- **Phase gate:** full suite green, the e2e handoff scenario green, then the nine device checkpoints, then `/bm:verify-work`.

### Wave 0 Gaps

- [ ] `packages/shared/src/appHandoff.ts` plus its export from `packages/shared/src/index.ts`, so there is something testable to test.
- [ ] `apps/api/src/__tests__/appHandoff.test.ts` covering MOB-04 and MOB-07.
- [ ] `apps/api/src/__tests__/assetlinks.test.ts` covering MOB-05's static half.
- [ ] `android-app/app/src/test/java/com/rentular/app/HandoffTest.kt` covering MOB-02's Kotlin half and MOB-06.
- [ ] A cross-language SHA-256 vector shared between the two unit suites (a fixed verifier and its expected hex, asserted in both).
- [ ] A new e2e scenario in `e2e/src/` for the web half of the round trip, including a session fixture and a UA override.
- [ ] No framework install is needed. `vitest` and `junit` and Playwright are all present.

---

## Security Domain

`security_enforcement` is not set to `false` in `.planning/config.json`, so this section applies.

### Applicable ASVS Categories

| ASVS Category | Applies | Standard Control |
|---------------|---------|-----------------|
| V2 Authentication | **yes** | This phase is an authentication path. Controls: the challenge binding, the 60-second TTL, single use, and no new password surface. D-17 forbids any regression to the password path |
| V3 Session Management | **yes** | The session is issued only by NextAuth's existing JWT strategy with the existing `AUTH_SECRET`. No new session mechanism, no session fixation (the cookie is set fresh at exchange time, and `@auth/core` issues a new JWT) |
| V4 Access Control | **yes, indirectly** | The minted code carries a `user_id` and the exchange returns exactly that user. This is the hole the `bankAccounts.ts` IDOR was: never derive the user from anything the client supplies. Here the client supplies only the code and the verifier, and `user_id` comes from the row, never from the request |
| V5 Input Validation | **yes** | Zod plus explicit `^[0-9a-f]{64}$` on `code`, `verifier` and `challenge`; a closed allow-list for `provider`; no string from the client ever reaches a URL the server builds (the App Link host and path are constants) |
| V6 Cryptography | **yes** | `node:crypto` and `java.security` only. `randomBytes(32)` / `SecureRandom`, SHA-256, `timingSafeEqual`. No new key material, no hand-rolled primitive. The one hand-written routine is a hex encoder, which is not cryptographic |
| V7 Error handling and logging | **yes** | MOB-04's no-log requirement, generic refusals, `no-store` on the interstitial, `Referrer-Policy: no-referrer` |
| V13 API and web service | **yes** | Four new endpoints, all unauthenticated or session-authenticated by necessity, all rate limited |

### Known Threat Patterns for this stack

| Pattern | STRIDE | Standard Mitigation |
|---------|--------|---------------------|
| Hostile app claiming the redirect URI | Spoofing | Verified App Link (signature-bound) instead of a custom scheme, plus the verifier binding so a stolen code is inert |
| Replay of a captured handoff code | Spoofing / Elevation | 60-second TTL plus an atomic delete-on-use |
| Code leaking through a URL, history, `Referer` or an access log | Information disclosure | Fragment delivery into the app, POST body for the exchange, `no-store`, `no-referrer`, `clearHistory` |
| CSRF-induced minting of a credential by `GET` | Spoofing | The `rentular_app_handoff` cookie, which only `/start` can set |
| Open redirect through `provider` or `callbackUrl` | Tampering | Closed provider allow-list; the existing `redirect` callback already rejects off-origin URLs (`apps/web/lib/auth.ts:158`) |
| Cross-user leakage (the `bankAccounts.ts` class of bug) | Elevation | `user_id` is read from the row, never from the request. There is no handoff endpoint that takes a user id |
| Session fixation | Spoofing | NextAuth mints a fresh JWT at exchange; no pre-existing session is adopted |
| SQL injection | Tampering | Drizzle parameterised queries only, as everywhere else in the repo |
| Table growth as a denial of service | Denial of service | Per-user mint rate limit plus a sweep on every mint |
| XSS in the interstitial | Tampering | The only interpolated value is a 64-hex code already validated by construction; still, HTML-escape it and set `Content-Type` explicitly |
| Secret exposure through the keystore | Information disclosure | Fingerprints only, never passwords (D-10). Nothing in this phase reads a keystore |

---

## Assumptions Log

Every `[ASSUMED]` claim above, collected for the planner and for `/bm:discuss-phase`.

| # | Claim | Section | Risk if Wrong |
|---|-------|---------|---------------|
| A1 | There is no public API to programmatically close a Custom Tab | [RQ5](#rq5) | Low. If one exists, the trampoline is simply unnecessary work |
| A2 | Chrome's `FLAG_ACTIVITY_NEW_TASK` App Link launch lands the trampoline in the existing app task, and `CLEAR_TOP` then finishes Chrome's Custom Tab activity | [RQ5](#rq5) | **Medium-high.** If wrong, the tab stays visible behind or above the app and the UX of success criterion 1 fails. Device checkpoint |
| A3 | Android passes the URL fragment through the App Link intent and `Uri.getFragment()` returns it | [Flow step 10](#flow), [Security](#security) | **Medium-high.** If wrong, fall back to a query parameter, which puts the code in our access log on failure paths and weakens MOB-04's structural guarantee. Device checkpoint, and cheap to test |
| A4 | Chrome sometimes refuses to hand a gesture-less redirect off to an App Link | [Pitfall 2](#pitfall2), F7 | Low, because the mitigation (a visible anchor) is harmless even if the assumption is wrong |
| A5 | `next start` serves `apps/web/public/.well-known/assetlinks.json` with `Content-Type: application/json` | [RQ6](#rq6) | Medium. Detected immediately by one `curl`; two documented fallbacks |
| A6 | Caddy's ACME handling does not shadow `/.well-known/assetlinks.json` on this deployment | [RQ6](#rq6) | Medium. Detected by the same `curl`. Reasoned from "automatic HTTPS never overrides explicit configuration" plus the port-80-only HTTP-01 path, not from an explicit statement |
| A7 | Caddy on m1 routes only `/api/v1/*` to Hono, so `/api/app-handoff/*` reaches Next | [RQ6](#rq6) | **High if wrong**, and trivially checkable: `curl https://www.rentular.com/api/auth/providers` must return 200, which it does today or web Google login would not work |
| A8 | `cookies().set()` inside a Route Handler is applied to a manually constructed `NextResponse.redirect(...)` | [Code examples 2 and 4](#ex2) | Medium. The Next docs say `.set` must happen in a Route Handler or Server Function but do not spell out the interaction with a hand-built response. Covered by the e2e test; if it fails, switch to `signIn(..., { redirect: true })` and let next-auth call `redirect()` |
| A9 | `WebView.postUrl` sends `application/x-www-form-urlencoded` | [Code example 6](#ex6) | Low. If not, read the raw body and parse it, or send JSON and switch the route to `req.json()` |
| A10 | X / Twitter has no current policy prohibiting OAuth from an embedded webview | [RQ1](#rq1) | None for this design. The Custom Tab is a real browser either way |
| A11 | Meta's Android webview block took effect 2021-10-05 | [RQ1](#rq1) | None. Date only |
| A12 | Auth Tab's https redirect verification is satisfied by the same `assetlinks.json` with `delegate_permission/common.handle_all_urls` | [Alternatives](#alt-authtab) | None in this phase (Auth Tab is deferred) |
| A13 | `assetlinks.json` size limit is 64 KB or 128 KB (sources conflict) | [RQ4](#rq4) | None. The file is about 300 bytes |
| A14 | Drizzle's MySQL `.delete()` exposes `affectedRows` as `result[0].affectedRows` | [Code example 1](#ex1) | Medium, and it is the single-use gate. Must be asserted by a test against the real driver shape, not assumed. If the shape differs, read it from the `ResultSetHeader` however mysql2 actually returns it |

---

## Open Questions

Things I could not resolve and would want confirmed before or during execution.

1. **Does the resume-time claim path get built?**
   - What we know: without it, F3, F7, F8 and F10 all dead-end with the user signed into Chrome and no path forward in the app. With it, every one of them completes.
   - What is unclear: it means the verifier alone is sufficient to obtain the code, which is a wider contract than D-05 describes, even though the verifier is better protected than the code.
   - Recommendation: **build it**, as a separate `/api/app-handoff/claim` endpoint that returns the code so D-05's exchange stays exactly as locked. Get explicit sign-off, because it is the one place this research proposes to widen a locked decision.

2. **Does `FLAG_ACTIVITY_CLEAR_TOP` actually dismiss Chrome's Custom Tab here (A2)?**
   - What we know: the documented semantics say "destroys all the other activities on top of it", and this is the mechanism AppAuth has used for years.
   - What is unclear: nothing states that it applies to an activity owned by another package sitting in our task, and Custom Tab task placement has varied across Chrome versions.
   - Recommendation: device checkpoint early, before the rest of the Android work is built on it. If it fails, the next option is `MainActivity launchMode="singleTask"` (accepting the effect on `ServerSetupActivity`), and after that `AuthTabIntent`.

3. **Does the fragment survive the App Link intent (A3)?**
   - Recommendation: test it in the same device session as question 2. A one-line log of `intent.data?.fragment` settles it. Decide the query-parameter fallback up front so the plan does not stall.

4. **Three fingerprints or two?**
   - What we know: debug (what people install), upload (signs the AAB), and the Play app-signing key (what reaches devices once Play App Signing is on). D-09 says "both".
   - Recommendation: ship with debug plus upload, and add an explicit checkpoint to append the Play app-signing fingerprint from `Release > Setup > App signing` before any rollout, remembering that on Android 14 and lower devices only pick up the change on install or update.

5. **Does `assetlinks.json` get served by Next, or does it need help (A5, A6)?**
   - Recommendation: one `curl` against the deployed origin answers it. Do not pre-build a fallback; keep the decision tree in the plan and take the measurement.

6. **What is the exact shape of a Drizzle MySQL delete result in this version (A14)?**
   - Recommendation: a test against the real driver, or a quick `tsx` probe against a scratch table on a dev database. This is the single-use gate and it must not be assumed.

7. **Is `provider` worth storing at all?**
   - What we know: nothing in the consume path uses it. It is purely diagnostic.
   - Recommendation: store it. It costs 32 bytes and it is the only provider-aware element in the design, which is itself the evidence for MOB-07.

8. **Should the Android app pre-check `DomainVerificationManager` on API 31+ and skip the App Link path when the domain is unverified?**
   - What we know: it would turn F3 from "the fallback rescues it" into "we never attempt the thing that cannot work".
   - What is unclear: whether it is worth an API-level branch when the fallback already covers every API level.
   - Recommendation: out of scope for this phase. Note it as a polish item.

9. **Does the login page need a visible "signing in" state while the Custom Tab is open?**
   - The WebView stays on `/login` behind the tab. On return, the exchange navigates it away. If the user cancels, they are back on `/login` with no feedback, which is correct for F4 but might read as a dead button.
   - Recommendation: discuss with the user. If anything is added, it needs four locales.

---

## Sources

### Primary (HIGH confidence)

- `node_modules/next-auth@5.0.0-beta.30/lib/actions.js` (read directly): server-side `signIn` shape, `skipCSRFCheck`, provider id resolution, cookie copying, `redirect: false` return value.
- `node_modules/@auth/core@0.41.1/index.js` (read directly): `if (isAuthError && isRaw && !isRedirect) throw error`, and `logger.error(error)` on the throw path.
- `node_modules/@auth/core@0.41.1/lib/actions/callback/index.js` (read directly): `const credentials = body ?? {}`, the `account` object built for credentials, and the `callbacks.jwt` invocation.
- `node_modules/@auth/core@0.41.1/providers/credentials.{js,d.ts}` (read directly): the returned object and the `options` override mechanism.
- `pnpm-lock.yaml` lines 318, 332, 3056: installed `@auth/core` and `next-auth` versions.
- `https://dl.google.com/dl/android/maven2/androidx/browser/browser/group-index.xml` (fetched): `androidx.browser:browser` version list, latest stable `1.10.0`.
- `https://developer.android.com/jetpack/androidx/releases/browser`: 1.10.0 stable on 2026-03-25; Auth Tab and ephemeral-browsing changelog entries.
- `https://developer.android.com/training/app-links/configure-assetlinks`: the JSON format, "This field supports multiple fingerprints", the `keytool` command, Play App Signing guidance, and the four publishing requirements including `content-type application/json` and "without any redirects".
- `https://developer.android.com/training/app-links/verify-android-applinks`: `autoVerify`, the intent-filter criteria, the 20-second asynchronous wait, the Android-11-and-lower all-hosts rule, `pm get-app-links` / `pm verify-app-links` / `pm set-app-links`, every verification state, `DomainVerificationManager`, and the Android-15-versus-14 update-latency split.
- `https://developer.android.com/training/app-links/troubleshoot`: the redirect rules ("doesn't verify any Android App Links for your app"), uppercase signatures, the trailing-dot check, Play App Signing.
- `https://developer.android.com/guide/components/activities/tasks-and-back-stack`: `singleTop`, `singleTask`, `FLAG_ACTIVITY_NEW_TASK`, `FLAG_ACTIVITY_CLEAR_TOP`, `FLAG_ACTIVITY_SINGLE_TOP`, task affinity, and the Android-12 root-launcher back behaviour.
- `https://www.rfc-editor.org/rfc/rfc8252.html`: sections 3, 5, 6, 7.2, 8.1, 8.12 and Appendix B.2.
- `https://developers.google.com/identity/protocols/oauth2/policies`: "A developer must not direct a Google OAuth 2.0 authorization request to an embedded user-agent under the developer's control."
- `https://developers.google.com/identity/protocols/oauth2/native-app`: `disallowed_useragent`, "Custom URI schemes are no longer supported on Android and Chrome apps", loopback deprecation.
- `https://developers.googleblog.com/en/upcoming-security-changes-to-googles-oauth-20-authorization-endpoint-in-embedded-webviews/`: the block date, the error, and Custom Tabs named as the Android alternative.
- `https://nextjs.org/docs/app/api-reference/functions/cookies`: where `.set` may be called, the full option list.
- `https://developer.chrome.com/docs/android/custom-tabs/guide-get-started`: the `CustomTabsIntent.Builder` launch snippet and the "falls back to the default browser" statement.
- `https://developer.chrome.com/docs/android/custom-tabs/guide-auth-tab`: Auth Tab API, Chrome 137 requirement, result codes, Digital Asset Links for https redirects, `isAuthTabSupported`, and the Custom Tab fallback.
- `https://caddyserver.com/docs/automatic-https`: "Automatic HTTPS never overrides explicit configuration, it only augments it", the HTTP challenge port-80 requirement, redirect-route insertion order.
- `https://developer.android.com/reference/android/webkit/WebView`: `postUrl(String, byte[])` signature and description.
- This repository, read directly: `android-app/app/src/main/java/com/rentular/app/{MainActivity,ServerUrl}.kt`, `android-app/app/src/main/AndroidManifest.xml`, `android-app/app/build.gradle.kts`, `apps/web/app/(auth)/login/page.tsx`, `apps/web/lib/auth.ts`, `apps/web/middleware.ts`, `apps/web/next.config.ts`, `apps/web/Dockerfile`, `apps/api/src/routes/auth.ts`, `apps/api/src/lib/apiTokens.ts`, `apps/api/vitest.config.ts`, `apps/api/src/__tests__/i18n-completeness.test.ts`, `packages/db/src/schema/{users,apiTokens,leaseReplyTokens,bankConnections,index}.ts`, `.planning/quick/261107-rpl-tenant-reply-address/prod-ddl.sql`, `SELF-HOSTING.md`, `docker-compose.prod.yml`, `.planning/specs/webhook-caddy-verification.md`, `e2e/package.json`, `turbo.json`.

### Secondary (MEDIUM confidence)

- `https://developers.facebook.com/blog/post/2021/06/28/deprecating-support-fb-login-authentication-android-embedded-browsers/`: Meta's webview deprecation and Chrome Custom Tabs as the alternative. Returned in a localised (French) rendering; the canonical English doc page now 404s for an unauthenticated fetch.
- `https://developer.x.com/en/docs/authentication/oauth-2-0/user-context`: X's OAuth 2.0 PKCE documentation, notable for what it does **not** say about user agents.
- `https://developer.android.com/training/package-visibility`: Android 11+ package visibility, the reason not to pre-detect a browser with `resolveActivity`. Cited from knowledge of the documented behaviour rather than a fetch in this session.

### Tertiary (LOW confidence, flagged for validation)

- Stack Overflow 42530178, 33795847, 63932462, 43026166 and `issues.chromium.org/issues/332587540`: no programmatic Custom Tab close; `FLAG_ACTIVITY_CLEAR_TOP` as the accepted workaround; contradictory `FLAG_ACTIVITY_NO_HISTORY` reports. Supports A1 and A2.
- Stack Overflow 71917296 and 69936806, plus `bugzilla.mozilla.org` bugs 1463620 and 1843895: gesture-less redirects not handing off to the app; Firefox for Android Custom Tabs historically staying on the redirect URI (fixed 2023); the AppAuth interstitial workaround. Supports A4 and F8.
- Community reports on the Meta enforcement date (2021-10-05) and on `assetlinks.json` size limits (64 KB versus 128 KB). Supports A11 and A13.

---

## Metadata

**Confidence breakdown:**

- Browser and provider policy (RQ1): **HIGH** for Google and Facebook, both from first-party sources, plus RFC 8252 as the normative backing. **LOW** for X, where no current policy statement could be found; harmless because the design does not depend on it.
- NextAuth v5 API shapes (RQ2): **HIGH**. Read from the installed `next-auth@5.0.0-beta.30` and `@auth/core@0.41.1` rather than from documentation, so these are version-exact. One MEDIUM item: whether `cookies().set()` applies to a hand-built `NextResponse.redirect` (A8), which the e2e test settles.
- App Link verification lifecycle (RQ3): **HIGH**. All from `developer.android.com`, including the states, the `adb` commands and the version-dependent update latency.
- `assetlinks.json` format and multiple fingerprints (RQ4): **HIGH**. Multiple fingerprints are confirmed by Google's own sentence, which closes CONTEXT.md's RQ6 affirmatively.
- Custom Tab dismissal (RQ5): **MEDIUM**. The intent-flag semantics are HIGH from primary docs; what is MEDIUM is that those semantics apply to Chrome's activity inside our task. Device checkpoint required (A2).
- Caddy and serving (RQ6): **LOW to MEDIUM** by design. The answer is a set of commands to run rather than a conclusion, as requested. Two unverified assumptions (A5, A6) with cheap detection and documented fallbacks.
- Security analysis: **HIGH** on the threat enumeration and the parameter choices, which follow RFC 8252 and RFC 7636 norms and this repository's existing `api_tokens` precedent. One MEDIUM mechanical detail (A14, the Drizzle delete result shape) that gates the single-use property and must be tested rather than assumed.
- Test boundary: **HIGH**. Derived from reading the actual test configuration and existing test files, including the discovery that `apps/web` has no runner at all.

**Research date:** 2026-11-29
**Valid until:** 2026-12-29 for the Android and Google platform material (stable, slow moving). **2026-12-13 for the NextAuth material**, because `next-auth@5.0.0-beta.x` is a moving target: `apps/web/package.json` declares `^5.0.0-beta.25` and the lockfile currently resolves `beta.30`, so a `pnpm update` can change the API shapes above. If `next-auth` is upgraded, re-read `node_modules/next-auth/lib/actions.js` before trusting [Code examples 1 to 4](#examples).
