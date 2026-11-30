/**
 * Route tests for the row-scoped SEPA collect endpoints.
 *
 * What these lock in, in order of how much they cost if they break:
 *
 * 1. Authorization ordering. The row load carries the caller's accessible
 *    property ids inside its WHERE clause, so a payment on someone else's
 *    property is a 404 and no field of it is ever read or returned. This is
 *    the shape of the cross-landlord IDOR this codebase already shipped once
 *    in bankAccounts.ts, fixed in 431f8c2.
 * 2. The amount is the row's own. The request has no body; a body naming a
 *    different amount changes nothing.
 * 3. The service decides, not the route. collectPaymentRow's compare-and-set
 *    claim is the guarantee against a double debit, so every one of its
 *    outcome kinds has to land on an honest status: a lost claim is a 409,
 *    never a 200.
 *
 * The collection service is mocked here: its own 65 cases live in
 * services/__tests__/sepaCollection.test.ts. Harness copied from
 * manualMarks.test.ts, which is the mocked-db Hono app for this router.
 */

import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { Hono } from "hono";
import type { PropertyManagerRole } from "@rentular/shared";

const getAccessiblePropertyIds = vi.fn(async () => ["prop-1"]);
const getUserPropertyRole = vi.fn();
const ROLE_LEVEL: Record<string, number> = { viewer: 1, accountant: 2, manager: 3, co_owner: 4, owner: 5 };
function hasMinimumRole(role: PropertyManagerRole, min: PropertyManagerRole): boolean {
  return (ROLE_LEVEL[role] ?? 0) >= (ROLE_LEVEL[min] ?? Infinity);
}
vi.mock("../../lib/propertyAccess", () => ({
  getAccessiblePropertyIds,
  getUserPropertyRole,
  hasMinimumRole,
  ROLE_LEVEL,
}));

// The collection service. Its claim and its deterministic key are what make a
// double debit impossible; the route only has to call it and translate.
const collectPaymentRow = vi.fn();
const retryFailedDebit = vi.fn();
const previewCharge = vi.fn();
vi.mock("../../services/sepaCollection", () => ({
  collectPaymentRow,
  retryFailedDebit,
  previewCharge,
}));

type Availability = { available: boolean; code: string | null; mode: string };
const getGoCardlessAvailability = vi.fn(
  async (): Promise<Availability> => ({ available: true, code: null, mode: "instance" }),
);
const ownerOfProperty = vi.fn(async () => "owner-1" as string | null);
vi.mock("../../lib/gocardless", () => ({
  createPayment: vi.fn(),
  retryPayment: vi.fn(),
  cancelPayment: vi.fn(),
  getGoCardlessAvailability,
  isGoCardlessUnavailable: vi.fn(() => false),
}));
vi.mock("../../lib/gocardlessConnections", () => ({ ownerOfProperty }));

const isDepositNote = vi.fn(
  (n: string | null | undefined) => n != null && n.startsWith("auto-generated deposit"),
);
vi.mock("../../services/expectedPayments", () => ({
  ensureExpectedPaymentsForAllActive: vi.fn(),
  ensureCurrentMonthPayment: vi.fn(),
  isDepositNote,
  keepDepositMarker: (_e: string | null | undefined, n: string) => n,
}));

vi.mock("../../services/manualMarks", () => ({
  markMonthPaid: vi.fn(),
  markPaymentPaid: vi.fn(),
  undoMonthPaid: vi.fn(),
}));
vi.mock("../../services/manualMarksStore", () => ({
  drizzleMarkStore: vi.fn(() => ({ getMark: vi.fn() })),
  loadLeaseForMark: vi.fn(async () => null),
  loadMarkViews: vi.fn(async () => []),
}));
vi.mock("../../services/manualReminder", () => ({ sendManualReminder: vi.fn(), NOTHING_OWED_ERROR: "x" }));
vi.mock("../../services/paymentStateMachine", () => ({ transitionPayment: vi.fn() }));
vi.mock("../../services/paymentFollowUp", () => ({ sendReminder: vi.fn(), DEFAULT_SETTINGS: {} }));
vi.mock("../../lib/notificationRecipients", () => ({ getLandlordNotificationRecipients: vi.fn() }));
vi.mock("../../lib/leaseRecipients", () => ({ getLeaseEmailRecipients: vi.fn(), mergeCc: vi.fn() }));
vi.mock("../../lib/sms", () => ({ isSmsConfigured: () => false, normalizePhoneNumber: (s: string) => s }));
vi.mock("../../lib/whatsapp", () => ({ isWhatsAppConfigured: () => false, sendWhatsApp: vi.fn() }));
vi.mock("../../lib/communicationLog", () => ({ sendWhatsAppLogged: vi.fn() }));
vi.mock("../../jobs/smsQueueWorker", () => ({ queueSms: vi.fn() }));
vi.mock("../../jobs/emailQueueWorker", () => ({ queueEmail: vi.fn() }));
vi.mock("../../lib/email", () => ({ renderTemplate: (t: string) => t, sendEmail: vi.fn() }));
vi.mock("bullmq", () => {
  class MockQueue {
    add = vi.fn().mockResolvedValue({ id: "j" });
  }
  class MockWorker {
    on = vi.fn();
  }
  return { Queue: MockQueue, Worker: MockWorker };
});

