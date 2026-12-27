---
phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-
plan: 19
subsystem: testing
tags: [e2e, playwright, holosign, stub, webhooks, hmac, idempotency, browser]

# Dependency graph
requires:
  - phase: 14-02
    provides: HolosignClient, the exact paths, headers and bodies the stand-in has to answer
  - phase: 14-06
    provides: the connection store and withLandlordClient, whose 401 handling the dead-key case drives
  - phase: 14-12
    provides: the account-request connect flow, the minute-level poll worker and the holosign router
  - phase: 14-13
    provides: the webhook receiver and the reconciler the stand-in's deliveries reach
  - phase: 14-15
    provides: the upload path and the lease signing routes
  - phase: 14-16
    provides: the mounted routers and the scheduled workers
  - phase: 14-17
    provides: the settings signing tab and the connection card
  - phase: 14-18
    provides: the lease signing card and the two send dialogs
provides:
  - "e2e/src/lib/holosignStub.ts: a loopback stand-in for the Holosign API with a control surface, runnable on its own or embedded"
  - "e2e/src/suites/signing.ts: signingTests, eight browser scenarios covering SIG-01, SIG-02, SIG-05, SIG-06, SIG-15, SIG-16 and SIG-17"
  - "E2eConfig.holosignStubUrl, and run-local.sh starting the stand-in before the API with HOLOSIGN_API_BASE pointed at it"
  - "TestCase.skip takes the project, so a case that owns one shared row can run in one browser and be recorded as skipped in the others"
affects: [14-21, 14-22]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "A provider stand-in that encodes the pinned spec's refusals, not just its happy path: a missing Idempotency-Key, a stringified object, a coordinate outside 0 to 100 and a non-contiguous signer order are all refused, so a unit-conversion bug fails the run instead of placing an invisible box"
    - "A request log that records the method, the path, the answered status and the idempotency key, and never a bearer token or a body, so a suite can assert on what the provider received without a secret reaching a report"
    - "A webhook target registered once on the stand-in's account rather than passed with the request that triggers an event, which is how the provider actually learns where to deliver"
    - "Per-case teardown by direct SQL plus the product's own disconnect, so every case starts from not-connected and nothing sent"

key-files:
  created:
    - e2e/src/lib/holosignStub.ts
    - e2e/src/suites/signing.ts
  modified:
    - e2e/src/lib/config.ts
    - e2e/src/lib/testing.ts
    - e2e/src/run.ts
    - e2e/run-local.sh

key-decisions:
  - "The stand-in binds 127.0.0.1 and run-local.sh sets HOLOSIGN_API_BASE inside env -i, so no HOLOSIGN_* value from a developer's shell can replace it and a test run has no route to the real provider"
  - "The suite runs in chromium-desktop only and TestCase.skip was widened to take the project, rather than returning early from run: a Holosign connection is one row per landlord and all four browser projects share one seeded landlord, so four runs would race, and reporting the other three as passed would be a green that means nothing"
  - "The page-HTML leak scan asserts on hsk_live_e2e_, the stand-in's own key prefix, and not on the bare hsk_live_: next-intl serialises the whole catalogue into every page and signing.paste.fieldHint contains that literal as copy. API response bodies carry no catalogue and are scanned for the bare prefix"
  - "The stand-in delivers the sent webhook the spec documents, because a row stays sending until the provider confirms and the only other confirmation is a quarter-hourly reconciler pass"
  - "A missing Idempotency-Key is refused as IDEMPOTENCY_KEY_REQUIRED and a [object Object] one as VALIDATION_ERROR, following the pinned spec rather than the plan's single code"
  - "No new encryption-key variable: holosignConnections.ts encrypts through lib/encryption.ts, which derives its key from AUTH_SECRET, and app_env already passes a freshly generated one"

patterns-established:
  - "Assert a dialog's submit is enabled before clicking it, and name the fields still empty in the failure, so a blocked form is a readable message and not fifteen silent seconds of actionability polling"
  - "Wait by reloading rather than by trusting a component's refetch interval, so a case fails on the stored state and not on how often a card polls"

