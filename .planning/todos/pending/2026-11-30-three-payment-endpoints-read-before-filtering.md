---
created: 2026-11-30T00:00:00.000Z
title: Three payment endpoints read the row before filtering by owner
area: api
files:
  - apps/api/src/routes/payments.ts
---

## Problem

`GET /payments/:id`, `POST /payments/:id/cancel` and `GET /payments/manual-marks`
read the payment row with no owner scoping, then check access afterwards.

Verified on 2026-11-30 for `GET /payments/:id`: the select is at line 828, the role
check at 839, the 404 at 841, the data returned at 844.

**There is no live leak.** The role check runs before anything is returned, and a
landlord requesting another landlord's payment id gets a 404. This is not an open
vulnerability and does not need an emergency fix.

## Why it is still worth fixing

It is the exact shape of the cross-landlord IDOR this codebase already shipped in
`bankAccounts.ts`, fixed in `431f8c2`. When the owner filter lives in a separate
statement after the read, correctness depends on every future edit preserving an
ordering that nothing enforces. Move the check, add an early return above it, add a
second response path, or refactor the handler, and it leaks the same day.

Phase 11.1 plan 15 built the new collect, preview and retry endpoints the other way
round: `inArray(leases.propertyId, accessibleIds)` sits inside the query's own WHERE,
so an inaccessible row cannot be loaded at all, and inaccessible and missing return
byte-identical responses so the endpoint is not an existence oracle either.

## Approach

Reuse plan 15's `loadCollectableRow` shape, or at minimum put the accessible-property
filter inside each query's WHERE rather than checking after the fact. Then assert the
filter was **built**, with a spy on `inArray`, not merely that the response is a 404: a
mocked database returns no row whether or not the filter is present, so a
status-code-only test passes on completely unprotected code. Plan 15's tests do this
and are the model.

One related item from the same finding: `POST /payments/:id/cancel` is the last
GoCardless path still calling `transitionPayment` after a read, which is the
read-then-write shape phase 11.1 replaced everywhere else with a compare-and-set.
