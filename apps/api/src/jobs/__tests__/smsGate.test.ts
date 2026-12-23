/**
 * BILL-03: the SMS plan gate and the fair-use ceiling.
 *
 * Every SMS Rentular sends costs the landlord money, so the gate has to fail
 * closed. These tests pin the three places that decide:
 *
 *   1. queueSms, the single funnel. Refused before anything is logged or
 *      queued, so a blocked send leaves no half-written row behind.
 *   2. The worker, right before the provider call. Queue-time counting cannot
 *      know how many of an evening burst will still fit under the ceiling, so
 *      the sent-only count has the last word and a blocked job never retries.
 *   3. The owner the gate is asked about is the lease owner from meta, never
 *      the manager who pressed the button.
 *
 * The bullmq mock captures the processor the module hands to Worker, so no
 * real worker is started and no Redis connection is opened.
 *
 * The last block covers the three HTTP paths that could otherwise walk around
 * the gate: the provider test SMS, a custom message and a resend.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { PropertyManagerRole } from "@rentular/shared";

const {
  mockAdd,
  mockInsert,
  mockValues,
  mockUpdate,
  mockSet,
  mockWhere,
  mockSendSms,
  getSmsAllowance,
  workerRef,
} = vi.hoisted(() => ({
  mockAdd: vi.fn(),
  mockInsert: vi.fn(),
  mockValues: vi.fn(),
  mockUpdate: vi.fn(),
  mockSet: vi.fn(),
  mockWhere: vi.fn(),
  mockSendSms: vi.fn(),
  getSmsAllowance: vi.fn(),
  workerRef: {
    processor: null as null | ((job: { data: Record<string, unknown> }) => Promise<unknown>),
  },
}));

vi.mock("bullmq", () => {
  class MockQueue {
    add = mockAdd;
  }
  class MockWorker {
    on = vi.fn();
    constructor(
      _name: string,
      processor: (job: { data: Record<string, unknown> }) => Promise<unknown>,
    ) {
      workerRef.processor = processor;
    }
  }
  class UnrecoverableError extends Error {
    constructor(message?: string) {
      super(message);
      this.name = "UnrecoverableError";
    }
  }
  return { Queue: MockQueue, Worker: MockWorker, UnrecoverableError };
});

/** Rows the next db.select() calls resolve to, in order. */
const selectQueue: unknown[][] = [];

/** A select builder that swallows from/where/limit/orderBy and resolves to the next queued rows. */
function selectChain(): unknown {
  const target = function () {};
  return new Proxy(target, {
    get(_t, prop: string) {
      if (prop === "then") {
        const rows = Promise.resolve(selectQueue.shift() ?? []);
        return rows.then.bind(rows);
      }
      return () => selectChain();
    },
  });
}

vi.mock("@rentular/db", () => ({
  getDb: vi.fn(() => ({
    select: () => selectChain(),
    insert: mockInsert.mockReturnValue({ values: mockValues }),
    update: mockUpdate.mockReturnValue({ set: mockSet.mockReturnValue({ where: mockWhere }) }),
  })),
  communications: { id: "id" },
  leases: { id: "id", propertyId: "property_id" },
  leaseTenants: { leaseId: "lease_id" },
  bankConnections: {},
  billingAccounts: {},
  properties: {},
  users: {},
}));

vi.mock("../../lib/sms", () => ({
  sendSms: mockSendSms,
  normalizePhoneNumber: (p: string) => p,
}));

// The real module, with only the allowance lookup swapped out: the routes and
// the worker branch on `instanceof SmsNotAllowedError`, so the class under test
// must be the real one.
vi.mock("../../lib/billing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/billing")>();
  return { ...actual, getSmsAllowance };
});

// The email queue opens a Redis connection the moment it is imported, and
// communications.ts imports it for the email branch.
vi.mock("../../jobs/emailQueueWorker", () => ({ queueEmail: vi.fn() }));

