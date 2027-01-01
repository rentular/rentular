import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { eq, and, inArray, isNotNull } from "drizzle-orm";
import { getDb, tenants, tenantBankAccounts, leases, leaseTenants, propertyManagers } from "@rentular/db";
import { getRequiredUserId } from "../lib/routeAuth";
import { normalizeIban } from "../services/tenantBankAccounts";
import {
  getAccessiblePropertyIds,
  getUserPropertyRole,
  canAccessDomain,
  hasMinimumRole,
} from "../lib/propertyAccess";
import type { PropertyManagerRole } from "@rentular/shared";

const db = getDb();

const createTenantSchema = z.object({
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  // The empty string is admitted so an existing tenant who has no address of
  // their own but does have a copy address can be saved. POST still refuses it
  // and PATCH only accepts it when a copy address remains, both in the handler.
  email: z.union([z.string().email(), z.literal("")]),
  // Copy address: one address only. z.string().email() rejects commas and
  // spaces, so a value cannot smuggle extra recipients through the comma split
  // that builds the Cc header.
  ccEmail: z.union([z.string().email().max(255), z.literal("")]).nullable().optional(),
  ccLabel: z.string().max(255).nullable().optional(),
  phone: z.string().optional().default(""),
  language: z.enum(["nl", "fr", "de", "en"]).optional(),
  preferredChannel: z.enum(["email", "sms", "whatsapp"]).optional(),
  nationalRegister: z.string().optional().default(""),
  bankAccount: z.string().optional().default(""),
  // Full list of the tenant's bank account IBANs (multiple accounts allowed).
  bankAccounts: z.array(z.string()).optional(),
  avatar: z.string().optional().default(""),
  notes: z.string().optional().default(""),
  // Correspondence address, used on letters when it differs from the rented
  // property. The bounds are the column widths, so an oversized value is a 400
  // and never a truncated row.
  correspondenceStreet: z.string().max(255).optional(),
  correspondenceStreetNumber: z.string().max(20).optional(),
  correspondenceBox: z.string().max(20).optional(),
  correspondencePostalCode: z.string().max(10).optional(),
  correspondenceCity: z.string().max(255).optional(),
  correspondenceCountry: z.union([z.string().length(2), z.literal("")]).optional(),
});

/** Correspondence address keys, in column order. */
const CORRESPONDENCE_FIELDS = [
  "correspondenceStreet",
  "correspondenceStreetNumber",
  "correspondenceBox",
  "correspondencePostalCode",
  "correspondenceCity",
  "correspondenceCountry",
] as const;

/** Trimmed value, or null for an empty one. The country is upper-cased. */
function normalizeCorrespondence(
  field: (typeof CORRESPONDENCE_FIELDS)[number],
  value: string
): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  return field === "correspondenceCountry" ? trimmed.toUpperCase() : trimmed;
}

/** Trimmed value, or null for an empty one. */
function orNull(value: string | null | undefined): string | null {
  const trimmed = (value ?? "").trim();
  return trimmed || null;
}

export const tenantsRouter = new Hono();

/** Replace a tenant's stored bank accounts with the given IBAN list. */
async function syncTenantBankAccounts(
  tenantId: string,
  ibans: string[],
): Promise<void> {
  const wanted = [
    ...new Set(ibans.map((i) => normalizeIban(i)).filter((v) => v.length > 0)),
  ];
  const existing = await db
    .select({ id: tenantBankAccounts.id, iban: tenantBankAccounts.iban })
    .from(tenantBankAccounts)
    .where(eq(tenantBankAccounts.tenantId, tenantId));
  const existingIbans = new Set(existing.map((e) => e.iban));

  for (const e of existing) {
    if (!wanted.includes(e.iban)) {
      await db
        .delete(tenantBankAccounts)
        .where(eq(tenantBankAccounts.id, e.id));
    }
  }
  for (const iban of wanted) {
    if (!existingIbans.has(iban)) {
      await db.insert(tenantBankAccounts).values({
        id: crypto.randomUUID(),
        tenantId,
        iban,
        label: null,
      });
    }
  }
}

