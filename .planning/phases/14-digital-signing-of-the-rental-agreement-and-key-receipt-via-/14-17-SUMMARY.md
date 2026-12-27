---
phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-
plan: 17
subsystem: web
tags: [holosign, settings, react-query, alert-dialog, next-intl, polled-state]

# Dependency graph
requires:
  - phase: 14-05
    provides: "the signing.* catalogues in four languages, SigningConnectionStatus, SigningConnectionState, signingErrorKey"
  - phase: 14-12
    provides: "GET /connection, POST /connect, POST /disconnect, POST /paste-key and their error codes"
provides:
  - "HolosignConnectionCard: S1, the seven connection states read from the API on every mount, polled while pending and approved"
  - "One confirmation in front of every request, naming the thirty day lock a decline causes"
  - "HolosignPasteKeyCard: S5, the support paste path, rendered only when the query string asks for it"
  - "A signing tab on the settings page, which is where /settings?tab=signing now lands"
affects: [14-18, 14-21, 14-22]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "A connection state machine rendered straight from the query result, never copied into component state, so a reload or a second tab agrees"
    - "react-query refetchInterval driven by the state in the cache: 30s pending, 5s approved, off everywhere else"
    - "One AlertDialog for four entry points, with the shape deciding whose address it names and whether it takes input"
    - "A credential field whose value exists only in the input's own state and is emptied the moment the save finishes, whatever the outcome"

key-files:
  created:
    - apps/web/components/signing/HolosignConnectionCard.tsx
    - apps/web/components/signing/HolosignPasteKeyCard.tsx
  modified:
    - apps/web/app/(dashboard)/settings/page.tsx
    - apps/web/components/DashboardUserContext.tsx
    - apps/web/app/(dashboard)/layout.tsx

key-decisions:
  - "The landlord's account address reaches the card through DashboardUserContext, which the dashboard layout already had in hand. Nothing else exposed it to a client component: the profile endpoint does not return it, there is no /me route, and no SessionProvider is mounted"
  - "ASK_AGAIN_TOMORROW and EMAIL_LOCKED have no signing.errors entry, so each is rendered from the connect copy that says the same thing: connect.askAgainTomorrow and connect.emailStillLocked. Routing them through signingErrorKey would print errors.failed, which talks about documents and reloading"
  - "A refusal is shown next to the action that caused it: inside the open dialog while one is open, under the card's action otherwise. The reconnect_required state itself never carries red text"
  - "A 400 on the paste with no code reads as paste.badKey, the same as the provider's own refusal, because both mean the value is not a key that works"

# Metrics
duration-minutes: 48
completed: 2026-12-27
---

# Phase 14 Plan 17: Settings surfaces for the signing connection Summary

The landlord connects Holosign from a new Settings tab without ever seeing a key, and every
path that ends in an approval email first shows the dialog that names the thirty day lock a
decline causes.

## What was built

**S1, `apps/web/components/signing/HolosignConnectionCard.tsx`.** One `Card` whose body is
the seven-state machine of the UI-SPEC, rendered straight from a `useQuery` on
`GET /api/v1/holosign/connection`. The state is never copied into `useState`, so a reload, a
second tab and a second device all show the same thing. `refetchInterval` reads the state out
of the cache and returns 30000 while `pending`, 5000 while `approved`, and `false` otherwise.

Per state: `not_connected` amber with the connect button, `pending` amber with the stored
address, the approve-by date through `formatDate` and an Ask again that stays disabled until
`askAgainFrom` has arrived (with the "no second email today" hint under it while it is),
`approved` amber with no date and no action, `connected` green with the address, the connected
date, the SIG-08 signature-type sentence and an outline Disconnect in destructive text,
`declined` red with the decline date and the lock date and a Use-a-different-address button,
`expired` amber guessing at neither cause, `reconnect_required` amber with one action and no
word for failure. `pending` and `approved` carry `aria-live="polite"`; `declined` and
`expired` are `role="alert"`. First mount is the `Loader2`; an action in flight is the
in-button spinner; never both.

All four request buttons open one `AlertDialog` whose description is
`connect.connectConfirmBody` with the address interpolated. The address is the account email
for connect, `status.email` for reconnect and ask again, and the typed address for the
declined shape, which is the only shape with an input (`signing-connect-email`, never
prefilled, hint naming the locked address, invalid and still-locked lines, action disabled
until the value is a plausible address that is not the locked one). Only
`connectConfirmAction` posts, and `{ email }` travels in the declined shape only. Disconnect
opens a second dialog with its own copy. No `window.confirm` anywhere.

