/**
 * GoCardless webhook isolation: on a hosted install an event for
 * organisation A only ever touches landlord A's payments, leases and tenants.
 * Unknown organisations are recorded and ignored.
 *
 * Plan 21 (D-39, D-41) adds the second subject of this file: cancelling a
 * payment instrument must not cancel the debt. A dead mandate leaves every
 * open row of its leases open, and a cancelled debit is only returned to
 * pending when GoCardless names a cause that positively says the mandate is
 * gone. Anything else stays cancelled with the landlord told.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@rentular/db", () => ({
  getDb: () => ({}),
  webhookEvents: {},
  payments: {},
  leases: {},
  tenants: {},
  properties: {},
}));
vi.mock("../../lib/gocardlessConnections", () => ({
  findOwnerByOrganisation: vi.fn(),
  revokeConnection: vi.fn(),
}));
vi.mock("../paymentStateMachine", async () => {
  const actual = await vi.importActual<typeof import("../paymentStateMachine")>("../paymentStateMachine");
  return { ...actual, transitionPayment: vi.fn() };
});
// The notice of plan 16. Mocked so no test reaches the e-mail queue: importing
// the real module pulls in emailQueueWorker, which starts a BullMQ worker and
// retries Redis for the rest of the run.
vi.mock("../sepaMandateNotice", () => ({ sendMandateNotice: vi.fn(async () => true) }));

import {
  processGoCardlessEvent,
  DEAD_MANDATE_CAUSES,
  type WebhookStore,
  type WebhookContext,
} from "../gocardlessWebhook";
import { GC_PAYMENT_STATUS_MAP, type PaymentStatus } from "../paymentStateMachine";
import { sendMandateNotice } from "../sepaMandateNotice";
import type { GoCardlessEvent } from "../../lib/gocardless";

const notice = vi.mocked(sendMandateNotice);

interface Payment {
  id: string;
  ownerId: string;
  gcId: string | null;
  leaseId: string;
  status: string;
  amount: string;
  dueDate: string;
  sepaAttempt: number;
  noticeStampedAt: Date | null;
}
interface Lease {
  id: string;
  ownerId: string;
  propertyId: string;
  mandateId: string | null;
  notes: string | null;
}
interface Tenant { id: string; ownerId: string; mandateId: string | null }

let payments: Payment[];
let leases: Lease[];
let tenants: Tenant[];
let events: Array<{ eventId: string; status: string }>;
let marked: Array<{ id: string; status: string }>;
let revoked: string[];
let inserted: Array<{ leaseId: string; gcPaymentId: string; status: string }>;
/** Every releaseCancelledDebit call, so the UPDATE's own arguments are assertable. */
let releaseCalls: Array<{ paymentId: string; gcPaymentId: string }>;
/** Every clearMandateNoticeStamp call. */
let stampClears: string[];
/** One ordered trail, so "stamp cleared before the notice" is assertable. */
let order: string[];
/** When set, the store's insertPayment rejects with it. */
let insertFailure: unknown = null;

const orgs: Record<string, string> = { "OR-A": "landlord-a", "OR-B": "landlord-b" };

/** A payment row with the boring fields filled in. */
function row(over: Partial<Payment> & { id: string; ownerId: string; leaseId: string }): Payment {
  return {
    gcId: null,
    status: "pending",
    amount: "1045.00",
    dueDate: "2026-12-01",
    sepaAttempt: 0,
    noticeStampedAt: null,
    ...over,
  };
}