const getUserPropertyRole = vi.fn();
const ROLE_LEVEL: Record<string, number> = {
  viewer: 1,
  accountant: 2,
  manager: 3,
  co_owner: 4,
  owner: 5,
};
function hasMinimumRole(role: PropertyManagerRole, min: PropertyManagerRole): boolean {
  return (ROLE_LEVEL[role] ?? 0) >= (ROLE_LEVEL[min] ?? Infinity);
}
vi.mock("../../lib/propertyAccess", () => ({
  getAccessiblePropertyIds: vi.fn(async () => ["prop-1"]),
  getAccessiblePropertyIdsForRole: vi.fn(async () => ["prop-1"]),
  getUserPropertyRole,
  hasMinimumRole,
  requirePropertyAccess: vi.fn(),
  canAccessDomain: vi.fn(() => true),
  ROLE_LEVEL,
}));

const getLeaseEmailRecipients = vi.fn();
vi.mock("../../lib/leaseRecipients", () => ({ getLeaseEmailRecipients, mergeCc: vi.fn() }));

const META = {
  ownerId: "owner-1",
  leaseId: "lease-1",
  type: "payment_reminder_friendly" as const,
  recipientName: "Jan Peeters",
};

const ALLOWED = { allowed: true, reason: null, used: 3, limit: 50 };
const PLAN_BLOCKED = { allowed: false, reason: "plan" as const, used: 0, limit: 50 };
const LIMIT_BLOCKED = { allowed: false, reason: "limit" as const, used: 50, limit: 50 };

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  workerRef.processor = null;
  selectQueue.length = 0;
  getUserPropertyRole.mockReset();
  getLeaseEmailRecipients.mockReset();
  mockAdd.mockResolvedValue({ id: "sms-job-1" });
  mockValues.mockResolvedValue([]);
  mockWhere.mockResolvedValue([]);
  mockSendSms.mockResolvedValue({ messageId: "sms-ext-1" });
  getSmsAllowance.mockResolvedValue(ALLOWED);
});

async function loadWorker() {
  const mod = await import("../smsQueueWorker");
  if (!workerRef.processor) throw new Error("the module did not register a worker processor");
  return { ...mod, processor: workerRef.processor };
}

