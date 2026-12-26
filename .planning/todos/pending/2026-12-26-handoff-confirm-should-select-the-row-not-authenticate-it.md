# The handoff confirmation should select the row, not authenticate it

Filed 2026-12-26, out of the CR-01 fix in phase 13.

## What is still open

The pairing code shipped in `9814831` narrows the D-31 lure but does not close
it. The code is derived from the challenge, and in a lure the attacker chose the
challenge, so the attacker can compute what their own link expects. What is
fixed: a bare one-tap lure, because a victim with no pending handoff has nothing
to type and a victim with one reads a different code. What is not fixed: a lure
that also says "enter 8D02", on someone who follows it without opening the app.

No value derived from the attacker's own material can fix this, because the
attacker controls both ends of their own handoff. Deriving the code from the
verifier instead does not help either: they own that too.

## The shape that does close it

The device authorization grant. Let the typed code SELECT the handoff rather
than authenticate it:

1. The app registers its challenge with the server before opening the browser,
   and gets back a short user code.
2. The app shows that code.
3. The user signs in and types the code.
4. The server finds the handoff BY that code and releases it.

Then confirming always confirms the handoff belonging to the device the user is
holding, and the attacker's handoff is never confirmed by anyone. The parked
cookie stops carrying the challenge on the fallback leg, which also retires the
stage marker added for WR-02.

## Why now is cheap and later is not

`packages/db/sql/app-handoff-codes.sql` is NOT applied on m1 yet, so the table
can still gain a user-code column without a migration against live rows. Once
phase 13 is deployed that stops being true.

It does reorder the state machine: today the row is created at /return by
`mintLinkCode`, and a device flow creates it at registration instead. That
touches 13-01, 13-02, 13-05 and 13-07, plus the e2e suite. It is not a small
change, which is why it was filed rather than folded into the review fixes.

## Also worth deciding at the same time

Whether the fallback leg should exist at all once the App Link fingerprints are
live (13-12). If verification works on every shipped build, the fallback only
serves devices where it cannot, and the simplest answer to a leg that is hard to
make safe is not to have one.
