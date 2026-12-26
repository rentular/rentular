---
phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-
plan: 06
subsystem: api
tags: [holosign, credentials, aes-256-gcm, projection, reconnect, vitest, tdd]

# Dependency graph
requires:
  - phase: 14-01
    provides: holosign_connections and holosign_account_requests as Drizzle tables
  - phase: 14-02
    provides: HolosignClient, HolosignApiError, safeErrorMessage, isReconnectError
provides:
  - "toConnectionStatus(conn, request): the eight-field projection that is the only shape of a connection that leaves the API"
  - "getConnectionStatus, loadConnection, loadLatestRequest: the durable read path for all seven visible states"
  - "loadActiveCredentials(ownerId): the only read-back of the stored API key"
  - "saveConnection, markReconnectRequired, disconnectConnection, recordConnectionError, reconnectEmail"
  - "saveWebhookSecret, loadWebhookVerifier, webhookEndpointFor: the per-landlord webhook token and its verification material"
  - "withLandlordClient(ownerId, fn, deps?): the single path for any provider call on a landlord's key, with 401 handling built in"
  - "HolosignConnectionStatus, HolosignConnectionState, HolosignConnectionRow, HolosignRequestRow, HolosignCredentials, LandlordClientResult types"
affects: [14-05, 14-11, 14-12, 14-13, 14-17, 14-21, 14-22]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "A two-row state projection: the visible state is derived from the connection row and the latest account request together, with a documented precedence order, so no state is stored twice"
    - "Secret read-back confined to a grep-countable number of functions, enforced as an acceptance criterion"
    - "A provider wrapper that owns one error class (401) and rethrows everything else, so every caller inherits the handling"

key-files:
  created:
    - apps/api/src/lib/holosignConnections.ts
    - apps/api/src/lib/__tests__/holosignConnections.test.ts
  modified: []

key-decisions:
  - "Branch precedence in toConnectionStatus is explicit and documented: a working connection, then an open request, then reconnect_required, then a settled request, then not_connected. A declined or expired request does not override reconnect_required, because a dead connection is a different recovery from a refused invitation"
  - "not_connected carries a null email in every one of its causes, including a revoked row and a failed request, so the state means exactly 'nothing on file to act on' and cannot hand back an address the landlord no longer owns"
  - "requestId is Rentular's own request row id, never the provider's request id, so the status projection exposes no provider-side identifier"
  - "askAgainFrom is a calendar day (YYYY-MM-DD), not an instant, computed by string arithmetic in UTC because last_asked_on is already a day in the schedule timezone and adding 24 hours to a local midnight lands on the same day across a DST change"
  - "markReconnectRequired leaves the stored key where it is rather than wiping it; loadActiveCredentials refuses any row that is not active, so a dead key cannot reach a client whatever its columns hold"
  - "The webhook token is never in saveConnection's update values, only its insert values, so a reconnect does not orphan a receiver URL already handed to Holosign"
  - "The test uses the real lib/encryption.ts rather than a stubbed encrypt, because two of the claims under test are about the stored bytes themselves"

patterns-established:
  - "Every branch of a projection enumerates all of its fields, so a field added to the interface cannot inherit another branch's value by being forgotten"
  - "A credential loader takes an owner id and nothing else, which is what makes cross-landlord selection unexpressible rather than merely unlikely"

requirements-completed: [SIG-14, SIG-15, SIG-16]

# Metrics
duration: 6min
completed: 2026-12-26
---

# Phase 14 Plan 06: Holosign credential store and the landlord client wrapper Summary

**A per-landlord credential store that reads a secret back in exactly two functions, a seven-state projection derived from two durable rows with a documented precedence order, and one wrapper that turns every provider 401 into a reconnect before any caller can mistake it for a send failure.**

## Performance

- **Duration:** 6 min
- **Started:** 2026-12-26T20:47:00Z
- **Completed:** 2026-12-26T20:53:30Z
- **Tasks:** 2, both TDD, so 4 commits
- **Files modified:** 2 (both created, 1026 lines)

## Accomplishments

