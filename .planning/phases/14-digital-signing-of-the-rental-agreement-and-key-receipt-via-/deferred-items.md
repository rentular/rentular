## From plan 14-05

- `apps/api/src/__tests__/i18n-completeness.test.ts` does not satisfy
  `prettier --check` on the code that predates this phase. Running
  `prettier --write` over the whole file reformats 18 hunks in the
  communications, bankConnections and billing describe blocks, which is
  outside this plan's scope. Only the new signing block was formatted.
  A repo-wide `pnpm format` pass would close it.