/** Map tenantId -> [IBAN, ...] for a set of tenants. */
async function bankAccountsByTenant(
  tenantIds: string[],
): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (tenantIds.length === 0) return map;
  const rows = await db
    .select({
      tenantId: tenantBankAccounts.tenantId,
      iban: tenantBankAccounts.iban,
    })
    .from(tenantBankAccounts)
    .where(inArray(tenantBankAccounts.tenantId, tenantIds));
  for (const r of rows) {
    const list = map.get(r.tenantId) ?? [];
    list.push(r.iban);
    map.set(r.tenantId, list);
  }
  return map;
}

// Helper: get tenant IDs accessible to the user
// Includes: tenants linked via leases on accessible properties + tenants owned directly (ownerId)
async function getAccessibleTenantIds(userId: string): Promise<string[]> {
  const tenantIdSet = new Set<string>();

  // 1. Include tenants owned directly by the user (covers imported tenants without leases)
  const ownedTenants = await db.select({ id: tenants.id }).from(tenants).where(eq(tenants.ownerId, userId));
  for (const t of ownedTenants) tenantIdSet.add(t.id);

  // 2. Include tenants linked via leases on accessible properties
  const accessibleIds = await getAccessiblePropertyIds(userId);
  if (accessibleIds.length > 0) {
    // Filter out properties where user is accountant (accountant blocked from tenants per D-05)
    const roles = await db.select({ propertyId: propertyManagers.propertyId, role: propertyManagers.role })
      .from(propertyManagers)
      .where(and(eq(propertyManagers.userId, userId), isNotNull(propertyManagers.acceptedAt), inArray(propertyManagers.propertyId, accessibleIds)));
    const allowedIds = roles.filter(r => canAccessDomain(r.role as PropertyManagerRole, "tenants")).map(r => r.propertyId);

    if (allowedIds.length > 0) {
      const leaseRows = await db.select({ id: leases.id }).from(leases).where(inArray(leases.propertyId, allowedIds));
      const leaseIds = leaseRows.map(l => l.id);

      if (leaseIds.length > 0) {
        const tenantLinks = await db.select({ tenantId: leaseTenants.tenantId }).from(leaseTenants).where(inArray(leaseTenants.leaseId, leaseIds));
        for (const t of tenantLinks) tenantIdSet.add(t.tenantId);
      }
    }
  }

  return [...tenantIdSet];
}

tenantsRouter.get("/", async (c) => {
  try {
    const userId = getRequiredUserId(c);
    const tenantIds = await getAccessibleTenantIds(userId);
    if (tenantIds.length === 0) return c.json({ data: [], meta: { total: 0, page: 1, perPage: 100 } });

    const result = await db
      .select()
      .from(tenants)
      .where(inArray(tenants.id, tenantIds));
    const accountsMap = await bankAccountsByTenant(result.map((t) => t.id));
    const withAccounts = result.map((t) => ({
      ...t,
      bankAccounts: accountsMap.get(t.id) ?? (t.iban ? [t.iban] : []),
    }));
    return c.json({ data: withAccounts, meta: { total: withAccounts.length, page: 1, perPage: 100 } });
  } catch (err) {
    console.error("[Tenants] GET / error:", err);
    return c.json({ error: "Failed to fetch tenants" }, 500);
  }
});

tenantsRouter.get("/:id", async (c) => {
  const id = c.req.param("id");
  const userId = getRequiredUserId(c);

  // Fetch tenant first
  const result = await db
    .select()
    .from(tenants)
    .where(eq(tenants.id, id));
  if (!result[0]) return c.json({ error: "Tenant not found" }, 404);

  // Verify tenant is linked to an accessible property via lease
  const tenantIds = await getAccessibleTenantIds(userId);
  if (!tenantIds.includes(id)) {
    return c.json({ error: "Tenant not found" }, 404);
  }

  const accountsMap = await bankAccountsByTenant([id]);
  const bankAccounts =
    accountsMap.get(id) ?? (result[0].iban ? [result[0].iban] : []);
  return c.json({ data: { ...result[0], bankAccounts } });
});

