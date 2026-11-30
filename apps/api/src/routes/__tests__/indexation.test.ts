/**
 * Route tests for the landlord-chosen indexation start date (effectiveDate),
 * for the D-20 pass over debits already with the bank, and for the apply
 * response's schedule summary.
 *
 * The calculation itself is mocked: computeIndexationCore returns a fixed core
 * with four offered due dates. These tests check that the routes accept only
 * those dates, carry the chosen one into the letter, the indexation record and
 * the response, and store the legal anniversary as lastIndexationDate.
 *
 * The db harness is deliberately not the settings.test.ts proxy: that one
 * resolves every update to [], so affectedRows reads as undefined and a
 * "this row was claimed by someone else" assertion would pass without proving
 * anything. Here the result of an update on `payments` comes from a settable
 * queue, in the style of the resultQueue in lib/__tests__/apiTokens.test.ts,
 * so [{ affectedRows: 0 }] can express a row that moved between a read and a
 * write. Updates on any other table always report one affected row.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";

/** Rows served to selects that end in .limit(), in call order. */
const selectQueue: unknown[][] = [];
/** Rows served to selects awaited without .limit(), in call order. */
const rowsQueue: unknown[][] = [];
/** Results for updates on `payments`, in call order. An Error entry rejects. */
const paymentUpdateResults: unknown[] = [];
const insertValues: unknown[] = [];
const updateSets: unknown[] = [];

type Stmt = {
  op: string;
  table: string;
  via: string;
  set?: unknown;
  where?: unknown;
  limited?: boolean;
};

/** Every database statement, GoCardless call and queued email, in order. */
const stmts: Stmt[] = [];

function record(s: Stmt): void {
  stmts.push(s);
}

const indexOfOp = (op: string): number => stmts.findIndex((s) => s.op === op);
const indexesOfOp = (op: string): number[] =>
  stmts.flatMap((s, i) => (s.op === op ? [i] : []));
const updatesOn = (table: string): Stmt[] =>
  stmts.filter((s) => s.op === "update" && s.table === table);
const insertsOn = (table: string): Stmt[] =>
  stmts.filter((s) => s.op === "insert" && s.table === table);

/** Flatten a mocked and()/or() tree down to its comparison leaves. */
type Leaf = { op?: string; col?: unknown; val?: unknown; conds?: unknown[] };
function leaves(cond: unknown): Leaf[] {
  const c = cond as Leaf | null;
  if (!c || typeof c !== "object") return [];
  if ((c.op === "and" || c.op === "or") && Array.isArray(c.conds)) {
    return c.conds.flatMap(leaves);
  }
  return [c];
}
function hasLeaf(cond: unknown, op: string, col: string, val?: unknown): boolean {
  return leaves(cond).some(
    (l) => l.op === op && l.col === col && (val === undefined || l.val === val)
  );
}

vi.mock("@rentular/db", () => {
  const table = (name: string) =>
    new Proxy(
      { __table: name },
      {
        get: (t, k) =>
          k in t ? (t as Record<string | symbol, unknown>)[k] : `${name}.${String(k)}`,
      }
    );
  const tableName = (t: unknown): string =>
    (t as { __table?: string })?.__table ?? "unknown";

  const nextUpdateResult = (tbl: string): unknown => {
    if (tbl !== "payments" || paymentUpdateResults.length === 0) {
      return [{ affectedRows: 1 }];
    }
    const next = paymentUpdateResults.shift();
    if (next instanceof Error) throw next;
    return next;
  };

  const handle = (via: string): Record<string, unknown> => ({
    select: (_projection?: unknown) => ({
      from: (t: unknown) => ({
        where: (w: unknown) => ({
          limit: async (_n?: number) => {
            record({ op: "select", table: tableName(t), via, where: w, limited: true });
            return selectQueue.shift() ?? [];
          },
          then: (
            resolve: (rows: unknown[]) => unknown,
            reject?: (e: unknown) => unknown
          ) => {
            record({ op: "select", table: tableName(t), via, where: w });
            return Promise.resolve(rowsQueue.shift() ?? []).then(resolve, reject);
          },
        }),
      }),
    }),
    insert: (t: unknown) => ({
      values: async (v: unknown) => {
        record({ op: "insert", table: tableName(t), via, set: v });
        insertValues.push(v);
        return [{ affectedRows: 1 }];
      },
    }),
    update: (t: unknown) => ({
      set: (s: unknown) => {
        updateSets.push(s);
        return {
          where: async (w: unknown) => {
            const tbl = tableName(t);
            record({ op: "update", table: tbl, via, set: s, where: w });
            return nextUpdateResult(tbl);
          },
        };
      },
    }),
    delete: (t: unknown) => ({
      where: async (w: unknown) => {
        record({ op: "delete", table: tableName(t), via, where: w });
        return [{ affectedRows: 1 }];
      },
    }),
    transaction: async (cb: (tx: unknown) => Promise<unknown>) => {
      record({ op: "transaction", table: "", via });
      return cb(handle("tx"));
    },
  });

  const fakeDb = handle("db");
  return {
    getDb: vi.fn(() => fakeDb),
    leases: table("leases"),
    properties: table("properties"),
    users: table("users"),
    indexationRecords: table("indexation_records"),
    healthIndexValues: table("health_index_values"),
    leaseTenants: table("lease_tenants"),
    tenants: table("tenants"),
    propertyManagers: table("property_managers"),
    payments: table("payments"),
    paymentAllocations: table("payment_allocations"),
    rentDeductions: table("rent_deductions"),
    rentFreePeriods: table("rent_free_periods"),
  };
});

vi.mock("drizzle-orm", () => ({
  eq: vi.fn((col: unknown, val: unknown) => ({ op: "eq", col, val })),
  and: vi.fn((...conds: unknown[]) => ({ op: "and", conds })),
  or: vi.fn((...conds: unknown[]) => ({ op: "or", conds })),
  desc: vi.fn((col: unknown) => ({ op: "desc", col })),
  gte: vi.fn((col: unknown, val: unknown) => ({ op: "gte", col, val })),
  lte: vi.fn((col: unknown, val: unknown) => ({ op: "lte", col, val })),
  gt: vi.fn((col: unknown, val: unknown) => ({ op: "gt", col, val })),
  lt: vi.fn((col: unknown, val: unknown) => ({ op: "lt", col, val })),
  inArray: vi.fn((col: unknown, val: unknown) => ({ op: "inArray", col, val })),
  isNotNull: vi.fn((col: unknown) => ({ op: "isNotNull", col })),
  isNull: vi.fn((col: unknown) => ({ op: "isNull", col })),
  like: vi.fn((col: unknown, val: unknown) => ({ op: "like", col, val })),
  sql: vi.fn(() => ({ op: "sql" })),
}));

