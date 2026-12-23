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

## From Plan 08

- `apps/api/src/routes/bankConnections.ts` logs whole error objects in several
  pre-existing catch blocks: `POST / error`, `/callback exchange error`,
  `GET /:id error` and the `revokeAccess failed` warning. A Ponto client error
  carries the bearer token in `err.response.request.options.headers`, which is
  the leak shape the project rules call out, and these lines put it in the log.
  Plan 08 did not touch them (its own billing catches log `.message` only), so
  fixing them was out of scope. Found during Task 1. Small, mechanical fix:
  replace `err` with `(err as Error).message` in those four calls. The same
  pattern is worth grepping for across `routes/` and `lib/pontoConnect.ts`.