// Rows the next database selects return, in order, plus a record of every
// write the handlers attempted. A preview that writes anything is a bug.
const selectQueue: unknown[][] = [];
const selectCount = { n: 0 };
const updateCalls: unknown[] = [];
const insertCalls: unknown[] = [];
function chain(): unknown {
  const target = function () {};
  return new Proxy(target, {
    get(_t, prop: string) {
      if (prop === "then") {
        const r = Promise.resolve(selectQueue.shift() ?? []);
        return r.then.bind(r);
      }
      return () => chain();
    },
  });
}
vi.mock("@rentular/db", () => ({
  getDb: vi.fn(() => ({
    select: () => {
      selectCount.n += 1;
      return chain();
    },
    insert: (t: unknown) => {
      insertCalls.push(t);
      return chain();
    },
    update: (t: unknown) => {
      updateCalls.push(t);
      return chain();
    },
    delete: () => chain(),
  })),
  payments: { id: "payments.id", status: "payments.status", leaseId: "payments.lease_id" },
  paymentAllocations: {},
  paymentReminders: {},
  leases: { id: "leases.id", propertyId: "leases.property_id" },
  properties: { id: "properties.id", name: "properties.name" },
  leaseTenants: { leaseId: "lease_tenants.lease_id", tenantId: "lease_tenants.tenant_id" },
  tenants: { id: "tenants.id", firstName: "tenants.first_name", lastName: "tenants.last_name" },
  users: {},
  rentDeductions: {},
}));

const inArrayMock = vi.fn((...a: unknown[]) => ({ op: "inArray", a }));
/** Recorded separately from the other operators, so a WHERE's own columns are assertable. */
const eqMock = vi.fn((...a: unknown[]) => ({ op: "eq", a }));
vi.mock("drizzle-orm", () => {
  const f = vi.fn((...a: unknown[]) => ({ a }));
  return {
    eq: (...a: unknown[]) => eqMock(...a),
    and: f,
    desc: f,
    lt: f,
    gte: f,
    lte: f,
    inArray: (...a: unknown[]) => inArrayMock(...a),
    like: f,
    sql: f,
    isNotNull: f,
    isNull: f,
  };
});

const LEASE = {
  id: "lease-1",
  propertyId: "prop-1",
  paymentMethod: "gocardless",
  gocardlessMandateId: "MD0001",
  monthlyRent: "780.00",
  monthlyCharges: "0.00",
  structuredCommunication: null,
};

const PAYMENT = {
  id: "pay-1",
  leaseId: "lease-1",
  amount: "780.00",
  dueDate: "2026-12-01",
  status: "pending",
  method: "gocardless",
  isIgnored: false,
  notes: "auto-generated expected payment",
  gocardlessPaymentId: null as string | null,
};

type Overrides = { payment?: Record<string, unknown>; lease?: Record<string, unknown> };

/** Queue the access-filtered row load with one row. */
function queueRow(o: Overrides = {}): void {
  selectQueue.push([{ payments: { ...PAYMENT, ...o.payment }, leases: { ...LEASE, ...o.lease } }]);
}

beforeAll(() => {
  process.env.AUTH_SECRET = "test-secret-please-change-0123456789";
  process.env.WEB_URL = "https://www.example.test";
});