requirements-completed: [SIG-01, SIG-02, SIG-15, SIG-16, SIG-17, SIG-05, SIG-06]

# Metrics
duration: 1h 50m
completed: 2026-12-27
---

# Phase 14 Plan 19: Browser coverage against a Holosign stand-in Summary

**A loopback stand-in that answers the pinned Holosign spec and refuses what the spec refuses, plus eight chromium scenarios that watch a lease agreement and a key receipt go out, come back signed and download from Rentular's own API, with the provider's view of every request asserted.**

## Performance

- **Duration:** about 1h 50m
- **Tasks:** 2 of 2
- **Files created:** 2
- **Files modified:** 4

## Accomplishments

- A stand-in for the Holosign API with both surfaces the suite needs: the provider surface from the pinned 2026-12-23 spec, and a control surface that plays the landlord clicking Approve or Decline in an email and the signers signing.
- Eight browser scenarios, all passing, covering the three things that existed nowhere but in source until now: a pending account request rendered in a brand new session with no click, the thirty day decline lock named before any request reached the provider, and both documents reaching `completed` with the PDF served out of Rentular's storage.
- The valuable assertions are about what the provider received, not about how the page looked: exactly one create and one send, a string `Idempotency-Key` on every call the spec requires one on, the same `-1-create` key before and after a reconnect, exactly one key collection, and one document out of two simultaneous sends.
- Two real bugs found by running it, both fixed (see Deviations): a particular of kind `choice` was never answered by the filling helper, and the headless browser on this host never commits a frame without `--disable-gpu`.

## Task Commits

1. **Task 1: the stand-in and the runner changes** - `7b2a62d` (test)
2. **Task 2: the signing suite** - `27b4eae` (test)

## Files Created/Modified

- `e2e/src/lib/holosignStub.ts` - the stand-in: account requests, documents, send, void, download, the `verifyKey` read, and `/__control` for reset, key minting, approve, decline, complete, the webhook target, the request log and the provider ids the suite needs
- `e2e/src/suites/signing.ts` - `signingTests`, the eight scenarios
- `e2e/src/lib/config.ts` - `holosignStubUrl`, read from `E2E_HOLOSIGN_STUB_URL`, empty when no stack started one
- `e2e/src/lib/testing.ts` - `TestCase.skip` now takes the project
- `e2e/src/run.ts` - `signingTests` spread into `ALL_TESTS`, the project passed to `skip`, and the headless chromium flags
- `e2e/run-local.sh` - starts the stand-in before the API, adds `HOLOSIGN_API_BASE`, `HOLOSIGN_PLATFORM_API_KEY` and `API_URL` to `app_env`, exports `E2E_HOLOSIGN_STUB_URL` to the test run. The `drizzle-kit push` step is untouched

## Verification

Everything below was run from the worktree root
`/home/rob/src/rentular/source/.claude/worktrees/agent-a35bcd433153070c6`, not
from the main checkout the plan's `<verify>` blocks name.

### Task 1 acceptance criteria

| Criterion | Observed |
|---|---|
| `pnpm --filter @rentular/e2e lint` exits 0 | exit 0, `tsc --noEmit` clean |
| `grep -c "127.0.0.1" holosignStub.ts` at least 1, `0.0.0.0` equals 0 | 5 and 0 |
| `grep -c "HOLOSIGN_API_BASE" run-local.sh` at least 1 | 2 |
| `git diff e2e/run-local.sh \| grep -c "^[+-].*drizzle-kit"` equals 0 | 0, also 0 against `main` |
| `grep -c "holosign.co"` reports 0 for each | 0 and 0 as a fixed string in both files (and in the suite) |
| `grep -cP '[\x{2014}\x{2013}]' holosignStub.ts` equals 0 | 0 |
| `bash -n e2e/run-local.sh` | clean |

### Task 2 acceptance criteria