describe("queueSms plan and fair-use gate (BILL-03)", () => {
  it("refuses a free account before anything is logged or queued", async () => {
    getSmsAllowance.mockResolvedValue(PLAN_BLOCKED);
    const { queueSms } = await loadWorker();

    await expect(
      queueSms({ to: "+32471000000", body: "Pay your rent" }, undefined, META),
    ).rejects.toMatchObject({ name: "SmsNotAllowedError", reason: "plan" });

    expect(mockInsert).not.toHaveBeenCalled();
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it("refuses at the fair-use ceiling and reports how many were used", async () => {
    getSmsAllowance.mockResolvedValue(LIMIT_BLOCKED);
    const { queueSms } = await loadWorker();

    await expect(
      queueSms({ to: "+32471000000", body: "Pay your rent" }, undefined, META),
    ).rejects.toMatchObject({ name: "SmsNotAllowedError", reason: "limit", used: 50, limit: 50 });

    expect(mockInsert).not.toHaveBeenCalled();
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it("asks about the lease owner, not the manager who triggered the send", async () => {
    const { queueSms } = await loadWorker();

    await queueSms({ to: "+32471000000", body: "Reminder" }, undefined, META);

    expect(getSmsAllowance).toHaveBeenCalledWith("owner-1");
  });

  it("queues normally when the account may send, carrying the owner on the job", async () => {
    const { queueSms } = await loadWorker();

    const jobId = await queueSms({ to: "+32471000000", body: "Reminder" }, undefined, META);

    expect(jobId).toBe("sms-job-1");
    expect(mockValues).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: "owner-1", channel: "sms", status: "queued" }),
    );
    expect(mockAdd).toHaveBeenCalledWith(
      "send-sms",
      expect.objectContaining({
        to: "+32471000000",
        ownerId: "owner-1",
        communicationId: expect.any(String),
      }),
      expect.any(Object),
    );
  });
});

describe("SMS worker re-check before the provider call (BILL-03)", () => {
  it("sends and marks the row sent while the account is still under the ceiling", async () => {
    const { processor } = await loadWorker();

    await processor({
      data: { to: "+32471000000", body: "Reminder", communicationId: "comm-1", ownerId: "owner-1" },
    });

    expect(getSmsAllowance).toHaveBeenCalledWith("owner-1", { sentOnly: true });
    expect(mockSendSms).toHaveBeenCalledTimes(1);
    expect(mockSet).toHaveBeenCalledWith(
      expect.objectContaining({ status: "sent", externalId: "sms-ext-1" }),
    );
  });

  it("fails the row permanently instead of sending when the ceiling was reached meanwhile", async () => {
    getSmsAllowance.mockResolvedValue(LIMIT_BLOCKED);
    const { processor } = await loadWorker();

    await expect(
      processor({
        data: {
          to: "+32471000000",
          body: "Reminder",
          communicationId: "comm-1",
          ownerId: "owner-1",
        },
      }),
    ).rejects.toMatchObject({ name: "UnrecoverableError" });

    expect(mockSendSms).not.toHaveBeenCalled();
    expect(mockSet).toHaveBeenCalledWith({
      status: "failed",
      errorMessage: "SMS fair-use limit reached (50 per month)",
    });
  });

  it("says the plan is the problem when the subscription went away mid-queue", async () => {
    getSmsAllowance.mockResolvedValue(PLAN_BLOCKED);
    const { processor } = await loadWorker();

    await expect(
      processor({
        data: {
          to: "+32471000000",
          body: "Reminder",
          communicationId: "comm-1",
          ownerId: "owner-1",
        },
      }),
    ).rejects.toMatchObject({ name: "UnrecoverableError" });

    expect(mockSendSms).not.toHaveBeenCalled();
    expect(mockSet).toHaveBeenCalledWith({
      status: "failed",
      errorMessage: "SMS requires the Onbeperkt plan",
    });
  });

  it("still delivers a job queued before the gate existed, which carries no owner", async () => {
    const { processor } = await loadWorker();

    await processor({ data: { to: "+32471000000", body: "Legacy", communicationId: "comm-9" } });

    expect(getSmsAllowance).not.toHaveBeenCalled();
    expect(mockSendSms).toHaveBeenCalledTimes(1);
  });
});

// --- the HTTP paths that could walk around the queue ---------------------

async function mount(which: "sms" | "communications", userId = "user-A") {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("userId", userId);
    c.set("tokenScope", null);
    c.set("tokenId", null);
    await next();
  });
  if (which === "sms") {
    const { smsRouter } = await import("../../routes/sms");
    app.route("/sms", smsRouter);
  } else {
    const { communicationsRouter } = await import("../../routes/communications");
    app.route("/communications", communicationsRouter);
  }
  return app;
}

function post(app: Hono, path: string, body: unknown) {
  return app.request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /sms/test", () => {
  it("refuses a free account with 402 and sends nothing", async () => {
    getSmsAllowance.mockResolvedValue(PLAN_BLOCKED);
    const app = await mount("sms");

    const res = await post(app, "/sms/test", { to: "+32471000000" });

    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({
      code: "SMS_PLAN",
      used: 0,
      limit: 50,
      upgradeUrl: "/settings?tab=billing",
    });
    expect(mockSendSms).not.toHaveBeenCalled();
  });

  it("refuses at the ceiling with SMS_LIMIT", async () => {
    getSmsAllowance.mockResolvedValue(LIMIT_BLOCKED);
    const app = await mount("sms");

    const res = await post(app, "/sms/test", { to: "+32471000000" });

    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({ code: "SMS_LIMIT", used: 50 });
    expect(mockSendSms).not.toHaveBeenCalled();
  });

  it("sends and logs the test SMS so it counts against the ceiling", async () => {
    const app = await mount("sms");

    const res = await post(app, "/sms/test", { to: "+32471000000" });

    expect(res.status).toBe(200);
    expect(mockSendSms).toHaveBeenCalledTimes(1);
    expect(mockValues).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerId: "user-A",
        channel: "sms",
        type: "other",
        recipientPhone: "+32471000000",
        status: "sent",
        externalId: "sms-ext-1",
      }),
    );
  });
});

