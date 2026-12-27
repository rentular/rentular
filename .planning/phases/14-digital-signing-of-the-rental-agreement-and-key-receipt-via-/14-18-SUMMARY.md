---
phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-
plan: 18
subsystem: ui
tags: [react, next, next-intl, react-query, holosign, lease, signing, upload]

# Dependency graph
requires:
  - phase: 14
    plan: 05
    provides: the signing.* catalogue, apps/web/lib/signingTypes.ts and SigningReconnectBanner
  - phase: 14
    plan: 11
    provides: the lease signing routes (state, agreement, key receipt, send, withdraw, pdf) and the canSend flag
provides:
  - S2, the signing card on the lease page, polling the state route as the UI contract sets
  - S3, the agreement dialog with the route choice, recipients, particulars, clauses and upload
  - S3b, the key receipt dialog with its five inputs
  - downloadBlob, an exported helper that fetches a PDF from a Rentular route and saves it
affects: [14-19, 14-20, lease detail page]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "A card takes its edit right from its own API response (state.canSend), never from a page prop, following ContractBalanceCard's data.canEdit"
    - "A send floor: a just-sent row stays on sending until a read newer than the send has come back, so a two-state flicker is never shown"
    - "Repeatable add and remove rows, the first in apps/web, bounded client-side to the API's own schema limits"
    - "A multipart post that sets no content type by hand, so the browser writes the part boundary and the Origin the API's CSRF check reads"

key-files:
  created:
    - apps/web/components/signing/SigningCard.tsx
    - apps/web/components/signing/SendAgreementDialog.tsx
    - apps/web/components/signing/SendKeyReceiptDialog.tsx
  modified:
    - apps/web/components/leases/FormalNotice.tsx
    - apps/web/app/(dashboard)/leases/[id]/page.tsx

key-decisions:
  - "downloadBlob fetches and saves; the anchor-and-revoke step it shares with downloadPdf was lifted into a private saveBlob, so downloadPdf stays synchronous and the formal notice download behaves exactly as before"
  - "Both draft branches render one shared discardControl element, so a stored draft always has a discard control whether or not it can be sent"
  - "A send action is tracked by an explicit flag, not derived from the status, so the not-connected hint never replaces a discard, a withdraw or a download"
  - "The card's CardDescription reuses signing.connect.intro: there is no signing.documents.intro key and this plan adds no string"
  - "The clause toggle is the button role=switch pattern the UI contract's accessibility section names; the there-is-none boxes are real checkboxes, following the sr-only checkbox and styled track used six times in settings/page.tsx"
  - "The inventory expert name key is a constant in the dialog: the state route lists particulars for an empty clause selection, so clause.inventoryExpertName never appears in state.particulars"
  - "A recipient with no email links to /tenants, because this app has no per-tenant page"

patterns-established:
  - "Polling intervals come from the latest data through one pollInterval function, so the three cases of the contract are readable in one place"
  - "A dialog refusal branches on code alone: RECONNECT_REQUIRED closes with no error, DOCUMENT_IN_FLIGHT toasts and closes so the open document is visible, everything else stays on screen"

requirements-completed: [SIG-01, SIG-02, SIG-07, SIG-09, SIG-12, SIG-13, SIG-15, SIG-08]

# Metrics
duration: 70min
completed: 2026-12-27
---

# Phase 14 Plan 18: The Lease Signing Surfaces Summary

The lease page now carries a signing card with one row per document, and two dialogs behind it: the rental agreement, generated from the lease or uploaded as a PDF, and the key receipt. Every control on a row comes from `canSend` in the API's own answer, a stored document that never went out can be sent again unchanged or discarded, and a completed one downloads from Rentular.

## What Was Built

### Task 1: the signing card and the download helper

`FormalNotice.tsx` gained `downloadBlob(url, fileName): Promise<boolean>`, which fetches with `credentials: "include"`, checks `res.ok` and saves the blob. The anchor-and-revoke step it has in common with `downloadPdf` moved into a private `saveBlob`; `downloadPdf` still takes base64 and still runs synchronously, so the formal notice download is byte for byte the same behaviour.

`SigningCard` is a client component with `{ leaseId, apiUrl }` and no edit prop at all. It reads `GET /api/v1/leases/:id/signing` under the key `["lease-signing", leaseId]` and sets `refetchInterval` from the latest data: `5000` while either document is `sending`, `60000` while either is `sent` or `partially_signed`, `false` otherwise. The card is a two-analog assembly, the header from `GoCardlessConnectionCard.tsx:126-130` and the `rounded-lg border p-2` rows from `FormalNotice.tsx:209`.