const getUserPropertyRole = vi.fn(async (): Promise<string | null> => "owner");
const hasMinimumRole = vi.fn(() => true);

vi.mock("../../lib/propertyAccess", () => ({
  ROLE_LEVEL: {},
  hasMinimumRole: (...args: unknown[]) => hasMinimumRole(...(args as [])),
  requirePropertyAccess: vi.fn(),
  getAccessiblePropertyIds: vi.fn(async () => ["prop-1"]),
  getAccessiblePropertyIdsForRole: vi.fn(async () => ["prop-1"]),
  getUserPropertyRole: (...args: unknown[]) => getUserPropertyRole(...(args as [])),
  canAccessDomain: vi.fn(() => true),
}));

vi.mock("../../services/healthIndex", () => ({
  getLatestHealthIndex: vi.fn(async () => null),
  isHealthIndexStale: vi.fn(async () => false),
  findClosestHealthIndexMonth: vi.fn(async () => null),
}));

// The GoCardless cancel is stubbed; the error classifiers stay real, so the
// branch between "cancellation_failed" and "unknown" is decided by the code
// that decides it in production.
const cancelPayment = vi.fn(async (): Promise<unknown> => ({}));
const cancelArgs: unknown[][] = [];
vi.mock("../../lib/gocardless", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/gocardless")>();
  return {
    ...actual,
    cancelPayment: (...args: unknown[]) => {
      cancelArgs.push(args);
      record({ op: "cancelPayment", table: "", via: "gocardless", set: args });
      return cancelPayment();
    },
  };
});

type CollectOutcome = { kind: string; [k: string]: unknown };
const collectPaymentRow = vi.fn(
  async (): Promise<CollectOutcome> => ({
    kind: "submitted",
    gocardlessPaymentId: "PM-NEW",
    chargeDate: "2026-11-03",
  })
);
const collectArgs: Array<Record<string, unknown>> = [];
vi.mock("../../services/sepaCollection", () => ({
  collectPaymentRow: (_db: unknown, input: Record<string, unknown>) => {
    collectArgs.push(input);
    record({ op: "collectPaymentRow", table: "", via: "gocardless", set: input });
    return collectPaymentRow();
  },
}));

const ownerOfProperty = vi.fn(async (): Promise<string | null> => "owner-1");
vi.mock("../../lib/gocardlessConnections", () => ({
  ownerOfProperty: (...args: unknown[]) => ownerOfProperty(...(args as [])),
  ownerOfLease: vi.fn(async () => "owner-1"),
  loadActiveCredentials: vi.fn(async () => null),
  revokeConnection: vi.fn(async () => undefined),
}));

type BalanceData = {
  lease: Record<string, unknown>;
  rows: Array<Record<string, unknown>>;
  allocations: Array<Record<string, unknown>>;
  records: Array<Record<string, unknown>>;
  deductions: Array<Record<string, unknown>>;
} | null;
const loadBalanceData = vi.fn(async (): Promise<BalanceData> => null);
vi.mock("../../services/contractBalance", () => ({
  loadBalanceData: (...args: unknown[]) => {
    record({ op: "loadBalanceData", table: "", via: "db", set: args });
    return loadBalanceData();
  },
}));

// `today` is pinned so the remainder lookback arithmetic is deterministic. The
// arithmetic itself stays real: unbilledArrearsMonths is not mocked.
let todayValue = "2026-11-29";
vi.mock("../../lib/timezone", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/timezone")>();
  return { ...actual, todayInZone: () => todayValue };
});

const core = {
  currentIndex: 135,
  currentIndexMonth: "2026-04",
  unrestrictedNewRent: 700,
  newRent: 700,
  epcIndexationFactor: 1,
  epcRestricted: false,
  correctionApplied: false,
  correctionMonth: null,
  formulaNote: undefined,
  effectiveDate: "2026-11-01",
  indexationDate: "2026-05-01",
  effectiveDateOptions: ["2026-11-01", "2026-10-01", "2026-09-01", "2026-08-01"],
  latestIndex: 135,
  latestIndexMonth: "2026-09",
  newRentAtLatest: 700,
  canApply: true,
  applicableFrom: "2020-05-01",
  nextAnniversary: "2027-05-01",
  currentIndexPublished: true,
};