**S5, `apps/web/components/signing/HolosignPasteKeyCard.tsx`.** Title, intro, one
`type="password" autoComplete="off" spellCheck={false}` field with its label and hint, and
the save button. The value lives in the input's own state, is never written to the URL,
storage, a query cache or a log, is never read back from a GET, and is cleared the moment the
save finishes whether it worked or not. A refused value shows `paste.badKey`; a success
toasts `toasts.keySaved` and calls `onSaved`.

**The settings tab.** `signing` joins `SETTINGS_TABS` after `gocardless`, the `TabsList` grid
goes to `md:grid-cols-8`, the trigger carries `settings.signingTab`, and the content renders
the connection card. `?tab=signing` selects it, which is where both
`SigningReconnectBanner`'s link and the provider's `returnUrl` already pointed. The paste card
renders under the connection card only when the query string carries the paste flag, selects
the signing tab as well, and its `onSaved` invalidates `["holosign-connection"]`.

**No webhook surface.** Neither component mentions a webhook, shows the receiver URL or takes
a secret. The owner decided on 2026-12-26 that the reconciler, every fifteen minutes, is how a
document's outcome reaches Rentular. The API's `webhookSecret` parameter and
`GET /webhook-endpoint` stay as the support path, untouched here. Plan 14-22 reports whether
any delivery arrived in the real run.

## Verification

Everything below was run from the worktree root
`/home/rob/src/rentular/source/.claude/worktrees/agent-a1b2475c3f15d689e`, not from the main
checkout the `<verify>` blocks name.

| Check | Result |
|---|---|
| `pnpm lint` (turbo, per-package tsconfig) | 4 successful, 4 total |
| `pnpm --filter @rentular/web lint` | exit 0, no output |
| `pnpm --filter @rentular/api exec vitest run src/__tests__/i18n-completeness.test.ts` | 1 file, 28 tests passed |
| `pnpm --filter @rentular/web build` | succeeds with `DB_PASSWORD` set to a placeholder, `/settings` 24.1 kB |
| `window.confirm` in the card | 0 |
| `refetchInterval` / `30000` / `5000` | 1 / 1 / 1 |
| `AlertDialog` in the card | 35 |
| `dark:` in either component | 0 |
| key-shaped identifiers in the connection card | 0 |
| em-dash or en-dash in either component | 0 |
| `webhook` in either component, case-insensitive | 0 and 0 |
| `value="signing"` in the settings page | 2 |
| `type="password"` in the paste card | 1 |
| anything outside the settings page naming the paste flag | 0 |
| `localStorage`, `sessionStorage` or `console.` in the paste card | 0 |

Every message key the two components use was checked against all four catalogues, including
that each interpolation placeholder in the catalogue matches the arguments passed.

The `pnpm --filter @rentular/web build` run needs `DB_PASSWORD` in the environment: without it
`/api/app-handoff/start` throws at module init while Next collects page data. That guard is
pre-existing and has nothing to do with this plan. Type checking and compilation both finish
before it.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] The worktree was 367 commits behind main and had none of phase 14**
- **Found during:** before Task 1
- **Issue:** the worktree was created from `a803941`, the tip of phase 11.2. `signingTypes.ts`,
  the `signing.*` catalogues, the Holosign API routes and the whole phase 14 planning
  directory were absent, so neither task could be written against its stated dependencies
- **Fix:** `git reset --hard a4cef32` after proving HEAD was a clean ancestor of main, which
  made it a fast-forward with nothing to lose
- **Cost if wrong:** nothing was written against the old tree, so the worst case was redoing
  the reset
- **Files modified:** none
- **Commit:** none, the branch pointer moved

**2. [Rule 3 - Blocking] The account address was not reachable from a client component**
- **Found during:** Task 1
- **Issue:** the connect confirmation has to name the landlord's account email, and nothing
  exposed it to a client component. `GET /settings/profile` does not return it, there is no
  `/me` route, no `SessionProvider` is mounted, and `DashboardUserContext` carried name, id
  and support address but not the address