The row states, in the order the code tests them:

| Row | Badge and icon | Detail | Action |
|-----|----------------|--------|--------|
| sending, or just sent | amber, `Loader2 animate-spin` | `documents.sendingSlow` once the view says so | none |
| nothing stored | outline, `FileText` | none | send, opens the dialog |
| stored draft, `canResend` false | outline, `FileText` | `documents.incompleteDraft` | discard, the row's one control |
| stored draft, `canResend` true | outline, `FileText` | `documents.waitingToSend`, then discard as a `variant="link"` control | send again, posting to the existing row |
| sent, partially signed | secondary, `Clock` | `signedBy`, `awaitingFrom`, `expiresOn` | withdraw behind an `AlertDialog` |
| completed | default, `CheckCircle2` | `completedOn`, `signatureType`, `undelivered` | download from Rentular |
| send failed | destructive, `AlertTriangle` | the mapped `errors.*` copy for the stored code | send again on the row, or a fresh document when the bytes are gone |
| expired, voided | outline muted, `Hourglass` or `CircleSlash` | `expiredOn`, or nothing for voided | a fresh document through the dialog |

`SigningCard` renders after `FormalNoticeCard` inside the `data && (<>...</>)` fragment on the lease page, with the page's own `apiUrl` and no `canEdit`.

### Task 2: the agreement dialog

Route choice, then the recipients, then (generate route only) the particulars and the clauses, or (upload route only) the drop zone.

The particulars render one input per `state.particulars` entry. `text` is an `Input`, `date` a `LocaleDateInput`, `choice` a `RadioGroup` whose value starts at `""` so nothing is preselected, and `text_or_none` an `Input` with a there-is-none box that disables it and sends the key with an empty string. A descriptor with a `suggestion` starts prefilled and carries `particulars.domicileHint`. `requiredWhen` turns an optional answer on once the descriptor it names has one of its values; `requiredUnless` turns a required one off once every key it lists has an answer, and `particulars.registerOrBirthHint` goes over the first such descriptor of each party.

Clauses follow the verdict table exactly. `enforceable` and `permitted_unenforceable` get a `role="switch"` toggle with the reason line always rendered beneath, before anything is ticked. `void` gets a `Ban` icon, the destructive badge and the reason, and no interactive element of any kind. The void group sits behind a `Separator` and `clauses.unavailableHeading`.

The upload route posts `FormData` with the part `file` and sets no content type by hand. Size and extension are checked before any request.

### Task 3: the key receipt dialog

Direction with nothing defaulted, handover date defaulting to today, the keys list starting with one row and bounded at thirty, the meters list starting empty and bounded at twenty, and lock change defaulting to none. Remove buttons are icon buttons carrying `send.remove` as their `aria-label`, and the keys row loses its remove button when one row is left. Nothing is prefilled from a previous receipt.

## Must-Have Truths, with the Evidence

| Truth | Where it lives |
|-------|----------------|
| Actions come from `canSend`, not from the page | `SigningCard.tsx`, the `if (!state.canSend) action = null` gate plus the `state.canSend` guard on the in-detail discard. `grep -c canEdit SigningCard.tsx` is 0 |
| No row offers a send the server can only refuse | A stored draft with `canResend` false renders no send button at all, because its open slot would make every send answer `DOCUMENT_IN_FLIGHT`. Send and send again are also disabled while `connectionState` is `reconnect_required` |
| Every stored draft has a discard control | One shared `discardControl` element, used by both draft branches |
| Send again posts to the existing row | `act(kind, view.id, "send")` posts `/:documentId/send`. It never opens a dialog and never creates a row |
| The charges billing method is asked with nothing preselected | `choice` renders `RadioGroup value={answers[key] ?? ""}`. `grep -n chargesType SendAgreementDialog.tsx` returns nothing: the component has no special case for that key |
| The register number and birth data are an either/or | With the register number typed, both birth inputs lose their required mark and the send is enabled; with the birth date and place filled, the register number loses its mark and the send is enabled; with the birth date alone the send stays disabled, because `nationalRegister.requiredUnless` still lists the unanswered birth place |
| A void clause has no control, an unenforceable one says so first | The void branch renders a `Ban` icon and text only; the reason line for `permitted_unenforceable` is rendered unconditionally, not behind the toggle |
| A completed document comes from Rentular | `downloadBlob(`${base}/${id}/pdf`)`. `grep -c holosign.co SigningCard.tsx` is 0 |
| A landlord can upload their own PDF | The upload route posts `FormData` to `/agreement/upload` |

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] The worktree was based on phase 11.2, not on phase 14**

