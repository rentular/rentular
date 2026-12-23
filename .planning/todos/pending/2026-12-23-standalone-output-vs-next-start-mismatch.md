---
created: 2026-12-23T00:00:00.000Z
title: apps/web declares output standalone while production starts with next start
area: deploy
files:
  - apps/web/next.config.ts
  - SELF-HOSTING.md
  - e2e/run-local.sh
---

## Problem

`apps/web/next.config.ts` declares `output: "standalone"`. The documented production
start on m1, in the PM2 configuration, is `next start`. Next itself prints
`"next start" does not work with "output: standalone" configuration` when you do both.

Found on 2026-12-23 by the phase 13 plan 04 executor, which was measuring how the
Digital Asset Links statement is served. It could not take one honest measurement,
because the answer depends on which start mode runs, so it measured both. Both served
the file correctly, which is why nothing is broken today.

A second symptom turned up during the phase 13 wave 2 verification build. On a rebuild,
`next build` warns:

```
Failed to copy traced files for .next/server/app/(marketing)/page.js
ENOENT: .next/server/app/(marketing)/page_client-reference-manifest.js
```

That file is in the standalone output path, and the route it names has nothing to do
with phase 13, so it predates today's work.

## Why it matters

Three paths run the web app and they are not all the same build mode:

- **m1 production**: PM2, `next start`, the mode Next says is unsupported with this config.
- **Docker and self-hosting**: the standalone server, the mode the config is actually for.
- **e2e**: `e2e/run-local.sh`, also the standalone path.

So production runs the combination the framework warns about, while the tests and the
self-hosted path run the other one. A difference in behaviour between them would show up
in production and not in e2e, which is the wrong way round.

The copy warning says the standalone artifact is not reliably complete in this monorepo,
which matters for anyone self-hosting from Docker.

## Approach

Decide which mode production is actually meant to use, then make the config and the
start command agree.

- If m1 keeps `next start`, drop `output: "standalone"` from the config and give the
  Docker path its own config or build argument.
- If m1 should move to the standalone server, change the PM2 start command and fix the
  traced file copy first, because the warning above means the artifact is incomplete.

Either way the e2e harness should run whichever mode production runs, otherwise it is
not testing the deployment.

## Not urgent

Nothing is broken today and static files serve correctly in both modes, verified. This
is a latent mismatch, not a live fault. It is worth fixing before anyone relies on the
Docker image, and before a Next upgrade makes the unsupported combination actually fail.