beforeEach(() => {
  vi.resetModules();
  getAccessiblePropertyIds.mockReset();
  getAccessiblePropertyIds.mockResolvedValue(["prop-1"]);
  getUserPropertyRole.mockReset();
  getUserPropertyRole.mockResolvedValue("manager");
  collectPaymentRow.mockReset();
  collectPaymentRow.mockResolvedValue({
    kind: "submitted",
    gocardlessPaymentId: "PM0001",
    chargeDate: "2026-12-03",
  });
  retryFailedDebit.mockReset();
  retryFailedDebit.mockResolvedValue({ kind: "retried" });
  previewCharge.mockReset();
  previewCharge.mockResolvedValue({ usability: "usable", chargeDate: "2026-12-03" });
  getGoCardlessAvailability.mockReset();
  getGoCardlessAvailability.mockResolvedValue({ available: true, code: null, mode: "instance" });
  ownerOfProperty.mockReset();
  ownerOfProperty.mockResolvedValue("owner-1");
  isDepositNote.mockClear();
  inArrayMock.mockClear();
  eqMock.mockClear();
  selectQueue.length = 0;
  selectCount.n = 0;
  updateCalls.length = 0;
  insertCalls.length = 0;
});

async function paymentsApp(userId: string = "user-A") {
  const { paymentsRouter } = await import("../payments");
  const { requireWriteScope } = await import("../../lib/routeAuth");
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("userId", userId);
    c.set("tokenScope", null);
    c.set("tokenId", null);
    await next();
  });
  app.use("/payments/*", requireWriteScope);
  app.route("/payments", paymentsRouter);
  return app;
}