- **Fix:** `userEmail` added to `DashboardUserContext` as an optional field, fed from
  `session.user?.email` in the dashboard layout, which already passed exactly that value to
  the sidebar and the mobile nav two lines above. The card reads it through
  `useDashboardUser()`
- **Cost if wrong:** if the session has no email the dialog names an empty address. The POST
  still works, because the API resolves the account address itself when the body carries none
- **Files modified:** `apps/web/components/DashboardUserContext.tsx`,
  `apps/web/app/(dashboard)/layout.tsx`
- **Commit:** 1915ebe

**3. [Rule 2 - Missing copy path] Two connect error codes have no catalogue entry**
- **Found during:** Task 1
- **Issue:** the connect route returns `ASK_AGAIN_TOMORROW`, `EMAIL_LOCKED` and `FORBIDDEN`.
  Only `FORBIDDEN` is in `signing.errors`, so the other two fall through `signingErrorKey` to
  `errors.failed`, which tells the landlord to reload and check where a document stands
- **Fix:** both are rendered from existing connect copy that says the right thing:
  `connect.askAgainTomorrow` and, when the lock date is known, `connect.emailStillLocked`.
  Everything else still goes through `signingErrorKey`. No string was added
- **Cost if wrong:** a landlord sees a sentence written for the hint under the Ask again
  button rather than one written for a refusal. The substance is the same
- **Files modified:** `apps/web/components/signing/HolosignConnectionCard.tsx`
- **Commit:** 1915ebe

**4. [Rule 2 - Missing critical functionality] A failed POST had nowhere to be read**
- **Found during:** Task 1
- **Issue:** the plan puts errors "under the action" but also forbids red text in
  `reconnect_required`. Since the request is made from inside a dialog, an error under the
  card is behind the dialog that is still open
- **Fix:** the dialog's action calls `preventDefault`, so the dialog stays open when the
  request is refused and the reason renders inside it. Under the card is used when no dialog
  is open. The `reconnect_required` state body still carries no failure wording
- **Cost if wrong:** a landlord has to close a dialog to see a message they already read
- **Files modified:** `apps/web/components/signing/HolosignConnectionCard.tsx`
- **Commit:** 1915ebe

**5. [Rule 2 - Missing critical functionality] A malformed key never reached the provider**
- **Found during:** Task 2
- **Issue:** the paste route validates the key shape with zod before calling Holosign, so a
  mistyped prefix is a 400 with no `code` and would have read as the generic failure
- **Fix:** a 400 without a code renders `paste.badKey`, the same as the provider's own
  refusal. Both mean the value is not a key that works, and that copy is the one that says
  what to check
- **Cost if wrong:** a landlord is told to check their key when something else returned a 400
- **Files modified:** `apps/web/components/signing/HolosignPasteKeyCard.tsx`
- **Commit:** d93da6d

### Deliberate deviations carried from the plan

- `reconnectButton` names `status.email`, the address stored on the connection, and the POST
  carries no email, which the plan ordered against the UI-SPEC's "account email" text.
- The plan's `<verify>` blocks all start with `cd /home/rob/src/rentular/source`, the main
  checkout. Every command was run from the worktree root instead.

### Assumption Drift (advisory)

**The CSRF headers a POST has to send.** The plan asks for "the same CSRF headers on POST that
the page analog sends", which reads as if a token header exists. It does not: the API's
protection is `hono/csrf`, an Origin check with a per-path skip list
(`apps/api/src/lib/csrfPolicy.ts`), and the browser sends `Origin` by itself. The analog
(`import/page.tsx`) sends `credentials: "include"` and `Content-Type: application/json`, and
that is what the three POSTs here send. Nothing is missing; the mitigation named in T-14-109
holds because the Holosign routes are not in the skip list.
- **Cost if wrong:** none observed. If a token header is ever introduced, these three fetches
  need it like every other mutating call in the app.

## Known Stubs

None. Both components are wired to live endpoints, and the settings tab renders the real card.

## Threat Flags

None. No new network surface, auth path, file access or schema change: two components and one
page edit, all talking to routes plan 14-12 already shipped and guarded.

## Self-Check: PASSED

- `apps/web/components/signing/HolosignConnectionCard.tsx` FOUND
- `apps/web/components/signing/HolosignPasteKeyCard.tsx` FOUND
- `apps/web/app/(dashboard)/settings/page.tsx` FOUND, modified
- commit 1915ebe FOUND
- commit d93da6d FOUND
