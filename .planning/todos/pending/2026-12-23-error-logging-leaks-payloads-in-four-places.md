---
created: 2026-12-23T00:00:00.000Z
title: Logging an error object whole leaks payloads, and it is now four places not one
area: api
files:
  - apps/api/src/lib/communicationLog.ts
  - apps/api/src/routes/bankConnections.ts
  - apps/web/lib/appHandoffStore.ts
  - apps/api/src/lib/email.ts
---

## Problem

This is the same defect as [logCommunication prints the whole DB error](2026-12-22-communication-log-prints-the-whole-db-error.md),
found three more times since that one was written. One instance is a style question.
Four instances in four unrelated subsystems is a missing rule.

What each one puts in a log when it fires:

1. **`communicationLog.ts`**, the original. A failed insert prints the statement
   parameters, which for that insert is the whole row: recipient name, recipient
   email, subject and body. Written up in full in the linked todo.

2. **`bankConnections.ts`**, four catch blocks, found by the phase 12 plan 08
   executor. A Ponto or GoCardless error carries the bearer token at
   `err.response.request.options.headers`. This one is a credential in a log file,
   not a payload, which makes it the most serious of the four.

3. **`appHandoffStore.ts`**, found by the phase 13 plan 05 executor while proving the
   duplicate-key race against a real MariaDB 11. The mysql2 driver puts the challenge
   value into the error message itself. The challenge is not a secret, but the lesson
   is: you cannot reason about what a driver chose to put in a message, so an error
   object is never safe to print whole. The plan 05 code prints an error name or a
   user id instead, and that is pinned by a test rather than left to convention. It is
   listed here as the proof, not as a fix needed.

4. **`email.ts`**, not yet confirmed. The linked todo already asks whether it has the
   same shape, since it logs the SMTP host per owner. Still open.

## Why this is one todo and not three

The fix for each site in isolation is a one line change, which is exactly why it keeps
being deferred as a style nit. The fix for the class is a rule the codebase can hold:
one shared helper that reduces an unknown error to a coarse code, plus something that
stops the next instance landing.

## Approach

1. Lift the `coarseCode(err)` helper out of `apps/api/src/scripts/fireAlarmReminder.ts`
   into a shared module. It returns the error's `code` when it is a string of capitals,
   digits and underscores, and `UNKNOWN` otherwise.

2. While lifting it, fix the operability gap plan 05 found: mysql2 errors have
   `name === "Error"`, so a log line reads `[AppHandoff] return failed: Error` and
   carries no information at all. The coarse `code` is what makes these findable, so
   the helper should prefer it and the call sites should print it.

3. Apply it to the four sites above, keeping the row id or user id, which is safe and
   is what makes the record findable afterwards.

4. Add a lint rule or a test that fails when a `console.error` in the API passes a bare
   caught error as an argument. Without that step this todo gets written a fifth time.

## Note on scope

`bankConnections.ts` is the one with a credential in it. If this is split, do that site
first and on its own, because it is the only one of the four where the leak is a secret
rather than data.