function post(app: Hono, path: string, body?: unknown) {
  return app.request(path, {
    method: "POST",
    ...(body === undefined
      ? {}
      : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
}

/** True when some inArray() call scoped a query to these property ids. */
function scopedToProperties(ids: string[]): boolean {
  return inArrayMock.mock.calls.some(
    ([col, val]) =>
      col === "leases.property_id" && JSON.stringify(val) === JSON.stringify(ids),
  );
}

describe("POST /payments/:id/collect: authorization comes first", () => {
  it("answers 404 for a row on a property the caller cannot access, and collects nothing", async () => {
    getAccessiblePropertyIds.mockResolvedValue(["prop-A"]);
    selectQueue.push([]); // the access-filtered load finds nothing
    const res = await post(await paymentsApp(), "/payments/pay-1/collect");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Payment not found" });
    expect(collectPaymentRow).not.toHaveBeenCalled();
    expect(retryFailedDebit).not.toHaveBeenCalled();
    expect(updateCalls).toHaveLength(0);
    // The access filter has to be inside the WHERE, not applied afterwards.
    expect(scopedToProperties(["prop-A"])).toBe(true);
    // Nothing about the row was looked at, so a 403 could not leak its existence.
    expect(getUserPropertyRole).not.toHaveBeenCalled();
  });

  it("answers 404 without touching the database when the caller has no properties", async () => {
    getAccessiblePropertyIds.mockResolvedValue([]);
    const res = await post(await paymentsApp(), "/payments/pay-1/collect");
    expect(res.status).toBe(404);
    expect(selectCount.n).toBe(0);
    expect(collectPaymentRow).not.toHaveBeenCalled();
  });

  it("answers 403 for a viewer on the row's own property and collects nothing", async () => {
    getUserPropertyRole.mockResolvedValue("viewer");
    queueRow();
    const res = await post(await paymentsApp(), "/payments/pay-1/collect");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Insufficient permissions" });
    expect(collectPaymentRow).not.toHaveBeenCalled();
    expect(updateCalls).toHaveLength(0);
  });

  it("answers 403 for an accountant", async () => {
    getUserPropertyRole.mockResolvedValue("accountant");
    queueRow();
    const res = await post(await paymentsApp(), "/payments/pay-1/collect");
    expect(res.status).toBe(403);
    expect(collectPaymentRow).not.toHaveBeenCalled();
  });

  it("answers 404 when the property has no owner to collect for", async () => {
    ownerOfProperty.mockResolvedValue(null);
    queueRow();
    const res = await post(await paymentsApp(), "/payments/pay-1/collect");
    expect(res.status).toBe(404);
    expect(collectPaymentRow).not.toHaveBeenCalled();
  });
});

describe("POST /payments/:id/collect: the row decides the debit", () => {
  it("collects exactly the row named in the path, at the row's amount and due date", async () => {
    queueRow();
    const res = await post(await paymentsApp(), "/payments/pay-1/collect");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: {
        id: "pay-1",
        status: "processing",
        gocardlessPaymentId: "PM0001",
        chargeDate: "2026-12-03",
        amount: 780,
      },
    });
    expect(collectPaymentRow).toHaveBeenCalledTimes(1);
    expect(collectPaymentRow.mock.calls[0]![1]).toEqual({
      paymentId: "pay-1",
      leaseId: "lease-1",
      ownerId: "owner-1",
      mandateId: "MD0001",
      amount: "780.00",
      dueDate: "2026-12-01",
      from: "pending",
    });
    expect(retryFailedDebit).not.toHaveBeenCalled();
    // The route writes nothing of its own: the claim inside the service is the
    // only status write, so there is no read-then-write race here to lose.
    expect(updateCalls).toHaveLength(0);
    expect(insertCalls).toHaveLength(0);
  });

  it("ignores a body that names a different amount", async () => {
    queueRow();
    const res = await post(await paymentsApp(), "/payments/pay-1/collect", { amount: 1 });
    expect(res.status).toBe(200);
    expect(collectPaymentRow.mock.calls[0]![1]).toMatchObject({ amount: "780.00" });
  });

  it("ignores a body that names a different charge date or mandate", async () => {
    queueRow();
    const res = await post(await paymentsApp(), "/payments/pay-1/collect", {
      chargeDate: "2027-01-01",
      mandateId: "MD-EVIL",
      leaseId: "lease-9",
    });
    expect(res.status).toBe(200);
    expect(collectPaymentRow.mock.calls[0]![1]).toMatchObject({
      mandateId: "MD0001",
      dueDate: "2026-12-01",
      leaseId: "lease-1",
    });
  });

  it("creates no payment row of its own", async () => {
    queueRow();
    await post(await paymentsApp(), "/payments/pay-1/collect");
    expect(insertCalls).toHaveLength(0);
  });
});

describe("POST /payments/:id/collect: preconditions", () => {
  for (const status of ["processing", "paid", "cancelled", "refunded"]) {
    it(`refuses a ${status} row with 409 not_collectable and collects nothing`, async () => {
      queueRow({ payment: { status } });
      const res = await post(await paymentsApp(), "/payments/pay-1/collect");
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("not_collectable");
      expect(collectPaymentRow).not.toHaveBeenCalled();
      expect(retryFailedDebit).not.toHaveBeenCalled();
    });
  }

  it("refuses an ignored row with 409 not_collectable", async () => {
    queueRow({ payment: { isIgnored: true } });
    const res = await post(await paymentsApp(), "/payments/pay-1/collect");
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("not_collectable");
    expect(collectPaymentRow).not.toHaveBeenCalled();
  });

  it("refuses a deposit row with 409 not_collectable", async () => {
    queueRow({ payment: { notes: "auto-generated deposit" } });
    const res = await post(await paymentsApp(), "/payments/pay-1/collect");
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("not_collectable");
    expect(collectPaymentRow).not.toHaveBeenCalled();
  });

  it("refuses a zero-amount row with 409 not_collectable", async () => {
    queueRow({ payment: { amount: "0.00" } });
    const res = await post(await paymentsApp(), "/payments/pay-1/collect");
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("not_collectable");
    expect(collectPaymentRow).not.toHaveBeenCalled();
  });

  it("refuses a bank transfer contract with 400 not_gocardless", async () => {
    queueRow({ lease: { paymentMethod: "bank_transfer" } });
    const res = await post(await paymentsApp(), "/payments/pay-1/collect");
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("not_gocardless");
    expect(collectPaymentRow).not.toHaveBeenCalled();
  });

  it("refuses a contract without a mandate with 400 no_mandate", async () => {
    queueRow({ lease: { gocardlessMandateId: null } });
    const res = await post(await paymentsApp(), "/payments/pay-1/collect");
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("no_mandate");
    expect(collectPaymentRow).not.toHaveBeenCalled();
  });

  it("refuses with 409 gocardless_unavailable when the owner is not connected", async () => {
    getGoCardlessAvailability.mockResolvedValue({
      available: false,
      code: "GOCARDLESS_NOT_CONNECTED",
      mode: "instance",
    });
    queueRow();
    const res = await post(await paymentsApp(), "/payments/pay-1/collect");
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("gocardless_unavailable");
    expect(collectPaymentRow).not.toHaveBeenCalled();
  });
});

describe("POST /payments/:id/collect: a failed row", () => {
  it("retries at GoCardless when the row already holds a payment id", async () => {
    queueRow({ payment: { status: "failed", gocardlessPaymentId: "PM0001" } });
    const res = await post(await paymentsApp(), "/payments/pay-1/collect");
    expect(res.status).toBe(200);
    expect(retryFailedDebit).toHaveBeenCalledTimes(1);
    expect(retryFailedDebit.mock.calls[0]![1]).toEqual({
      paymentId: "pay-1",
      ownerId: "owner-1",
      gocardlessPaymentId: "PM0001",
      automatic: false,
    });
    expect(collectPaymentRow).not.toHaveBeenCalled();
    expect(await res.json()).toEqual({
      data: {
        id: "pay-1",
        status: "processing",
        gocardlessPaymentId: "PM0001",
        chargeDate: null,
        amount: 780,
      },
    });
  });

  it("submits a new debit when the failed row holds no payment id", async () => {
    queueRow({ payment: { status: "failed", gocardlessPaymentId: null } });
    const res = await post(await paymentsApp(), "/payments/pay-1/collect");
    expect(res.status).toBe(200);
    expect(collectPaymentRow.mock.calls[0]![1]).toMatchObject({ from: "failed" });
    expect(retryFailedDebit).not.toHaveBeenCalled();
  });
});

describe("POST /payments/:id/collect: every outcome maps to an honest status", () => {
  const cases: Array<[Record<string, unknown>, number, string | undefined]> = [
    [{ kind: "submitted", gocardlessPaymentId: "PM1", chargeDate: "2026-12-03" }, 200, undefined],
    [{ kind: "attached", gocardlessPaymentId: "PM1" }, 200, undefined],
    [{ kind: "not_claimed" }, 409, "already_in_progress"],
    [{ kind: "mandate_unusable", usability: "dead", mandateStatus: "cancelled" }, 400, "no_mandate"],
    [{ kind: "mandate_lookup_failed" }, 409, "gocardless_unavailable"],
    [{ kind: "rejected", message: "Mandate is not active" }, 400, "rejected"],
    [{ kind: "uncertain" }, 502, "submission_uncertain"],
  ];

  for (const [outcome, status, code] of cases) {
    it(`maps ${outcome.kind} to ${status}${code ? ` ${code}` : ""}`, async () => {
      collectPaymentRow.mockResolvedValue(outcome);
      queueRow();
      const res = await post(await paymentsApp(), "/payments/pay-1/collect");
      expect(res.status).toBe(status);
      const body = await res.json();
      if (code) {
        expect(body.code).toBe(code);
        expect(typeof body.error).toBe("string");
      } else {
        expect(body.data.status).toBe("processing");
      }
    });
  }

  it("never reports a lost claim as success", async () => {
    collectPaymentRow.mockResolvedValue({ kind: "not_claimed" });
    queueRow();
    const res = await post(await paymentsApp(), "/payments/pay-1/collect");
    expect(res.status).not.toBe(200);
    expect(res.status).toBe(409);
  });

  const retryCases: Array<[Record<string, unknown>, number, string | undefined]> = [
    [{ kind: "retried" }, 200, undefined],
    [{ kind: "not_claimed" }, 409, "already_in_progress"],
    [{ kind: "not_retryable" }, 409, "not_collectable"],
    [{ kind: "rejected", message: "no" }, 400, "rejected"],
    [{ kind: "uncertain" }, 502, "submission_uncertain"],
  ];

  for (const [outcome, status, code] of retryCases) {
    it(`maps retry outcome ${outcome.kind} to ${status}${code ? ` ${code}` : ""}`, async () => {
      retryFailedDebit.mockResolvedValue(outcome);
      queueRow({ payment: { status: "failed", gocardlessPaymentId: "PM0001" } });
      const res = await post(await paymentsApp(), "/payments/pay-1/collect");
      expect(res.status).toBe(status);
      if (code) expect((await res.json()).code).toBe(code);
    });
  }
});

describe("GET /payments/:id/collect/preview", () => {
  it("answers 404 for a row on another landlord's property and previews nothing", async () => {
    getAccessiblePropertyIds.mockResolvedValue(["prop-A"]);
    selectQueue.push([]);
    const app = await paymentsApp();
    const res = await app.request("/payments/pay-1/collect/preview");
    expect(res.status).toBe(404);
    expect(previewCharge).not.toHaveBeenCalled();
    expect(getUserPropertyRole).not.toHaveBeenCalled();
    expect(scopedToProperties(["prop-A"])).toBe(true);
  });

  it("answers 403 for a viewer", async () => {
    getUserPropertyRole.mockResolvedValue("viewer");
    queueRow();
    const app = await paymentsApp();
    const res = await app.request("/payments/pay-1/collect/preview");
    expect(res.status).toBe(403);
    expect(previewCharge).not.toHaveBeenCalled();
  });

  it("returns the amount, the tenant, the charge date and a usable mandate, and writes nothing", async () => {
    queueRow();
    selectQueue.push([{ first: "An", last: "Peeters" }]);
    const app = await paymentsApp();
    const res = await app.request("/payments/pay-1/collect/preview");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: {
        amount: 780,
        tenantName: "An Peeters",
        chargeDate: "2026-12-03",
        mandateUsable: true,
      },
    });
    expect(previewCharge).toHaveBeenCalledWith({
      ownerId: "owner-1",
      mandateId: "MD0001",
      dueDate: "2026-12-01",
    });
    expect(updateCalls).toHaveLength(0);
    expect(insertCalls).toHaveLength(0);
  });

  it("joins co-tenants into one name", async () => {
    queueRow();
    selectQueue.push([
      { first: "An", last: "Peeters" },
      { first: "Jan", last: "Claes" },
    ]);
    const app = await paymentsApp();
    const res = await app.request("/payments/pay-1/collect/preview");
    expect((await res.json()).data.tenantName).toBe("An Peeters, Jan Claes");
  });

  it("reports an unusable mandate without enabling the confirm", async () => {
    previewCharge.mockResolvedValue({ usability: "dead", chargeDate: null });
    queueRow();
    selectQueue.push([{ first: "An", last: "Peeters" }]);
    const app = await paymentsApp();
    const res = await app.request("/payments/pay-1/collect/preview");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.mandateUsable).toBe(false);
    expect(body.data.chargeDate).toBe(null);
  });

  it("does not ask GoCardless anything when the contract has no mandate", async () => {
    queueRow({ lease: { gocardlessMandateId: null } });
    selectQueue.push([{ first: "An", last: "Peeters" }]);
    const app = await paymentsApp();
    const res = await app.request("/payments/pay-1/collect/preview");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: { amount: 780, tenantName: "An Peeters", chargeDate: null, mandateUsable: false },
    });
    expect(previewCharge).not.toHaveBeenCalled();
  });

  it("never returns the mandate id", async () => {
    queueRow();
    selectQueue.push([{ first: "An", last: "Peeters" }]);
    const app = await paymentsApp();
    const res = await app.request("/payments/pay-1/collect/preview");
    expect(JSON.stringify(await res.json())).not.toContain("MD0001");
  });
});

