# Phase 13: Google sign-in inside the Android app - Context

**Gathered:** 2026-11-29 (from a working session in which the root cause was read out of the code, not assumed)
**Status:** Ready for planning

<domain>
## Phase Boundary

A landlord using the Rentular Android app against the canonical origin can sign in with their Google account and end up signed in **to the app itself**, not merely to Chrome on the same phone.

Today the login page hides the Google, Facebook and Twitter buttons whenever the user agent contains `RentularApp`, and shows a hint telling the user to use email and password instead. That hiding is deliberate and currently correct: all three social paths are broken inside a WebView. This phase makes the Google path genuinely work and then un-hides it, on canonical origins only.

In scope: the Custom Tab OAuth leg, the handoff that carries the resulting session back into the WebView, the App Link that routes it there, the `assetlinks.json` that makes the App Link verifiable, the handoff-code table and its DDL, the login page gating change, and the Android manifest and dependency changes.

Out of scope: native Google Sign-In through Credential Manager (see D-15, recorded as a later UX upgrade, not a replacement); the Play Store release itself; iOS; replacing the WebView with native screens; the separate Android download-button defect (`DownloadManager` cannot handle `blob:`); enterprise SSO.
</domain>

<decisions>
## Implementation Decisions

### Root cause (verified in the code, not inferred)

- **D-01:** Three independent causes stack up, and a fix that addresses only one of them does not work:
  1. Google answers `403 disallowed_useragent` for OAuth from an embedded WebView. Policy since 2016, no opt-out flag.
  2. `MainActivity.shouldOverrideUrlLoading` (`android-app/app/src/main/java/com/rentular/app/MainActivity.kt:140`) keeps only same-origin URLs in the WebView and fires `ACTION_VIEW` for everything else, so `accounts.google.com` leaves the app for the default browser.
  3. `AndroidManifest.xml` declares only a LAUNCHER intent filter, and there is no `apps/web/public/.well-known/assetlinks.json`, so nothing can route the OAuth callback back into the app.
- **D-02:** The current hiding of the buttons (`apps/web/app/(auth)/login/page.tsx:40` sets `isApp` from the UA; `:253` gates the social block on `!isApp`) is not a bug to delete. It is the correct behaviour for every origin this phase does not fix, and it stays in place for those.

### The handoff, which is the heart of the phase

- **D-03:** **A Chrome Custom Tab shares Chrome's cookie jar, not the WebView's.** A session established in the Custom Tab therefore does *not* sign the WebView in. Any plan that assumes the session cookie somehow transfers is wrong, and this is the single most likely way to get this phase wrong. An explicit handoff is mandatory.
- **D-04:** The OAuth leg runs in a Chrome Custom Tab (`androidx.browser`, a new dependency: the app currently has only core-ktx, appcompat, swiperefreshlayout and webkit). Not in the WebView (D-01.1) and not via a bare `ACTION_VIEW` to the default browser, because a Custom Tab keeps the app in the foreground task and can be dismissed when the handoff returns.
- **D-05:** Handoff shape: the app generates a random verifier, sends only `S256(verifier)` as a challenge when it opens the Custom Tab. After NextAuth's normal provider flow completes in the tab, the server mints a single-use code bound to that challenge and to the authenticated user, and redirects to an App Link carrying the code. The app receives the code, then loads a WebView URL carrying code plus verifier. The server recomputes `S256(verifier)`, compares it to the stored challenge, consumes the code, and issues the session. PKCE-shaped on purpose: the code travels through a URL, so possession of the code alone must not be enough.
- **D-06:** The session is issued by a **new NextAuth Credentials provider** (working name `app-handoff`) which verifies and consumes the code. Do not hand-forge a JWT and do not hand-write the session cookie. Letting NextAuth set the cookie reuses the existing JWT strategy and the email-canonical `jwt` callback in `apps/web/lib/auth.ts`, which is what makes MOB-03 (same account as the web Google login and as an email/password login) fall out for free rather than needing its own code.
- **D-07:** The challenge has to survive a round trip out to Google and back, so the planner must decide where it is parked across the redirect (a cookie set on the handoff-initiating page is the obvious candidate; the OAuth `state` parameter belongs to NextAuth and should not be hijacked). Flagged for research, not pre-decided.

