---
created: 2026-11-30T00:00:00.000Z
title: The contract form's payment method selection is silently discarded
area: api
files:
  - packages/shared/src/ (createLeaseSchema)
  - apps/api/src/routes/leases.ts
  - apps/web/app/(dashboard)/leases/new/page.tsx
---

## Problem

The contract form sends a `paymentMethod`, and `createLeaseSchema` drops it. Verified
on 2026-11-30: `leases.paymentMethod` is written in exactly two places in the whole
codebase.

- `apps/api/src/routes/gocardless.ts:564` sets it to `"gocardless"` when a mandate is
  established.
- `apps/api/src/services/smovinMapper.ts:427` and `:483` set it to `"bank_transfer"`
  on import.

Nothing in the lease create or update path writes it. A landlord choosing a payment
method on the contract form has their choice accepted by the UI and thrown away.

## What this does NOT break

Automatic SEPA collection (PAY-04, phase 11.1) is fine. Its eligibility rule is
`paymentMethod = 'gocardless'` AND an active mandate, and the mandate flow sets the
method at the same moment it creates the mandate, so the two conditions coincide.
This was checked before filing, to avoid recording a false alarm.

## Why it still matters

A control that silently does nothing is worse than no control. The landlord's mental
model is that they chose how this tenant pays, and the only thing that actually
decides it is whether someone later ran the mandate flow. A lease imported from Smovin
stays `bank_transfer` regardless of what the form showed.

## Approach

Decide which way round it should be. Either the form's selection is authoritative and
the schema should accept and persist it, or payment method is a derived fact owned by
the mandate flow and the form should not offer the control at all. Picking the second
is a smaller change and arguably more honest.

Found by the phase 11.1 plan 14 executor and recorded in its deferred-items list.