describe("POST /payments/:id/retry goes through the claim", () => {
  it("answers 404 for a row on another landlord's property", async () => {
    getAccessiblePropertyIds.mockResolvedValue(["prop-A"]);
    selectQueue.push([]);
    const res = await post(await paymentsApp(), "/payments/pay-1/retry");
    expect(res.status).toBe(404);
    expect(retryFailedDebit).not.toHaveBeenCalled();
    expect(getUserPropertyRole).not.toHaveBeenCalled();
  });

  it("answers 403 for a viewer", async () => {
    getUserPropertyRole.mockResolvedValue("viewer");
    queueRow({ payment: { status: "failed", gocardlessPaymentId: "PM0001" } });
    const res = await post(await paymentsApp(), "/payments/pay-1/retry");
    expect(res.status).toBe(403);
    expect(retryFailedDebit).not.toHaveBeenCalled();
  });

  it("retries a failed row through the service, never through a read-then-write", async () => {
    queueRow({ payment: { status: "failed", gocardlessPaymentId: "PM0001" } });
    const res = await post(await paymentsApp(), "/payments/pay-1/retry");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { id: "pay-1", status: "processing" } });
    expect(retryFailedDebit.mock.calls[0]![1]).toEqual({
      paymentId: "pay-1",
      ownerId: "owner-1",
      gocardlessPaymentId: "PM0001",
      automatic: false,
    });
    expect(updateCalls).toHaveLength(0);
  });

  it("keeps its 400 for a row that is not failed", async () => {
    queueRow({ payment: { status: "pending", gocardlessPaymentId: "PM0001" } });
    const res = await post(await paymentsApp(), "/payments/pay-1/retry");
    expect(res.status).toBe(400);
    expect(retryFailedDebit).not.toHaveBeenCalled();
  });

  it("keeps its 400 for a row with no GoCardless payment", async () => {
    queueRow({ payment: { status: "failed", gocardlessPaymentId: null } });
    const res = await post(await paymentsApp(), "/payments/pay-1/retry");
    expect(res.status).toBe(400);
    expect(retryFailedDebit).not.toHaveBeenCalled();
  });

  it("reports a lost claim as 409 already_in_progress", async () => {
    retryFailedDebit.mockResolvedValue({ kind: "not_claimed" });
    queueRow({ payment: { status: "failed", gocardlessPaymentId: "PM0001" } });
    const res = await post(await paymentsApp(), "/payments/pay-1/retry");
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("already_in_progress");
  });

  it("reports an uncertain retry as 502 submission_uncertain", async () => {
    retryFailedDebit.mockResolvedValue({ kind: "uncertain" });
    queueRow({ payment: { status: "failed", gocardlessPaymentId: "PM0001" } });
    const res = await post(await paymentsApp(), "/payments/pay-1/retry");
    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe("submission_uncertain");
  });
});

