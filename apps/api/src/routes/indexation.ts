import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { eq, and, desc, gte, lte, inArray, isNotNull, isNull } from "drizzle-orm";
import {
  getDb,
  healthIndexValues,
  indexationRecords,
  leases,
  leaseTenants,
  payments,
  properties,
  propertyManagers,
  tenants,
  users,
} from "@rentular/db";
import { getRequiredUserId } from "../lib/routeAuth";
import {
  getAccessiblePropertyIds,
  getUserPropertyRole,
  canAccessDomain,
  hasMinimumRole,
} from "../lib/propertyAccess";
import type { PropertyManagerRole } from "@rentular/shared";
import {
  getLatestHealthIndex,
  healthIndexStatusFor,
  findClosestHealthIndexMonth,
} from "../services/healthIndex";
import { getScheduleTimezone, todayInZone } from "../lib/timezone";
import {
  computeIndexationCore,
  deferAnniversary,
  localYmd,
  type BrusselsEpcInfo,
  type IndexationBlockReason,
  type WalloniaPebInfo,
  type FlandersAnnouncedRestriction,
  walloniaColumnsToStore,
  walloniaInputsFromLease,
} from "../services/indexationCalc";
import {
  generateDefaultIndexationEmail,
  buildIndexationTemplateVars,
  type IndexationEmailParams,
} from "../services/indexationEmail";
import { getLeaseEmailRecipients } from "../lib/leaseRecipients";
import { isDepositNote, isRemainderNote } from "../services/expectedPayments";
import { formatCountry, formatHouseNumber } from "../lib/belgianFormat";
import { queueEmail } from "../jobs/emailQueueWorker";
import { renderTemplate } from "../lib/email";
import { cancelPayment, isCancellationFailed } from "../lib/gocardless";
import { ownerOfProperty } from "../lib/gocardlessConnections";
import { collectPaymentRow } from "../services/sepaCollection";
import { loadBalanceData } from "../services/contractBalance";
import { unbilledArrearsMonths } from "../services/remainderRows";

export const indexationRouter = new Hono();

/** Money rounded to the cent, the way every amount in this file is stored. */
function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * A lease date as YYYY-MM-DD. The columns are date(mode: "string"), but the
 * balance loader's type allows a Date, and the month arithmetic compares
 * strings.
 */
function ymdOrNull(value: string | Date | null | undefined): string | null {
  if (value == null) return null;
  return typeof value === "string" ? value.slice(0, 10) : localYmd(value);
}

// =====================================================================
// Shared calculation helper to avoid duplication across calculate/preview/apply
// =====================================================================

interface CalculationResult {
  lease: {
    id: string;
    ownerId: string;
    propertyId: string;
    type: string;
    region: string;
    startDate: string;
    signingDate: string | null;
    paymentMethod: string | null;
    // The day of the month this lease's rent is due. It decides which dates
    // are offered as indexation start dates and which rows the apply raises.
    paymentDay: number;
    gocardlessMandateId: string | null;
    baseRent: string | null;
    monthlyRent: string;
    indexationBaseMonth: string | null;
    indexationBaseIndex: string | null;
    currentMonthlyRent: string | null;
    lastIndexationDate: string | null;
    indexationFirstDate: string | null;
    status: string;
    brusselsEpcFactor: string | null;
  };
  property: {
    id: string;
    name: string;
    epcLabel: string | null;
    street: string;
    streetNumber: string;
    box: string | null;
    postalCode: string;
    city: string;
    country: string;
  };
  baseRent: number;
  baseIndex: number;
  currentIndex: number;
  currentIndexMonth: string;
  currentIndexValue: string;
  unrestrictedNewRent: number;
  newRent: number;
  epcIndexationFactor: number;
  epcRestricted: boolean;
  correctionApplied: boolean;
  correctionMonth: number | null;
  formulaNote: string | undefined;
  brussels: BrusselsEpcInfo | null;
  wallonia: WalloniaPebInfo | null;
  announcedRestriction: FlandersAnnouncedRestriction | null;
  indexationBlocked: IndexationBlockReason | null;
  effectiveDate: string;
  // Legal anniversary date of this indexation.
  indexationDate: string;
  // Rent due dates the landlord may pick as the start of the new rent, default first.
  effectiveDateOptions: string[];
  latestIndex: number;
  latestIndexMonth: string;
  newRentAtLatest: number;
  canApply: boolean;
  applicableFrom: string;
  nextAnniversary: string;
  // False when the index of the month before the anniversary is not published
  // yet and the figures use the latest published index instead.
  currentIndexPublished: boolean;
}

/**
 * Use the start date the landlord picked, if any. Only the due dates offered
 * by computeIndexationCore are accepted, so a client cannot backdate further
 * than Belgian law allows.
 */
function withChosenEffectiveDate(
  calc: CalculationResult,
  requested: string | undefined
): CalculationResult {
  if (requested === undefined) return calc;
  if (!calc.effectiveDateOptions.includes(requested)) {
    throw {
      status: 400,
      message: `effectiveDate must be one of the offered rent due dates: ${calc.effectiveDateOptions.join(", ")}`,
    };
  }
  return { ...calc, effectiveDate: requested };
}

const effectiveDateField = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "effectiveDate must be YYYY-MM-DD")
  .optional();

/**
 * Shared internal helper that fetches the lease, property, and health indices,
 * computes unrestricted and EPC-restricted new rents, and returns all results.
 * Throws with descriptive messages on error.
 */
