/**
 * The Smovin import is the second way a property row gets created, so it needs
 * the same free plan limit as POST /properties. The decision is split out into
 * a pure function because importWriteWorker.ts starts a BullMQ worker on
 * import and cannot be loaded in a test.
 *
 * Duplicates are the subtle case: a re-import that matches an existing address
 * reuses that row, which means it costs no slot and must stay allowed even
 * when there are no slots left, otherwise a landlord on Gratis could no longer
 * re-run an import to pick up new tenants or leases.
 */

import { describe, it, expect } from "vitest";
import {
  decidePropertySlot,
  planImportSlots,
  PLAN_LIMIT_SKIP_MESSAGE,
} from "../importPlanLimit";

describe("Phase 12-05 / decidePropertySlot", () => {
  it("BILL-06: an unlimited account never runs out of slots", () => {
    expect(decidePropertySlot({ remaining: null }, false)).toEqual({
      allowed: true,
      remaining: null,
    });
  });

  it("BILL-02: a new property takes one slot", () => {
    expect(decidePropertySlot({ remaining: 2 }, false)).toEqual({
      allowed: true,
      remaining: 1,
    });
  });

  it("BILL-02: the last slot is spent and nothing goes negative", () => {
    const afterLast = decidePropertySlot({ remaining: 1 }, false);
    expect(afterLast).toEqual({ allowed: true, remaining: 0 });
    expect(decidePropertySlot(afterLast as { remaining: number }, false)).toEqual({
      allowed: false,
      remaining: 0,
    });
  });

  it("BILL-02: a new property is refused when no slots are left", () => {
    expect(decidePropertySlot({ remaining: 0 }, false)).toEqual({
      allowed: false,
      remaining: 0,
    });
  });

  it("D-06: a duplicate reuses the existing row and costs no slot", () => {
    expect(decidePropertySlot({ remaining: 0 }, true)).toEqual({
      allowed: true,
      remaining: 0,
    });
    expect(decidePropertySlot({ remaining: 2 }, true)).toEqual({
      allowed: true,
      remaining: 2,
    });
  });
});

describe("Phase 12-05 / planImportSlots", () => {
  it("BILL-02: spends the slots in order and counts what it had to skip", () => {
    expect(planImportSlots([false, false, true, false], 2)).toEqual({
      allowed: [true, true, true, false],
      skippedPlanLimit: 1,
    });
  });

  it("BILL-06: unlimited allows every property and skips none", () => {
    expect(planImportSlots([false, false, false, true], null)).toEqual({
      allowed: [true, true, true, true],
      skippedPlanLimit: 0,
    });
  });

  it("BILL-02: with no slots left only the duplicates get through", () => {
    expect(planImportSlots([false, true, false], 0)).toEqual({
      allowed: [false, true, false],
      skippedPlanLimit: 2,
    });
  });

  it("an empty selection decides nothing", () => {
    expect(planImportSlots([], 3)).toEqual({ allowed: [], skippedPlanLimit: 0 });
  });

  it("the skip message names the limit without naming a price", () => {
    expect(PLAN_LIMIT_SKIP_MESSAGE).toBe(
      "Not imported: the free plan is limited to 3 properties"
    );
  });
});