### Return path and its security

- **D-08:** The return path is a **verified Android App Link** on the canonical origin, not a custom scheme such as `rentular://`. App Links are verified by Google against `assetlinks.json`, so no other installed app can claim the URL. A custom scheme can be registered by any app on the device, and the handoff code is a bearer credential for a full session, so an intercepted code is an account takeover. This codebase has already shipped one cross-landlord IDOR (`bankAccounts.ts`, fixed in `431f8c2`); it does not need a second authorization hole introduced by convenience.
- **D-09:** `assetlinks.json` is served from `apps/web/public/.well-known/assetlinks.json` (Next.js serves `public/` at the root) as `application/json` over https. It must list **both** signing-key SHA-256 fingerprints: the debug keystore, because per project memory the DEBUG build is the one people actually install, and the Play app-signing key once anything is on Play. Caddy's own use of `/.well-known` for ACME must be checked so it does not shadow the path.
- **D-10:** Obtaining those fingerprints is a **human checkpoint**. The debug keystore lives on jnuyens' Mac and the upload key in `~/.rentular` with its password root-only in `/etc/rentular`. Claude has neither and must not ask for the password. The operator runs `keytool` and pastes back only the SHA-256 fingerprints, which are not secrets.
- **D-11:** The handoff code is single-use, expires 60 seconds after it is minted, is deleted the moment it is consumed, and expired rows are swept. It appears in **no** log line, not in a success message and not in an error. Four properties, all load-bearing, all separately testable.

### Schema

- **D-12:** The handoff codes need a new table. Hand-written additive DDL only, applied by the operator on m1 after a backup, per the standing project rule (D-30 in the earlier phase: the live MariaDB is changed by the operator, never by Claude). **Do not run `drizzle-kit push` or `db:generate` anywhere**: `db:push` throws `TypeError: reading 'checkConstraint'` on this MariaDB and `db:generate` replays a stale 0000 baseline.

### Where the buttons appear

- **D-13:** Social buttons show inside the app only when `ServerUrl.isCanonical(origin)` is true. `ServerUrl.normalize` accepts any https origin, so self-hosted installs are a first-class case, and they cannot verify an App Link against a domain they do not own. They keep the existing email-and-password hint, and no App Link is attempted.
- **D-14:** The web app is origin-agnostic and cannot tell on its own whether it is the canonical deployment. The default approach is for the app to add a second UA token (for example `RentularAppLinks/1`) only when `isCanonical(origin)` is true, and for the login page to require both tokens before showing the social block. A spoofed token only reveals a button; the handoff itself is cryptographically gated, so this is not a security boundary. The planner may choose a cleaner signal, but must not make the web app guess.
- **D-15:** Facebook and Twitter ride the same provider-agnostic handoff with no provider-specific code. Their providers are only registered server side when their env credentials are set (`apps/web/lib/auth.ts:25` and `:35`), but **the login page renders all three buttons unconditionally today**, so an unconfigured provider currently shows a button that cannot work. There is no existing hiding mechanism to inherit. The fix is one data-driven filter against `/api/auth/providers`, which also corrects that pre-existing web defect.

### Rejected and deferred

- **D-16:** **Rejected for this phase:** native Google Sign-In via Credential Manager with server-side ID token verification (`jose` is already a dependency in `apps/api`). Better UX, one tap, no browser chrome. Rejected because it is Google-only, so Facebook and Twitter would stay hidden and the in-app login screen would be inconsistent; it needs an Android OAuth client in Google Cloud Console keyed to the same signing fingerprints; and it still needs a way to set the WebView session cookie, so it does not remove the handoff work, it only changes what precedes it. Recorded as a UX upgrade that can sit on top of this phase later.
- **D-17:** Email and password must keep working exactly as now, including for an account that has only ever used Google. Verified: `apps/api/src/routes/auth.ts:77` looks the user up by email with no `passwordHash` guard and `:126` writes a fresh hash, so Forgot password already sets a password on a Google-only account. The settings change-password route at `:228` requires a current password and is not that path. Nothing in this phase may regress it.

### Verification reality