describe("POST /communications/send and /:id/resend", () => {
  const TENANT = {
    primary: {
      tenantId: "tenant-1",
      firstName: "Jan",
      lastName: "Peeters",
      email: "jan@example.com",
      phone: "+32471000000",
    },
    to: "jan@example.com",
    cc: undefined,
  };

  it("answers 402 SMS_LIMIT when a custom SMS hits the ceiling", async () => {
    getSmsAllowance.mockResolvedValue(LIMIT_BLOCKED);
    getUserPropertyRole.mockResolvedValue("manager");
    getLeaseEmailRecipients.mockResolvedValue(TENANT);
    selectQueue.push([{ id: "lease-1", propertyId: "prop-1", ownerId: "owner-1" }]);
    const app = await mount("communications");

    const res = await post(app, "/communications/send", {
      leaseId: "11111111-1111-1111-1111-111111111111",
      channel: "sms",
      body: "Please pay",
    });

    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({ code: "SMS_LIMIT", used: 50, limit: 50 });
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it("bills the gate to the lease owner, not the manager sending the message", async () => {
    getUserPropertyRole.mockResolvedValue("manager");
    getLeaseEmailRecipients.mockResolvedValue(TENANT);
    selectQueue.push([{ id: "lease-1", propertyId: "prop-1", ownerId: "owner-1" }]);
    const app = await mount("communications", "manager-B");

    const res = await post(app, "/communications/send", {
      leaseId: "11111111-1111-1111-1111-111111111111",
      channel: "sms",
      body: "Please pay",
    });

    expect(res.status).toBe(201);
    expect(getSmsAllowance).toHaveBeenCalledWith("owner-1");
  });

  it("leaves the email channel alone when SMS is blocked", async () => {
    getSmsAllowance.mockResolvedValue(PLAN_BLOCKED);
    getUserPropertyRole.mockResolvedValue("manager");
    getLeaseEmailRecipients.mockResolvedValue(TENANT);
    selectQueue.push([{ id: "lease-1", propertyId: "prop-1", ownerId: "owner-1" }]);
    const app = await mount("communications");

    const res = await post(app, "/communications/send", {
      leaseId: "11111111-1111-1111-1111-111111111111",
      channel: "email",
      subject: "Rent",
      body: "Please pay",
    });

    expect(res.status).toBe(201);
  });

  it("answers 402 SMS_PLAN when a failed SMS is resent from a free account", async () => {
    getSmsAllowance.mockResolvedValue(PLAN_BLOCKED);
    getUserPropertyRole.mockResolvedValue("manager");
    // the original row, then the lease its property check reads
    selectQueue.push([
      {
        id: "comm-1",
        ownerId: "owner-1",
        leaseId: "lease-1",
        channel: "sms",
        type: "payment_reminder_friendly",
        status: "failed",
        recipientName: "Jan Peeters",
        recipientPhone: "+32471000000",
        recipientEmail: null,
        subject: null,
        body: "Please pay",
        metadata: null,
      },
    ]);
    selectQueue.push([{ propertyId: "prop-1" }]);
    const app = await mount("communications");

    const res = await app.request("/communications/comm-1/resend", { method: "POST" });

    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({ code: "SMS_PLAN" });
    expect(mockAdd).not.toHaveBeenCalled();
  });
});