- **Found during:** before task 1
- **Issue:** the worktree branch pointed at `a803941`, which predates every phase 14 commit. `.planning/phases/14-.../` did not exist, nor did `apps/web/lib/signingTypes.ts` or `SigningReconnectBanner.tsx`, so neither dependency of this plan was present.
- **Fix:** `git merge --ff-only main`. The worktree HEAD was an ancestor of `main`, so this was a fast-forward with no merge commit and no conflict.
- **Cost if wrong:** nothing. A fast-forward of an ancestor cannot lose work, and the orchestrator's merge back is unaffected.
- **Files modified:** none of this plan's; the worktree tree now matches `a4cef32`.
- **Commit:** none (a fast-forward writes no commit)

**2. [Rule 1 - Bug] The not-connected hint swallowed an incomplete draft's discard control**

- **Found during:** task 1, self-review against the must-have truths
- **Issue:** the first draft derived "is this a send action" from the document status. A stored draft with `canResend` false renders a discard control, but the status is `draft`, so on a lease whose signing account is in `not_connected`, `pending`, `approved`, `declined` or `expired` the discard was replaced by the not-connected hint. That is the exact denial of service T-14-116d names: a row holding the lease's only slot, with no control to clear it.
- **Fix:** an explicit `actionIsSend` flag, set only where a send, send again or dialog-opening button is built. A discard, a withdraw and a download are never replaced.
- **Cost if wrong:** a lease stuck with a row nobody can clear until the reconciler closes it, roughly fifteen minutes later, with the landlord given no explanation in the meantime.
- **Files modified:** `apps/web/components/signing/SigningCard.tsx`
- **Commit:** 04bb88e

**3. [Rule 1 - Bug] `canSend` false left the in-detail discard control on screen**

- **Found during:** task 1, same review
- **Issue:** the waiting-document row puts its discard control inside the detail lines rather than beside send again, so the `action = null` gate for a caller who may not send did not reach it. The plan requires no send, send again, withdraw, discard or download button for such a caller.
- **Fix:** the in-detail discard is only pushed when `state.canSend` is true.
- **Cost if wrong:** presentation only. The API refuses a withdraw below manager whatever the browser shows, so the button would have 403'd rather than discarded anything. It still misled about what the viewer may do.
- **Files modified:** `apps/web/components/signing/SigningCard.tsx`
- **Commit:** 04bb88e

### Deliberate departures from the plan text

**4. `downloadPdf` calls the extracted step, not `downloadBlob` itself**

The plan asks for `downloadBlob(url, fileName): Promise<boolean>` that fetches, and for `downloadPdf` to call it. Those two cannot both hold: `downloadPdf` starts from base64 inside a JSON body and has no URL to fetch. Routing it through `downloadBlob` would mean creating an object URL, fetching it back and creating a second one, and would turn a synchronous function into an asynchronous one, which the same paragraph forbids ("behaviour of the formal notice download is unchanged") and which matters because `FormalNoticeDialog` calls it in a loop over every liable tenant. So the shared part, the anchor and the deferred revoke, became a private `saveBlob`, and both public functions end there. `downloadBlob` has the signature and the fetching behaviour the plan specifies.

**5. Task order was 2, 3, 1 rather than 1, 2, 3**

`SigningCard` imports both dialogs, so committing it first would have left a commit that does not typecheck. The dialogs depend only on code that already existed. Each of the three commits typechecks on its own.

**6. The card's `CardDescription` reuses `signing.connect.intro`**

See the catalogue note below.

**7. A recipient with no email links to `/tenants`**

The plan says "a link to that tenant's page". `apps/web/app/(dashboard)/tenants/` holds a single `page.tsx` and there is no `[id]` route, so the link goes to the tenant list, which is where the landlord edits a tenant.

**8. The send floor covers send again, not the first send from a dialog**

The floor exists so a row does not flicker through two states when a mutation's own response already carries a later status. `SigningCard` never reads a mutation's response document at all, so the flicker it guards against can only come from the resend path, which is where the floor is set. A first send from a dialog is answered by the server with `sending` already, and the refetched state carries that, so the row reads `sending` for the same reason without a floor. Setting the floor on every dialog close would have shown `sending` for a few hundred milliseconds after a `RECONNECT_REQUIRED` refusal, where nothing is being sent.

