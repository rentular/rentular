---
created: 2026-11-29T00:00:00.000Z
title: bootstrap.ts shells out to drizzle-kit push, which is banned everywhere else
area: api
files:
  - apps/api/src/scripts/bootstrap.ts
---

## Problem

`apps/api/src/scripts/bootstrap.ts` lines 75 to 88 shell out to `drizzle-kit push`.

The standing project rule is that `drizzle-kit push` is never run: it throws
`TypeError: reading 'checkConstraint'` while introspecting this MariaDB, and
`db:generate` replays a stale 0000 baseline with phantom `CREATE TABLE` statements
against tables that already exist. Schema changes are hand-written additive DDL in
`packages/db/sql/`, applied by the operator on m1 after a backup.

The one sanctioned exception is the `e2e` harness (`e2e/run-local.sh:93`,
`e2e/scripts/container-run.sh:24`), which builds a throwaway tmpfs container.
`bootstrap.ts` is not that exception.

## Why it matters

It sits in the repository looking sanctioned. The phase 11.1 pattern mapper went
looking for a script convention to copy, found `bootstrap.ts` first, and had to be
told explicitly not to model on it. Anyone running it against a real database hits
the `checkConstraint` crash at best, and at worst pushes a stale baseline.

The risk is a person or an agent reading it as the house pattern, not the script
being run deliberately.

## Approach

Decide what the script is for. If it is only ever used against a throwaway database,
say so in a header comment naming the rule and the exception, and make it refuse to
run when the target host is not local. If it is dead, delete it.

Either way the file should not be the first thing a reader finds when looking for how
this project creates schema.