function memoryStore(): WebhookStore {
  const visible = <T extends { ownerId: string }>(rows: T[], owner: string | null) =>
    rows.filter((r) => owner === null || r.ownerId === owner);
  return {
    eventSeen: async (eventId) => events.some((e) => e.eventId === eventId),
    recordEvent: async (row) => {
      events.push({ eventId: row.eventId, status: row.status });
    },
    markEvent: async (id, status) => {
      marked.push({ id, status });
    },
    ownerForOrganisation: async (org) => orgs[org] ?? null,
    revokeOwner: async (ownerId) => {
      revoked.push(ownerId);
    },
    findPayment: async (gcId, owner) => {
      const p = visible(payments, owner).find((x) => x.gcId === gcId);
      if (!p) return null;
      const lease = leases.find((l) => l.id === p.leaseId)!;
      return {
        id: p.id,
        status: p.status as PaymentStatus,
        leaseId: p.leaseId,
        propertyId: lease.propertyId,
        ownerId: lease.ownerId,
        amount: p.amount,
        dueDate: p.dueDate,
      };
    },
    transitionPayment: async (id, status) => {
      const p = payments.find((x) => x.id === id);
      if (p) p.status = status;
      order.push(`transition:${status}`);
      return true;
    },
    findLeaseForMandate: async (mandateId, owner) =>
      visible(leases, owner).find((l) => l.mandateId === mandateId) ?? null,
    insertPayment: async (row) => {
      if (insertFailure !== null) throw insertFailure;
      inserted.push({ leaseId: row.leaseId, gcPaymentId: row.gcPaymentId, status: row.status });
    },
    leasesForMandate: async (mandateId, owner) =>
      visible(leases, owner).filter((l) => l.mandateId === mandateId).map((l) => ({ id: l.id, notes: l.notes })),
    countOpenPayments: async (leaseIds) =>
      payments.filter(
        (p) => leaseIds.includes(p.leaseId) && (p.status === "pending" || p.status === "processing"),
      ).length,
    // The same three-part WHERE as the real UPDATE: the row id, a status still
    // processing, and the GoCardless id the event is about.
    releaseCancelledDebit: async (paymentId, gcPaymentId) => {
      releaseCalls.push({ paymentId, gcPaymentId });
      order.push("release");
      const p = payments.find(
        (x) => x.id === paymentId && x.status === "processing" && x.gcId === gcPaymentId,
      );
      if (!p) return false;
      p.status = "pending";
      p.gcId = null;
      p.sepaAttempt += 1;
      return true;
    },
    clearMandateNoticeStamp: async (paymentId) => {
      stampClears.push(paymentId);
      order.push("clearStamp");
      const p = payments.find((x) => x.id === paymentId && x.status === "cancelled");
      if (p) p.noticeStampedAt = null;
    },
    flagLease: async (leaseId, notes) => {
      const l = leases.find((x) => x.id === leaseId)!;
      l.notes = notes;
      l.mandateId = null;
    },
    clearTenantMandate: async (mandateId, owner) => {
      for (const t of visible(tenants, owner)) if (t.mandateId === mandateId) t.mandateId = null;
    },
  };
}

function event(partial: Partial<GoCardlessEvent> & { links: Record<string, string> }): GoCardlessEvent {
  return {
    id: partial.id ?? `EV-${Math.random()}`,
    created_at: "2026-11-14T10:00:00Z",
    resource_type: partial.resource_type ?? "payments",
    action: partial.action ?? "confirmed",
    links: partial.links,
    // "details" in partial, not a ?? fallback: a test that passes details
    // undefined is testing an event that carries no details at all.
    details: "details" in partial
      ? (partial.details as GoCardlessEvent["details"])
      : { origin: "gocardless", cause: "x", description: "x" },
  };
}

const hosted = (store: WebhookStore, over: Partial<WebhookContext> = {}): WebhookContext => ({
  hosted: true,
  store,
  today: () => "2026-11-14",
  ...over,
});