async function calculateLeaseIndexation(
  leaseId: string,
  userId: string
): Promise<CalculationResult> {
  const db = getDb();

  // Fetch lease and verify access via property role
  const leaseRows = await db
    .select()
    .from(leases)
    .where(eq(leases.id, leaseId))
    .limit(1);

  if (leaseRows.length === 0) {
    throw { status: 404, message: "Lease not found" };
  }

  // Check property access -- accountant blocked from indexation (D-05)
  const role = await getUserPropertyRole(userId, leaseRows[0]!.propertyId);
  if (!role) {
    throw { status: 404, message: "Lease not found" };
  }
  if (!canAccessDomain(role, "indexation")) {
    throw { status: 403, message: "Insufficient permissions" };
  }

  const lease = leaseRows[0]!;

  // Student leases are excluded from indexation (typically 12-month terms whose
  // only anniversary falls at/after the contract end).
  if (lease.type === "student") {
    throw { status: 400, message: "Indexation does not apply to student leases" };
  }

  if (!lease.indexationEnabled) {
    throw { status: 400, message: "Indexation is not enabled for this lease" };
  }

  // Fetch property for EPC data
  const propertyRows = await db
    .select({
      id: properties.id,
      name: properties.name,
      epcLabel: properties.epcLabel,
      street: properties.street,
      streetNumber: properties.streetNumber,
      box: properties.box,
      postalCode: properties.postalCode,
      city: properties.city,
      country: properties.country,
    })
    .from(properties)
    .where(eq(properties.id, lease.propertyId))
    .limit(1);

  if (propertyRows.length === 0) {
    throw { status: 404, message: "Property not found for this lease" };
  }

  const property = propertyRows[0]!;

  // Parse base month (YYYY-MM) to get base year and base month
  if (!lease.indexationBaseMonth) {
    throw {
      status: 400,
      message: "Lease has no indexation base month configured",
    };
  }

  const [baseYear, baseMonth] = lease.indexationBaseMonth.split("-");
  if (!baseYear || !baseMonth) {
    throw {
      status: 400,
      message: `Invalid indexation base month format: ${lease.indexationBaseMonth}`,
    };
  }

  // Get the base index: use the stored indexationBaseIndex from the lease (D-06)
  if (!lease.indexationBaseIndex) {
    throw {
      status: 400,
      message: "Lease has no base index configured",
    };
  }
  const baseIndex = Number(lease.indexationBaseIndex);

  // The indexation base is the original contract rent. Fall back to monthlyRent
  // for legacy leases created before the baseRent field existed.
  const baseRent = Number(lease.baseRent ?? lease.monthlyRent);

  const core = await computeIndexationCore({
    baseRent,
    baseIndex,
    region: lease.region,
    startDate: lease.startDate,
    epcLabel: property.epcLabel,
    leaseType: lease.type,
    lastIndexationDate: lease.lastIndexationDate,
    indexationFirstDate: lease.indexationFirstDate,
    brusselsEpcFactor: lease.brusselsEpcFactor != null ? Number(lease.brusselsEpcFactor) : null,
    leaseRegistered: lease.leaseRegistered,
    currentRent: Number(lease.monthlyRent),
    paymentDay: lease.paymentDay,
    ...walloniaInputsFromLease(lease),
  });
  const {
    currentIndex,
    currentIndexMonth,
    unrestrictedNewRent,
    newRent,
    epcIndexationFactor,
    epcRestricted,
    correctionApplied,
    correctionMonth,
    formulaNote,
    brussels,
    wallonia,
    announcedRestriction,
    indexationBlocked,
    effectiveDate: effectiveDateStr,
    indexationDate,
    effectiveDateOptions,
    latestIndex,
    latestIndexMonth,
    newRentAtLatest,
    canApply,
    applicableFrom,
    nextAnniversary,
    currentIndexPublished,
  } = core;
  const currentIndexValue = String(currentIndex);

  return {
    lease: {
      id: lease.id,
      ownerId: lease.ownerId,
      propertyId: lease.propertyId,
      type: lease.type,
      region: lease.region,
      startDate: lease.startDate,
      signingDate: lease.signingDate || null,
      paymentMethod: lease.paymentMethod || null,
      paymentDay: lease.paymentDay,
      gocardlessMandateId: lease.gocardlessMandateId ?? null,
      baseRent: lease.baseRent ?? null,
      monthlyRent: lease.monthlyRent,
      indexationBaseMonth: lease.indexationBaseMonth,
      indexationBaseIndex: lease.indexationBaseIndex,
      currentMonthlyRent: lease.currentMonthlyRent,
      lastIndexationDate: lease.lastIndexationDate,
      indexationFirstDate: lease.indexationFirstDate ?? null,
      status: lease.status,
      brusselsEpcFactor: lease.brusselsEpcFactor ?? null,
    },
    property,
    baseRent,
    baseIndex,
    currentIndex,
    currentIndexMonth,
    currentIndexValue,
    unrestrictedNewRent,
    newRent,
    epcIndexationFactor,
    epcRestricted,
    correctionApplied,
    correctionMonth,
    formulaNote,
    brussels,
    wallonia,
    announcedRestriction,
    indexationBlocked,
    effectiveDate: effectiveDateStr,
    indexationDate,
    effectiveDateOptions,
    latestIndex,
    latestIndexMonth,
    newRentAtLatest,
    canApply,
    applicableFrom,
    nextAnniversary,
    currentIndexPublished,
  };
}

/** Error thrown when Brussels law forbids indexing this lease at all. */
function blockedIndexationError(reason: IndexationBlockReason): { status: number; message: string; code: string } {
  return {
    status: 400,
    code: reason,
    message:
      reason === "brussels_not_registered"
        ? "In Brussels the rent of an unregistered lease may not be indexed. Register the lease and tick 'Lease registered' on the contract first."
        : reason === "wallonia_index_missing"
          ? "The health index needed for the Walloon 2022-2023 PEB rule is missing, so the new rent cannot be computed yet."
          : "In Brussels the rent may not be indexed without an EPB certificate given to the tenant. Add the EPB label on the property first.",
  };
}

/**
 * Map a calculation, the addressed tenant and the owner onto the parameters
 * of the indexation letter.
 */
function buildIndexationEmailParams(input: {
  calc: CalculationResult;
  tenantLanguage: string;
  tenantName: string;
  calculatedNewRent: number;
  finalNewRent: number;
  owner: { name: string | null; email: string | null; whatsappNumber: string | null };
}): IndexationEmailParams {
  const { calc, owner } = input;
  const p = calc.property;
  const propertyAddress = `${p.street} ${formatHouseNumber(p.streetNumber, p.box, input.tenantLanguage)}, ${p.postalCode} ${p.city}, ${formatCountry(p.country, input.tenantLanguage)}`;
  return {
    tenantLanguage: input.tenantLanguage,
    region: calc.lease.region,
    tenantName: input.tenantName,
    propertyName: p.name,
    propertyAddress,
    signingDate: calc.lease.signingDate || null,
    startDate: calc.lease.startDate,
    baseRent: calc.baseRent,
    baseIndex: calc.baseIndex,
    // calculateLeaseIndexation rejects leases without a base month.
    baseIndexMonth: calc.lease.indexationBaseMonth!,
    currentIndex: calc.currentIndex,
    currentIndexMonth: calc.currentIndexMonth,
    unrestrictedNewRent: calc.unrestrictedNewRent,
    calculatedNewRent: input.calculatedNewRent,
    appliedNewRent: input.finalNewRent,
    effectiveDate: calc.effectiveDate,
    epcLabel: p.epcLabel,
    epcRestricted: calc.epcRestricted,
    correctionApplied: calc.correctionApplied,
    correctionMonth: calc.correctionMonth,
    brusselsPeriod: calc.brussels?.factor ? calc.brussels.anniversaryPeriod : null,
    wallonia: calc.wallonia,
    epcIndexationFactor: calc.epcIndexationFactor,
    paymentMethod: calc.lease.paymentMethod,
    ownerName: owner.name || owner.email || "Your landlord",
    ownerEmail: owner.email,
    // users has no separate phone column; the WhatsApp number is the only one stored.
    ownerPhone: owner.whatsappNumber,
  };
}

// =====================================================================
// Endpoint 1: GET /health-index -- current Belgian health index
// =====================================================================

