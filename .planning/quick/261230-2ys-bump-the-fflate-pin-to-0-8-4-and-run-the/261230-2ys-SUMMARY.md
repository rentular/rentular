---
phase: quick-261230-2ys
plan: 01
subsystem: api-dependencies
tags: [security, dependencies, fflate, GHSA-px8p-9vwx-vf98, health-index]
requires:
  - "apps/api/package.json exact-pin convention"
  - "scripts/check-pinned-deps.mjs isExactPin regex"
provides:
  - "fflate 0.8.4 as the only installed copy in the repo"
  - "GHSA-px8p-9vwx-vf98 closed for extractStatbelCpiText() at repo level"
affects:
  - "apps/api/src/services/healthIndex.ts (consumer, unmodified)"
  - "pdfkit@0.20.2 and png-js@2.0.0 transitive resolutions"
tech-stack:
  added: []
  patterns:
    - "exact pin bumped only through a recorded task, never from the weekly cron"
key-files:
  created: []
  modified:
    - apps/api/package.json
    - pnpm-lock.yaml
decisions:
  - "Bumped to 0.8.4 rather than the minimum patched 0.8.3, so the transitive pdfkit copy (already 0.8.3) collapses into the same resolution instead of leaving two"
  - "Did not run pnpm dedupe; the collapse happened on its own from the pin change, and dedupe is free to rewrite unrelated resolutions"
metrics:
  duration: "about 7 minutes"
  completed: 2026-12-30
---

# Quick Task 261230-2ys: Bump the fflate pin to 0.8.4 Summary

Bumped the exact `fflate` pin in `apps/api/package.json` from 0.8.2 to 0.8.4 and relocked, closing GHSA-px8p-9vwx-vf98 for the `unzipSync` call in `extractStatbelCpiText()`, with no source changes.

## What was done

One task, one commit: `151ffce` touching exactly `apps/api/package.json` and `pnpm-lock.yaml`.

The pin was edited by hand (one line, `sed` on line 23) as a bare semver with no range prefix, so `scripts/check-pinned-deps.mjs` still recognises it through `isExactPin`. `pnpm install --no-frozen-lockfile` ran in the worktree, which had no `node_modules` at all and no symlink into another checkout, so nothing could be written through into a shared tree.

## Measured outcomes

**Installed copies collapsed from three to one.** Before the bump there were three resolutions in play: the direct dependency at 0.8.2, `pdfkit@0.20.2` at 0.8.3, and `png-js@2.0.0` at 0.8.2. After the bump, `pnpm --filter @rentular/api why fflate` reports a single version serving all three:

```
dependencies:
fflate 0.8.4
pdfkit 0.20.2
├── fflate 0.8.4
└─┬ png-js 2.0.0
  └── fflate 0.8.4
```

A disk scan confirms it: `./node_modules/.pnpm/fflate@0.8.4/node_modules/fflate` is the only `fflate` directory in the store, at version 0.8.4. No copy below 0.8.3 survived anywhere, so T-2ys-02 is fully mitigated and needs no follow-up.

**Installed version the API actually loads:** `apps/api/node_modules/fflate/package.json` reports `0.8.4` (read from disk, since the exports map blocks `require("fflate/package.json")`).

**Integrity hash observed:** `sha512-31zLjOeUJqsPvFbeH42HtJbWsD1yuoqmx8qkBr34rC7FbWbN8R8wdFydoXLcT2zM+LjOdXZxUQ6e7lcub5vuoQ==`, byte-identical to the value the planner recorded from the registry in the dry run. No supply-chain mismatch.

**Lockfile diff:** 7 lines added, 12 removed, matching the planner's dry run exactly. Every changed line is an `fflate` line: the `apps/api` importer specifier and version, the `packages:` entry with its integrity, the `snapshots:` entry, and the `fflate` line under `pdfkit@0.20.2` and under `png-js@2.0.0`. No other package moved.

**Tests:** `pnpm exec vitest run src/services/__tests__/healthIndex.test.ts` reported `Test Files 1 passed (1)`, `Tests 32 passed (32)`, 423 ms. Same count as the 0.8.2 baseline, so nothing was skipped or lost. These tests round-trip a real archive through `zipSync` and `unzipSync`, so the bumped code path ran for real, including the new DEFLATE compression-bound input validation added in 0.8.4, which did not reject our archives.

**Lint:** `pnpm --filter @rentular/api lint` (tsc --noEmit) exited 0 with no output. Same as baseline.

**Pinned-dep checker:** `node scripts/check-pinned-deps.mjs` exited 0. Its fflate line now reads `ok fflate 0.8.4 (current)`, pinned in `apps/api/package.json`. The `--json` assertion also confirms `pinned: "0.8.4"` with `behind` false and no error. `pdf-lib` 1.17.1, the only other exact pin, is still current (with its standing WATCH note about being unmaintained since 2022-05-12). That exit 0 is what clears RentularPinnedDepBehind on the next weekly run.

**Commit scope:** `git show --name-only HEAD` is exactly the two expected paths. `git status --porcelain -- apps/api/src scripts` is empty, and `git diff 9ee1811 HEAD -- apps/api/src scripts` is empty, so `healthIndex.ts`, its test file and `check-pinned-deps.mjs` are byte-identical to before. No deletions in the commit. The unrelated `.planning/reconcile-pending.json` modification in the main tree did not ride along.

## Repo is fixed, production is not

This commit changes what gets installed next. It does not change anything that is running.

The advisory is closed in the repo only. The main checkout at `/home/rob/src/rentular/source` still has 0.8.2 and 0.8.3 in its own `node_modules` until someone runs an install there. On m1 the fix takes effect only with the next deploy that runs an install and restarts `rentular-api`, and production is known to be well behind main, so until that deploy happens the live API keeps parsing the daily Statbel archive with the vulnerable copy. A malformed ZIP64 from statbel.fgov.be would still hang the production event loop today.

## Follow-ups deliberately not done here

Each of these is a separate decision with its own tradeoffs and belongs in its own task. None was touched, and no `.ts` file was opened for editing.

1. **No download size cap on the Statbel fetch.** The response is read into memory whole, with no byte ceiling, so an unexpectedly large archive is still a memory risk independent of the unzip bug.
2. **No fetch timeout or AbortSignal.** A stalled response from statbel.fgov.be can hold the fetch open indefinitely. Worth pairing with the size cap in one task.
3. **`unzipSync` still runs on the event loop.** Whether to move it off (the async `unzip`, or a worker thread) is a design call, not a patch. The 0.8.4 bump removes the known infinite loop but a large legitimate archive still blocks the loop while it decompresses.

These stay accepted risk for now, which matches T-2ys-03 in the plan's threat register. Worth noting that the only caller is the BullMQ cron worker, not any HTTP route, so none of it is tenant-triggerable.

## Deviations from Plan

None. The plan executed exactly as written: the lockfile diff, the integrity hash, the copy collapse and the 32-test count all matched the planner's measured predictions.

## Threat Flags

None. No new network endpoint, auth path, file access pattern or schema change. The diff is a version string and its lockfile consequences.

## Self-Check: PASSED

- `.planning/quick/261230-2ys-bump-the-fflate-pin-to-0-8-4-and-run-the/261230-2ys-SUMMARY.md` written
- `apps/api/package.json` modified, contains `"fflate": "0.8.4"` exactly once
- `pnpm-lock.yaml` modified, contains `fflate@0.8.4:`
- Commit `151ffce` exists on `worktree-agent-a3c7a5b50bc8b8faf`, containing exactly the two expected paths
