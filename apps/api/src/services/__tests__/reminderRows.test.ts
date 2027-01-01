/**
 * Which rows the evening overdue pass reminds.
 *
 * The point of this file is the last describe block: a failed debit is
 * reminded exactly when the daily retry pass will not take it, so every
 * fixture below is also asserted against the REAL willAutoRetryFailedDebit.
 * If the two rules ever drift apart, a tenant's arrears sit in the gap,
 * retried by nothing and chased by nothing, and these tests fail. A draft lease
 * is the one documented exception to that rule and is asserted separately.
 */

import { describe, it, expect } from "vitest";
import { isOverdueReminderRow } from "../reminderRows";
import { willAutoRetryFailedDebit } from "../sepaCollection";
import { REMAINDER_NOTE } from "../expectedPayments";

// The row and lease shapes are taken from the retry rule itself, so a change
// to its inputs is a type error here rather than a silent divergence.
type Row = Parameters<typeof willAutoRetryFailedDebit>[0];
type Lease = Parameters<typeof willAutoRetryFailedDebit>[1];
type Ctx = { today: string; autoCollectEnabled: boolean };

const TODAY = "2026-11-30";

function daysBefore(day: string, n: number): string {
  const base = Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
  return new Date(base - n * 86_400_000).toISOString().slice(0, 10);
}

/** A failed debit the daily retry pass would take, with automatic collection on. */
const retryableRow: Row = {
  status: "failed",
  gocardlessPaymentId: "PM0001",
  sepaAutoRetriedAt: null,
  isIgnored: false,
  amount: "1045.00",
  dueDate: daysBefore(TODAY, 10),
  notes: "auto-generated expected payment",
};

const liveLease: Lease = {
  status: "active",
  paymentMethod: "gocardless",
  gocardlessMandateId: "MD0001",
};

const row = (over: Partial<Row>): Row => ({ ...retryableRow, ...over });
const lease = (over: Partial<Lease>): Lease => ({ ...liveLease, ...over });

const on = { today: TODAY, autoCollectEnabled: true };
const off = { today: TODAY, autoCollectEnabled: false };

describe("isOverdueReminderRow: pending rows", () => {
  it("reminds a pending row whatever the lease and the flag", () => {
    for (const ctx of [on, off]) {
      for (const l of [
        liveLease,
        lease({ gocardlessMandateId: null }),
        lease({ paymentMethod: "bank_transfer" }),
        lease({ status: "terminated" }),
      ]) {
        expect(isOverdueReminderRow(row({ status: "pending" }), l, ctx)).toBe(true);
      }
    }
  });

  it("reminds a pending row that carries no GoCardless id and no retry stamp", () => {
    expect(
      isOverdueReminderRow(
        row({ status: "pending", gocardlessPaymentId: null }),
        liveLease,
        on,
      ),
    ).toBe(true);
  });
});