- **D-18:** Claude cannot verify MOB-02 or MOB-05 end to end. App Link verification and the Custom Tab round trip need a real device or emulator and an installed APK. Both are human checkpoints. `adb shell pm get-app-links <pkg>` is the check for verification status.
- **D-19:** Shipping the fix needs an APK rebuild on jnuyens' Mac with the same debug key and a bumped `versionCode`, per project memory. The phase cannot produce the installable artifact itself, so that is a checkpoint, and the plan must not claim the feature is live before it.

### Handoff mechanism, resolved 2026-11-29 after research

These decisions were taken by the owner after `13-RESEARCH.md` landed. Where they conflict with D-05 or D-08 above, these win.

- **D-20:** The **claim path is load-bearing** and the App Link is only an accelerator. The app opens the Custom Tab, then polls `POST /api/app-handoff/claim` with its verifier. When the OAuth leg finishes, the server holds a pending session bound to the challenge; the poll returns the code; the app exchanges it. The consequence that decided it: **the code never appears in a URL at all**, so App Link interception, `Referer` leakage, WebView history and the Caddy access log all stop being attack surface rather than being mitigated.
- **D-21:** The verified App Link stays in scope, but purely to dismiss the Custom Tab promptly and make the flow feel instant. **Sign-in must work correctly when App Link verification never succeeds.** That takes three things we do not control off the critical path: the keystore fingerprints (behind a Mac and a root-only password file), whether Caddy shadows `/.well-known`, and Android's asynchronous per-OEM verification on a fresh install. The plan must prove the feature with the App Link deliberately broken.
- **D-22:** Therefore **MOB-05 is reclassified from a release gate to follow-on polish.** It is still a success criterion, but failing it degrades the experience rather than the function, and it must not block the phase. Success criterion 1 must hold with App Link verification absent.
- **D-23:** The verifier is a device-held secret and the only credential on the claim leg. It is never placed in a URL, travels only in POST bodies over TLS, lives in app-private storage, and is cleared when the flow completes or is abandoned. Claim window 10 minutes to match the challenge cookie, single use, rate limited. The research's recommended parameters stand otherwise: 32-byte verifier as 64-char hex, challenge `sha256hex(verifier)`, code hashed at rest in `char(64)` with a unique index and no pepper, 60s code TTL, burn before the expiry and challenge checks so any touch kills the row, `timingSafeEqual` on the comparison.
- **D-24:** D-05's exchange leg is unchanged and still PKCE-shaped. What changed is only how the code reaches the app. D-08's refusal of a custom scheme also stands unchanged for anything URL-borne, and is now moot for correctness rather than load-bearing.
- **D-25:** The WebView hop is a `postUrl` with `code` and `verifier` in the body, not a URL with query parameters. This is what makes MOB-04's "appears in no log line" a structural property of the design instead of a discipline rule someone has to remember.
- **D-26:** D-09 undercounted: `assetlinks.json` carries **three** SHA-256 fingerprints, not two. Debug, upload, and the Play app-signing key, which is the one that actually reaches devices. It must also declare only `www.rentular.com`: per Google's own troubleshooting guidance an apex-to-www redirect makes Android verify nothing.
- **D-27:** The Google OAuth client stays a **Web** client. No Google Cloud Console change is needed, and nobody has to create an Android OAuth client or register a SHA-1 there.
- **D-28:** `apps/web` has no test runner. Pure handoff logic therefore lives in `packages/shared` and is tested from `apps/api`'s vitest; `Handoff.kt` stays plain Kotlin on `java.security` so it runs as a JVM unit test like `ServerUrl`; the web half of the round trip is automatable in the existing Playwright `e2e` package with no device.


### Corrections and scoped exceptions, 2026-11-29

- **D-29:** D-15 above originally claimed an unconfigured provider's button was already hidden. That was wrong, and the sentence is corrected in place. The buttons render unconditionally on the web, so clicking an unconfigured one fails. The provider filter this phase adds is therefore a small, deliberate behaviour change on the web as well as in the app.
- **D-30:** The "never run `drizzle-kit push`" rule is scoped to developer machines and to anything that can reach the live `rentular` database. The `e2e` harness already builds its schema with `drizzle-kit push --force` against its own throwaway tmpfs MariaDB container (`e2e/run-local.sh:93`, `e2e/scripts/container-run.sh:24`), it predates this phase, and it works. Plan 13-08 runs that harness unchanged. Production receives only the hand-written SQL, applied by the operator. Do not rewrite the e2e schema bootstrap as part of this phase.


