# Deferred items, phase 11.1

Out-of-scope discoveries. Found while executing, not fixed, because they are
not caused by the task's own changes.

## From plan 14

### 1. The contract form's payment method is silently dropped on save

`apps/web/app/(dashboard)/leases/page.tsx:543` sends `paymentMethod` in the
create and update payload, but `createLeaseSchema` in
`apps/api/src/routes/leases.ts` has no `paymentMethod` field, and the schema is
not strict, so zod strips the key before the handler sees it. The column is
only ever written by the mandate flow at `apps/api/src/routes/gocardless.ts:564`
(`paymentMethod: "gocardless"`). A landlord who picks "Manual" or
"Bank transfer" in the contract form therefore changes nothing.

Found during plan 14 task 1, while deciding what the new SEPA lead-time field
should be gated on. Not fixed: adding `paymentMethod` to the lease schema would
let the form set a lease to `gocardless` without a mandate, which touches the
D-03 eligibility rule and the mandate lifecycle, so it is a product decision
rather than a bug fix (deviation rule 4 territory, and not in this plan's
scope).

Consequence for plan 14, already accounted for: the lead-time input renders
only while the form's method is `gocardless`, which in practice means a
contract whose mandate was already set up. A new contract is never
`gocardless` at create time, so it keeps the column default of 5 until the
mandate exists, which is what the plan specifies.

### 2. The payments list shows due dates as raw ISO, not dd/mm/yyyy

`apps/web/app/(dashboard)/payments/page.tsx` renders `{payment.dueDate}`
directly in the desktop table and in the mobile cards, so a Belgian landlord
reads `2026-12-04` instead of `04/12/2026`. The project rule is dd/mm/yyyy
through `formatDate()`.

Found during plan 14 task 2. Not fixed: the lines are outside the task's
changes, and the fix would touch rows no part of this plan is responsible for.
`formatDate` is now imported in that file for the collect dialog, so the change
is a one-liner per call site whenever it is picked up.

## From plan 15

### 3. Three payment routes still load the row before the access filter

`GET /payments/:id` (`apps/api/src/routes/payments.ts:941`),
`POST /payments/:id/cancel` (`:1403`) and `GET /payments/manual-marks`
(`:929`) still select by id alone and check the role afterwards. This is
Pitfall 5 of the research: not a live hole, because every one of them returns
404 or 403 before any field reaches the caller, but it is the shape the
`bankAccounts.ts` IDOR grew out of, and the next person to add a field to one
of those responses has nothing stopping them.

`loadCollectableRow`, added by plan 15 at `:129`, is the replacement and is
already used by collect, preview and retry. Converting the three above is a
mechanical change plus their own route tests.

Found during plan 15 task 1. Not fixed: the plan scopes the helper to the
three collect-path handlers, and changing `/:id/cancel` also means deciding
what to do about its `transitionPayment` read-then-write, which plan 21 is
already touching for the mandate cascade (D-41, D-42). Doing half of that here
would collide with it.

### 4. `POST /payments/:id/cancel` cancels through a read-then-write

Same file, `:1427`: the handler reads the status, calls GoCardless, then calls
`transitionPayment`, which is the unlocked read-then-write D-26 names. Two
cancels of one row can both pass the status check. The money consequence is
much smaller than the collect's (a double cancel is idempotent at GoCardless
and the row ends `cancelled` either way), which is why it is deferred rather
than fixed, but it is the last caller of that pattern on a GoCardless path.
Plan 21 owns the cancel path, so it belongs there.
