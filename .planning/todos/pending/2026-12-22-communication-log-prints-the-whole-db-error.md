---
created: 2026-12-22T00:00:00.000Z
title: logCommunication prints the whole DB error, which carries tenant data
area: api
files:
  - apps/api/src/lib/communicationLog.ts
---

## Problem

`logCommunication` and `markCommunication` in `apps/api/src/lib/communicationLog.ts`
both swallow their own database error and print it whole:

```ts
console.error("[Communications] failed to log message:", err);
console.error(`[Communications] failed to update ${id}:`, err);
```

A Drizzle insert error carries the statement's parameters. For the insert that is
the full row: `recipientName`, `recipientEmail`, `subject` and `body`. So a single
failed insert prints a tenant's name, their email address and the whole message body
to stdout.

Found on 2026-12-22 while writing `apps/api/src/scripts/fireAlarmReminder.ts` (quick
task 261222-iad). That script is run by hand on m1, a shared box, and its output gets
pasted into chat, so it was written to print counts, owner ids and language codes and
nothing else. This one `console.error`, two frames below it, defeats that for the one
case where it fires.

**Accepted for the 2026-12-23 run.** It only fires when the communications insert or
update itself fails, the script was shipped the same day it was needed, and fixing it
means editing a module every send path in the app goes through, which was out of
scope for a one-off script. Recorded here rather than fixed.

## Why it is still worth fixing

The blast radius is not limited to that script. Every queued and direct send in the
app goes through `sendEmailLogged` and `sendWhatsAppLogged`, so the same line can put
a tenant's name, address and message body into the API log on any send, on any day,
whenever the database hiccups. The API log is not held to the standard the operator
scripts are held to, and nothing says it should not be.

It also hides a real failure mode. When the insert fails the mail still goes out, with
no `sent` row behind it, so the campaign skip in `fireAlarmReminder.ts` will mail that
tenant a second time on a rerun (T-iad-08 in the plan's threat register, also
accepted). The operator cannot tell that happened from the counts, only from a log
line they were told not to read.

## Approach

Print the coarse shape and not the payload. `fireAlarmReminder.ts` has a
`coarseCode(err)` helper that returns the error's `code` when it is a string of
capitals, digits and underscores, and `UNKNOWN` otherwise; lift that into a shared
place and use it in both handlers, keeping the communications row id, which is safe
and is what makes the row findable.

Check whether `lib/email.ts` has the same shape before closing this: it logs the SMTP
host per owner, which is a smaller leak but the same question.