describe("POST /payments/collect, the retired lease-scoped endpoint", () => {
  it("answers 410 naming its replacement and inserts nothing", async () => {
    const res = await post(await paymentsApp(), "/payments/collect", {
      leaseId: "11111111-1111-1111-1111-111111111111",
      amount: 999,
    });
    expect(res.status).toBe(410);
    const body = await res.json();
    expect(body.code).toBe("gone");
    expect(body.error).toContain("/payments/:id/collect");
    expect(insertCalls).toHaveLength(0);
    expect(updateCalls).toHaveLength(0);
    expect(collectPaymentRow).not.toHaveBeenCalled();
  });

  it("answers 410 for an empty body too, rather than a validation error", async () => {
    const res = await post(await paymentsApp(), "/payments/collect", {});
    expect(res.status).toBe(410);
    expect(insertCalls).toHaveLength(0);
  });

  it("is still registered, so an outside caller gets a diagnosable answer", async () => {
    const res = await post(await paymentsApp(), "/payments/collect", {});
    expect(res.status).not.toBe(404);
  });
});

const REMAINDER_NOTE = "remaining amount after partial payment";

describe("canCollectSepa, the one eligibility rule", () => {
  async function fn() {
    return (await import("../payments")).canCollectSepa;
  }

  it("is true for a pending row on a direct debit contract with a mandate", async () => {
    expect((await fn())(PAYMENT, LEASE)).toBe(true);
  });

  it("is true for the same row once the debit has failed", async () => {
    expect((await fn())({ ...PAYMENT, status: "failed" }, LEASE)).toBe(true);
  });

  it("is true for a remainder row: indexation arrears are rent like any other", async () => {
    expect((await fn())({ ...PAYMENT, notes: REMAINDER_NOTE }, LEASE)).toBe(true);
  });

  for (const status of ["processing", "paid", "cancelled", "refunded"]) {
    it(`is false for a ${status} row`, async () => {
      expect((await fn())({ ...PAYMENT, status }, LEASE)).toBe(false);
    });
  }

  it("is false for an ignored row", async () => {
    expect((await fn())({ ...PAYMENT, isIgnored: true }, LEASE)).toBe(false);
  });

  it("is false for a deposit row", async () => {
    expect((await fn())({ ...PAYMENT, notes: "auto-generated deposit" }, LEASE)).toBe(false);
  });

  it("is false for a zero or negative amount", async () => {
    const f = await fn();
    expect(f({ ...PAYMENT, amount: "0.00" }, LEASE)).toBe(false);
    expect(f({ ...PAYMENT, amount: "-10.00" }, LEASE)).toBe(false);
  });

  it("is false when the contract is not collected by direct debit", async () => {
    const f = await fn();
    expect(f(PAYMENT, { ...LEASE, paymentMethod: "bank_transfer" })).toBe(false);
    expect(f(PAYMENT, { ...LEASE, paymentMethod: "manual" })).toBe(false);
  });

  it("is false when the contract has no mandate", async () => {
    const f = await fn();
    expect(f(PAYMENT, { ...LEASE, gocardlessMandateId: null })).toBe(false);
    expect(f(PAYMENT, { ...LEASE, gocardlessMandateId: "" })).toBe(false);
  });
});