### Lure attack and the hybrid delivery, resolved 2026-11-29 after planning

The planner found an attack that was not known when D-20 was taken, so D-20 and D-21 are revised. Where these conflict with D-20, D-21 or D-22, these win.

- **D-31:** The attack, which is real and intrinsic to claim-primary delivery: an attacker generates their own verifier, lures the victim to the start endpoint carrying the attacker's challenge, the victim's browser passes through Google silently because the victim is already signed in, the server mints a pending handoff bound to the attacker's challenge and the victim's account, and the attacker's poll collects the victim's session. One click by the victim, no malware and no device access. It does not exist when delivery goes to the device, because the attacker does not control the device.
- **D-32:** **Delivery is hybrid.** The verified App Link is tried first and is the normal path: no confirm tap and no lure exposure, because the code reaches the device the attacker does not hold. The claim path survives as the **fallback** for the cases the App Link cannot cover (verification not yet complete on a fresh install, verification denied or failed, no Chrome or a non-Chrome Custom Tabs provider, process death), and **only the fallback leg requires the confirm tap**. The confirm page names the account and warns against links received from others, the tap is a same-origin POST guarded by the `SameSite=Lax` parked cookie, and the page is not frameable.
- **D-33:** **MOB-05 remains polish, not a gate.** This is the property that made the hybrid acceptable rather than a retreat to the research's original recommendation: when App Link verification never succeeds, sign-in still completes through the fallback. The plan must still prove success criterion 1 with verification deliberately denied, now through the fallback path including its tap. The device checkpoint must exercise **both** paths: App Link verified, and App Link denied.
- **D-34:** Consequence for the success criteria: criterion 1 reads "the tab closes and the app lands on the dashboard signed in" for the App Link path, and "after one confirm tap" for the fallback path. Both must hold. The extra tap is not acceptable on the normal path.

</decisions>

<canonical_refs>
## Canonical References

- `android-app/app/src/main/java/com/rentular/app/MainActivity.kt` (WebView setup at :124, `shouldOverrideUrlLoading` at :140, UA token at :132, download listener at :195)
- `android-app/app/src/main/java/com/rentular/app/ServerUrl.kt` (`normalize`, `isCanonical`, `CANONICAL_ORIGIN`, `isInApp`)
- `android-app/app/src/main/AndroidManifest.xml` (only a LAUNCHER intent filter today)
- `android-app/app/build.gradle.kts` (dependency block at :97)
- `apps/web/app/(auth)/login/page.tsx` (`isApp` at :40, social block gate at :253, `appLoginHint` at :246)
- `apps/web/lib/auth.ts` (providers at :15/:25/:35, Credentials at :44, DrizzleAdapter and JWT strategy at :81)
- `apps/api/src/routes/auth.ts` (`/forgot-password` at :77, `/reset-password` at :126, `/change-password` at :228)
- `apps/web/messages/{en,nl,fr,de}/common.json` (`auth.appLoginHint`)
- Project rules: `.planning/STATE.md` Decisions section; the stale-Drizzle-baseline rule; operator-applied DDL on m1
</canonical_refs>

<research_questions>
## Open questions for research

1. Current Google policy on OAuth from a Chrome Custom Tab (expected: allowed and recommended, unlike embedded WebViews). Confirm, and confirm the same for Facebook and Twitter/X.
2. NextAuth v5 mechanics: adding a Credentials provider that is reachable only by the handoff and not offered as a visible sign-in option; and where to park the challenge so it survives the redirect out to Google and back (D-07).
3. Android App Link verification on Android 12+: `autoVerify`, the domain verification lifecycle and retry behaviour, and how to confirm status on a device.
4. Whether Caddy's ACME handling shadows `/.well-known/assetlinks.json` on this deployment, and the required content type.
5. Dismissing or backgrounding the Custom Tab when the App Link brings `MainActivity` (which is `launchMode="singleTop"`) to the front.
6. Whether `assetlinks.json` can carry multiple fingerprints for one package (expected yes) so the debug and Play keys coexist.
</research_questions>
