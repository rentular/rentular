# Phase 12 deferred items

Out-of-scope discoveries logged during execution. Not fixed by the plan that
found them.

## From Plan 01

- `.env.production.example` lines 115 to 117 still list `STRIPE_PRICE_STARTER`,
  `STRIPE_PRICE_STANDARD` and `STRIPE_PRICE_PROFESSIONAL`. Plan 01 only had
  `.env.example` in scope and Plan 04 only checks `apps/api/src`, so nothing in
  the phase currently cleans this file. Found during Task 2. Worth folding into
  Plan 04 or Plan 12 so the self-hosting docs and the production template name
  the same two price ids as the code.