describe("GET /payments tells the page which rows it may collect", () => {
  async function list(o: Overrides = {}) {
    queueRow(o);
    const app = await paymentsApp();
    const res = await app.request("/payments");
    return { res, body: await res.json() };
  }

  it("carries canCollectSepa on every row", async () => {
    const { res, body } = await list();
    expect(res.status).toBe(200);
    expect(body.data).toHaveLength(1);
    expect(body.data[0].canCollectSepa).toBe(true);
  });

  it("is false on a processing row, so the page renders no button for it", async () => {
    const { body } = await list({ payment: { status: "processing" } });
    expect(body.data[0].canCollectSepa).toBe(false);
  });

  it("is true on a pending remainder row", async () => {
    const { body } = await list({ payment: { notes: REMAINDER_NOTE } });
    expect(body.data[0].canCollectSepa).toBe(true);
  });

  it("is false without a mandate, and the mandate id never reaches the browser", async () => {
    const { res, body } = await list({ lease: { gocardlessMandateId: null } });
    expect(body.data[0].canCollectSepa).toBe(false);
    expect(Object.keys(body.data[0])).not.toContain("gocardlessMandateId");
    void res;
  });

  it("ships no lease column at all, so no mandate id can leak", async () => {
    const { body } = await list();
    const row = body.data[0];
    expect(Object.keys(row)).not.toContain("gocardlessMandateId");
    expect(Object.keys(row)).not.toContain("paymentMethod");
    expect(JSON.stringify(row)).not.toContain("MD0001");
  });
});