| Criterion | Observed |
|---|---|
| `pnpm --filter @rentular/e2e lint` exits 0 | exit 0 |
| `grep -c "signingTests" e2e/src/run.ts` equals 2 | 2 |
| `grep -c "name:" signing.ts` at least 8 | 21 (8 `signingCase` calls) |
| `grep -c "DOCUMENT_IN_FLIGHT" signing.ts` at least 1 | 3 |
| `grep -cP '[\x{2014}\x{2013}]' signing.ts` equals 0 | 0 |
| `E2E_PROJECTS=chromium-desktop e2e/run-local.sh` exits 0, eight signing cases passed | **run performed.** `57 passed, 0 failed, 0 skipped`, including all eight signing cases, and `RUN_LOCAL_EXIT=0` |

Docker was available on this host, so the browser run was performed rather than
recorded as not performed. The stack it brought up was the real one: MariaDB,
Redis and Mailpit in containers, the schema created by the script's existing
`drizzle-kit push --force`, and the API and web app on the host under `env -i`.
That push is also the first real check that the `longblob` custom type produces
a column MariaDB accepts, and it does: the push succeeded and the whole signing
flow, including a stored signed PDF, round-tripped through those columns.

### Plan-level gates

| Gate | Observed |
|---|---|
| `pnpm exec turbo run lint --force` | `4 successful, 4 total`, `0 cached`, 21.8s. Cache-forced: the first attempt failed on `@rentular/mcp-server` for a missing `node_modules`, which is proof it was really executing rather than replaying |
| `pnpm exec vitest run` in `apps/api` | `Test Files 146 passed (146)`, `Tests 2684 passed (2684)` |
| `git status --porcelain --untracked-files=all` | empty |

## Decisions Made

See `key-decisions` in the frontmatter. The two worth repeating here:

**The project gate is a real skip, not an early return.** The plan allowed
either. A Holosign connection is one row per landlord and the four browser
projects share one seeded landlord, so the flow runs in `chromium-desktop` only.
Returning early from `run` would have reported eight passes per browser for
three browsers that did nothing, which is the kind of green this plan exists to
avoid. `TestCase.skip` was widened to take the project instead; the change is
backwards compatible and the other suites ignore the new argument.

**The stand-in refuses things.** It would have been less work to answer every
well-formed request with a 2xx. It refuses a missing or `[object Object]`
idempotency key, a field coordinate outside 0 to 100, a page below 1 and a
signer order that is not a 0-based contiguous sequence, which is what turns the
SIG-04 unit conversion from a unit-test claim into something a full run would
break on.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] A particular of kind `choice` was never answered**

- **Found during:** Task 2, first full run of the suite
- **Issue:** the filling helper looked for an element carrying `particular-<key>` before answering anything. For a text, a date and a `text_or_none` that element exists. For a `choice` it does not: the label points at the id and each radio owns `<id>-<option>`. So both Brussels choices (`premises.metersKind` and `money.chargesType`) were silently skipped, the dialog's send button stayed disabled, and two cases failed on a fifteen second actionability timeout with no hint why.
- **Fix:** the choice branch now runs before the existence check and waits for its own radio. The dialog's submit is also asserted enabled before it is clicked, with the still-empty required labels named in the failure, so the next version of this mistake is one line of output instead of a timeout.
- **Cost if wrong:** a filling helper that silently answers nothing would make every send case fail on a disabled button, which is loud rather than dangerous; the added assertion is what makes it loud.
- **Files modified:** e2e/src/suites/signing.ts
- **Verification:** cases 4, 5, 7 and 8 pass; 22 fields recorded in the report
- **Commit:** `27b4eae`

**2. [Rule 3 - Blocking] Headless chromium commits no frame on this host**

- **Found during:** Task 2, first run against the stack
- **Issue:** every case failed at the login page on `locator.click` waiting for the submit button to be "visible, enabled and stable". The button was visible, enabled and had an unchanged bounding box. The real cause was that the browser never commits a compositor frame: `page.screenshot` on a two-element page times out identically, and Playwright's stability check waits for two animation frames that never arrive. SwiftShader is what stalls.
- **Fix:** headless chromium is launched with `--disable-gpu --disable-software-rasterizer`. A headed run keeps its acceleration. Neither flag changes layout or what a screenshot contains.
- **Cost if wrong:** the flags force the CPU rendering path for headless runs everywhere, not just on this host. If some future test depended on GPU rasterisation it would behave differently, which nothing in a DOM-assertion suite does.
- **Files modified:** e2e/src/run.ts
- **Verification:** 57 of 57 cases pass, including the twelve focus sweeps that type into 163 fields, and failure screenshots are written again
- **Commit:** `27b4eae`

