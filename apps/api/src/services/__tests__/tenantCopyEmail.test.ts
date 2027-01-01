/**
 * The copy that goes to a tenant's second address (tenants.cc_email), for a
 * message the tenant receives on a phone channel. The once-only check reads
 * communications.metadata, which on this MariaDB comes back as a JSON string.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const queueEmail = vi.fn(async () => "job-1");
vi.mock("../../jobs/emailQueueWorker", () => ({ queueEmail }));

let reads: unknown[][] = [];
let readError: Error | null = null;
let lastWhere: unknown = null;

function flatten(cond: unknown): Array<{ col: unknown; val: unknown }> {
  if (!cond || typeof cond !== "object") return [];
  const c = cond as Record<string, unknown>;
  if (c.op === "and") return (c.parts as unknown[]).flatMap(flatten);
  if (c.op === "eq" || c.op === "gte") return [{ col: c.col, val: c.val }];
  return [];
}

function chain(): any {
  const target: any = function () {};
  return new Proxy(target, {
    get(_t, prop: string) {
      if (prop === "then") {
        const r = readError
          ? Promise.reject(readError)
          : Promise.resolve(reads.length ? reads.shift() : []);
        return r.then.bind(r);
      }
      if (prop === "where") {
        return (cond: unknown) => {
          lastWhere = cond;
          return chain();
        };
      }
      return () => chain();
    },
  });
}

vi.mock("@rentular/db", () => ({
  getDb: () => ({ select: () => chain() }),
  communications: {
    leaseId: "lease_id",
    type: "type",
    channel: "channel",
    metadata: "metadata",
    createdAt: "created_at",
  },
}));

vi.mock("drizzle-orm", () => ({
  eq: (col: unknown, val: unknown) => ({ op: "eq", col, val }),
  gte: (col: unknown, val: unknown) => ({ op: "gte", col, val }),
  and: (...parts: unknown[]) => ({ op: "and", parts }),
  desc: (col: unknown) => col,
}));

const { copySubject, queueTenantCopy, copyAlreadyQueued } = await import("../tenantCopyEmail");

const meta = {
  ownerId: "owner-1",
  leaseId: "lease-1",
  type: "payment_reminder_final" as const,
  recipientName: "Tenant Example",
};

beforeEach(() => {
  queueEmail.mockClear();
  queueEmail.mockImplementation(async () => "job-1");
  reads = [];
  readError = null;
  lastWhere = null;
  delete process.env.PAYMENT_EMAIL_TEST_PHASE;
});

afterEach(() => {
  delete process.env.PAYMENT_EMAIL_TEST_PHASE;
  vi.restoreAllMocks();
});

describe("copySubject", () => {
  it("names the tenant in each supported language", () => {
    expect(copySubject("nl", "Tenant Example")).toBe("Kopie van een bericht aan Tenant Example");
    expect(copySubject("en", "Tenant Example")).toBe("Copy of a message to Tenant Example");
    expect(copySubject("fr", "Tenant Example")).toBe("Copie d'un message \u00e0 Tenant Example");
    expect(copySubject("de", "Tenant Example")).toBe("Kopie einer Nachricht an Tenant Example");
  });

  it("falls back to Dutch for an unknown or missing language", () => {
    expect(copySubject("es", "Tenant Example")).toBe("Kopie van een bericht aan Tenant Example");
    expect(copySubject(null, "Tenant Example")).toBe("Kopie van een bericht aan Tenant Example");
    expect(copySubject(undefined, "Tenant Example")).toBe(
      "Kopie van een bericht aan Tenant Example",
    );
  });
});

describe("queueTenantCopy", () => {
  it("queues one email to the copy addresses and records what it copies", async () => {
    const ok = await queueTenantCopy({
      copy: { to: "admin@law.be", cc: "second@law.be" },
      subject: "Kopie van een bericht aan Tenant Example",
      body: "Er staat nog huur open.",
      copyOf: "whatsapp",
      meta,
    });
    expect(ok).toBe(true);
    expect(queueEmail).toHaveBeenCalledTimes(1);
    const [options, , passedMeta] = queueEmail.mock.calls[0] as unknown[] as [
      Record<string, unknown>,
      unknown,
      Record<string, unknown>,
    ];
    expect(options.to).toBe("admin@law.be");
    expect(options.cc).toBe("second@law.be");
    expect(options.subject).toBe("Kopie van een bericht aan Tenant Example");
    expect(options.body).toBe("Er staat nog huur open.");
    expect((passedMeta.metadata as Record<string, unknown>).copyOf).toBe("whatsapp");
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["an empty to", { to: "" }],
    ["a whitespace to", { to: "   " }],
  ])("queues nothing for %s", async (_label, copy) => {
    const ok = await queueTenantCopy({
      copy: copy as { to: string; cc?: string } | null | undefined,
      subject: "s",
      body: "b",
      copyOf: "sms",
      meta,
    });
    expect(ok).toBe(false);
    expect(queueEmail).not.toHaveBeenCalled();
  });

  it("queues nothing during the reminder test phase", async () => {
    process.env.PAYMENT_EMAIL_TEST_PHASE = "true";
    const ok = await queueTenantCopy({
      copy: { to: "admin@law.be" },
      subject: "s",
      body: "b",
      copyOf: "sms",
      meta,
    });
    expect(ok).toBe(false);
    expect(queueEmail).not.toHaveBeenCalled();
  });

  it("reports a queue failure as false instead of throwing", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    queueEmail.mockRejectedValueOnce(new Error("queue down") as never);
    const ok = await queueTenantCopy({
      copy: { to: "admin@law.be" },
      subject: "s",
      body: "b",
      copyOf: "sms",
      meta,
    });
    expect(ok).toBe(false);
    expect(logged).toHaveBeenCalled();
    expect(String(logged.mock.calls[0][0])).toContain("[TenantCopy]");
  });
});

describe("copyAlreadyQueued", () => {
  const ask = (over: Record<string, unknown> = {}) =>
    copyAlreadyQueued({
      leaseId: "lease-1",
      type: "payment_reminder_final",
      paymentId: "pay-1",
      ...over,
    });

  it("is true when a copy of that payment already went out", async () => {
    reads = [[{ metadata: { paymentId: "pay-1", copyOf: "whatsapp" }, createdAt: new Date("2027-03-12") }]];
    await expect(ask()).resolves.toBe(true);
  });

  it("is false when the only matching row is the tenant's own email", async () => {
    reads = [[{ metadata: { paymentId: "pay-1" }, createdAt: new Date("2027-03-12") }]];
    await expect(ask()).resolves.toBe(false);
  });

  it("is false when the payment id differs", async () => {
    reads = [[{ metadata: { paymentId: "pay-2", copyOf: "sms" }, createdAt: new Date("2027-03-12") }]];
    await expect(ask()).resolves.toBe(false);
  });

  it("is false when there are no rows at all", async () => {
    reads = [[]];
    await expect(ask()).resolves.toBe(false);
  });

  it("asks the database only for the email rows of that lease and type", async () => {
    reads = [[]];
    await ask({ type: "due_date_sms" });
    const conds = flatten(lastWhere);
    expect(conds).toContainEqual({ col: "lease_id", val: "lease-1" });
    expect(conds).toContainEqual({ col: "type", val: "due_date_sms" });
    expect(conds).toContainEqual({ col: "channel", val: "email" });
  });

  it("is false and logged when the read fails, so a doubtful check never blocks a copy", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    readError = new Error("db down");
    await expect(ask()).resolves.toBe(false);
    expect(logged).toHaveBeenCalled();
    expect(String(logged.mock.calls[0][0])).toContain("[TenantCopy]");
  });

  it("parses metadata that arrives as a JSON string, which is what production returns", async () => {
    reads = [
      [
        {
          metadata: '{"paymentId":"pay-1","copyOf":"whatsapp"}',
          createdAt: new Date("2027-03-12"),
        },
      ],
    ];
    await expect(ask()).resolves.toBe(true);
  });

  it.each([
    ["an unparseable string", "{not json"],
    ["null", null],
    ["a JSON string of a non-object", '"pay-1"'],
    ["a JSON string of an array", "[1,2]"],
  ])("treats metadata that is %s as empty without throwing", async (_label, metadata) => {
    reads = [[{ metadata, createdAt: new Date("2027-03-12") }]];
    await expect(ask()).resolves.toBe(false);
  });

  it("ignores a copy queued before the given day, so a restarted ladder copies again", async () => {
    reads = [
      [{ metadata: { paymentId: "pay-1", copyOf: "whatsapp" }, createdAt: new Date("2027-03-05T09:00:00Z") }],
    ];
    await expect(ask({ since: "2027-03-10" })).resolves.toBe(false);
  });

  it("counts a copy queued on or after the given day", async () => {
    reads = [
      [{ metadata: { paymentId: "pay-1", copyOf: "whatsapp" }, createdAt: new Date("2027-03-10T09:00:00Z") }],
    ];
    await expect(ask({ since: "2027-03-10" })).resolves.toBe(true);
    reads = [
      [{ metadata: { paymentId: "pay-1", copyOf: "whatsapp" }, createdAt: new Date("2027-03-11T09:00:00Z") }],
    ];
    await expect(ask({ since: "2027-03-10" })).resolves.toBe(true);
  });

  it("counts both rows when no lower bound is given", async () => {
    reads = [
      [{ metadata: { paymentId: "pay-1", copyOf: "whatsapp" }, createdAt: new Date("2027-03-05T09:00:00Z") }],
    ];
    await expect(ask()).resolves.toBe(true);
    reads = [
      [{ metadata: { paymentId: "pay-1", copyOf: "whatsapp" }, createdAt: new Date("2027-03-11T09:00:00Z") }],
    ];
    await expect(ask({ since: null })).resolves.toBe(true);
  });
});
