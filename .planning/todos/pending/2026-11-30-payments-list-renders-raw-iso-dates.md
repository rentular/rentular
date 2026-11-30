---
created: 2026-11-30T00:00:00.000Z
title: The payments list renders due dates as raw ISO instead of dd/mm/yyyy
area: web
files:
  - apps/web/app/(dashboard)/payments/page.tsx
---

## Problem

The payments list renders due dates as raw ISO strings. The project convention, and
what every other page does, is dd/mm/yyyy through `formatDate()`.

## Why it matters

Belgian users read dd/mm/yyyy. An ISO date is not wrong so much as foreign, and the
payments list is the screen a landlord checks most often when chasing rent. It is also
the one place where a misread date has consequences, since the due date is what
determines whether rent is late.

Phase 11.1 plan 14 assumed this page already had a date formatter in scope and
recorded the mismatch as assumption drift rather than widening its own scope.

## Approach

Use `formatDate()` as the rest of the app does. Check whether the same page renders
any other date (charge date, paid date) the same way, and fix them together rather
than one at a time.