indexationRouter.get("/health-index", async (c) => {
  try {
    const latest = await getLatestHealthIndex();
    const status = healthIndexStatusFor(latest, new Date(), getScheduleTimezone());

    if (!latest) {
      return c.json({
        currentIndex: 0,
        month: "",
        year: "",
        source: "Statbel",
        lastUpdated: null,
        isStale: true,
        expectedMonth: status.expectedMonth,
        latestMonth: null,
      });
    }

    return c.json({
      currentIndex: Number(latest.value),
      month: latest.month,
      year: latest.year,
      source: "Statbel",
      lastUpdated: latest.fetchedAt,
      isStale: status.stale,
      // Month that should be cached by now and the newest one that is, both
      // YYYY-MM. When isStale, an indexation that needs the missing month waits.
      expectedMonth: status.expectedMonth,
      latestMonth: status.latestMonth,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[Indexation] Failed to get health index:", message);
    return c.json({ error: "Failed to retrieve health index" }, 500);
  }
});

// =====================================================================
// Endpoint 2: GET /health-index/history -- historical health index data
// =====================================================================

indexationRouter.get("/health-index/history", async (c) => {
  try {
    const from = c.req.query("from"); // YYYY-MM format
    const to = c.req.query("to"); // YYYY-MM format

    const db = getDb();

    // Build query conditions
    const conditions = [];
    if (from) {
      const [fromYear, fromMonth] = from.split("-");
      if (fromYear && fromMonth) {
        conditions.push(gte(healthIndexValues.year, fromYear));
      }
    }
    if (to) {
      const [toYear, toMonth] = to.split("-");
      if (toYear && toMonth) {
        conditions.push(lte(healthIndexValues.year, toYear));
      }
    }

    const rows = await db
      .select({
        year: healthIndexValues.year,
        month: healthIndexValues.month,
        value: healthIndexValues.value,
        fetchedAt: healthIndexValues.fetchedAt,
      })
      .from(healthIndexValues)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(healthIndexValues.year), desc(healthIndexValues.month));

    // Filter more precisely by month if both from and to are provided
    let filtered = rows;
    if (from) {
      const [fromYear, fromMonth] = from.split("-");
      if (fromYear && fromMonth) {
        filtered = filtered.filter((r) => {
          if (r.year > fromYear!) return true;
          if (r.year === fromYear) return r.month >= fromMonth!;
          return false;
        });
      }
    }
    if (to) {
      const [toYear, toMonth] = to.split("-");
      if (toYear && toMonth) {
        filtered = filtered.filter((r) => {
          if (r.year < toYear!) return true;
          if (r.year === toYear) return r.month <= toMonth!;
          return false;
        });
      }
    }

    return c.json({
      data: filtered.map((r) => ({
        year: r.year,
        month: r.month,
        value: Number(r.value),
        fetchedAt: r.fetchedAt,
      })),
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[Indexation] Failed to get health index history:", message);
    return c.json({ error: "Failed to retrieve health index history" }, 500);
  }
});

// =====================================================================
// Endpoint 3: GET /calculate/:leaseId -- calculate indexed rent
// =====================================================================

indexationRouter.get("/calculate/:leaseId", async (c) => {
  try {
    const leaseId = c.req.param("leaseId");
    const userId = getRequiredUserId(c);

    const calc = await calculateLeaseIndexation(leaseId, userId);

    return c.json({
      leaseId: calc.lease.id,
      baseRent: calc.baseRent,
      baseIndex: calc.baseIndex,
      currentIndex: calc.currentIndex,
      newRent: calc.newRent,
      unrestrictedNewRent: calc.unrestrictedNewRent,
      difference: Number((calc.newRent - calc.baseRent).toFixed(2)),
      effectiveDate: calc.effectiveDate,
      indexationDate: calc.indexationDate,
      effectiveDateOptions: calc.effectiveDateOptions,
      region: calc.lease.region,
      epcLabel: calc.property.epcLabel,
      epcIndexationFactor: calc.epcIndexationFactor,
      epcRestricted: calc.epcRestricted,
      correctionApplied: calc.correctionApplied,
      correctionMonth: calc.correctionMonth,
      latestIndex: calc.latestIndex,
      latestIndexMonth: calc.latestIndexMonth,
      newRentAtLatest: calc.newRentAtLatest,
      canApply: calc.canApply,
      applicableFrom: calc.applicableFrom,
      nextAnniversary: calc.nextAnniversary,
      currentIndexPublished: calc.currentIndexPublished,
      formula: "newRent = baseRent * (currentIndex / baseIndex)",
      formulaNote: calc.formulaNote,
      brussels: calc.brussels,
      wallonia: calc.wallonia,
      announcedRestriction: calc.announcedRestriction,
      indexationBlocked: calc.indexationBlocked,
    });
  } catch (error: unknown) {
    if (error && typeof error === "object" && "status" in error && "message" in error) {
      const e = error as { status: number; message: string };
      return c.json({ error: e.message }, e.status as 400 | 404);
    }
    const message = error instanceof Error ? error.message : String(error);
    console.error("[Indexation] Calculate error:", message);
    return c.json({ error: "Failed to calculate indexation" }, 500);
  }
});

// =====================================================================
// Endpoint 3b: GET /preview -- stateless indexation preview (unsaved lease)
// Lets the contract form show the possible rent live from the form inputs,
// without needing the lease to be saved first.
// =====================================================================

indexationRouter.get("/preview", async (c) => {
  try {
    getRequiredUserId(c);

    const baseRent = Number(c.req.query("baseRent"));
    const baseIndex = Number(c.req.query("baseIndex"));
    const region = c.req.query("region") || "";
    const startDate = c.req.query("startDate") || "";
    const epcLabel = c.req.query("epcLabel") || null;
    const leaseType = c.req.query("leaseType") || "residential_long";
    const currentRent = Number(c.req.query("currentRent"));
    const lastIndexationDate = c.req.query("lastIndexationDate") || null;
    // Untrusted query value: kept only when it is shaped like a calendar date,
    // so a malformed one falls back to the normal anniversary gate.
    const firstDateRaw = c.req.query("indexationFirstDate") || "";
    const indexationFirstDate = /^\d{4}-\d{2}-\d{2}$/.test(firstDateRaw) ? firstDateRaw : null;
    const leaseRegistered = c.req.query("leaseRegistered") === "true";
    const storedFactorRaw = Number(c.req.query("brusselsEpcFactor"));
    const brusselsEpcFactor = Number.isFinite(storedFactorRaw) && storedFactorRaw > 0 ? storedFactorRaw : null;
    // This endpoint previews a lease that is not saved yet, so the payment day
    // comes from the form rather than from a row. Out of range or absent, the
    // calculation falls back to the 1st, as it did before.
    const paymentDayRaw = Number(c.req.query("paymentDay"));
    const paymentDay =
      Number.isInteger(paymentDayRaw) && paymentDayRaw >= 1 && paymentDayRaw <= 31
        ? paymentDayRaw
        : null;
    const wallonia = walloniaInputsFromLease({
      walloniaPebLabel2022: c.req.query("walloniaPebLabel2022") || null,
      walloniaAdaptedRent: c.req.query("walloniaAdaptedRent") || null,
      walloniaAdaptedIndex: c.req.query("walloniaAdaptedIndex") || null,
      walloniaAdaptedIndexMonth: c.req.query("walloniaAdaptedIndexMonth") || null,
    });

    if (!baseRent || !baseIndex || !startDate) {
      return c.json(
        { error: "baseRent, baseIndex and startDate are required" },
        400
      );
    }

    const core = await computeIndexationCore({
      baseRent,
      baseIndex,
      region,
      startDate,
      epcLabel,
      leaseType,
      lastIndexationDate,
      indexationFirstDate,
      leaseRegistered,
      brusselsEpcFactor,
      currentRent: Number.isFinite(currentRent) && currentRent > 0 ? currentRent : null,
      paymentDay,
      ...wallonia,
    });

    // Estimate when the rent was last indexed by back-solving the health index
    // the current rent reflects: currentRent = baseRent * (impliedIndex / baseIndex).
    // The closest historical month to that index approximates the last indexation,
    // which tells us whether more than a year has passed (indexation available again).
    let estimatedLastIndexMonth: string | null = null;
    let impliedIndex: number | null = null;
    let monthsSinceEstimated: number | null = null;
    let yearPassed: boolean | null = null;
    if (Number.isFinite(currentRent) && currentRent > 0 && baseRent > 0) {
      impliedIndex = Number(((currentRent * baseIndex) / baseRent).toFixed(2));
      const closest = await findClosestHealthIndexMonth(impliedIndex);
      if (closest) {
        estimatedLastIndexMonth = `${closest.year}-${closest.month}`;
        const [curY, curM] = core.currentIndexMonth.split("-").map(Number);
        const estKey = Number(closest.year) * 12 + Number(closest.month);
        const curKey = (curY ?? 0) * 12 + (curM ?? 0);
        monthsSinceEstimated = curKey - estKey;
        // A full annual cycle has elapsed if the current reference month is at
        // least 12 months after the month the current rent reflects.
        yearPassed = monthsSinceEstimated >= 12;
      }
    }

    return c.json({
      baseRent,
      baseIndex,
      currentIndex: core.currentIndex,
      currentIndexMonth: core.currentIndexMonth,
      unrestrictedNewRent: core.unrestrictedNewRent,
      newRent: core.newRent,
      difference: Number((core.newRent - baseRent).toFixed(2)),
      effectiveDate: core.effectiveDate,
      indexationDate: core.indexationDate,
      effectiveDateOptions: core.effectiveDateOptions,
      region,
      epcLabel,
      epcRestricted: core.epcRestricted,
      epcIndexationFactor: core.epcIndexationFactor,
      correctionApplied: core.correctionApplied,
      correctionMonth: core.correctionMonth,
      formulaNote: core.formulaNote,
      brussels: core.brussels,
      wallonia: core.wallonia,
      announcedRestriction: core.announcedRestriction,
      indexationBlocked: core.indexationBlocked,
      currentRent:
        Number.isFinite(currentRent) && currentRent > 0 ? currentRent : null,
      differenceVsCurrent:
        Number.isFinite(currentRent) && currentRent > 0
          ? Number((core.newRent - currentRent).toFixed(2))
          : null,
      latestIndex: core.latestIndex,
      latestIndexMonth: core.latestIndexMonth,
      newRentAtLatest: core.newRentAtLatest,
      differenceAtLatest:
        Number.isFinite(currentRent) && currentRent > 0
          ? Number((core.newRentAtLatest - currentRent).toFixed(2))
          : null,
      canApply: core.canApply,
      applicableFrom: core.applicableFrom,
      nextAnniversary: core.nextAnniversary,
      impliedIndex,
      estimatedLastIndexMonth,
      monthsSinceEstimated,
      yearPassed,
    });
  } catch (error: unknown) {
    if (error && typeof error === "object" && "status" in error && "message" in error) {
      const e = error as { status: number; message: string };
      return c.json({ error: e.message }, e.status as 400 | 404);
    }
    const message = error instanceof Error ? error.message : String(error);
    console.error("[Indexation] Preview error:", message);
    return c.json({ error: "Failed to preview indexation" }, 500);
  }
});

// =====================================================================
// Endpoint 3c: GET /raise-summary -- per-lease indexation raise amounts,
// for showing a "raise" column in the indexation list.
// =====================================================================

indexationRouter.get("/raise-summary", async (c) => {
  try {
    const userId = getRequiredUserId(c);
    const db = getDb();

    const accessibleIds = await getAccessiblePropertyIds(userId);
    if (accessibleIds.length === 0) return c.json({ data: [] });

    const roles = await db
      .select({ propertyId: propertyManagers.propertyId, role: propertyManagers.role })
      .from(propertyManagers)
      .where(
        and(
          eq(propertyManagers.userId, userId),
          isNotNull(propertyManagers.acceptedAt),
          inArray(propertyManagers.propertyId, accessibleIds)
        )
      );
    const allowedIds = roles
      .filter((r) => canAccessDomain(r.role as PropertyManagerRole, "indexation"))
      .map((r) => r.propertyId);
    if (allowedIds.length === 0) return c.json({ data: [] });

    const activeLeases = await db
      .select()
      .from(leases)
      .where(
        and(
          inArray(leases.propertyId, allowedIds),
          eq(leases.indexationEnabled, true),
          eq(leases.status, "active")
        )
      );

    const propRows = await db
      .select({ id: properties.id, epcLabel: properties.epcLabel, name: properties.name })
      .from(properties)
      .where(inArray(properties.id, allowedIds));
    const epcById = new Map(propRows.map((p) => [p.id, p.epcLabel]));
    const nameById = new Map(propRows.map((p) => [p.id, p.name]));

    // Tenant names per lease, only for leases already filtered by access above.
    const tenantNamesByLease = new Map<string, string[]>();
    const activeLeaseIds = activeLeases.map((l) => l.id);
    if (activeLeaseIds.length > 0) {
      const tenantRows = await db
        .select({
          leaseId: leaseTenants.leaseId,
          first: tenants.firstName,
          last: tenants.lastName,
        })
        .from(leaseTenants)
        .innerJoin(tenants, eq(leaseTenants.tenantId, tenants.id))
        .where(inArray(leaseTenants.leaseId, activeLeaseIds));
      for (const r of tenantRows) {
        const list = tenantNamesByLease.get(r.leaseId) ?? [];
        list.push(`${r.first ?? ""} ${r.last ?? ""}`.trim());
        tenantNamesByLease.set(r.leaseId, list);
      }
    }

    const data: Array<{
      leaseId: string;
      canApply: boolean;
      raiseAmount: number;
      newRent: number;
      propertyName: string;
      tenantNames: string;
      currentRent: number;
    }> = [];

    for (const lease of activeLeases) {
      if (lease.type === "student") continue;
      if (!lease.indexationBaseIndex) continue; // not set up for indexation yet
      try {
        const baseIndex = Number(lease.indexationBaseIndex);
        const baseRent = Number(lease.baseRent ?? lease.monthlyRent);
        const core = await computeIndexationCore({
          baseRent,
          baseIndex,
          region: lease.region,
          startDate: lease.startDate,
          epcLabel: epcById.get(lease.propertyId) ?? null,
          leaseType: lease.type,
          lastIndexationDate: lease.lastIndexationDate,
          indexationFirstDate: lease.indexationFirstDate,
          brusselsEpcFactor: lease.brusselsEpcFactor != null ? Number(lease.brusselsEpcFactor) : null,
          leaseRegistered: lease.leaseRegistered,
          currentRent: Number(lease.monthlyRent),
          paymentDay: lease.paymentDay,
          ...walloniaInputsFromLease(lease),
        });
        const currentRent = Number(lease.monthlyRent);
        const shownRent = core.canApply ? core.newRent : core.newRentAtLatest;
        data.push({
          leaseId: lease.id,
          canApply: core.canApply,
          raiseAmount: Number((shownRent - currentRent).toFixed(2)),
          newRent: shownRent,
          propertyName: nameById.get(lease.propertyId) ?? "",
          tenantNames: (tenantNamesByLease.get(lease.id) ?? []).filter(Boolean).join(", "),
          currentRent,
        });
      } catch {
        // Skip leases that can't be computed (e.g. missing index data).
      }
    }

    return c.json({ data });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[Indexation] Raise-summary error:", message);
    return c.json({ error: "Failed to build raise summary" }, 500);
  }
});

// =====================================================================
// Endpoint 4: GET /upcoming -- bulk upcoming indexations
// =====================================================================

indexationRouter.get("/upcoming", async (c) => {
  try {
    const userId = getRequiredUserId(c);
    const days = Number(c.req.query("days")) || 30;
    const db = getDb();

    // Get accessible properties, filtering out accountant (blocked from indexation per D-05)
    const accessibleIds = await getAccessiblePropertyIds(userId);
    if (accessibleIds.length === 0) return c.json({ data: [], period: `next ${days} days` });

    const roles = await db.select({ propertyId: propertyManagers.propertyId, role: propertyManagers.role })
      .from(propertyManagers)
      .where(and(eq(propertyManagers.userId, userId), isNotNull(propertyManagers.acceptedAt), inArray(propertyManagers.propertyId, accessibleIds)));
    const allowedIds = roles.filter(r => canAccessDomain(r.role as PropertyManagerRole, "indexation")).map(r => r.propertyId);
    if (allowedIds.length === 0) return c.json({ data: [], period: `next ${days} days` });

    // Query active leases with indexation enabled for accessible properties
    const activeLeases = await db
      .select()
      .from(leases)
      .where(
        and(
          inArray(leases.propertyId, allowedIds),
          eq(leases.indexationEnabled, true),
          eq(leases.status, "active")
        )
      );

    const today = new Date();
    const cutoff = new Date(today.getTime() + days * 24 * 60 * 60 * 1000);
    const upcoming: Array<{
      leaseId: string;
      propertyName: string;
      tenantName: string;
      currentRent: string;
      estimatedNewRent: number;
      anniversaryDate: string;
      region: string;
      epcRestricted: boolean;
    }> = [];

    for (const lease of activeLeases) {
      // Student leases are excluded from indexation.
      if (lease.type === "student") continue;

      // Calculate next anniversary date
      const startDate = new Date(lease.startDate);
      let anniversaryYear = today.getFullYear();
      let anniversary = new Date(
        anniversaryYear,
        startDate.getMonth(),
        startDate.getDate()
      );

      if (anniversary <= today) {
        anniversaryYear++;
        anniversary = new Date(
          anniversaryYear,
          startDate.getMonth(),
          startDate.getDate()
        );
      }

      // A contract may postpone its first indexation past the first
      // anniversary, and then that is the date the landlord should see here.
      const anniversaryStr = deferAnniversary(
        localYmd(anniversary),
        lease.indexationFirstDate
      );
      const [annivY, annivM, annivD] = anniversaryStr.split("-").map(Number) as [
        number,
        number,
        number,
      ];
      anniversary = new Date(annivY, annivM - 1, annivD);

      // Check if anniversary falls within the requested period
      if (anniversary > cutoff) {
        continue;
      }

      // Fetch property name
      const propRows = await db
        .select({ name: properties.name })
        .from(properties)
        .where(eq(properties.id, lease.propertyId))
        .limit(1);
      const propertyName = propRows[0]?.name || "Unknown property";

      // Fetch primary tenant name
      const tenantRows = await db
        .select({
          firstName: tenants.firstName,
          lastName: tenants.lastName,
        })
        .from(leaseTenants)
        .innerJoin(tenants, eq(leaseTenants.tenantId, tenants.id))
        .where(
          and(
            eq(leaseTenants.leaseId, lease.id),
            eq(leaseTenants.isPrimary, true)
          )
        )
        .limit(1);
      const tenantName = tenantRows[0]
        ? `${tenantRows[0].firstName} ${tenantRows[0].lastName}`
        : "Unknown tenant";

      // Try to calculate the indexed rent
      let estimatedNewRent = Number(
        lease.currentMonthlyRent || lease.monthlyRent
      );
      let epcRestricted = false;

      try {
        const calc = await calculateLeaseIndexation(lease.id, userId);
        estimatedNewRent = calc.newRent;
        epcRestricted = calc.epcRestricted;
      } catch {
        // If calculation fails (e.g., missing index), use current rent
      }

      upcoming.push({
        leaseId: lease.id,
        propertyName,
        tenantName,
        currentRent: lease.currentMonthlyRent || lease.monthlyRent,
        estimatedNewRent,
        anniversaryDate: anniversaryStr,
        region: lease.region,
        epcRestricted,
      });
    }

    return c.json({ data: upcoming, period: `next ${days} days` });
  } catch (error: unknown) {
    if (error && typeof error === "object" && "status" in error && "message" in error) {
      const e = error as { status: number; message: string };
      return c.json({ error: e.message }, e.status as 400 | 404);
    }
    const message = error instanceof Error ? error.message : String(error);
    console.error("[Indexation] Upcoming error:", message);
    return c.json({ error: "Failed to retrieve upcoming indexations" }, 500);
  }
});

// =====================================================================
// Endpoint 5: POST /preview/:leaseId -- preview indexation + email
// =====================================================================

indexationRouter.post(
  "/preview/:leaseId",
  zValidator(
    "json",
    z.object({
      overrideNewRent: z.number().positive().optional(),
      subject: z.string().optional(),
      body: z.string().optional(),
      effectiveDate: effectiveDateField,
    })
  ),
  async (c) => {
    try {
      const leaseId = c.req.param("leaseId");
      const userId = getRequiredUserId(c);
      const { overrideNewRent, subject, body, effectiveDate } = c.req.valid("json");

      const calc = withChosenEffectiveDate(
        await calculateLeaseIndexation(leaseId, userId),
        effectiveDate
      );
      if (calc.indexationBlocked) throw blockedIndexationError(calc.indexationBlocked);
      const calculatedNewRent = calc.newRent;

      // D-08: override cannot exceed the indexed rent (EPC hard cap)
      if (
        overrideNewRent !== undefined &&
        overrideNewRent > calculatedNewRent
      ) {
        return c.json(
          {
            error: `Override rent cannot exceed the indexed rent of ${calculatedNewRent}`,
          },
          400
        );
      }

      const finalNewRent =
        overrideNewRent !== undefined && overrideNewRent <= calculatedNewRent
          ? overrideNewRent
          : calculatedNewRent;

      const db = getDb();

      // Primary tenant gives name and language; co-tenants are copied.
      const rec = await getLeaseEmailRecipients(leaseId);
      const tenantLanguage = rec.primary?.language || "en";
      const tenantName = rec.primary
        ? `${rec.primary.firstName} ${rec.primary.lastName}`.trim()
        : "Tenant";

      const ownerRows = await db
        .select({ name: users.name, email: users.email, whatsappNumber: users.whatsappNumber })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);

      const params = buildIndexationEmailParams({
        calc,
        tenantLanguage,
        tenantName,
        calculatedNewRent,
        finalNewRent,
        owner: ownerRows[0] ?? { name: null, email: null, whatsappNumber: null },
      });

      // D-13: if no custom subject/body provided, generate defaults
      let emailSubject: string;
      let emailBody: string;
      let rawSubject: string;
      let rawBody: string;

      if (!subject && !body) {
        const defaults = generateDefaultIndexationEmail(params);
        rawSubject = defaults.subject;
        rawBody = defaults.body;
      } else {
        rawSubject = subject || "Rent indexation notification";
        rawBody = body || "";
      }

      // Resolves placeholders in custom templates; the default is already rendered.
      const templateVars = buildIndexationTemplateVars(params);

      emailSubject = renderTemplate(rawSubject, templateVars);
      emailBody = renderTemplate(rawBody, templateVars);

      return c.json({
        leaseId,
        calculatedNewRent,
        finalNewRent,
        isOverride: finalNewRent < calculatedNewRent,
        effectiveDate: calc.effectiveDate,
        subject: emailSubject,
        body: emailBody,
        rawSubject,
        rawBody,
        // Name a copy address only where an email will really be queued. With
        // the promotion in pickLeaseRecipients a lease that has one always has
        // a "to", so this is a belt for the case where nothing is sent at all.
        recipients: { to: rec.to, cc: rec.to ? rec.ccEmails : [] },
      });
    } catch (error: unknown) {
      if (error && typeof error === "object" && "status" in error && "message" in error) {
        const e = error as { status: number; message: string };
        return c.json({ error: e.message }, e.status as 400 | 404);
      }
      const message = error instanceof Error ? error.message : String(error);
      console.error("[Indexation] Preview error:", message);
      return c.json({ error: "Failed to preview indexation" }, 500);
    }
  }
);

// =====================================================================
// Endpoint 6: POST /apply/:leaseId -- apply indexation + notify tenant
// =====================================================================

indexationRouter.post(
  "/apply/:leaseId",
  zValidator(
    "json",
    z.object({
      newRent: z.number().positive(),
      subject: z.string().min(1),
      body: z.string().min(1),
      sendNotification: z.boolean().default(true),
      effectiveDate: effectiveDateField,
    })
  ),
  async (c) => {
    try {
      const leaseId = c.req.param("leaseId");
      const userId = getRequiredUserId(c);
      const { newRent, subject, body, sendNotification, effectiveDate } = c.req.valid("json");

      const computed = await calculateLeaseIndexation(leaseId, userId);
      if (computed.indexationBlocked) throw blockedIndexationError(computed.indexationBlocked);

      // Apply requires manager+ role (write operation)
      const applyRole = await getUserPropertyRole(userId, computed.lease.propertyId);
      if (!applyRole || !hasMinimumRole(applyRole, "manager")) {
        return c.json({ error: "Insufficient permissions" }, 403);
      }

      // Indexation may only be applied once a year, from the anniversary or
      // from the later first indexation date the contract sets.
      if (!computed.canApply) {
        return c.json(
          {
            error: `Indexation cannot be applied before ${computed.applicableFrom} (it may be applied once a year, from the contract anniversary or from the first indexation date set on the contract)`,
          },
          400
        );
      }

      // The legal index month must be published: never apply with an older month.
      if (!computed.currentIndexPublished) {
        return c.json(
          {
            error: `The health index for ${computed.currentIndexMonth} is not published yet; apply this indexation once it is`,
          },
          400
        );
      }

      const calc = withChosenEffectiveDate(computed, effectiveDate);

      const calculatedNewRent = calc.newRent;

      // D-08: EPC hard cap -- cannot exceed calculated indexed rent
      if (newRent > calculatedNewRent) {
        return c.json(
          {
            error: `New rent (${newRent}) cannot exceed the indexed rent of ${calculatedNewRent}`,
          },
          400
        );
      }

      const db = getDb();
      const previousRent = String(
        calc.lease.currentMonthlyRent || calc.lease.monthlyRent
      );
      const oldRent = Number(previousRent);
      const rentDiff = round2(newRent - oldRent);

      // D-37: the months of this range that received money, are still short of
      // the new rent and lie beyond the remainder sweep's lookback. They get no
      // remainder row at all, so that difference is never billed. The lookback
      // stays 6 (D-36); what changes is that the landlord is told. This read is
      // first on purpose: if it fails, nothing has been cancelled or written.
      const balance = await loadBalanceData(db, leaseId);
      const unbilled = balance
        ? unbilledArrearsMonths({
            lease: {
              monthlyRent: balance.lease.monthlyRent,
              monthlyCharges: balance.lease.monthlyCharges,
              paymentDay: balance.lease.paymentDay,
              startDate: ymdOrNull(balance.lease.startDate),
              endDate: ymdOrNull(balance.lease.endDate),
            },
            rows: balance.rows,
            allocations: balance.allocations,
            records: [
              ...balance.records,
              { effectiveDate: calc.effectiveDate, previousRent: oldRent, newRent },
            ],
            deductions: balance.deductions,
            effectiveDate: calc.effectiveDate,
            today: todayInZone(getScheduleTimezone()),
          })
        : [];
      if (unbilled.length > 0) {
        console.log(
          `[Indexation] lease ${leaseId}: ${unbilled.length} paid months lie beyond the remainder lookback and will not be billed`
        );
      }

      // What the apply did, for the landlord's result dialog.
      let resubmitted = 0;
      let leftAtOldRent = 0;
      // Submitted debits that were left exactly as they were, and submitted
      // debits that ended up pending at the new amount instead of in flight.
      let submittedSkipped = 0;
      let submittedReleased = 0;

      // ---------------------------------------------------------------
      // D-20: the debits of this range that are already with the bank.
      //
      // Every GoCardless call happens here, before the write below opens. A
      // provider call inside a transaction holds the row locks for a network
      // round trip against the daily collection job writing the same rows
      // (research Pitfall 6 and R4-7), so the order is cancel and resubmit
      // first, then write.
      //
      // If the write below fails after a debit was resubmitted at the new
      // amount, the row already carries the new rent, so a repeated apply
      // skips it in the raise loop and the lease update brings the lease in
      // line. Nothing is debited twice.
      // ---------------------------------------------------------------
      if (rentDiff !== 0) {
        const submittedRows = await db
          .select({
            id: payments.id,
            amount: payments.amount,
            rentAmount: payments.rentAmount,
            notes: payments.notes,
            dueDate: payments.dueDate,
            gocardlessPaymentId: payments.gocardlessPaymentId,
          })
          .from(payments)
          .where(
            and(
              eq(payments.leaseId, leaseId),
              eq(payments.status, "processing"),
              eq(payments.isIgnored, false),
              isNotNull(payments.gocardlessPaymentId),
              gte(payments.dueDate, calc.effectiveDate)
            )
          );

        // Deposits are not rent, and a remainder row is kept in step with its
        // month's shortfall by the nightly sweep.
        const candidates = submittedRows.filter(
          (row) =>
            row.gocardlessPaymentId != null &&
            !isDepositNote(row.notes) &&
            !isRemainderNote(row.notes)
        );

        const mandateId = calc.lease.gocardlessMandateId;
        const ownerId = candidates.length > 0 ? await ownerOfProperty(calc.lease.propertyId) : null;

        if (candidates.length > 0 && (!ownerId || !mandateId)) {
          // Without a landlord scope or a mandate the debit could be cancelled
          // but not resubmitted, which would leave the month with no debit at
          // all. Leave every one of them exactly as it is.
          submittedSkipped += candidates.length;
          console.log(
            `[Indexation] lease ${leaseId}: ${candidates.length} submitted debits left alone, no GoCardless mandate or owner to resubmit through`
          );
        } else if (ownerId && mandateId) {
          for (const row of candidates) {
            const gcId = row.gocardlessPaymentId!;
            if (row.rentAmount == null || Math.abs(Number(row.rentAmount) - oldRent) >= 0.01) {
              // This period was not at the old rent, so the difference this
              // indexation applies cannot be reasoned about. Leave it.
              submittedSkipped++;
              continue;
            }
            const newAmount = String(round2(Number(row.amount) + rentDiff));

            try {
              await cancelPayment({ ownerId }, gcId);
            } catch (err) {
              // An unknown cancel outcome is treated exactly like "cannot
              // cancel"; treating it as cancelled and resubmitting is the one
              // branch that can debit a period twice. Once the old debit is
              // paid and the month's due date has passed, the nightly
              // remainder sweep bills the difference for that month (D-33);
              // nothing more is done here.
              leftAtOldRent++;
              console.log(
                `[Indexation] debit ${gcId} could not be cancelled (${isCancellationFailed(err) ? "cancellation_failed" : "unknown"}); it settles at the old rent`
              );
              continue;
            }

            // The cancel resolved, so no debit is in flight for this row any
            // more. Take it off GoCardless and raise it, bound to the state
            // the decision was made on.
            const claimed = (await db
              .update(payments)
              .set({
                amount: newAmount,
                rentAmount: String(newRent),
                gocardlessPaymentId: null,
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(payments.id, row.id),
                  eq(payments.status, "processing"),
                  eq(payments.gocardlessPaymentId, gcId)
                )
              )) as unknown as Array<{ affectedRows?: number }>;

            let ready = (claimed?.[0]?.affectedRows ?? 0) > 0;

            if (!ready) {
              const after = (
                await db
                  .select({
                    id: payments.id,
                    status: payments.status,
                    gocardlessPaymentId: payments.gocardlessPaymentId,
                  })
                  .from(payments)
                  .where(eq(payments.id, row.id))
                  .limit(1)
              )[0];

              if (after?.status === "cancelled" && after.gocardlessPaymentId === gcId) {
                // Our own cancel, applied by the GoCardless webhook between
                // cancelPayment resolving and the UPDATE above. No debit
                // exists any more, and leaving the row cancelled would keep
                // the month occupied with no debit and no rent row.
                const recovered = (await db
                  .update(payments)
                  .set({
                    status: "processing",
                    amount: newAmount,
                    rentAmount: String(newRent),
                    gocardlessPaymentId: null,
                    updatedAt: new Date(),
                  })
                  .where(
                    and(
                      eq(payments.id, row.id),
                      eq(payments.status, "cancelled"),
                      eq(payments.gocardlessPaymentId, gcId)
                    )
                  )) as unknown as Array<{ affectedRows?: number }>;
                ready = (recovered?.[0]?.affectedRows ?? 0) > 0;
                if (!ready) {
                  submittedSkipped++;
                  console.log(
                    `[Indexation] payment ${row.id}: could not be recovered after cancelling its debit, left as it is`
                  );
                  continue;
                }
              } else if (after?.status === "paid") {
                // The debit went through before the cancel took effect, so a
                // debit at the old amount demonstrably exists.
                leftAtOldRent++;
                continue;
              } else {
                submittedSkipped++;
                console.log(
                  `[Indexation] payment ${row.id}: left alone, it was ${after?.status ?? "unreadable"} after its debit was cancelled`
                );
                continue;
              }
            }

            const outcome = await collectPaymentRow(db, {
              paymentId: row.id,
              leaseId,
              ownerId,
              mandateId,
              amount: newAmount,
              dueDate: row.dueDate,
              from: "resume",
            });

            if (outcome.kind === "submitted" || outcome.kind === "attached") {
              resubmitted++;
            } else if (outcome.kind === "uncertain") {
              // The row stays processing with no id, which is exactly what
              // the daily job's recovery pass resumes under the same key.
              resubmitted++;
            } else if (
              outcome.kind === "rejected" ||
              outcome.kind === "mandate_unusable" ||
              outcome.kind === "mandate_lookup_failed"
            ) {
              // No debit is in flight, so the row belongs back in the pending
              // pool at its new amount. The service already did this for
              // "rejected"; the WHERE makes the second attempt harmless.
              await db
                .update(payments)
                .set({ status: "pending", updatedAt: new Date() })
                .where(
                  and(
                    eq(payments.id, row.id),
                    eq(payments.status, "processing"),
                    isNull(payments.gocardlessPaymentId)
                  )
                );
              submittedReleased++;
            } else {
              // not_claimed: the row moved between the UPDATE above and the
              // resubmit, so nothing is known about it here.
              submittedSkipped++;
              console.log(`[Indexation] payment ${row.id}: resubmit abandoned, the row moved on`);
            }
          }
        }
      }

      const indexationRecordId = crypto.randomUUID();
      let raised = 0;
      let raiseSkipped = 0;

      await db.transaction(async (tx) => {
        // Database statements only. No call to cancelPayment,
        // collectPaymentRow, queueEmail or any other network operation may be
        // awaited between this brace and its close: a provider call inside a
        // transaction holds the row locks for a network round trip, against
        // the daily collection job writing the same rows.
        const t = tx as unknown as ReturnType<typeof getDb>;

        // D-09: store only the applied rent in the indexation record
        await t.insert(indexationRecords).values({
          id: indexationRecordId,
          leaseId,
          effectiveDate: calc.effectiveDate,
          previousRent,
          newRent: String(newRent),
          baseIndex: String(calc.baseIndex),
          currentIndex: calc.currentIndexValue,
          status: sendNotification ? "notified" : "applied",
          notificationSentAt: sendNotification ? new Date() : null,
        });

        // Applying indexation raises the current rent (monthlyRent, shown across
        // the app). The original contract rent (baseRent) stays fixed as the
        // indexation base. currentMonthlyRent is kept in sync for compatibility.
        await t
          .update(leases)
          .set({
            monthlyRent: String(newRent),
            currentMonthlyRent: String(newRent),
            // The applicability gate and the alert cycle count a year from the
            // legal anniversary, not from the date the landlord let the new rent
            // start (see getIndexationApplicability and alertCycleDate).
            lastIndexationDate: calc.indexationDate,
            // An applied indexation ends any snooze from the digest.
            indexationSnoozedUntil: null,
            // Brussels: the correction factor is fixed at its first use and
            // reused at every later indexation until a better EPB certificate.
            ...(calc.lease.region === "brussels" &&
            calc.correctionApplied &&
            calc.brussels?.factor &&
            !calc.lease.brusselsEpcFactor
              ? {
                  brusselsEpcFactor: calc.brussels.factor.toFixed(9),
                  brusselsEpcFactorLabel: calc.brussels.label.slice(0, 4),
                  brusselsEpcFactorSetAt: localYmd(new Date()),
                }
              : {}),
            // Wallonia: the 2022-2023 PEB label and adapted rent are fixed at the
            // first indexation and stay the base until the lease ends.
            ...(calc.lease.region === "wallonia" ? walloniaColumnsToStore(calc.wallonia) : {}),
            updatedAt: new Date(),
          })
          .where(eq(leases.id, leaseId));

        // Open rent rows due from the effective date on still carry the old rent:
        // raise them by the difference so reminders and the overview ask for the
        // new rent. Only rows still at the old rent (or without a rent split) are
        // touched; deposits and ignored rows are left alone.
        //
        // This loop never inserts a row and never touches a paid one. A month
        // already paid at the old rent is billed by sweepRemainderRows, one
        // pending row per month for the difference (D-33). Do not add a second
        // mechanism for those months here: the two would bill the same arrears
        // twice and the daily SEPA job would debit both.
        if (rentDiff !== 0) {
          const openRows = await t
            .select({
              id: payments.id,
              amount: payments.amount,
              rentAmount: payments.rentAmount,
              notes: payments.notes,
            })
            .from(payments)
            .where(
              and(
                eq(payments.leaseId, leaseId),
                eq(payments.status, "pending"),
                eq(payments.isIgnored, false),
                gte(payments.dueDate, calc.effectiveDate)
              )
            );
          for (const row of openRows) {
            if (isDepositNote(row.notes)) continue;
            // the nightly remainder sweep keeps these in step with the month's shortfall
            if (isRemainderNote(row.notes)) continue;
            if (row.rentAmount != null && Math.abs(Number(row.rentAmount) - oldRent) >= 0.01) {
              raiseSkipped++;
              continue;
            }
            // A read followed by a write on a row anything else may claim at
            // any moment, so the WHERE carries the state the new amount was
            // computed from. Without the amount condition the daily job could
            // claim this row and submit the old amount while this statement
            // rewrites it, and a later resume would then key on the new amount
            // and create a second debit. Nothing about when either runs makes
            // that safe: whoever writes first wins, and the other one loses
            // cleanly and is counted.
            const result = (await t
              .update(payments)
              .set({
                amount: String(round2(Number(row.amount) + rentDiff)),
                rentAmount: String(newRent),
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(payments.id, row.id),
                  eq(payments.status, "pending"),
                  eq(payments.amount, String(row.amount))
                )
              )) as unknown as Array<{ affectedRows?: number }>;
            if ((result?.[0]?.affectedRows ?? 0) > 0) {
              raised++;
            } else {
              raiseSkipped++;
              console.log(
                `[Indexation] payment ${row.id}: left at the old rent, it changed between the read and the write`
              );
            }
          }
          console.log(
            `[Indexation] raised ${raised} and skipped ${raiseSkipped} pending rows for lease ${leaseId}`
          );
        }
      });

      // D-14: send notification immediately if requested
      let notificationSent = false;
      if (sendNotification) {
        // Primary tenant addressed, co-tenants copied.
        const rec = await getLeaseEmailRecipients(leaseId);

        if (rec.to) {
          const tenantName = rec.primary
            ? `${rec.primary.firstName} ${rec.primary.lastName}`.trim()
            : "Tenant";

          const ownerRows = await db
            .select({ name: users.name, email: users.email, whatsappNumber: users.whatsappNumber })
            .from(users)
            .where(eq(users.id, userId))
            .limit(1);

          const params = buildIndexationEmailParams({
            calc,
            tenantLanguage: rec.primary?.language || "en",
            tenantName,
            calculatedNewRent,
            finalNewRent: newRent,
            owner: ownerRows[0] ?? { name: null, email: null, whatsappNumber: null },
          });
          const templateVars = buildIndexationTemplateVars(params);

          const renderedSubject = renderTemplate(subject, templateVars);
          const renderedBody = renderTemplate(body, templateVars);

          await queueEmail({
            to: rec.to,
            cc: rec.cc,
            subject: renderedSubject,
            body: renderedBody,
          }, undefined, {
            ownerId: userId,
            leaseId,
            type: "indexation_notification",
            metadata: { trigger: c.get("tokenId") ? "api" : "manual", triggeredBy: userId },
            recipientName: tenantName,
          });

          notificationSent = true;
        } else {
          console.log(
            `[Indexation] Tenant for lease ${leaseId} has no email -- skipping notification`
          );
        }
      }

      return c.json({
        message: "Indexation applied",
        leaseId,
        newRent,
        previousRent,
        effectiveDate: calc.effectiveDate,
        indexationDate: calc.indexationDate,
        notificationSent,
        indexationRecordId,
        // What the apply did to the open rows and to the debits already with
        // the bank. The landlord's result dialog reads these five counts.
        schedule: {
          raisedRows: raised + submittedReleased,
          skippedRows: raiseSkipped + submittedSkipped,
          resubmitted,
          leftAtOldRent,
          unbilledMonths: unbilled.length,
        },
      });
    } catch (error: unknown) {
      if (error && typeof error === "object" && "status" in error && "message" in error) {
        const e = error as { status: number; message: string };
        return c.json({ error: e.message }, e.status as 400 | 404);
      }
      const message = error instanceof Error ? error.message : String(error);
      console.error("[Indexation] Apply error:", message);
      return c.json({ error: "Failed to apply indexation" }, 500);
    }
  }
);