**3. [Rule 2 - Missing critical] The stand-in delivers the `sent` event**

- **Found during:** Task 2, first run of the key receipt case
- **Issue:** the plan's control surface only completes a document. But a Rentular row stays `sending` after a 202 until the provider confirms the asynchronous send, and the only confirmations are the `sent` webhook and the quarter-hourly reconciler. Without the event the row sat on `sending` and the case's wait for "Waiting for signatures" could only have been satisfied by sleeping fifteen minutes.
- **Fix:** `POST /__control/webhook` registers the receiver URL and secret on the stand-in's account, the way a landlord registers one at the provider, and `send` fires the `WebhookSentData` envelope the spec documents. `complete` still takes the URL and secret in its body as the plan specifies, falling back to the registered pair.
- **Cost if wrong:** modelling the receiver as account state rather than per-request state is what the provider does; getting it backwards would have hidden the fact that a send carries no receiver information.
- **Files modified:** e2e/src/lib/holosignStub.ts, e2e/src/suites/signing.ts
- **Verification:** the agreement and the key receipt both reach `Waiting for signatures` within seconds and then `Signed by everyone`
- **Commit:** `27b4eae`

**4. [Rule 1 - Bug] The idempotency assertion matched a GET**

- **Found during:** Task 2, first run of the simultaneous-sends case
- **Issue:** `requiresIdempotencyKey` matched on the path alone, so the `GET /api/v1/documents` that `verifyKey()` makes was asserted to carry a header the spec does not ask for, and the case failed on a correct request.
- **Fix:** the predicate takes the method; only a POST to a mutating path requires the header.
- **Cost if wrong:** a false failure on a correct call, which is what it was.
- **Files modified:** e2e/src/lib/holosignStub.ts, e2e/src/suites/signing.ts
- **Verification:** the case passes and the assertion still covers every create, send and void
- **Commit:** `27b4eae`

### Departures from the plan's letter

**5. Three control endpoints beyond the plan's list.** `POST /__control/keys`
mints a key the stand-in will accept, `GET /__control/state` exposes the
provider ids of account requests and documents, and `POST /__control/webhook`
registers the receiver. The first is needed because the paste API is the only
way to store a webhook secret and it verifies the key against the provider
first; the second because Rentular's API exposes its own row ids and never the
provider's, so a case has nothing to address `approve`, `decline` or `complete`
with; the third is deviation 3 above.

**6. Each case also deletes the landlord's `holosign_account_requests` rows.**
The plan has each case reset the stand-in and call `POST /holosign/disconnect`.
That is not enough to reach `not_connected`: `disconnect` revokes the connection
row and deliberately leaves the request rows alone, so a pending or declined
request from the case before is still what the panel renders, and its thirty day
lock refuses the next ask. The delete sits next to the `lease_documents` delete
the plan already calls for, and it runs before each case creates its own
request, so nothing a case asserts about durability is weakened by it.

**7. Case 2 makes its own connect request rather than inheriting case 1's.**
The plan says case 2 asserts "after case 1's confirm", which conflicts with its
own instruction that each case starts from a reset. Each case now performs the
connect itself, so the eight cases can be run in any order or on their own.

**8. No new encryption-key variable in `run-local.sh`.** The plan asks for "the
encryption key variable that `holosignConnections.ts` needs" to be generated at
run time. That module encrypts through `lib/encryption.ts`, which derives its key
from `AUTH_SECRET` via `requireAuthSecret()`, and `app_env` already passes a
freshly generated `AUTH_SECRET`. Adding a second variable would have been inert.

