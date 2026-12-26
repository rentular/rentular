---
phase: 13
kind: review-fix
date: 2026-12-26
findings_addressed: 4
findings_total: 5
---

# Phase 13: review findings closed

All four actionable findings from `13-REVIEW.md` are fixed and committed. The
fifth, the set-aside group, is unchanged and still set aside.

| Finding | Severity | Commit | State |
| --- | --- | --- | --- |
| CR-01 lure releases a session on one tap | blocker | `9814831` | narrowed, not closed; see below |
| WR-02 replayed /return kills a delivered code | warning | `35013dc` | closed |
| WR-03 any app can abort an in-flight sign-in | warning | `3655621` | closed |
| WR-04 limiters key on caller-chosen headers | warning | `5bf78ba` | closed |

## CR-01, stated honestly

The pairing code raises the lure from one tap to "tap and type what the attacker
told you". It does not close it. The code is derived from the challenge, and in
a lure the attacker chose the challenge, so they can compute what their own link
expects.

What is fixed:

- A bare one-tap lure. A victim with no pending handoff has nothing to type.
- A concurrent lure. A victim who really did tap sign-in reads a different code
  from their app and the confirm is refused.
- The copy, in all four languages, tells the user nobody should ever send them
  this code or ask for it, which is the only thing a shared value can do about
  the remaining case.

What is not fixed: a lure carrying the code, followed by someone who never opens
the app. Closing that needs the typed code to SELECT the handoff rather than
authenticate it, which is the device authorization grant shape. Filed as
`.planning/todos/pending/2026-12-26-handoff-confirm-should-select-the-row-not-authenticate-it.md`,
with the note that `app-handoff-codes.sql` is still unapplied on m1, so the
table can change cheaply until phase 13 deploys.

## The sequencing correction this forces

`ROADMAP.md` called MOB-05 and plan 13-12 "polish, not a gate" and 13-10's
fingerprints "optional". The review showed that is wrong and the roadmap now
says so. With `sha256_cert_fingerprints` empty, App Link verification fails on
every build, so every sign-in takes the fallback leg, which is the leg the lure
lives on. The fingerprints are what keeps the happy path off it, so they gate
the phase, and 13-09 must not deploy the server without them being next.

## Verification

- 1922 tests in the API suite, 120 files. 47 in the handoff file, up from 40.
- 57 Kotlin JVM tests, up from 52. `assembleDebug` clean. No APK committed.
- `tsc --noEmit` clean for the API, the web app and the e2e harness.
- `next build` clean, all five `/api/app-handoff/*` routes and all three `/app/*`
  pages present in the output.
- 25 handoff e2e scenarios against the throwaway stack, 0 failed, including two
  new ones: a wrong pairing code is refused without burning the attempt, and a
  replayed `/return` changes nothing and leaves the first code working.
- Mutation checked, not just green: reverting the limiter to the leftmost
  forwarded hop fails WR-04's test, and dropping the stage check fails WR-02's
  e2e scenario with "expected 303, got 200".
- No em-dash or en-dash in any changed file. No `Co-Authored-By` in any commit.

One e2e failure during this work was traced to a web build made with placeholder
environment values, which bakes a wrong `NEXT_PUBLIC_API_URL` into the client
bundle and breaks every client-side fetch. It was not a code regression: the same
test passes on clean main and on this work once built properly. Worth
remembering, because `E2E_SKIP_BUILD=1` after such a build looks like a
behavioural failure.

## Still open on this phase

Waves 4 to 7 are operator and device work and none of it has run: 13-09 (apply
the DDL on m1 and deploy), 13-10 (version bump and APK on the Mac holding the
signing key, now including the fingerprints and the pairing panel), 13-11 (device
verification, the gate for MOB-02), 13-12 (fingerprints live).

Two things the device pass should now also check, because no emulator ran here:
the pairing panel appears when the app comes forward during a handoff and clears
when the handoff ends or is cancelled, and whether removing the forgeable
CHANGE_SERVER branches breaks the long-press shortcut.