- `apps/api/src/lib/holosignConnections.ts` holds the function set of `gocardlessConnections.ts` one for one, plus the account-request half the GoCardless analog has no equivalent for. All fifteen exported functions and six exported types named in the plan's interfaces block are present.
- The API key and the webhook signing secret each occupy an AES-256-GCM triplet, and the module undoes that encryption in exactly two functions: `loadActiveCredentials` and `loadWebhookVerifier`. `grep -c "decrypt("` is 2, the acceptance criterion, and the count is not an accident of comment wording either: the doc comments say "read back" so the grep counts real call sites only.
- `toConnectionStatus` reads the six encrypted columns only through two boolean helpers, and every one of its eight branches writes all eight fields out rather than spreading a base object. A test serialises a status object for each of the seven reachable states, always built over a connection row carrying real ciphertext, and asserts the plaintext key and all six stored column values are absent from the JSON.
- All seven states are reachable from durable rows and are asserted individually: `not_connected`, `pending`, `approved`, `connected`, `declined`, `expired`, `reconnect_required`. `expiresAt` is exposed in `pending` and nowhere else, asserted across all seven at once.
- `withLandlordClient` catches a 401 and nothing else. A 401 from any of `createDocument`, `sendDocument`, `getDocument`, `voidDocument` or `downloadDocument` comes back as `{ ok: false, code: "RECONNECT_REQUIRED" }` and flips the connection once (parameterised test over all five). A 402, 409, 429 or 500 is rethrown as the identical object and the connection row is not written (parameterised over all four).
- `markReconnectRequired` has exactly one caller in non-test code: the 401 branch of `withLandlordClient`, confirmed by grep. Nothing compares keys, checks a key's age or probes the account on a timer, which is what keeps roadmap criterion 9 true: a landlord regenerating their own key at Holosign does not break the connection, and the code is correct whether or not the provider's claim about separate platform keys holds, because it reacts only to a 401.
- `new HolosignClient(` appears in no non-test file outside this module, the plan's end-of-plan criterion.

## Task Commits

1. **Task 1: Credential store and status projection** (TDD)
   - `3b8daa9` (test, RED: 31 cases against a module that does not exist)
   - `aa19202` (feat, GREEN: 31 passed)
2. **Task 2: withLandlordClient** (TDD)
   - `6799dd4` (test, RED: 14 failed, 31 still passing)
   - `7428c90` (feat, GREEN: 45 passed)

No REFACTOR commit on either task: nothing needed cleaning after GREEN.

## Files Created/Modified

- `apps/api/src/lib/holosignConnections.ts` (467 lines) - the projection, the store, the webhook endpoint helpers and `withLandlordClient`.
- `apps/api/src/lib/__tests__/holosignConnections.test.ts` (559 lines) - 45 cases. Real `lib/encryption.ts`, and an in-memory database fake that honours the WHERE clause, so a lookup by webhook token is genuinely a lookup by webhook token.

## Decisions Made