**9. A missing idempotency key is `IDEMPOTENCY_KEY_REQUIRED`.** The plan asks for
`400 VALIDATION_ERROR` for both a missing key and an `[object Object]` one. The
pinned spec names `IDEMPOTENCY_KEY_REQUIRED` for an absence, and
`lib/holosign.ts` already raises exactly that, so the stand-in follows the spec
for the absence and uses `VALIDATION_ERROR` for the stringified object. Both are
400s and the suite asserts on neither code.

---

**Total deviations:** 4 auto-fixed (2 bugs, 1 missing critical, 1 blocking), plus 5 documented departures from the plan's letter.
**Impact on plan:** every scenario the plan asked for is covered and observed. Nothing was dropped.

## Assumption Drift (advisory)

**1. "Assert the dialog text contains 30 days" against a catalogue that says "thirty days"**

- **Found during:** Task 2
- **Planned:** the `must_haves` and the case description ask for the lock sentence's distinctive words, given as `"30 days"`.
- **Actual:** `signing.connect.connectConfirmBody` writes it out as "thirty days". The suite asserts "thirty days" and, additionally, "Decline", because a landlord told only how long the lock lasts has not been told what starts it.
- **Why:** the catalogue is what a landlord reads; a literal `30 days` assertion would have failed on correct copy.
- **Cost if wrong:** if the copy is ever rewritten to use digits the assertion breaks loudly, which is the right failure.

**2. "The page HTML contains no `hsk_live_`"**

- **Found during:** Task 2
- **Planned:** case 2 asserts that the page HTML and every API response body contain no `hsk_live_`.
- **Actual:** the page half asserts no `hsk_live_e2e_`, the prefix of every key the stand-in issues. The API half is unchanged and asserts the bare `hsk_live_`.
- **Why:** `next-intl` serialises the whole message catalogue into every page, and `signing.paste.fieldHint` tells a landlord a key "Starts with hsk_live_". That literal is on every page of the app, signed in or out, and says nothing about a stored key. Asserting on the stand-in's own prefix still fails if a real stored key ever reaches the browser.
- **Cost if wrong:** a key with some other prefix reaching the page would not be caught by the page-side scan. The API-side scan, which is where a key would actually have to leak from, is unweakened.

## Issues Encountered

**WebKit cannot launch on this host.** `webkit.launch` fails with Playwright's
missing-system-dependencies message (`libevent-2.1-7t64`, `libgstreamer-plugins-bad1.0-0`,
`libflite1`, `libavif16`, `libwoff1`). Installing them needs root, which this
agent does not have. It did not affect this plan, which runs
`E2E_PROJECTS=chromium-desktop`, and `run.ts` already records a launch failure as
one failed entry rather than hiding the other projects' results. Anyone running
the full four-project suite on this machine has to install those packages first.

## Threat Flags

None. The two files added live under `e2e/` and run only in a test stack. The
stand-in binds 127.0.0.1, its `/__control` paths exist nowhere else, and
`run-local.sh` sets `HOLOSIGN_API_BASE` inside `env -i`, so the threat register's
T-14-118 and T-14-120 mitigations are in place as written. `apps/api/src/lib/csrfPolicy.ts`
is untouched, verified with an empty `git diff` against `main`.

## Next Phase Readiness

- The three e2e rows of `14-VALIDATION.md` now have a suite that observes them.
- Plan 21 (production DDL) gains one data point: `drizzle-kit push` created the
  `longblob` columns on MariaDB 11 and a signed PDF round-tripped through them.
- Plan 22 (the one real run against the live API) is unaffected and still
  necessary: everything green here is green against the pinned spec, which is
  the provider's own claim and not verified behaviour.

---
*Phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-*
*Completed: 2026-12-27*

## Self-Check: PASSED

Both files created exist on disk, both task commits are reachable, and every
acceptance criterion of both tasks was re-run after the last change: the e2e
typecheck, the six greps of task 1, the four greps of task 2, and the full
`E2E_PROJECTS=chromium-desktop e2e/run-local.sh` run, which reported
`57 passed, 0 failed, 0 skipped` and exited 0.