// The last GoCardless read-then-write this phase replaced (D-26). A cancel
// that interleaves with a collection claim must not write "cancelled" over a
// row that has moved to processing with a live debit: that leaves the ledger
// saying nothing is owed while the tenant was actually charged, and neither a
// reminder nor reconciliation reads anything but the status it just falsified.
describe("POST /payments/:id/cancel: the write is a compare-and-set", () => {
  /** The row load, then whatever the conditional UPDATE should report. */
  async function cancel(updateResult: unknown[], o: Overrides = {}) {
    queueRow(o);
    selectQueue.push(updateResult);
    const app = await paymentsApp();
    const res = await post(app, "/payments/pay-1/cancel");
    return { res, body: (await res.json()) as Record<string, unknown> };
  }

  it("cancels the row when the claim applies", async () => {
    const { res, body } = await cancel([{ affectedRows: 1 }]);
    expect(res.status).toBe(200);
    expect(body.data).toEqual({ id: "pay-1", status: "cancelled" });
  });

  it("reports a lost claim as 409 already_in_progress, not a 200", async () => {
    // An EMPTY result, not [{ affectedRows: 0 }]. A readable 0 is refused by
    // the dangerous "undefined means true" form as well, so only an
    // unreadable result tells the safe form from that one (the lesson of
    // plan 17).
    const { res, body } = await cancel([]);
    expect(res.status).toBe(409);
    // The same code the collect path uses for a lost claim, so the UI already
    // handles it and no new locale key is needed.
    expect(body.code).toBe("already_in_progress");
    expect(body.error).toBeTruthy();
    expect(body.data).toBeUndefined();
  });

  it("carries the row id and the status it read in the UPDATE's WHERE", async () => {
    await cancel([{ affectedRows: 1 }], { payment: { status: "processing" } });
    const pairs = eqMock.mock.calls.map((a) => JSON.stringify(a));
    expect(pairs).toContain(JSON.stringify(["payments.id", "pay-1"]));
    expect(pairs).toContain(JSON.stringify(["payments.status", "processing"]));
  });

  it("writes payments once and reads the row only once", async () => {
    await cancel([{ affectedRows: 1 }]);
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0]).toMatchObject({ id: "payments.id", status: "payments.status" });
    // One SELECT, the row load. A second would be the read-then-write shape
    // this replaces.
    expect(selectCount.n).toBe(1);
  });

  it("still refuses a row that was already paid, before any write", async () => {
    const { res } = await cancel([{ affectedRows: 1 }], { payment: { status: "paid" } });
    expect(res.status).toBe(400);
    expect(updateCalls).toEqual([]);
  });
});
