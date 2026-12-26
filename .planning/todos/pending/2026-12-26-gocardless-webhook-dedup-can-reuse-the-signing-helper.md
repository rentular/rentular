---
created: 2026-12-26T00:00:00.000Z
title: GoCardless webhook dedup still checks-then-acts, and phase 14 now has the helper that fixes it
area: api
files:
  - apps/api/src/routes/webhooks.ts
  - apps/api/src/routes/holosignWebhook.ts
---

## Problem

`CONCERNS.md` records a TOCTOU race in the GoCardless webhook receiver: `processEvent`
checks `webhookEvents` for an existing row, then inserts in a separate statement, so two
simultaneous deliveries of the same event both pass the check before either insert lands.
Its recommended fix is a UNIQUE constraint plus catching `ER_DUP_ENTRY` in place of
check-then-act.

Half of that fix has been in place since phase 02: `webhookEvents.eventId` already carries
`.notNull().unique()` in `packages/db/src/schema/webhookEvents.ts`. So the duplicate insert
does not actually succeed. It throws, and `webhooks.ts` swallows it into a generic
`console.error(...)` that reads as a processing failure rather than as the benign duplicate
it is. The event is not double-processed, but the log is misleading and any retry logic
reading that error cannot tell a duplicate from a real fault.

Phase 14 wrote the missing half. `apps/api/src/routes/holosignWebhook.ts` (plan 14-13)
inserts first and classifies the failure with a small helper that recognises a duplicate
key across the shapes mysql2 actually produces:

- `e.code === "ER_DUP_ENTRY"`
- `e.code === "ER_DUP_KEY"`
- `e.errno === 1062`

That three-way check matters: mysql2 surfaces the same condition differently depending on
where it is raised, and a single-property check misses cases.

## Why it is worth doing

Two webhook receivers in the same codebase now handle the identical condition in two
different ways, and the older one is the wrong one. That is the shape of defect this repo
has been bitten by before (see the four-places logging todo): one subsystem gets a correct
pattern, the others keep the old one, and nobody notices until a second instance of the
service exists.

## Fix approach

Lift the duplicate-key predicate out of `holosignWebhook.ts` into a shared place (it is
about six lines and currently carries a comment apologising for not being shared), then
rewrite `webhooks.ts` to insert first and treat a recognised duplicate as
`{ received: true, duplicate: true }` rather than an error. Keep the log line, but say
"duplicate delivery" rather than printing a failure.

Not done inside phase 14 because the GoCardless receiver is a different subsystem with its
own tests, and phase 14 had no reason to touch it.
