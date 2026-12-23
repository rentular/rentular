/**
 * The free plan allows 3 active properties. The limit has to hold on the API,
 * not in the dashboard: POST /properties is also what Personal Access Tokens
 * and the MCP server call, and neither renders the upgrade hint.
 *
 * D-02: going over the limit never deletes, hides or archives anything. Only
 * the create is refused, so editing and archiving must keep working for an
 * account that is already above the limit.
 *
 * Mocking mirrors apps/api/src/routes/__tests__/bankConnections.test.ts:
 * vi.mock'd boundaries for @rentular/db and drizzle-orm, plus a wrapper app
 * that injects userId the way the real authMiddleware does.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";

// --- DB / drizzle mocks --------------------------------------------------

const insertCalls: Array<{ table: unknown; row: Record<string, unknown> }> = [];
const updateCalls: Array<{ table: unknown; row: Record<string, unknown> }> = [];

vi.mock("@rentular/db", () => {
  const properties = {
    id: "id",
    ownerId: "owner_id",
    isArchived: "is_archived",
    __table: "properties",
  };
  const propertyManagers = {
    id: "id",
    propertyId: "property_id",
    userId: "user_id",
    role: "role",
    __table: "property_managers",
  };

  const fakeDb = {
    insert: (table: unknown) => ({
      values: async (row: Record<string, unknown>) => {
        insertCalls.push({ table, row });
        return [{ insertId: 1 }];
      },
    }),
    select: () => ({
      from: () => ({
        where: () => ({
          orderBy: () => ({ limit: async () => [] }),
          limit: async () => [],
        }),
      }),
    }),
    update: (table: unknown) => ({
      set: (row: Record<string, unknown>) => ({
        where: async () => {
          updateCalls.push({ table, row });
          return [{ affectedRows: 1 }];
        },
      }),
    }),
  };

  return {
    properties,
    propertyManagers,
    getDb: vi.fn(() => fakeDb),
  };
});

vi.mock("drizzle-orm", () => ({
  eq: vi.fn(() => "EQ"),
  and: vi.fn(() => "AND"),
  inArray: vi.fn(() => "IN"),
}));

// --- Boundaries the create route pulls in --------------------------------

const canAddPropertyMock = vi.fn();

vi.mock("../../lib/billing", () => ({
  canAddProperty: (...a: unknown[]) => canAddPropertyMock(...a),
}));

const getUserPropertyRoleMock = vi.fn();

vi.mock("../../lib/propertyAccess", () => ({
  getAccessiblePropertyIds: vi.fn(async () => [] as string[]),
  getUserPropertyRole: (...a: unknown[]) => getUserPropertyRoleMock(...a),
  hasMinimumRole: vi.fn(() => true),
}));

vi.mock("../../services/brusselsEpcFactor", () => ({
  clearBrusselsFactorsForNewCertificate: vi.fn(async () => undefined),
}));

// --- Test harness --------------------------------------------------------

const validProperty = {
  name: "Kerkstraat 12",
  type: "apartment",
  street: "Kerkstraat",
  streetNumber: "12",
  postalCode: "1000",
  city: "Brussel",
};

async function buildApp(userId: string | null) {
  const { propertiesRouter } = await import("../properties");
  const app = new Hono();
  app.use("*", async (c, next) => {
    if (userId) c.set("userId", userId);
    await next();
  });
  app.route("/properties", propertiesRouter);
  return app;
}

function postProperty(app: Hono, body: Record<string, unknown> = validProperty) {
  return app.request("/properties", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.resetModules();
  insertCalls.length = 0;
  updateCalls.length = 0;
  canAddPropertyMock.mockReset();
  getUserPropertyRoleMock.mockReset();
  getUserPropertyRoleMock.mockResolvedValue("owner");
});

describe("Phase 12-05 / POST /properties free plan limit", () => {
  it("BILL-02: refuses the 4th property with a machine-readable 402", async () => {
    canAddPropertyMock.mockResolvedValue({ allowed: false, count: 3, limit: 3 });

    const app = await buildApp("owner-free");
    const res = await postProperty(app);

    expect(res.status).toBe(402);
    const body = (await res.json()) as {
      error: string;
      code: string;
      count: number;
      limit: number;
      upgradeUrl: string;
    };
    expect(body.code).toBe("PROPERTY_LIMIT");
    expect(body.count).toBe(3);
    expect(body.limit).toBe(3);
    expect(body.upgradeUrl).toBe("/settings?tab=billing");
    expect(typeof body.error).toBe("string");

    // Nothing may be written when the gate refuses.
    expect(insertCalls).toHaveLength(0);
  });

  it("BILL-02: the gate is checked for the authenticated owner, not a body field", async () => {
    canAddPropertyMock.mockResolvedValue({ allowed: false, count: 3, limit: 3 });

    const app = await buildApp("owner-free");
    await postProperty(app, { ...validProperty, ownerId: "someone-else" });

    expect(canAddPropertyMock).toHaveBeenCalledTimes(1);
    expect(canAddPropertyMock).toHaveBeenCalledWith("owner-free");
  });

  it("BILL-06: an unlimited account still creates the property and the owner row", async () => {
    canAddPropertyMock.mockResolvedValue({ allowed: true, count: 0, limit: null });

    const app = await buildApp("owner-unlimited");
    const res = await postProperty(app);

    expect(res.status).toBe(201);
    expect(insertCalls).toHaveLength(2);
    expect(insertCalls[0]!.row.ownerId).toBe("owner-unlimited");
    expect(insertCalls[1]!.row.role).toBe("owner");
    expect(insertCalls[1]!.row.userId).toBe("owner-unlimited");
  });

  it("BILL-02: a free account under the limit creates the 3rd property", async () => {
    canAddPropertyMock.mockResolvedValue({ allowed: true, count: 2, limit: 3 });

    const app = await buildApp("owner-free");
    const res = await postProperty(app);

    expect(res.status).toBe(201);
    expect(insertCalls).toHaveLength(2);
  });

  it("D-02: PATCH /properties/:id does not consult the limit", async () => {
    canAddPropertyMock.mockResolvedValue({ allowed: false, count: 9, limit: 3 });

    const app = await buildApp("owner-over-limit");
    const res = await app.request("/properties/prop-1", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Renamed while over the limit" }),
    });

    expect(res.status).toBe(200);
    expect(canAddPropertyMock).not.toHaveBeenCalled();
    expect(updateCalls).toHaveLength(1);
  });

  it("D-02: DELETE /properties/:id does not consult the limit", async () => {
    canAddPropertyMock.mockResolvedValue({ allowed: false, count: 9, limit: 3 });

    const app = await buildApp("owner-over-limit");
    const res = await app.request("/properties/prop-1", { method: "DELETE" });

    expect(res.status).toBe(200);
    expect(canAddPropertyMock).not.toHaveBeenCalled();
  });
});