tenantsRouter.post("/", zValidator("json", createTenantSchema), async (c) => {
  const data = c.req.valid("json");
  // A new tenant must bring an address of their own. The schema admits the
  // empty string only so an existing tenant can be edited down to a copy
  // address; creating one that way is not allowed.
  if (!data.email.trim()) {
    return c.json({ error: "A tenant needs an email address" }, 400);
  }
  const tenantLanguage = data.language || "nl";
  const ownerId = getRequiredUserId(c);
  const id = crypto.randomUUID();

  const ibans = (
    data.bankAccounts ?? (data.bankAccount ? [data.bankAccount] : [])
  )
    .map((i) => normalizeIban(i))
    .filter((v) => v.length > 0);

  // Tenant creation does not require property check (tenants are linked via leases)
  // Keep ownerId = userId for the creator
  await db.insert(tenants).values({
    id,
    ownerId,
    firstName: data.firstName,
    lastName: data.lastName,
    email: data.email || null,
    ccEmail: orNull(data.ccEmail),
    ccLabel: orNull(data.ccLabel),
    phone: data.phone || null,
    language: tenantLanguage,
    preferredChannel: data.preferredChannel || "email",
    nationalRegister: data.nationalRegister || null,
    iban: ibans[0] || null,
    notes: data.notes || null,
    correspondenceStreet: normalizeCorrespondence("correspondenceStreet", data.correspondenceStreet ?? ""),
    correspondenceStreetNumber: normalizeCorrespondence(
      "correspondenceStreetNumber",
      data.correspondenceStreetNumber ?? ""
    ),
    correspondenceBox: normalizeCorrespondence("correspondenceBox", data.correspondenceBox ?? ""),
    correspondencePostalCode: normalizeCorrespondence(
      "correspondencePostalCode",
      data.correspondencePostalCode ?? ""
    ),
    correspondenceCity: normalizeCorrespondence("correspondenceCity", data.correspondenceCity ?? ""),
    correspondenceCountry: normalizeCorrespondence("correspondenceCountry", data.correspondenceCountry ?? ""),
  });
  await syncTenantBankAccounts(id, ibans);

  const record = { id, ownerId, ...data, bankAccounts: ibans, language: tenantLanguage, isArchived: false, createdAt: new Date().toISOString() };
  return c.json({ data: record, message: "Tenant created" }, 201);
});