- **The precedence order of the projection is explicit, because the plan's behavior bullets overlap.** "A connection in `reconnect_required` with no open request is `reconnect_required`" and "a latest request `declined` gives `declined`" both claim the same row pair. Resolved in the order the plan's own wording implies: a working connection, then an open request (`pending` or `approved`), then `reconnect_required`, then a settled request (`declined`, `expired`), then `not_connected`. A declined request therefore does not override a dead connection, because the two have different recoveries and the dead connection is the one blocking sends. The order is written into the function's doc comment so a later reader does not have to rediscover it.
- **`not_connected` carries a null email in all of its causes.** A revoked row, a failed request and an `active` row with wiped key columns all read as "nothing on file to act on". Returning the old address instead would have let the UI show a connect panel prefilled with an address the landlord may no longer control, and the UI-SPEC's `not_connected` layout renders no address anyway.
- **`requestId` is Rentular's own row id.** The UI-SPEC lists `requestId` among the fields the projection carries but gives it no action, so there is no need to expose the provider's request id to a browser.
- **`askAgainFrom` is a day, not an instant.** The cap it reflects is counted in calendar days and `last_asked_on` is already a calendar day in the schedule timezone, so the value is the next day string, computed in UTC. Three cases cover a plain day, a month end and a year end.
- **`markReconnectRequired` does not wipe the key.** The plan says only that it keeps the row and the email. `loadActiveCredentials` guards on `status !== "active"` before it looks at any column, so the dead key is unreachable; wiping it would also lose the ability to tell a reconnect from a disconnect by looking at the row.
- **The test uses real encryption.** A stubbed `encrypt` returning `ENC(plain)` would have made "three non-empty base64 strings that differ from the plaintext" and "the JSON contains none of the six column values" vacuous. `AUTH_SECRET` is set in the module body rather than in `beforeAll`, because the row fixtures are real ciphertext built while the module evaluates.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] The plan's verify commands point at the main checkout, not this worktree**
- **Found during:** Task 1
- **Issue:** Both `<verify>` blocks start `cd /home/rob/src/rentular/source`, which is the main checkout and does not contain this plan's files.
- **Fix:** Ran the equivalent commands from this worktree's root (`pnpm --filter @rentular/api exec vitest run src/lib/__tests__/holosignConnections.test.ts` and `pnpm --filter @rentular/api lint`), confirmed by the paths vitest printed.
- **Cost if wrong:** Every verification in this plan would have passed against code that does not contain the changes, so the plan would have reported green with nothing actually checked.
- **Files modified:** none
- **Commit:** n/a (execution mechanics)

**2. [Rule 3 - Blocking] A fresh worktree has no node_modules**
- **Found during:** Task 1 setup
- **Issue:** This is a pnpm workspace and the worktree starts empty, so no command could run.
- **Fix:** Symlinked the five node_modules trees from the main checkout. Trap 1 from the orchestrator's notes does not bite here: this plan touches nothing under `packages/`, and `packages/db/src/schema/holosign.ts` was diffed byte for byte against the main checkout's copy before relying on the symlink, so what `@rentular/db` resolves to is identical either way. All five symlinks were removed before the final commit.
- **Cost if wrong:** A typecheck could have validated a `packages/db` without this phase's tables in it, exactly the silent false pass wave 1 hit.
- **Files modified:** none tracked
- **Commit:** n/a (execution mechanics)

### Assumption Drift (advisory)

**1. The behavior bullets do not settle `reconnect_required` against a settled request**
- **Found during:** Task 1 (writing the projection)
- **Planned:** Two bullets apply to the same row pair without ranking each other: "A connection in `reconnect_required` with no open request is `reconnect_required`" (which only names `pending` and `approved` as overriding) and "A latest request `declined` gives `declined` with `declinedAt` and `lockedUntil`" (which names no precondition).
- **Actual:** A connection in `reconnect_required` whose most recent request was declined projects to `reconnect_required`, so `lockedUntil` is not rendered for that landlord even though the address is locked for thirty days.
- **Why:** The first bullet's "no open request" reads as a deliberate narrowing to the two open statuses, and a dead connection is the thing actually blocking sends.
- **Cost if wrong:** A landlord whose reconnect was declined sees the reconnect panel rather than the thirty-day lock, so they try again and get the declined request back. Recoverable in 14-17 by rendering `lockedUntil` in the `reconnect_required` layout too, or by moving the `declined` branch above the `reconnect_required` one here; the precedence lives in one place.

**2. The plan's word "newer" has no field to compare**
- **Found during:** Task 1
- **Planned:** "with a *newer* `pending` request it is `pending`", which reads as a timestamp comparison between the request and the connection.
- **Actual:** `loadLatestRequest` already returns only the most recent request, and no pairing of its `createdAt` against the connection's `connectedAt` or `updatedAt` would mean anything useful (a reconnect request is always created after the flag was set). Implemented as "the latest request is in an open state".
- **Why:** The practical reading, and the one the UI-SPEC's poll intervals assume.
- **Cost if wrong:** Nothing visible: an open request that predated the connection cannot exist, because collecting a key closes the request and sets the connection in the same flow.

---