describe("isOverdueReminderRow: failed rows the daily job will not retry", () => {
  it("reminds a manual Collect that failed while automatic collection is off", () => {
    // The shipped default. This is the hole the plan exists to close: before
    // the fix such a row was never retried and never reminded.
    expect(isOverdueReminderRow(retryableRow, liveLease, off)).toBe(true);
  });

  it("reminds a failed row whose lease lost its mandate", () => {
    expect(isOverdueReminderRow(retryableRow, lease({ gocardlessMandateId: null }), on)).toBe(true);
  });

  it("reminds a failed row whose lease no longer pays by GoCardless", () => {
    expect(isOverdueReminderRow(retryableRow, lease({ paymentMethod: "bank_transfer" }), on)).toBe(true);
  });

  it("reminds a failed row whose one automatic retry was already used", () => {
    expect(
      isOverdueReminderRow(row({ sepaAutoRetriedAt: new Date("2026-11-24T02:00:00Z") }), liveLease, on),
    ).toBe(true);
  });

  it("reminds a failed row with no GoCardless payment to retry", () => {
    expect(isOverdueReminderRow(row({ gocardlessPaymentId: null }), liveLease, on)).toBe(true);
  });

  it("reminds a failed row that is too old for the retry pass", () => {
    expect(isOverdueReminderRow(row({ dueDate: daysBefore(TODAY, 61) }), liveLease, on)).toBe(true);
  });

  it("reminds a failed remainder row past its own wider retry window", () => {
    expect(
      isOverdueReminderRow(
        row({ dueDate: daysBefore(TODAY, 201), notes: REMAINDER_NOTE }),
        liveLease,
        on,
      ),
    ).toBe(true);
  });

  it("reminds a failed row on a lease that is no longer active", () => {
    expect(isOverdueReminderRow(retryableRow, lease({ status: "terminated" }), on)).toBe(true);
  });

  it("reminds a failed row on an expired lease", () => {
    // Arrears stay lawfully collectable once a lease has run out.
    expect(isOverdueReminderRow(retryableRow, lease({ status: "expired" }), on)).toBe(true);
  });
});

describe("isOverdueReminderRow: draft leases", () => {
  // The single documented exception to "retried or reminded" (D-04, D-39):
  // nothing has been agreed on a draft, so no rent is chased on one.
  it("never reminds a pending row on a draft lease", () => {
    for (const ctx of [on, off]) {
      expect(isOverdueReminderRow(row({ status: "pending" }), lease({ status: "draft" }), ctx)).toBe(
        false,
      );
    }
  });

  it("never reminds a failed row on a draft lease", () => {
    for (const ctx of [on, off]) {
      expect(isOverdueReminderRow(retryableRow, lease({ status: "draft" }), ctx)).toBe(false);
      expect(
        isOverdueReminderRow(row({ gocardlessPaymentId: null }), lease({ status: "draft" }), ctx),
      ).toBe(false);
    }
  });

  it("a draft failed row is neither retried nor reminded, by design", () => {
    const draft = lease({ status: "draft" });
    for (const ctx of [on, off]) {
      expect(
        willAutoRetryFailedDebit(retryableRow, draft, {
          today: ctx.today,
          enabled: ctx.autoCollectEnabled,
        }),
      ).toBe(false);
      expect(isOverdueReminderRow(retryableRow, draft, ctx)).toBe(false);
    }
  });

  it("still reminds a pending row on a terminated or an expired lease", () => {
    for (const status of ["terminated", "expired"]) {
      for (const ctx of [on, off]) {
        expect(isOverdueReminderRow(row({ status: "pending" }), lease({ status }), ctx)).toBe(true);
      }
    }
  });
});

describe("isOverdueReminderRow: failed rows the daily job will still retry", () => {
  it("does not remind a failed row the retry pass will take", () => {
    expect(isOverdueReminderRow(retryableRow, liveLease, on)).toBe(false);
  });

  it("does not remind a failed remainder row still inside its wider window", () => {
    expect(
      isOverdueReminderRow(
        row({ dueDate: daysBefore(TODAY, 90), notes: REMAINDER_NOTE }),
        liveLease,
        on,
      ),
    ).toBe(false);
  });
});

describe("isOverdueReminderRow: every other status", () => {
  // A debit in flight is never chased: the money may well be on its way.
  for (const status of ["processing", "paid", "cancelled", "refunded"]) {
    it(`never reminds a ${status} row, in any combination`, () => {
      for (const ctx of [on, off]) {
        for (const l of [liveLease, lease({ gocardlessMandateId: null }), lease({ status: "terminated" })]) {
          for (const over of [
            {},
            { sepaAutoRetriedAt: new Date("2026-11-24T02:00:00Z") },
            { gocardlessPaymentId: null },
            { dueDate: daysBefore(TODAY, 61) },
          ]) {
            expect(isOverdueReminderRow(row({ ...over, status }), l, ctx)).toBe(false);
          }
        }
      }
    });
  }
});