tenantsRouter.patch(
  "/:id",
  zValidator("json", createTenantSchema.partial()),
  async (c) => {
    const id = c.req.param("id");
    const data = c.req.valid("json");
    const userId = getRequiredUserId(c);

    const existing = await db
      .select()
      .from(tenants)
      .where(eq(tenants.id, id));
    if (!existing[0]) {
      return c.json({ error: "Tenant not found" }, 404);
    }

    // Verify tenant is on an accessible property and user has manager+ role on at least one
    const accessibleIds = await getAccessiblePropertyIds(userId);
    if (accessibleIds.length === 0) {
      return c.json({ error: "Insufficient permissions" }, 403);
    }

    // Find leases linking this tenant to accessible properties
    const tenantLeaseLinks = await db.select({ leaseId: leaseTenants.leaseId })
      .from(leaseTenants).where(eq(leaseTenants.tenantId, id));
    const tenantLeaseIds = tenantLeaseLinks.map(l => l.leaseId);
    if (tenantLeaseIds.length === 0) {
      return c.json({ error: "Insufficient permissions" }, 403);
    }

    const linkedLeases = await db.select({ id: leases.id, propertyId: leases.propertyId })
      .from(leases).where(and(inArray(leases.id, tenantLeaseIds), inArray(leases.propertyId, accessibleIds)));
    if (linkedLeases.length === 0) {
      return c.json({ error: "Insufficient permissions" }, 403);
    }

    // Check manager+ role on at least one linked property
    let hasManagerRole = false;
    for (const lease of linkedLeases) {
      const role = await getUserPropertyRole(userId, lease.propertyId);
      if (role && hasMinimumRole(role, "manager")) {
        hasManagerRole = true;
        break;
      }
    }
    if (!hasManagerRole) {
      return c.json({ error: "Insufficient permissions" }, 403);
    }

    const { bankAccount, bankAccounts, ...rest } = data;
    const updates: Record<string, unknown> = { ...rest };
    for (const field of CORRESPONDENCE_FIELDS) {
      const value = rest[field];
      if (value === undefined) continue;
      updates[field] = normalizeCorrespondence(field, value);
    }
    if (rest.ccEmail !== undefined) updates.ccEmail = orNull(rest.ccEmail);
    if (rest.ccLabel !== undefined) updates.ccLabel = orNull(rest.ccLabel);

    // A tenant has to stay reachable, through an address of their own or
    // through a copy address. Clearing the email is allowed only when a copy
    // address remains on the row afterwards, and is then stored as null.
    if (rest.email !== undefined && !rest.email.trim()) {
      const copyAfter =
        rest.ccEmail !== undefined ? orNull(rest.ccEmail) : orNull(existing[0].ccEmail);
      if (!copyAfter) {
        return c.json({ error: "A tenant needs an email address or a copy address" }, 400);
      }
      updates.email = null;
    }

    if (bankAccounts !== undefined) {
      const ibans = bankAccounts
        .map((i) => normalizeIban(i))
        .filter((v) => v.length > 0);
      updates.iban = ibans[0] || null;
      await db
        .update(tenants)
        .set(updates)
        .where(eq(tenants.id, id));
      await syncTenantBankAccounts(id, ibans);
    } else {
      if (bankAccount !== undefined) updates.iban = bankAccount;
      await db.update(tenants).set(updates).where(eq(tenants.id, id));
    }
    const result = await db
      .select()
      .from(tenants)
      .where(eq(tenants.id, id));
    const accountsMap = await bankAccountsByTenant([id]);
    const accts =
      accountsMap.get(id) ?? (result[0]?.iban ? [result[0].iban] : []);
    return c.json({ data: { ...result[0], bankAccounts: accts }, message: "Tenant updated" });
  }
);

tenantsRouter.delete("/:id", async (c) => {
  const id = c.req.param("id");
  const userId = getRequiredUserId(c);

  const existing = await db
    .select()
    .from(tenants)
    .where(eq(tenants.id, id));
  if (!existing[0]) {
    return c.json({ error: "Tenant not found" }, 404);
  }

  // Verify co_owner+ role on at least one property the tenant is linked to
  const accessibleIds = await getAccessiblePropertyIds(userId);
  if (accessibleIds.length === 0) {
    return c.json({ error: "Insufficient permissions" }, 403);
  }

  const tenantLeaseLinks = await db.select({ leaseId: leaseTenants.leaseId })
    .from(leaseTenants).where(eq(leaseTenants.tenantId, id));
  const tenantLeaseIds = tenantLeaseLinks.map(l => l.leaseId);
  if (tenantLeaseIds.length === 0) {
    return c.json({ error: "Insufficient permissions" }, 403);
  }

  const linkedLeases = await db.select({ id: leases.id, propertyId: leases.propertyId })
    .from(leases).where(and(inArray(leases.id, tenantLeaseIds), inArray(leases.propertyId, accessibleIds)));
  if (linkedLeases.length === 0) {
    return c.json({ error: "Insufficient permissions" }, 403);
  }

  // Check co_owner+ role on at least one linked property
  let hasCoOwnerRole = false;
  for (const lease of linkedLeases) {
    const role = await getUserPropertyRole(userId, lease.propertyId);
    if (role && hasMinimumRole(role, "co_owner")) {
      hasCoOwnerRole = true;
      break;
    }
  }
  if (!hasCoOwnerRole) {
    return c.json({ error: "Insufficient permissions" }, 403);
  }

  await db
    .update(tenants)
    .set({ isArchived: true })
    .where(eq(tenants.id, id));
  return c.json({ message: "Tenant deleted" });
});