const computeIndexationCore = vi.fn(async (): Promise<Record<string, unknown>> => ({ ...core }));
const computeArgs: Array<Record<string, unknown>> = [];
vi.mock("../../services/indexationCalc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../services/indexationCalc")>();
  return {
    computeIndexationCore: (input: Record<string, unknown>) => {
      computeArgs.push(input);
      return computeIndexationCore();
    },
    localYmd: (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`,
    walloniaInputsFromLease: actual.walloniaInputsFromLease,
    walloniaColumnsToStore: actual.walloniaColumnsToStore,
  };
});

const generateDefaultIndexationEmail = vi.fn((_params: { effectiveDate: string }) => ({
  subject: "s",
  body: "b",
}));

vi.mock("../../services/indexationEmail", () => ({
  generateDefaultIndexationEmail: (params: { effectiveDate: string }) =>
    generateDefaultIndexationEmail(params),
  buildIndexationTemplateVars: vi.fn(() => ({})),
}));

vi.mock("../../lib/leaseRecipients", () => ({
  getLeaseEmailRecipients: vi.fn(async () => ({
    primary: { firstName: "A", lastName: "B", language: "nl" },
    to: "a@b.be",
    cc: [],
    ccEmails: [],
  })),
}));

const queueEmail = vi.fn(async () => "job-1");
vi.mock("../../jobs/emailQueueWorker", () => ({
  queueEmail: (...args: unknown[]) => {
    record({ op: "queueEmail", table: "", via: "queue" });
    return queueEmail(...(args as []));
  },
}));

vi.mock("../../lib/email", () => ({
  renderTemplate: vi.fn((t: string) => t),
}));

vi.mock("bullmq", () => {
  class MockQueue {
    add = vi.fn().mockResolvedValue({ id: "j" });
    constructor() {}
  }
  class MockWorker {
    on = vi.fn();
    constructor(..._args: unknown[]) {}
  }
  return { Queue: MockQueue, Worker: MockWorker };
});

const leaseRow = {
  id: "lease-1",
  ownerId: "owner-1",
  propertyId: "prop-1",
  type: "residential_long",
  region: "flanders",
  startDate: "2019-05-01",
  status: "active",
  indexationEnabled: true,
  indexationBaseMonth: "2019-04",
  indexationBaseIndex: "108.98",
  baseRent: "675.00",
  monthlyRent: "675.00",
  currentMonthlyRent: null,
  paymentDay: 1,
  signingDate: null,
  paymentMethod: "gocardless",
  gocardlessMandateId: "MD0001",
  lastIndexationDate: null,
};

const propertyRow = {
  id: "prop-1",
  name: "Home",
  epcLabel: "C",
  street: "Kerkstraat",
  streetNumber: "1",
  box: null,
  postalCode: "2000",
  city: "Antwerpen",
  country: "BE",
};

const ownerRow = { name: "Owner", email: "owner@example.be", whatsappNumber: null };

function queueLeaseRows(): void {
  selectQueue.push([leaseRow], [propertyRow], [ownerRow]);
}

async function buildApp() {
  const { indexationRouter } = await import("../indexation");
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("userId", "owner-1");
    await next();
  });
  app.route("/indexation", indexationRouter);
  return app;
}

function post(app: Hono, path: string, body: unknown) {
  return app.request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const applyBody = { newRent: 700, subject: "s", body: "b", sendNotification: false };

type Schedule = {
  raisedRows: number;
  skippedRows: number;
  resubmitted: number;
  leftAtOldRent: number;
  unbilledMonths: number;
};

/** The apply response's schedule, or an all -1 marker when it is missing. */
async function scheduleOf(res: Response): Promise<Schedule> {
  const json = (await res.json()) as { schedule?: Schedule };
  return (
    json.schedule ?? {
      raisedRows: -1,
      skippedRows: -1,
      resubmitted: -1,
      leftAtOldRent: -1,
      unbilledMonths: -1,
    }
  );
}

beforeEach(() => {
  selectQueue.length = 0;
  rowsQueue.length = 0;
  paymentUpdateResults.length = 0;
  insertValues.length = 0;
  updateSets.length = 0;
  computeArgs.length = 0;
  collectArgs.length = 0;
  cancelArgs.length = 0;
  stmts.length = 0;
  todayValue = "2026-11-29";
  generateDefaultIndexationEmail.mockClear();
  queueEmail.mockClear();
  getUserPropertyRole.mockReset();
  getUserPropertyRole.mockImplementation(async () => "owner");
  hasMinimumRole.mockReset();
  hasMinimumRole.mockImplementation(() => true);
  ownerOfProperty.mockReset();
  ownerOfProperty.mockImplementation(async () => "owner-1");
  cancelPayment.mockReset();
  cancelPayment.mockImplementation(async () => ({}));
  collectPaymentRow.mockReset();
  collectPaymentRow.mockImplementation(async () => ({
    kind: "submitted",
    gocardlessPaymentId: "PM-NEW",
    chargeDate: "2026-11-03",
  }));
  loadBalanceData.mockReset();
  loadBalanceData.mockImplementation(async () => null);
  computeIndexationCore.mockReset();
  computeIndexationCore.mockImplementation(async () => ({ ...core }));
});

describe("POST /indexation/apply/:leaseId effectiveDate", () => {
  it("uses the chosen date for the record and keeps the anniversary on the lease", async () => {
    const app = await buildApp();
    queueLeaseRows();
    const res = await post(app, "/indexation/apply/lease-1", { ...applyBody, effectiveDate: "2026-09-01" });
    expect(res.status).toBe(200);
    expect(insertValues).toHaveLength(1);
    expect(insertValues[0]).toMatchObject({ effectiveDate: "2026-09-01" });
    expect(updateSets).toHaveLength(1);
    expect(updateSets[0]).toMatchObject({ lastIndexationDate: "2026-05-01", indexationSnoozedUntil: null });
    const json = (await res.json()) as { effectiveDate: string; indexationDate: string };
    expect(json.effectiveDate).toBe("2026-09-01");
    expect(json.indexationDate).toBe("2026-05-01");
  });

  it("falls back to the default date when none is chosen", async () => {
    const app = await buildApp();
    queueLeaseRows();
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    expect(insertValues[0]).toMatchObject({ effectiveDate: "2026-11-01" });
    expect(updateSets[0]).toMatchObject({ lastIndexationDate: "2026-05-01" });
  });

  it("rejects a date outside the offered options without writing", async () => {
    const app = await buildApp();
    queueLeaseRows();
    const res = await post(app, "/indexation/apply/lease-1", { ...applyBody, effectiveDate: "2026-07-01" });
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string };
    expect(json.error).toContain("2026-11-01, 2026-10-01, 2026-09-01, 2026-08-01");
    expect(insertValues).toHaveLength(0);
    expect(updateSets).toHaveLength(0);
  });

  it("rejects a malformed date", async () => {
    const app = await buildApp();
    queueLeaseRows();
    const res = await post(app, "/indexation/apply/lease-1", { ...applyBody, effectiveDate: "not-a-date" });
    expect(res.status).toBe(400);
    expect(insertValues).toHaveLength(0);
    expect(updateSets).toHaveLength(0);
  });

  it("puts the chosen date in the tenant letter", async () => {
    const app = await buildApp();
    queueLeaseRows();
    const res = await post(app, "/indexation/apply/lease-1", {
      ...applyBody,
      sendNotification: true,
      effectiveDate: "2026-10-01",
    });
    expect(res.status).toBe(200);
    expect(queueEmail).toHaveBeenCalledTimes(1);
    expect(insertValues[0]).toMatchObject({ effectiveDate: "2026-10-01" });
  });
});

describe("POST /indexation/preview/:leaseId effectiveDate", () => {
  it("passes the chosen date to the letter", async () => {
    const app = await buildApp();
    queueLeaseRows();
    const res = await post(app, "/indexation/preview/lease-1", { effectiveDate: "2026-10-01" });
    expect(res.status).toBe(200);
    expect(generateDefaultIndexationEmail).toHaveBeenCalledTimes(1);
    expect(generateDefaultIndexationEmail.mock.calls[0]![0].effectiveDate).toBe("2026-10-01");
    const json = (await res.json()) as { effectiveDate: string };
    expect(json.effectiveDate).toBe("2026-10-01");
  });

  it("rejects a date outside the offered options", async () => {
    const app = await buildApp();
    queueLeaseRows();
    const res = await post(app, "/indexation/preview/lease-1", { effectiveDate: "2026-07-01" });
    expect(res.status).toBe(400);
    expect(generateDefaultIndexationEmail).not.toHaveBeenCalled();
  });
});

describe("GET /indexation/calculate/:leaseId", () => {
  it("exposes the anniversary and the offered start dates", async () => {
    const app = await buildApp();
    queueLeaseRows();
    const res = await app.request("/indexation/calculate/lease-1");
    expect(res.status).toBe(200);
    const json = (await res.json()) as { indexationDate: string; effectiveDateOptions: string[] };
    expect(json.indexationDate).toBe("2026-05-01");
    expect(json.effectiveDateOptions).toHaveLength(4);
  });
});

describe("Brussels EPB correction factor on apply", () => {
  const brusselsLease = { ...leaseRow, region: "brussels", startDate: "2021-11-10", brusselsEpcFactor: null, leaseRegistered: true };
  const corrected = {
    ...core,
    unrestrictedNewRent: 740.47,
    newRent: 700,
    epcIndexationFactor: 0.945356473,
    epcRestricted: true,
    correctionApplied: true,
    brussels: { label: "E", beforeCutoff: true, anniversaryPeriod: "11", factor: 0.945356473, factorFromLease: false },
    indexationBlocked: null,
  };

  it("stores the factor on the lease the first time it is applied", async () => {
    computeIndexationCore.mockImplementation(async () => ({ ...corrected }));
    const app = await buildApp();
    selectQueue.push([brusselsLease], [propertyRow], [ownerRow]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    expect(updateSets[0]).toMatchObject({ brusselsEpcFactor: "0.945356473", brusselsEpcFactorLabel: "E" });
    expect((updateSets[0] as Record<string, unknown>).brusselsEpcFactorSetAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("does not overwrite a factor already stored", async () => {
    computeIndexationCore.mockImplementation(async () => ({
      ...corrected,
      brussels: { ...corrected.brussels, factorFromLease: true },
    }));
    const app = await buildApp();
    selectQueue.push([{ ...brusselsLease, brusselsEpcFactor: "0.945356473" }], [propertyRow], [ownerRow]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    expect(updateSets[0]).not.toHaveProperty("brusselsEpcFactor");
  });

  it("refuses to apply or preview when indexation is blocked", async () => {
    computeIndexationCore.mockImplementation(async () => ({
      ...core,
      newRent: 675,
      indexationBlocked: "brussels_not_registered",
    }));
    const app = await buildApp();
    selectQueue.push([brusselsLease], [propertyRow], [ownerRow]);
    const res = await post(app, "/indexation/apply/lease-1", { ...applyBody, newRent: 675 });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("unregistered");
    expect(insertValues).toHaveLength(0);
    expect(updateSets).toHaveLength(0);

    selectQueue.push([brusselsLease], [propertyRow], [ownerRow]);
    const prev = await post(app, "/indexation/preview/lease-1", {});
    expect(prev.status).toBe(400);
  });
});

describe("apply waits for the legal index month", () => {
  it("refuses when the index of the month before the anniversary is not published", async () => {
    computeIndexationCore.mockImplementation(async () => ({ ...core, currentIndexPublished: false }));
    const app = await buildApp();
    queueLeaseRows();
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("2026-04");
    expect(insertValues).toHaveLength(0);
    expect(updateSets).toHaveLength(0);
  });
});

describe("Walloon PEB base on apply", () => {
  const walLease = {
    ...leaseRow,
    region: "wallonia",
    startDate: "2021-11-01",
    indexationBaseIndex: "112.74",
    baseRent: "600.00",
    monthlyRent: "600.00",
    walloniaPebLabel2022: null,
    walloniaAdaptedRent: null,
    walloniaAdaptedIndex: null,
    walloniaAdaptedIndexMonth: null,
  };
  const wallonia = {
    label: "D",
    labelSource: "property",
    share: 0.75,
    windowAnniversary: "2022-11-01",
    phase: "after",
    adaptedRent: 660.59,
    adaptedIndex: 127.92,
    adaptedIndexMonth: "2022-10",
    rentDueBefore: 600,
    indexedAtWindow: 680.79,
    fromLease: false,
    missingIndexMonth: null,
  };
  const adapted = { ...core, newRent: 662.55, unrestrictedNewRent: 682.81, epcRestricted: true, wallonia, indexationBlocked: null };
  const body = { ...applyBody, newRent: 662.55 };

  it("stores the PEB label and the adapted rent the first time", async () => {
    computeIndexationCore.mockImplementation(async () => ({ ...adapted }));
    const app = await buildApp();
    selectQueue.push([walLease], [propertyRow], [ownerRow]);
    const res = await post(app, "/indexation/apply/lease-1", body);
    expect(res.status).toBe(200);
    expect(updateSets[0]).toMatchObject({
      walloniaPebLabel2022: "D",
      walloniaAdaptedRent: "660.59",
      walloniaAdaptedIndex: "127.92",
      walloniaAdaptedIndexMonth: "2022-10",
    });
  });

  it("passes the stored values to the calculation and does not overwrite them", async () => {
    computeIndexationCore.mockImplementation(async () => ({ ...adapted, wallonia: { ...wallonia, fromLease: true } }));
    const app = await buildApp();
    const stored = {
      ...walLease,
      walloniaPebLabel2022: "D",
      walloniaAdaptedRent: "660.59",
      walloniaAdaptedIndex: "127.92",
      walloniaAdaptedIndexMonth: "2022-10",
    };
    selectQueue.push([stored], [propertyRow], [ownerRow]);
    const res = await post(app, "/indexation/apply/lease-1", body);
    expect(res.status).toBe(200);
    expect(computeArgs[0]).toMatchObject({
      walloniaPebLabel2022: "D",
      walloniaAdaptedRent: 660.59,
      walloniaAdaptedIndex: 127.92,
      walloniaAdaptedIndexMonth: "2022-10",
    });
    expect(updateSets[0]).not.toHaveProperty("walloniaAdaptedRent");
    expect(updateSets[0]).not.toHaveProperty("walloniaPebLabel2022");
  });

  it("stores only the label when the label allowed full indexation", async () => {
    computeIndexationCore.mockImplementation(async () => ({
      ...core,
      wallonia: { ...wallonia, label: "C", share: 1, adaptedRent: null, adaptedIndex: null },
    }));
    const app = await buildApp();
    selectQueue.push([walLease], [propertyRow], [ownerRow]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    expect(updateSets[0]).toMatchObject({ walloniaPebLabel2022: "C" });
    expect(updateSets[0]).not.toHaveProperty("walloniaAdaptedRent");
  });

  it("refuses to apply when an index for the Walloon base is missing", async () => {
    computeIndexationCore.mockImplementation(async () => ({
      ...core,
      newRent: 600,
      wallonia: { ...wallonia, adaptedRent: null, adaptedIndex: null, missingIndexMonth: "2022-10" },
      indexationBlocked: "wallonia_index_missing",
    }));
    const app = await buildApp();
    selectQueue.push([walLease], [propertyRow], [ownerRow]);
    const res = await post(app, "/indexation/apply/lease-1", { ...applyBody, newRent: 600 });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("Walloon");
    expect(updateSets).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// The lease payment day reaches the calculation, so the offered start dates
// are real rent due dates of this lease and the residential cap is measured
// off the lease's own day (plan 06 made the parameter optional on purpose).
// ---------------------------------------------------------------------------

describe("the lease payment day reaches computeIndexationCore", () => {
  it("passes it on apply", async () => {
    const app = await buildApp();
    queueLeaseRows();
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    expect(computeArgs[0]).toMatchObject({ paymentDay: 1 });
  });

  it("passes the lease's own day, not a hardcoded one", async () => {
    const app = await buildApp();
    selectQueue.push([{ ...leaseRow, paymentDay: 15 }], [propertyRow], [ownerRow]);
    const res = await app.request("/indexation/calculate/lease-1");
    expect(res.status).toBe(200);
    expect(computeArgs[0]).toMatchObject({ paymentDay: 15 });
  });
});

// ---------------------------------------------------------------------------
// D-20: a debit already with the bank.
//
// Only pending_submission is cancellable at GoCardless. When the cancel works
// the row is raised and resubmitted at the new amount; when it does not, the
// old amount settles and the nightly remainder sweep bills the difference
// (D-33). An unknown cancel outcome is never treated as a cancel, because
// that is the one branch that can debit a period twice.
// ---------------------------------------------------------------------------

describe("POST /apply D-20: debits already submitted to GoCardless", () => {
  const submitted = {
    id: "pay-proc",
    amount: "675.00",
    rentAmount: "675.00",
    notes: "auto-generated expected payment",
    dueDate: "2026-11-01",
    gocardlessPaymentId: "PM0001",
  };

  /** Lease and property for the apply, then the processing rows it finds. */
  function queueSubmitted(rows: unknown[], extraLimitRows: unknown[][] = []): void {
    selectQueue.push([leaseRow], [propertyRow], ...extraLimitRows);
    rowsQueue.push(rows);
  }

  /** The conditional UPDATE that takes the row off GoCardless. */
  const claimUpdate = (): Stmt | undefined =>
    updatesOn("payments").find((s) => hasLeaf(s.where, "eq", "payments.status", "processing"));

  function cancelError(reasons: string[], status = 422): unknown {
    return {
      response: { statusCode: status },
      errors: reasons.map((reason) => ({ reason, message: "no" })),
    };
  }

  it("cancels the debit, raises the row and resubmits it at the new amount", async () => {
    const app = await buildApp();
    queueSubmitted([submitted]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);

    expect(cancelArgs).toHaveLength(1);
    expect(cancelArgs[0]![0]).toMatchObject({ ownerId: "owner-1" });
    expect(cancelArgs[0]![1]).toBe("PM0001");

    const claim = claimUpdate();
    expect(claim).toBeDefined();
    expect(claim!.set).toMatchObject({ amount: "700", rentAmount: "700", gocardlessPaymentId: null });
    expect(hasLeaf(claim!.where, "eq", "payments.id", "pay-proc")).toBe(true);
    expect(hasLeaf(claim!.where, "eq", "payments.status", "processing")).toBe(true);
    expect(hasLeaf(claim!.where, "eq", "payments.gocardlessPaymentId", "PM0001")).toBe(true);

    expect(collectArgs).toHaveLength(1);
    expect(collectArgs[0]).toMatchObject({
      paymentId: "pay-proc",
      leaseId: "lease-1",
      ownerId: "owner-1",
      mandateId: "MD0001",
      amount: "700",
      dueDate: "2026-11-01",
      from: "resume",
    });

    const schedule = await scheduleOf(res);
    expect(schedule.resubmitted).toBe(1);
    expect(schedule.leftAtOldRent).toBe(0);
    expect(schedule.skippedRows).toBe(0);
  });

  it("only looks at processing rows with a GoCardless id from the effective date on", async () => {
    const app = await buildApp();
    queueSubmitted([]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    const sel = stmts.find(
      (s) => s.op === "select" && s.table === "payments" && hasLeaf(s.where, "eq", "payments.status", "processing")
    );
    expect(sel).toBeDefined();
    expect(hasLeaf(sel!.where, "eq", "payments.leaseId", "lease-1")).toBe(true);
    expect(hasLeaf(sel!.where, "eq", "payments.isIgnored", false)).toBe(true);
    expect(hasLeaf(sel!.where, "isNotNull", "payments.gocardlessPaymentId")).toBe(true);
    expect(hasLeaf(sel!.where, "gte", "payments.dueDate", "2026-11-01")).toBe(true);
  });

  it("leaves the row alone when GoCardless refuses to cancel it", async () => {
    cancelPayment.mockRejectedValue(cancelError(["cancellation_failed"]));
    const app = await buildApp();
    queueSubmitted([submitted]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    expect(cancelArgs).toHaveLength(1);
    expect(collectArgs).toHaveLength(0);
    expect(updatesOn("payments")).toHaveLength(0);
    const schedule = await scheduleOf(res);
    expect(schedule.leftAtOldRent).toBe(1);
    expect(schedule.resubmitted).toBe(0);
  });

  it("treats an unknown cancel outcome exactly like a refusal", async () => {
    cancelPayment.mockRejectedValue(new Error("timeout"));
    const app = await buildApp();
    queueSubmitted([submitted]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    expect(collectArgs).toHaveLength(0);
    expect(updatesOn("payments")).toHaveLength(0);
    const schedule = await scheduleOf(res);
    expect(schedule.leftAtOldRent).toBe(1);
    expect(schedule.resubmitted).toBe(0);
  });

  it("recovers and resubmits a row the cancelled webhook got to first", async () => {
    // The conditional UPDATE finds nothing because the GoCardless webhook for
    // our own cancel already set the row to cancelled. No debit exists, so the
    // row is recovered rather than left occupying its month.
    paymentUpdateResults.push([{ affectedRows: 0 }]);
    const app = await buildApp();
    queueSubmitted([submitted], [[{ id: "pay-proc", status: "cancelled", gocardlessPaymentId: "PM0001" }]]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);

    const recovery = updatesOn("payments").find((s) => hasLeaf(s.where, "eq", "payments.status", "cancelled"));
    expect(recovery).toBeDefined();
    expect(recovery!.set).toMatchObject({
      status: "processing",
      amount: "700",
      rentAmount: "700",
      gocardlessPaymentId: null,
    });
    expect(hasLeaf(recovery!.where, "eq", "payments.gocardlessPaymentId", "PM0001")).toBe(true);

    expect(collectArgs).toHaveLength(1);
    expect(collectArgs[0]).toMatchObject({ from: "resume", amount: "700" });
    const schedule = await scheduleOf(res);
    expect(schedule.resubmitted).toBe(1);
    expect(schedule.leftAtOldRent).toBe(0);
  });

  it("counts a row paid before the cancel took effect as left at the old rent", async () => {
    paymentUpdateResults.push([{ affectedRows: 0 }]);
    const app = await buildApp();
    queueSubmitted([submitted], [[{ id: "pay-proc", status: "paid", gocardlessPaymentId: "PM0001" }]]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    expect(collectArgs).toHaveLength(0);
    expect(updatesOn("payments")).toHaveLength(1);
    const schedule = await scheduleOf(res);
    expect(schedule.leftAtOldRent).toBe(1);
    expect(schedule.resubmitted).toBe(0);
    expect(schedule.skippedRows).toBe(0);
  });

  it("counts any other state as skipped and writes nothing more", async () => {
    paymentUpdateResults.push([{ affectedRows: 0 }]);
    const app = await buildApp();
    queueSubmitted([submitted], [[{ id: "pay-proc", status: "pending", gocardlessPaymentId: null }]]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    expect(collectArgs).toHaveLength(0);
    expect(updatesOn("payments")).toHaveLength(1);
    const schedule = await scheduleOf(res);
    expect(schedule.skippedRows).toBe(1);
    expect(schedule.leftAtOldRent).toBe(0);
    expect(schedule.resubmitted).toBe(0);
  });

  it("never resubmits on a claim whose result cannot be read", async () => {
    // Same asymmetry as the raise: unreadable means failed. The debit is
    // cancelled at GoCardless either way, but resubmitting a row we may not
    // own is the branch that debits a period twice.
    paymentUpdateResults.push([]);
    const app = await buildApp();
    queueSubmitted([submitted], [[{ id: "pay-proc", status: "processing", gocardlessPaymentId: "PM0001" }]]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    expect(collectArgs).toHaveLength(0);
    const schedule = await scheduleOf(res);
    expect(schedule.skippedRows).toBe(1);
    expect(schedule.resubmitted).toBe(0);
    expect(schedule.leftAtOldRent).toBe(0);
  });

  it("puts a rejected resubmit back in the pending pool at the new amount", async () => {
    collectPaymentRow.mockResolvedValue({ kind: "rejected", message: "refused" });
    const app = await buildApp();
    queueSubmitted([submitted]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    const release = updatesOn("payments").find(
      (s) => (s.set as Record<string, unknown>).status === "pending"
    );
    expect(release).toBeDefined();
    expect(hasLeaf(release!.where, "eq", "payments.status", "processing")).toBe(true);
    expect(hasLeaf(release!.where, "isNull", "payments.gocardlessPaymentId")).toBe(true);
    const schedule = await scheduleOf(res);
    expect(schedule.raisedRows).toBe(1);
    expect(schedule.resubmitted).toBe(0);
  });

  it("puts an unusable mandate back in the pending pool too", async () => {
    collectPaymentRow.mockResolvedValue({ kind: "mandate_unusable", usability: "dead", mandateStatus: "cancelled" });
    const app = await buildApp();
    queueSubmitted([submitted]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    const schedule = await scheduleOf(res);
    expect(schedule.raisedRows).toBe(1);
    expect(schedule.resubmitted).toBe(0);
  });

  it("leaves an uncertain resubmit processing and counts it as resubmitted", async () => {
    collectPaymentRow.mockResolvedValue({ kind: "uncertain" });
    const app = await buildApp();
    queueSubmitted([submitted]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    // Only the conditional UPDATE: nothing releases the row, so the daily
    // job's recovery pass finds it still processing.
    expect(updatesOn("payments")).toHaveLength(1);
    const schedule = await scheduleOf(res);
    expect(schedule.resubmitted).toBe(1);
    expect(schedule.raisedRows).toBe(0);
  });

  it("does not cancel a row whose rent amount is not the old rent", async () => {
    const app = await buildApp();
    queueSubmitted([{ ...submitted, rentAmount: "650.00" }]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    expect(cancelArgs).toHaveLength(0);
    expect(collectArgs).toHaveLength(0);
    expect(updatesOn("payments")).toHaveLength(0);
    const schedule = await scheduleOf(res);
    expect(schedule.skippedRows).toBe(1);
  });

  it("does not cancel a deposit or a remainder row", async () => {
    const app = await buildApp();
    queueSubmitted([
      { ...submitted, id: "dep", notes: "auto-generated deposit" },
      { ...submitted, id: "rem", notes: "remaining amount after partial payment for 2026-11" },
    ]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    expect(cancelArgs).toHaveLength(0);
    const schedule = await scheduleOf(res);
    expect(schedule.skippedRows).toBe(0);
    expect(schedule.leftAtOldRent).toBe(0);
  });

  it("does not cancel anything when the lease has no mandate to resubmit through", async () => {
    const app = await buildApp();
    selectQueue.push([{ ...leaseRow, gocardlessMandateId: null }], [propertyRow]);
    rowsQueue.push([submitted]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    expect(cancelArgs).toHaveLength(0);
    expect(collectArgs).toHaveLength(0);
    const schedule = await scheduleOf(res);
    expect(schedule.skippedRows).toBe(1);
  });

  it("does every cancel and resubmit before the first write", async () => {
    const app = await buildApp();
    queueSubmitted([submitted]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    const firstInsert = indexOfOp("insert");
    expect(firstInsert).toBeGreaterThan(-1);
    for (const i of indexesOfOp("cancelPayment")) expect(i).toBeLessThan(firstInsert);
    for (const i of indexesOfOp("collectPaymentRow")) expect(i).toBeLessThan(firstInsert);
  });

  it("cancels nothing for a caller without access to the lease", async () => {
    getUserPropertyRole.mockImplementation(async () => null);
    const app = await buildApp();
    queueSubmitted([submitted]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(404);
    expect(cancelArgs).toHaveLength(0);
    expect(collectArgs).toHaveLength(0);
    expect(insertValues).toHaveLength(0);
  });

  it("cancels nothing for a caller below manager", async () => {
    hasMinimumRole.mockImplementation(() => false);
    const app = await buildApp();
    queueSubmitted([submitted]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(403);
    expect(cancelArgs).toHaveLength(0);
    expect(insertValues).toHaveLength(0);
  });

  it("does every cancel and resubmit before the transaction opens", async () => {
    const app = await buildApp();
    queueSubmitted([submitted]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    const tx = indexOfOp("transaction");
    expect(tx).toBeGreaterThan(-1);
    for (const i of indexesOfOp("cancelPayment")) expect(i).toBeLessThan(tx);
    for (const i of indexesOfOp("collectPaymentRow")) expect(i).toBeLessThan(tx);
  });

  it("counts the paid months beyond the lookback before it cancels anything", async () => {
    const app = await buildApp();
    queueSubmitted([submitted]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    expect(indexOfOp("loadBalanceData")).toBeGreaterThan(-1);
    expect(indexOfOp("loadBalanceData")).toBeLessThan(indexOfOp("cancelPayment"));
  });

  it("cancels nothing for a start date the server did not offer", async () => {
    const app = await buildApp();
    queueSubmitted([submitted]);
    const res = await post(app, "/indexation/apply/lease-1", { ...applyBody, effectiveDate: "2026-07-01" });
    expect(res.status).toBe(400);
    expect(cancelArgs).toHaveLength(0);
    expect(insertValues).toHaveLength(0);
    expect(updateSets).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// The raise loop, the one transaction and the schedule summary.
//
// The raise is a read followed by a write on a collectable row, so its WHERE
// carries the status and the amount it read: the daily job can claim the row
// in between, and rewriting the amount of a claimed row would let a later
// resume derive a different idempotency key, which is a second debit.
// ---------------------------------------------------------------------------

describe("POST /apply: the raise loop, the transaction and the summary", () => {
  const pending = (over: Record<string, unknown> = {}) => ({
    id: "pay-1",
    amount: "675.00",
    rentAmount: "675.00",
    notes: "auto-generated expected payment",
    ...over,
  });

  /** Lease and property, then the processing rows, then the pending rows. */
  function queueApply(
    pendingRows: unknown[],
    opts: { processing?: unknown[]; extraLimitRows?: unknown[][] } = {}
  ): void {
    selectQueue.push([leaseRow], [propertyRow], ...(opts.extraLimitRows ?? []));
    rowsQueue.push(opts.processing ?? [], pendingRows);
  }

  const raiseUpdates = (): Stmt[] =>
    updatesOn("payments").filter((s) => hasLeaf(s.where, "eq", "payments.status", "pending"));

  it("raises the rows still at the old rent and counts the odd one as skipped", async () => {
    const app = await buildApp();
    queueApply([
      pending({ id: "a" }),
      pending({ id: "b" }),
      pending({ id: "c", rentAmount: "650.00" }),
    ]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    const schedule = await scheduleOf(res);
    expect(schedule.raisedRows).toBe(2);
    expect(schedule.skippedRows).toBe(1);
    expect(raiseUpdates()).toHaveLength(2);
  });

  it("binds the raise to the status and the amount it read", async () => {
    const app = await buildApp();
    queueApply([pending()]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    const raise = raiseUpdates()[0];
    expect(raise).toBeDefined();
    expect(hasLeaf(raise!.where, "eq", "payments.id", "pay-1")).toBe(true);
    expect(hasLeaf(raise!.where, "eq", "payments.status", "pending")).toBe(true);
    expect(hasLeaf(raise!.where, "eq", "payments.amount", "675.00")).toBe(true);
    expect(raise!.set).toMatchObject({ amount: "700", rentAmount: "700" });
  });

  it("counts a raise that affected no row as skipped, not as raised", async () => {
    // The daily job claimed the second row, or its amount changed, between
    // the read and the write.
    paymentUpdateResults.push([{ affectedRows: 1 }], [{ affectedRows: 0 }]);
    const app = await buildApp();
    queueApply([pending({ id: "a" }), pending({ id: "b" })]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    const schedule = await scheduleOf(res);
    expect(schedule.raisedRows).toBe(1);
    expect(schedule.skippedRows).toBe(1);
  });

  it("counts a raise whose result cannot be read as skipped", async () => {
    // An unreadable affectedRows means the write FAILED. Reporting the row as
    // raised here, as a "undefined means it worked" fallback would, is how a
    // row the daily job already claimed gets its amount rewritten.
    paymentUpdateResults.push([]);
    const app = await buildApp();
    queueApply([pending()]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    const schedule = await scheduleOf(res);
    expect(schedule.raisedRows).toBe(0);
    expect(schedule.skippedRows).toBe(1);
  });

  it("neither raises nor counts a remainder row in the range", async () => {
    const app = await buildApp();
    queueApply([
      pending({ id: "rent" }),
      pending({ id: "rem", notes: "remaining amount after partial payment for 2026-11" }),
    ]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    const schedule = await scheduleOf(res);
    expect(schedule.raisedRows).toBe(1);
    expect(schedule.skippedRows).toBe(0);
    expect(raiseUpdates()).toHaveLength(1);
  });

  it("writes the record, the lease and the raises through the transaction handle", async () => {
    const app = await buildApp();
    queueApply([pending()]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    expect(indexOfOp("transaction")).toBeGreaterThan(-1);
    expect(insertsOn("indexation_records")).toHaveLength(1);
    expect(insertsOn("indexation_records")[0]!.via).toBe("tx");
    expect(updatesOn("leases")).toHaveLength(1);
    expect(updatesOn("leases")[0]!.via).toBe("tx");
    for (const raise of raiseUpdates()) expect(raise.via).toBe("tx");
  });

  it("touches no paid row and inserts no payment row at all", async () => {
    const app = await buildApp();
    queueApply([pending()]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    // A paid row is never selected, so it is never written.
    const sel = stmts.find(
      (s) =>
        s.op === "select" &&
        s.table === "payments" &&
        hasLeaf(s.where, "eq", "payments.status", "pending")
    );
    expect(sel).toBeDefined();
    expect(insertsOn("payments")).toHaveLength(0);
  });

  it("answers 500 and queues no notification when a raise fails", async () => {
    paymentUpdateResults.push(new Error("db down"));
    const app = await buildApp();
    queueApply([pending()]);
    const res = await post(app, "/indexation/apply/lease-1", { ...applyBody, sendNotification: true });
    expect(res.status).toBe(500);
    expect(queueEmail).not.toHaveBeenCalled();
  });

  it("queues the tenant notification only after the transaction resolved", async () => {
    const app = await buildApp();
    selectQueue.push([leaseRow], [propertyRow], [ownerRow]);
    rowsQueue.push([], [pending()]);
    const res = await post(app, "/indexation/apply/lease-1", { ...applyBody, sendNotification: true });
    expect(res.status).toBe(200);
    const emailAt = indexOfOp("queueEmail");
    expect(emailAt).toBeGreaterThan(-1);
    const lastTxStatement = stmts.reduce((last, s, i) => (s.via === "tx" ? i : last), -1);
    expect(lastTxStatement).toBeGreaterThan(-1);
    expect(emailAt).toBeGreaterThan(lastTxStatement);
  });

  it("reports the five counts next to the existing fields", async () => {
    const app = await buildApp();
    queueApply([pending()]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json).toMatchObject({
      message: "Indexation applied",
      leaseId: "lease-1",
      newRent: 700,
      previousRent: "675.00",
      effectiveDate: "2026-11-01",
      indexationDate: "2026-05-01",
    });
    expect(json.schedule).toEqual({
      raisedRows: 1,
      skippedRows: 0,
      resubmitted: 0,
      leftAtOldRent: 0,
      unbilledMonths: 0,
    });
  });

  it("is still refused when the lease was indexed less than a year ago", async () => {
    computeIndexationCore.mockImplementation(async () => ({
      ...core,
      canApply: false,
      applicableFrom: "2027-05-01",
    }));
    const app = await buildApp();
    queueApply([pending()]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(400);
    expect(insertValues).toHaveLength(0);
    expect(updateSets).toHaveLength(0);
    expect(cancelArgs).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// D-37: the months a back-dated indexation leaves unbillable.
//
// The remainder sweep looks back six months and stays that way (D-36), so a
// commercial lease indexed from about a year back has months that get no
// remainder row at all. The apply result says how many, rather than letting
// the landlord never find out. unbilledArrearsMonths is the real function
// here; only the ledger load is fixtured.
// ---------------------------------------------------------------------------

describe("POST /apply: the months beyond the remainder lookback (D-37)", () => {
  const PAID_MONTHS = [
    "2025-12",
    "2026-01",
    "2026-02",
    "2026-03",
    "2026-04",
    "2026-05",
    "2026-06",
    "2026-07",
    "2026-08",
    "2026-09",
    "2026-10",
  ];

  const commercialLease = {
    ...leaseRow,
    type: "commercial",
    monthlyRent: "1000.00",
    baseRent: "1000.00",
    currentMonthlyRent: null,
    paymentDay: 5,
    startDate: "2025-01-01",
  };

  /** Everything the ledger loader would return for that lease. */
  function ledger(): {
    lease: Record<string, unknown>;
    rows: Array<Record<string, unknown>>;
    allocations: Array<Record<string, unknown>>;
    records: Array<Record<string, unknown>>;
    deductions: Array<Record<string, unknown>>;
  } {
    return {
      lease: {
        id: "lease-1",
        monthlyRent: "1000.00",
        monthlyCharges: "50.00",
        paymentDay: 5,
        startDate: "2025-01-01",
        endDate: null,
      },
      rows: PAID_MONTHS.map((m) => ({
        id: `p-${m}`,
        status: "paid",
        amount: "1050.00",
        dueDate: `${m}-05`,
        paidDate: `${m}-03`,
        notes: "auto-generated expected payment",
        isIgnored: false,
      })),
      allocations: [],
      records: [],
      deductions: [],
    };
  }

  const backdated = {
    ...core,
    newRent: 1045,
    unrestrictedNewRent: 1045,
    newRentAtLatest: 1045,
    effectiveDate: "2025-12-05",
    effectiveDateOptions: ["2025-12-05", "2026-11-05"],
  };
  const backdatedBody = { ...applyBody, newRent: 1045, effectiveDate: "2025-12-05" };

  it("counts the five months a commercial back-indexation leaves unbilled", async () => {
    const logs: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => {
      logs.push(a.map(String).join(" "));
    });
    computeIndexationCore.mockImplementation(async () => ({ ...backdated }));
    loadBalanceData.mockImplementation(async () => ledger());
    const app = await buildApp();
    selectQueue.push([commercialLease], [propertyRow]);
    const res = await post(app, "/indexation/apply/lease-1", backdatedBody);
    expect(res.status).toBe(200);
    const schedule = await scheduleOf(res);
    expect(schedule.unbilledMonths).toBe(5);
    expect(logs.some((l) => l.includes("lease-1") && l.includes("5"))).toBe(true);
    logSpy.mockRestore();
  });

  it("counts nothing for a residential indexation three months back", async () => {
    computeIndexationCore.mockImplementation(async () => ({
      ...core,
      newRent: 1045,
      effectiveDate: "2026-09-05",
      effectiveDateOptions: ["2026-09-05"],
    }));
    loadBalanceData.mockImplementation(async () => ledger());
    const app = await buildApp();
    selectQueue.push([commercialLease], [propertyRow]);
    const res = await post(app, "/indexation/apply/lease-1", {
      ...applyBody,
      newRent: 1045,
      effectiveDate: "2026-09-05",
    });
    expect(res.status).toBe(200);
    const schedule = await scheduleOf(res);
    expect(schedule.unbilledMonths).toBe(0);
  });

  it("answers 500 before any cancel or write when the ledger cannot be read", async () => {
    loadBalanceData.mockRejectedValue(new Error("db down"));
    const app = await buildApp();
    selectQueue.push([leaseRow], [propertyRow]);
    rowsQueue.push([
      {
        id: "pay-proc",
        amount: "675.00",
        rentAmount: "675.00",
        notes: "auto-generated expected payment",
        dueDate: "2026-11-01",
        gocardlessPaymentId: "PM0001",
      },
    ]);
    const res = await post(app, "/indexation/apply/lease-1", applyBody);
    expect(res.status).toBe(500);
    expect(cancelArgs).toHaveLength(0);
    expect(insertValues).toHaveLength(0);
    expect(updateSets).toHaveLength(0);
  });
});