## Assumption Drift (advisory)

**1. "Both rows always render" and the sending floor**

- **Planned:** the UI contract's floor is phrased as "even if the mutation's own response already carries a later status", which assumes the card reads the mutation's response.
- **Actual:** the card ignores every mutation response and renders only the refetched state, so the floor had to be rebuilt as "stay on sending until a read newer than the send comes back".
- **Why:** reading a mutation's document into the row and also polling the state route would give two writers for one row.
- **Cost if wrong:** a resent row could sit on `sending` one render longer than necessary. Nothing is lost, and the next poll corrects it.

## Known Catalogue Gaps

**`signing.documents.intro` (or an equivalent card description) does not exist.** The plan asks for "a `CardHeader` with title and intro" and the UI contract places the empty-state block "between the `CardDescription` and the first row", so a description is expected; the 244 keys plan 14-05 wrote have no key for it. This plan adds no string, so the card reuses `signing.connect.intro`, which reads correctly on a lease ("Rentular sends the rental agreement and the key receipt from your own Holosign account...") but was written for the settings panel and overlaps slightly with `documents.emptyBody` while nothing has been sent. A purpose-written `signing.documents.intro` in four locales would replace it with a one-line change.

Everything else resolved against the catalogue as written, including the lease type labels for `clauses.verdictsFor`, which plan 14-05 deliberately left to `leases.typeResidentialLong` and its siblings.

## Cross-Plan Notes

**`clause.inventoryExpertName` can never appear in `state.particulars`.** `routes/leaseSigning.ts:329` calls `listParticulars` with `selectedClauseIds: []`, and `clauseInputDescriptors` only emits that descriptor when `inventory_fixed_expert` is selected. The dialog therefore holds the key as a constant and appends the answer to `particulars` itself. If a later plan wants the browser to stop hardcoding it, the state route would have to list conditional clause inputs, which it currently cannot.

**The upload route this plan posts to is plan 14-15's.** `POST /:id/signing/agreement/upload`, multipart, one part named `file`, no content type set by the browser's caller. Nothing from 14-15 is imported.

**`apps/web/messages/*/common.json` was not touched**, nor was any file owned by 14-15, 14-16 or 14-17.

## Duplication Left for the Merge

The recipients block, about twenty five lines, is written twice: once in `SendAgreementDialog.tsx` and once in `SendKeyReceiptDialog.tsx`. Both files belong to this plan, so this is not a cross-worktree hazard, but a `SigningRecipients` component would be the obvious factoring after the merge. It was left duplicated because the plan's artifact list gives each dialog exactly one export and names one exported helper for the whole plan.

The refusal-code branch (`RECONNECT_REQUIRED` closes silently, `DOCUMENT_IN_FLIGHT` toasts and closes, everything else stays) is also written twice for the same reason.

Nothing was duplicated from or for plan 14-17. The two plans share only the `apps/web/components/signing/` directory, and no file in it.

## Verification

Run from `/home/rob/src/rentular/source/.claude/worktrees/agent-a8d18cc7707dd0adf`, the worktree root, not from the main checkout the `<verify>` blocks name.

| Check | Result |
|-------|--------|
| `pnpm lint` (turbo, four packages) | 4 successful, 4 total |
| `pnpm --filter @rentular/web lint` | exit 0 |
| `pnpm --filter @rentular/api lint` | exit 0 |
| `pnpm --filter @rentular/web build` | exit 0, `/leases/[id]` 11.2 kB to 21.5 kB |
| `pnpm --filter @rentular/api exec vitest run src/__tests__/i18n-completeness.test.ts` | 28 passed, exit 0 |

The build needs `DB_PASSWORD` and the auth secret set, or page-data collection for `/api/auth/[...nextauth]` fails. That is a pre-existing requirement of this repo and not a product of this plan; dummy values were used.

Every acceptance grep in all three tasks was run and its real output observed; all pass. `grep -cP '[\x{2014}\x{2013}]'` is 0 for all three new files, for the modified `FormalNotice.tsx`, and for the whole diff.

## Self-Check: PASSED

All three created components, the modified `FormalNotice.tsx` and this summary exist on disk, and all three commits (e1d415a, adecc94, 04bb88e) are in the log.
