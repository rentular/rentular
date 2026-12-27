# Clause-conditional particulars are invisible to the signing state route

**Found:** 2026-12-27, during phase 14 wave 4 (plan 14-18 reported it, verified on main).

## What

`GET /api/v1/leases/:id/signing` builds its `particulars` list with
`listParticulars({ ..., selectedClauseIds: [], clauseInputs: {} })`
(`apps/api/src/routes/leaseSigning.ts:329`).

`listParticulars` only emits the `clause.inventoryExpertName` descriptor when
`selectedClauseIds` contains `inventory_fixed_expert`
(`apps/api/src/services/leaseParticulars.ts:635`). With an empty selection it
never can. So the browser cannot learn from the state route that ticking the
fixed-expert inventory clause requires an expert's name.

`SendAgreementDialog.tsx` works around it by holding `clause.inventoryExpertName`
as a constant and appending the answer itself.

## Why it is not urgent

`inventory_fixed_expert` is the only clause-conditional particular today:
`grep -n selectedClauseIds apps/api/src/services/leaseParticulars.ts` returns the
type member, that one check, and the pass-through. The dialog's constant
therefore covers the whole surface, and the send path validates server-side
regardless, so nothing can be sent without the name.

## Why it will bite

The next clause that needs an input will be added to `leaseParticulars.ts` and
will be missing from the dialog, with nothing failing in CI to say so: the state
route will keep returning a list that does not mention it, and the dialog will
keep appending only the one key it knows.

## Options

1. Have the state route return the clause-conditional descriptors separately,
   keyed by the clause that triggers them, so the dialog can look them up rather
   than hardcode one.
2. Make the dialog re-request particulars when the clause selection changes
   (a POST, since the selection is the input).
3. A test that asserts the dialog knows every descriptor
   `leaseParticulars.ts` can emit under a non-empty selection. Cheapest of the
   three and catches the regression rather than preventing it.

Option 3 alone would be enough to stop it being silent.