beforeEach(() => {
  // Both landlords happen to have a mandate and payment with the same GoCardless
  // ids (ids are only unique per GoCardless account), which is the worst case.
  payments = [
    row({ id: "pa", ownerId: "landlord-a", gcId: "PM1", leaseId: "lease-a", status: "processing" }),
    row({ id: "pb", ownerId: "landlord-b", gcId: "PM1", leaseId: "lease-b", status: "processing" }),
    row({ id: "pb2", ownerId: "landlord-b", gcId: "PM2", leaseId: "lease-b", status: "pending" }),
  ];
  leases = [
    { id: "lease-a", ownerId: "landlord-a", propertyId: "prop-a", mandateId: "MD1", notes: null },
    { id: "lease-b", ownerId: "landlord-b", propertyId: "prop-b", mandateId: "MD1", notes: null },
  ];
  tenants = [
    { id: "ta", ownerId: "landlord-a", mandateId: "MD1" },
    { id: "tb", ownerId: "landlord-b", mandateId: "MD1" },
  ];
  events = [];
  marked = [];
  revoked = [];
  inserted = [];
  releaseCalls = [];
  stampClears = [];
  order = [];
  insertFailure = null;
  notice.mockReset();
  notice.mockImplementation(async () => {
    order.push("notice");
    return true;
  });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("hosted webhook routing", () => {
  it("a payment event for organisation A only updates landlord A's payment", async () => {
    const out = await processGoCardlessEvent(
      event({ action: "confirmed", links: { payment: "PM1", organisation: "OR-A" } }),
      hosted(memoryStore())
    );
    expect(out).toBe("processed");
    expect(payments.find((p) => p.id === "pa")!.status).toBe("paid");
    expect(payments.find((p) => p.id === "pb")!.status).toBe("processing");
  });

  it("a payment event for organisation A cannot reach a payment only landlord B has", async () => {
    await processGoCardlessEvent(
      event({ action: "failed", links: { payment: "PM2", mandate: "MD-ONLY-B", organisation: "OR-A" } }),
      hosted(memoryStore())
    );
    expect(payments.find((p) => p.id === "pb2")!.status).toBe("pending");
    expect(inserted).toEqual([]);
  });

  it("a mandate cancellation for organisation A leaves landlord B's lease, tenant and payments alone", async () => {
    await processGoCardlessEvent(
      event({ resource_type: "mandates", action: "cancelled", links: { mandate: "MD1", organisation: "OR-A" } }),
      hosted(memoryStore())
    );
    expect(leases.find((l) => l.id === "lease-a")!.mandateId).toBeNull();
    expect(leases.find((l) => l.id === "lease-a")!.notes).toContain("SEPA collection stopped");
    expect(tenants.find((t) => t.id === "ta")!.mandateId).toBeNull();
    // D-39: the mandate died, the rent did not. The row keeps its own status.
    expect(payments.find((p) => p.id === "pa")!.status).toBe("processing");

    expect(leases.find((l) => l.id === "lease-b")).toMatchObject({ mandateId: "MD1", notes: null });
    expect(tenants.find((t) => t.id === "tb")!.mandateId).toBe("MD1");
    expect(payments.find((p) => p.id === "pb")!.status).toBe("processing");
    expect(payments.find((p) => p.id === "pb2")!.status).toBe("pending");
  });

  it("an unknown organisation is recorded as skipped and touches nothing", async () => {
    const before = JSON.stringify({ payments, leases, tenants });
    const out = await processGoCardlessEvent(
      event({ id: "EV-X", resource_type: "mandates", action: "cancelled", links: { mandate: "MD1", organisation: "OR-NOBODY" } }),
      hosted(memoryStore())
    );
    expect(out).toBe("skipped");
    expect(events).toEqual([{ eventId: "EV-X", status: "skipped" }]);
    expect(JSON.stringify({ payments, leases, tenants })).toBe(before);
  });

  it("an event without an organisation is ignored on a hosted install", async () => {
    const out = await processGoCardlessEvent(
      event({ action: "confirmed", links: { payment: "PM1" } }),
      hosted(memoryStore())
    );
    expect(out).toBe("skipped");
    expect(payments.every((p) => p.status !== "paid")).toBe(true);
  });

  it("a duplicate event is not applied twice", async () => {
    const store = memoryStore();
    const ev = event({ id: "EV-D", action: "confirmed", links: { payment: "PM1", organisation: "OR-A" } });
    expect(await processGoCardlessEvent(ev, hosted(store))).toBe("processed");
    expect(await processGoCardlessEvent(ev, hosted(store))).toBe("duplicate");
  });

  it("organisations.disconnected revokes that landlord's connection only", async () => {
    await processGoCardlessEvent(
      event({ resource_type: "organisations", action: "disconnected", links: { organisation: "OR-B" } }),
      hosted(memoryStore())
    );
    expect(revoked).toEqual(["landlord-b"]);
  });
});

// ---------------------------------------------------------------------------
// D-39: a dead mandate keeps the rent open
// ---------------------------------------------------------------------------

describe("a dead mandate leaves the rent it was going to pay open (D-39, D-04)", () => {
  /** Landlord A's lease, two months of rent and a deposit, all still pending. */
  function leaseWithOpenRows() {
    payments = [
      row({ id: "rent-1", ownerId: "landlord-a", leaseId: "lease-a" }),
      row({ id: "rent-2", ownerId: "landlord-a", leaseId: "lease-a", dueDate: "2027-01-01" }),
      row({ id: "deposit", ownerId: "landlord-a", leaseId: "lease-a", amount: "2090.00" }),
    ];
  }

  const mandateEvent = (action: string) =>
    event({ resource_type: "mandates", action, links: { mandate: "MD1", organisation: "OR-A" } });

  it.each(["cancelled", "failed", "expired"])(
    "a mandate %s leaves two pending rent rows and a pending deposit row pending",
    async (action) => {
      leaseWithOpenRows();
      const out = await processGoCardlessEvent(mandateEvent(action), hosted(memoryStore()));

      expect(out).toBe("processed");
      expect(payments.map((p) => p.status)).toEqual(["pending", "pending", "pending"]);
      // The lease is still flagged and its mandate still cleared: there is no
      // instrument any more, which is exactly what the landlord must act on.
      expect(leases.find((l) => l.id === "lease-a")!.mandateId).toBeNull();
      expect(leases.find((l) => l.id === "lease-a")!.notes).toContain("action required");
      expect(tenants.find((t) => t.id === "ta")!.mandateId).toBeNull();
    },
  );

  it("leaves a processing row processing, for its own payment events to settle", async () => {
    payments = [
      row({ id: "rent-1", ownerId: "landlord-a", leaseId: "lease-a", status: "processing", gcId: "PM1" }),
    ];

    await processGoCardlessEvent(mandateEvent("cancelled"), hosted(memoryStore()));

    expect(payments[0]!.status).toBe("processing");
    expect(payments[0]!.gcId).toBe("PM1");
  });

  it("writes no payment status at all, and only counts the open rows for the log", async () => {
    leaseWithOpenRows();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    await processGoCardlessEvent(mandateEvent("cancelled"), hosted(memoryStore()));

    expect(order.filter((o) => o.startsWith("transition:"))).toEqual([]);
    expect(releaseCalls).toEqual([]);
    const lines = log.mock.calls.map((args) => String(args[0]));
    expect(lines.some((l) => l.includes("kept 3 open payments"))).toBe(true);
  });

  it("an active or reinstated mandate still writes nothing", async () => {
    leaseWithOpenRows();
    for (const action of ["active", "reinstated", "created", "submitted"]) {
      await processGoCardlessEvent(mandateEvent(action), hosted(memoryStore()));
    }
    expect(payments.every((p) => p.status === "pending")).toBe(true);
    expect(leases.find((l) => l.id === "lease-a")!.mandateId).toBe("MD1");
  });
});

// ---------------------------------------------------------------------------
// D-41: the three-way rule for a cancelled debit
// ---------------------------------------------------------------------------

describe("a cancelled debit: the instrument failed, not always the debt (D-41)", () => {
  const withCause = (cause: string) => ({ origin: "gocardless", cause, description: "d" });

  /** payments.cancelled for landlord A's processing row, which holds PM1. */
  const cancelEvent = (details: GoCardlessEvent["details"] | undefined) =>
    event({
      action: "cancelled",
      links: { payment: "PM1", mandate: "MD1", organisation: "OR-A" },
      details,
    });

  /** A context whose allowlist holds one confirmed mandate-death cause. */
  const withDeadCause = (store: WebhookStore) =>
    hosted(store, { deadMandateCauses: new Set(["mandate_cancelled"]) });

  it("a confirmed mandate-death cause returns the row to pending, clears the GoCardless id and counts a new attempt", async () => {
    const out = await processGoCardlessEvent(
      cancelEvent(withCause("mandate_cancelled")),
      withDeadCause(memoryStore()),
    );

    expect(out).toBe("processed");
    const pa = payments.find((p) => p.id === "pa")!;
    expect(pa.status).toBe("pending");
    expect(pa.gcId).toBeNull();
    // Plan 02's idempotency key carries sepaAttempt, so the next collection of
    // this row is a new payment at GoCardless rather than a replay that
    // resolves with the cancelled one (D-44).
    expect(pa.sepaAttempt).toBe(1);
    // One UPDATE, not a read followed by a write.
    expect(releaseCalls).toEqual([{ paymentId: "pa", gcPaymentId: "PM1" }]);
    expect(order.filter((o) => o.startsWith("transition:"))).toEqual([]);
    // The rent is chased by the ordinary reminder ladder, so there is nothing
    // the landlord has to do and no notice.
    expect(notice).not.toHaveBeenCalled();
    expect(stampClears).toEqual([]);
  });

  it("releases nothing when the row has moved on under the UPDATE", async () => {
    // The contract of releaseCancelledDebit, which the real store implements as
    // one UPDATE whose WHERE is exactly these three conditions. A concurrent
    // writer that moved the row on, or re-pointed it at another GoCardless
    // payment, wins: nothing is released and no counter moves.
    const store = memoryStore();
    payments = [
      row({ id: "pa", ownerId: "landlord-a", leaseId: "lease-a", status: "processing", gcId: "PM1" }),
    ];

    expect(await store.releaseCancelledDebit("pa", "PM-OTHER")).toBe(false);
    expect(await store.releaseCancelledDebit("other-row", "PM1")).toBe(false);
    payments[0]!.status = "paid";
    expect(await store.releaseCancelledDebit("pa", "PM1")).toBe(false);

    expect(payments[0]).toMatchObject({ status: "paid", gcId: "PM1", sepaAttempt: 0 });

    // The same call on a row that still satisfies all three does apply.
    payments[0]!.status = "processing";
    expect(await store.releaseCancelledDebit("pa", "PM1")).toBe(true);
    expect(payments[0]).toMatchObject({ status: "pending", gcId: null, sepaAttempt: 1 });
  });

  it("logs, and writes nothing else, when the release does not apply", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    // findPayment still sees the row, but the release's WHERE will not match
    // because the row holds a different GoCardless payment by then.
    const store = memoryStore();
    const real = store.releaseCancelledDebit;
    store.releaseCancelledDebit = async (paymentId, gcPaymentId) => {
      payments.find((p) => p.id === paymentId)!.gcId = "PM-OTHER";
      return real(paymentId, gcPaymentId);
    };

    const out = await processGoCardlessEvent(
      cancelEvent(withCause("mandate_cancelled")),
      withDeadCause(store),
    );

    expect(out).toBe("processed");
    const pa = payments.find((p) => p.id === "pa")!;
    expect(pa.status).toBe("processing");
    expect(pa.sepaAttempt).toBe(0);
    expect(order.filter((o) => o.startsWith("transition:"))).toEqual([]);
    expect(notice).not.toHaveBeenCalled();
    const lines = log.mock.calls.map((args) => String(args[0]));
    expect(lines.some((l) => l.includes("PM1") && l.includes("nothing released"))).toBe(true);
  });

  it("a deliberate cancellation still ends as cancelled, and tells nobody", async () => {
    const out = await processGoCardlessEvent(
      cancelEvent(withCause("payment_cancelled")),
      withDeadCause(memoryStore()),
    );

    expect(out).toBe("processed");
    const pa = payments.find((p) => p.id === "pa")!;
    expect(pa.status).toBe("cancelled");
    expect(pa.gcId).toBe("PM1");
    expect(pa.sepaAttempt).toBe(0);
    expect(releaseCalls).toEqual([]);
    expect(notice).not.toHaveBeenCalled();
    expect(stampClears).toEqual([]);
  });

  describe("an unreadable cause stays cancelled and is never resumed", () => {
    const unclear: Array<[string, GoCardlessEvent["details"] | undefined]> = [
      ["no details object at all", undefined],
      ["an empty cause", withCause("")],
      ["a cause nobody has confirmed", withCause("something_new")],
    ];

    it.each(unclear)("%s leaves the row cancelled and issues no release", async (_label, details) => {
      const out = await processGoCardlessEvent(cancelEvent(details), withDeadCause(memoryStore()));

      expect(out).toBe("processed");
      const pa = payments.find((p) => p.id === "pa")!;
      expect(pa.status).toBe("cancelled");
      // Nothing that would expose the row to automatic collection.
      expect(releaseCalls).toEqual([]);
      expect(pa.gcId).toBe("PM1");
      expect(pa.sepaAttempt).toBe(0);
    });

    it.each(unclear)("%s tells the landlord once, with reason cancel_unclear", async (_label, details) => {
      await processGoCardlessEvent(cancelEvent(details), withDeadCause(memoryStore()));

      expect(notice).toHaveBeenCalledTimes(1);
      expect(notice.mock.calls[0]![1]).toMatchObject({
        paymentId: "pa",
        leaseId: "lease-a",
        propertyId: "prop-a",
        ownerId: "landlord-a",
        amount: "1045.00",
        dueDate: "2026-12-01",
        reason: "cancel_unclear",
      });
    });

    it("clears the earlier notice stamp first, so an older notice cannot swallow this one", async () => {
      // The row was already the subject of a "missing mandate" notice, which
      // left landlord_mandate_notified_at set. The stamp is one column shared
      // by every reason, so without clearing it sendMandateNotice would find it
      // non-null and send nothing, and D-41's promise would not hold.
      payments.find((p) => p.id === "pa")!.noticeStampedAt = new Date("2026-11-01T08:00:00Z");

      await processGoCardlessEvent(cancelEvent(withCause("something_new")), withDeadCause(memoryStore()));

      expect(stampClears).toEqual(["pa"]);
      expect(order.indexOf("clearStamp")).toBeGreaterThan(-1);
      expect(order.indexOf("clearStamp")).toBeLessThan(order.indexOf("notice"));
      expect(notice).toHaveBeenCalledTimes(1);
      expect(payments.find((p) => p.id === "pa")!.noticeStampedAt).toBeNull();
    });

    it("clears the stamp only after the row is cancelled", async () => {
      await processGoCardlessEvent(cancelEvent(withCause("something_new")), withDeadCause(memoryStore()));
      expect(order.indexOf("transition:cancelled")).toBeLessThan(order.indexOf("clearStamp"));
    });

    it("a notice that throws does not fail the event: the row is cancelled and the event is processed", async () => {
      notice.mockImplementation(async () => {
        throw new Error("redis down");
      });

      const out = await processGoCardlessEvent(cancelEvent(undefined), withDeadCause(memoryStore()));

      expect(out).toBe("processed");
      expect(payments.find((p) => p.id === "pa")!.status).toBe("cancelled");
      expect(marked).toEqual([{ id: expect.any(String), status: "processed" }]);
      expect(console.error).toHaveBeenCalled();
    });

    it("says in the log that the row stays cancelled and the landlord was told", async () => {
      const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
      await processGoCardlessEvent(cancelEvent(withCause("something_new")), withDeadCause(memoryStore()));
      const lines = log.mock.calls.map((args) => String(args[0]));
      expect(
        lines.some((l) => l.includes("PM1") && l.includes("unclear cause") && l.includes("stays cancelled")),
      ).toBe(true);
    });
  });

  it("the shipped allowlist is empty, so no cancelled debit is resumed in production today", async () => {
    // Nothing in gocardless-nodejs@4.8.2 documents a payments.cancelled cause:
    // EventDetails.cause is a bare string and there is no cause enum. Until one
    // cause is positively confirmed, D-39's resume is inactive for debits and
    // every non-deliberate cancellation lands in the notice branch instead.
    // When a cause IS confirmed, this test is the reminder to update the
    // SUMMARY's "Cancelled payment causes" heading along with the set.
    expect(DEAD_MANDATE_CAUSES.size).toBe(0);

    await processGoCardlessEvent(cancelEvent(withCause("mandate_cancelled")), hosted(memoryStore()));

    expect(payments.find((p) => p.id === "pa")!.status).toBe("cancelled");
    expect(releaseCalls).toEqual([]);
    expect(notice).toHaveBeenCalledTimes(1);
    expect(notice.mock.calls[0]![1]).toMatchObject({ reason: "cancel_unclear" });
  });

  it("a row Rentular already cancelled itself is left alone, and tells nobody", async () => {
    // POST /payments/:id/cancel sets the row to cancelled before the webhook
    // arrives, which is why the whole rule is gated on a processing row.
    payments.find((p) => p.id === "pa")!.status = "cancelled";

    const out = await processGoCardlessEvent(cancelEvent(withCause("something_new")), withDeadCause(memoryStore()));

    expect(out).toBe("processed");
    expect(payments.find((p) => p.id === "pa")!.status).toBe("cancelled");
    expect(releaseCalls).toEqual([]);
    expect(stampClears).toEqual([]);
    expect(notice).not.toHaveBeenCalled();
  });

  it("a pending or paid row is not released and not notified", async () => {
    for (const status of ["pending", "paid", "failed", "refunded"]) {
      payments = [row({ id: "pa", ownerId: "landlord-a", gcId: "PM1", leaseId: "lease-a", status })];
      releaseCalls = [];
      stampClears = [];
      notice.mockClear();

      await processGoCardlessEvent(cancelEvent(withCause("mandate_cancelled")), withDeadCause(memoryStore()));

      expect(releaseCalls, status).toEqual([]);
      expect(stampClears, status).toEqual([]);
      expect(notice, status).not.toHaveBeenCalled();
    }
  });

  it("a cancelled event for a GoCardless id no row holds creates nothing and writes nothing", async () => {
    const out = await processGoCardlessEvent(
      event({
        action: "cancelled",
        links: { payment: "PM-NEW", mandate: "MD1", organisation: "OR-A" },
        details: withCause("mandate_cancelled"),
      }),
      withDeadCause(memoryStore()),
    );

    expect(out).toBe("processed");
    expect(inserted).toEqual([]);
    expect(releaseCalls).toEqual([]);
    expect(notice).not.toHaveBeenCalled();
  });

  it("leaves confirmed, failed, paid_out and charged_back exactly as they were", async () => {
    for (const [action, expected] of [
      ["confirmed", "paid"],
      ["failed", "failed"],
      ["paid_out", "paid"],
      ["charged_back", "failed"],
    ]) {
      payments = [
        row({ id: "pa", ownerId: "landlord-a", gcId: "PM1", leaseId: "lease-a", status: "processing" }),
      ];
      releaseCalls = [];
      notice.mockClear();

      await processGoCardlessEvent(
        event({ action, links: { payment: "PM1", mandate: "MD1", organisation: "OR-A" } }),
        withDeadCause(memoryStore()),
      );

      expect(payments[0]!.status, action).toBe(expected);
      expect(releaseCalls, action).toEqual([]);
      expect(notice, action).not.toHaveBeenCalled();
    }
  });
});

describe("auto-create for an unknown GoCardless payment", () => {
  /** An event for a payment id Rentular has never seen, on landlord A's mandate. */
  const unknown = (action: string) =>
    event({ action, links: { payment: "PM-NEW", mandate: "MD1", organisation: "OR-A" } });

  it("creates one review row for an action that means money is or was moving", async () => {
    for (const action of ["created", "submitted", "confirmed", "paid_out", "charged_back"]) {
      inserted = [];
      const out = await processGoCardlessEvent(unknown(action), hosted(memoryStore()));
      expect(out, action).toBe("processed");
      expect(inserted, action).toEqual([
        { leaseId: "lease-a", gcPaymentId: "PM-NEW", status: GC_PAYMENT_STATUS_MAP[action] },
      ]);
    }
  });

  it("creates no row for cancelled, and says so in the log", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const out = await processGoCardlessEvent(unknown("cancelled"), hosted(memoryStore()));
    expect(out).toBe("processed");
    expect(inserted).toEqual([]);
    const lines = log.mock.calls.map((args) => String(args[0]));
    expect(lines.some((l) => l.includes("cancelled") && l.includes("PM-NEW"))).toBe(true);
  });

  it("creates no row for failed", async () => {
    const out = await processGoCardlessEvent(unknown("failed"), hosted(memoryStore()));
    expect(out).toBe("processed");
    expect(inserted).toEqual([]);
  });

  it("creates no row for the other actions where no money moved", async () => {
    for (const action of ["customer_approval_denied", "late_failure_settled", "resubmission_requested"]) {
      inserted = [];
      const out = await processGoCardlessEvent(unknown(action), hosted(memoryStore()));
      expect(out, action).toBe("processed");
      expect(inserted, action).toEqual([]);
    }
  });

  it("still transitions a payment Rentular already knows, for every mapped action", async () => {
    for (const action of Object.keys(GC_PAYMENT_STATUS_MAP)) {
      const store = memoryStore();
      payments = [
        row({ id: "pa", ownerId: "landlord-a", gcId: "PM1", leaseId: "lease-a", status: "processing" }),
      ];
      inserted = [];
      await processGoCardlessEvent(
        event({ action, links: { payment: "PM1", mandate: "MD1", organisation: "OR-A" } }),
        hosted(store)
      );
      expect(payments[0]!.status, action).toBe(GC_PAYMENT_STATUS_MAP[action]);
      expect(inserted, action).toEqual([]);
    }
  });

  it("swallows a duplicate-key rejection, so the unique index cannot fail the event", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    for (const failure of [
      Object.assign(new Error("Duplicate entry 'PM-NEW' for key 'payments_gc_payment_id_uniq'"), {
        code: "ER_DUP_ENTRY",
        errno: 1062,
      }),
      new Error("Duplicate entry 'PM-NEW' for key 'payments_gc_payment_id_uniq'"),
    ]) {
      insertFailure = failure;
      const out = await processGoCardlessEvent(unknown("confirmed"), hosted(memoryStore()));
      expect(out).toBe("processed");
    }
    const lines = log.mock.calls.map((args) => String(args[0]));
    expect(lines.some((l) => l.includes("PM-NEW") && l.includes("already"))).toBe(true);
  });

  it("lets any other insert failure propagate", async () => {
    insertFailure = new Error("boom");
    await expect(processGoCardlessEvent(unknown("confirmed"), hosted(memoryStore()))).rejects.toThrow("boom");
  });
});

describe("self-hosted webhook", () => {
  it("applies events without an organisation", async () => {
    payments = payments.filter((p) => p.ownerId === "landlord-a");
    const out = await processGoCardlessEvent(
      event({ action: "confirmed", links: { payment: "PM1" } }),
      { hosted: false, store: memoryStore(), today: () => "2026-11-14" }
    );
    expect(out).toBe("processed");
    expect(payments[0]!.status).toBe("paid");
  });

  it("notifies the property's own landlord on an unclear cancellation, with no organisation link", async () => {
    // The ownerId for the notice comes from the property, not from the event's
    // organisation, so a self-hosted install reaches the right landlord.
    payments = [
      row({ id: "pa", ownerId: "landlord-a", gcId: "PM1", leaseId: "lease-a", status: "processing" }),
    ];

    await processGoCardlessEvent(
      event({ action: "cancelled", links: { payment: "PM1" }, details: undefined }),
      { hosted: false, store: memoryStore(), today: () => "2026-11-14" },
    );

    expect(notice).toHaveBeenCalledTimes(1);
    expect(notice.mock.calls[0]![1]).toMatchObject({ ownerId: "landlord-a", reason: "cancel_unclear" });
  });
});