describe("the reminder rule is the negation of the retry rule", () => {
  /**
   * Every failed fixture used above, run against the real
   * willAutoRetryFailedDebit. This is what makes "retried or reminded"
   * exhaustive: there is no failed row for which both are false.
   */
  const failedFixtures: Array<{ name: string; row: Row; lease: Lease; ctx: Ctx }> = [
    { name: "retryable, collection on", row: retryableRow, lease: liveLease, ctx: on },
    { name: "retryable, collection off", row: retryableRow, lease: liveLease, ctx: off },
    { name: "mandate gone", row: retryableRow, lease: lease({ gocardlessMandateId: null }), ctx: on },
    { name: "mandate gone, collection off", row: retryableRow, lease: lease({ gocardlessMandateId: null }), ctx: off },
    { name: "no longer gocardless", row: retryableRow, lease: lease({ paymentMethod: "bank_transfer" }), ctx: on },
    { name: "lease terminated", row: retryableRow, lease: lease({ status: "terminated" }), ctx: on },
    { name: "lease expired", row: retryableRow, lease: lease({ status: "expired" }), ctx: on },
    // A draft lease is deliberately absent: it is the one case that is neither
    // retried nor reminded, asserted on its own in the draft describe block.
    {
      name: "retry stamp set",
      row: row({ sepaAutoRetriedAt: new Date("2026-11-24T02:00:00Z") }),
      lease: liveLease,
      ctx: on,
    },
    { name: "no gocardless id", row: row({ gocardlessPaymentId: null }), lease: liveLease, ctx: on },
    { name: "ignored row", row: row({ isIgnored: true }), lease: liveLease, ctx: on },
    { name: "zero amount", row: row({ amount: "0.00" }), lease: liveLease, ctx: on },
    { name: "due 61 days ago", row: row({ dueDate: daysBefore(TODAY, 61) }), lease: liveLease, ctx: on },
    { name: "due 60 days ago", row: row({ dueDate: daysBefore(TODAY, 60) }), lease: liveLease, ctx: on },
    {
      name: "remainder due 90 days ago",
      row: row({ dueDate: daysBefore(TODAY, 90), notes: REMAINDER_NOTE }),
      lease: liveLease,
      ctx: on,
    },
    {
      name: "remainder due 201 days ago",
      row: row({ dueDate: daysBefore(TODAY, 201), notes: REMAINDER_NOTE }),
      lease: liveLease,
      ctx: on,
    },
    { name: "unreadable due date", row: row({ dueDate: "not-a-date" }), lease: liveLease, ctx: on },
    { name: "null notes", row: row({ notes: null }), lease: liveLease, ctx: on },
  ];

  for (const f of failedFixtures) {
    it(`${f.name}: reminded exactly when it will not be auto-retried`, () => {
      const retried = willAutoRetryFailedDebit(f.row, f.lease, {
        today: f.ctx.today,
        enabled: f.ctx.autoCollectEnabled,
      });
      expect(isOverdueReminderRow(f.row, f.lease, f.ctx)).toBe(!retried);
    });
  }

  it("leaves no failed row both unretried and unreminded", () => {
    for (const f of failedFixtures) {
      const retried = willAutoRetryFailedDebit(f.row, f.lease, {
        today: f.ctx.today,
        enabled: f.ctx.autoCollectEnabled,
      });
      const reminded = isOverdueReminderRow(f.row, f.lease, f.ctx);
      expect(retried || reminded).toBe(true);
      expect(retried && reminded).toBe(false);
    }
  });

  it("covers both answers, so the table is not vacuous", () => {
    const answers = failedFixtures.map((f) =>
      willAutoRetryFailedDebit(f.row, f.lease, { today: f.ctx.today, enabled: f.ctx.autoCollectEnabled }),
    );
    expect(answers).toContain(true);
    expect(answers).toContain(false);
  });
});