**Total deviations:** 2 auto-fixed (both worktree mechanics), 2 advisory drifts
**Impact on plan:** No product-code deviation from the specification. Every behavior bullet in both tasks is implemented and asserted; the two drifts are readings of bullets that overlap or under-specify, both recorded with where to change them.

## Issues Encountered

- The RED commit of each task leaves `tsc --noEmit` failing by construction, because the test imports symbols that do not exist yet. Both GREEN commits restore it.
- The first run of the Task 1 test failed on fixture ordering rather than on the module under test: `AUTH_SECRET` was being set in `beforeAll` while the real-ciphertext row fixtures were built during module evaluation. Moved the assignment into the module body.
- The `node_modules` symlinks show as untracked, because `.gitignore` has `node_modules/` with a trailing slash which does not match a symlink. They were never staged and were removed before the final commit.

## Verification

Observed results, all run from this worktree's root:

- `pnpm --filter @rentular/api exec vitest run src/lib/__tests__/holosignConnections.test.ts` - **1 file passed, 45 tests passed**.
- `pnpm --filter @rentular/api lint` - **exit 0, no output**.
- `pnpm --filter @rentular/api exec vitest run` (whole suite) - **128 files passed, 2149 tests passed**. The base commit's suite was 122 files and 1957 tests; the growth is wave 1's and this plan's own files.
- Acceptance criteria, all observed: `grep -c "decrypt(" holosignConnections.ts` = **2**; `grep -c "RECONNECT_REQUIRED"` = **2** (at least 1 required); `grep -c "require("` = **0**; `grep -n "console\.\(log\|error\)" | grep -ci "apikey\|secret\b"` = **0**; `grep -rn "new HolosignClient(" apps/api/src --include=*.ts | grep -v __tests__ | grep -v "lib/holosignConnections.ts"` returns **nothing**; `markReconnectRequired` has **one** non-test call site; zero em-dashes or en-dashes in either file.
- **Not verified, by design:** nothing here has touched a real database or the Holosign API. The store is asserted against an in-memory fake, and the 401 path against an injected client. Whether a key collected through an account request really survives the landlord regenerating their own key is plan 14-22's observation to make; this module reacts only to a 401, so it is correct either way.

## Known Stubs

None. Every function the plan names is implemented; none returns a hardcoded empty value and none is wired to a placeholder.

## Threat Flags

None. This module opens no network endpoint and no file path of its own. The six mitigations in the plan's threat register are in place and asserted: AES-256-GCM through `lib/encryption.ts` with read-back in exactly two functions (T-14-28), the enumerating projection plus the serialisation test over all seven states (T-14-29), `safeErrorMessage` only and no log line naming a key (T-14-30), owner-id-only credential selection plus the arity assertion on `withLandlordClient` (T-14-31), every 401 flipping to `reconnect_required` (T-14-32), and `disconnectConnection` nulling both triplets (T-14-33).

## User Setup Required

None in this plan. The landlord-facing connect flow that calls these functions arrives with plan 14-12, and the DDL these rows need is applied by the operator in plan 14-21.

## Next Phase Readiness

- Plans 14-11, 14-12, 14-13 and 14-17 can consume every export they list against this module today.
- Any later plan that needs to call Holosign on a landlord's key goes through `withLandlordClient` and nothing else. A second `new HolosignClient(` in non-test code outside this module would break the plan's own acceptance grep and, more importantly, would be a call path with no reconnect handling.
- `markReconnectRequired` must keep exactly one non-test caller. A second one, in particular anything that probes a key on a timer, is how roadmap criterion 9 gets broken.
- The `declined`-versus-`reconnect_required` precedence noted under Assumption Drift is the one open question for 14-17's layout work, and it is changeable in one place.

## Self-Check: PASSED

- `apps/api/src/lib/holosignConnections.ts` - FOUND
- `apps/api/src/lib/__tests__/holosignConnections.test.ts` - FOUND
- Commits `3b8daa9`, `aa19202`, `6799dd4`, `7428c90` - all FOUND in `git log`
- No stub patterns in either created file

---
*Phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-*
*Completed: 2026-12-26*
