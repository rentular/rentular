/**
 * A lease id turned into the facts a lease document or a key receipt is
 * written from, and the ordered list of who signs it.
 *
 * What the lease record holds is mapped; what it does not hold comes back
 * null, so `services/leaseParticulars.ts` asks the landlord for it rather than
 * a document stating something nobody confirmed. Nothing here guesses, derives
 * or fills in a statutory particular.
 *
 * **This function performs no access check.** The route must run the lease
 * access chain (owner or property manager) before calling it; the loader reads
 * whatever lease id it is given.
 *
 * One column is deliberately not read: `leases.charges_type`. See the comment
 * at `money.chargesType` below.
 */

import { eq } from "drizzle-orm";
import {
  getDb,
  leaseTenants,
  leases,
  properties,
  tenants,
  users,
} from "@rentular/db";
import {
  formatCountry,
  formatHouseNumber,
  type LetterLanguage,
} from "../lib/belgianFormat";
import {
  signerKeyFor,
  type LeaseMoney,
  type LeaseParty,
  type LeasePremises,
  type LeaseRegion,
  type LeaseType,
} from "./leaseDocumentTypes";

/** Everything both document builders are given, before the particulars. */
export interface LeaseDocumentContext {
  leaseId: string;
  ownerId: string;
  propertyId: string;
  region: LeaseRegion;
  leaseType: LeaseType;
  language: LetterLanguage;
  landlord: LeaseParty;
  tenants: LeaseParty[];
  /** Signer key to tenant id, for the rows that have one. */
  tenantIds: Record<string, string>;
  premises: LeasePremises;
  money: LeaseMoney;
  signingDate: string;
  startDate: string;
  endDate: string | null;
}

/** One row of the send dialog's signer list, in signing order. */
export interface DocumentRecipient {
  signerKey: string;
  role: "tenant" | "landlord";
  name: string;
  email: string | null;
  order: number;
  tenantId: string | null;
}

/** The lease columns this loader reads. `charges_type` is not among them. */
const LEASE_COLUMNS = {
  id: leases.id,
  ownerId: leases.ownerId,
  propertyId: leases.propertyId,
  type: leases.type,
  region: leases.region,
  signingDate: leases.signingDate,
  startDate: leases.startDate,
  endDate: leases.endDate,
  monthlyRent: leases.monthlyRent,
  monthlyCharges: leases.monthlyCharges,
  deposit: leases.deposit,
  depositAccount: leases.depositAccount,
  paymentDay: leases.paymentDay,
} as const;

const PROPERTY_COLUMNS = {
  street: properties.street,
  streetNumber: properties.streetNumber,
  box: properties.box,
  postalCode: properties.postalCode,
  city: properties.city,
  country: properties.country,
} as const;

const OWNER_COLUMNS = {
  name: users.name,
  email: users.email,
  street: users.street,
  streetNumber: users.streetNumber,
  box: users.box,
  postalCode: users.postalCode,
  city: users.city,
  country: users.country,
  landlordType: users.landlordType,
  vatNumber: users.vatNumber,
} as const;

const TENANT_COLUMNS = {
  tenantId: tenants.id,
  firstName: tenants.firstName,
  lastName: tenants.lastName,
  email: tenants.email,
  language: tenants.language,
  nationalRegister: tenants.nationalRegister,
  correspondenceStreet: tenants.correspondenceStreet,
  correspondenceStreetNumber: tenants.correspondenceStreetNumber,
  correspondenceBox: tenants.correspondenceBox,
  correspondencePostalCode: tenants.correspondencePostalCode,
  correspondenceCity: tenants.correspondenceCity,
  correspondenceCountry: tenants.correspondenceCountry,
  isPrimary: leaseTenants.isPrimary,
} as const;

type TenantRow = {
  tenantId: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  language: string | null;
  nationalRegister: string | null;
  correspondenceStreet: string | null;
  correspondenceStreetNumber: string | null;
  correspondenceBox: string | null;
  correspondencePostalCode: string | null;
  correspondenceCity: string | null;
  correspondenceCountry: string | null;
  isPrimary: boolean | null;
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function orNull(value: unknown): string | null {
  const trimmed = text(value);
  return trimmed === "" ? null : trimmed;
}

/** A decimal string as a number, with a missing or unreadable value as zero. */
function money(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * A Belgian postal address as the two or three lines a document prints. The
 * country line is only added when the address is not Belgian, which is how a
 * Belgian address is written.
 */
function addressLines(
  address: {
    street: unknown;
    streetNumber: unknown;
    box: unknown;
    postalCode: unknown;
    city: unknown;
    country: unknown;
  },
  language: LetterLanguage,
): string[] {
  const street = text(address.street);
  const postalCode = text(address.postalCode);
  const city = text(address.city);
  // A half-filled address is worse than none: it would be offered to the
  // landlord as a domicile suggestion and confirmed without the missing part
  // being visible as missing.
  if (street === "" || postalCode === "" || city === "") return [];

  const country = text(address.country) || "BE";
  const lines = [
    `${street} ${formatHouseNumber(text(address.streetNumber), orNull(address.box), language)}`.trim(),
    `${postalCode} ${city}`,
  ];
  if (country.toUpperCase() !== "BE") lines.push(formatCountry(country, language));
  return lines;
}

/**
 * The language the document is written in: the primary tenant's own, else the
 * majority language of the region the lease falls under.
 */
function documentLanguage(
  tenantLanguage: string | null | undefined,
  region: LeaseRegion,
): LetterLanguage {
  const raw = text(tenantLanguage).toLowerCase();
  if (raw === "nl" || raw === "fr" || raw === "de" || raw === "en") return raw;
  return region === "flanders" ? "nl" : "fr";
}

/**
 * The primary tenant first, then the rest by last name and first name. The
 * primary leads because the lease addresses them and because the signing order
 * a landlord sees has to be stable between the dialog and the provider.
 */
export function orderTenantRows(rows: TenantRow[]): TenantRow[] {
  return [...rows].sort((a, b) => {
    if (!!a.isPrimary !== !!b.isPrimary) return a.isPrimary ? -1 : 1;
    const byLast = text(a.lastName).localeCompare(text(b.lastName));
    if (byLast !== 0) return byLast;
    return text(a.firstName).localeCompare(text(b.firstName));
  });
}

/**
 * One tenant as a signing party.
 *
 * The correspondence address goes into `addressLines` and never into
 * `domicile`. A correspondence address is not necessarily where someone is
 * domiciled, so it is only offered as a suggestion by `listParticulars` and the
 * landlord confirms it.
 */
function tenantParty(row: TenantRow, index: number, language: LetterLanguage): LeaseParty {
  return {
    role: "tenant",
    signerKey: signerKeyFor("tenant", index),
    firstName: text(row.firstName),
    lastName: text(row.lastName),
    secondGivenName: null,
    email: orNull(row.email),
    addressLines: addressLines(
      {
        street: row.correspondenceStreet,
        streetNumber: row.correspondenceStreetNumber,
        box: row.correspondenceBox,
        postalCode: row.correspondencePostalCode,
        city: row.correspondenceCity,
        country: row.correspondenceCountry,
      },
      language,
    ),
    domicile: null,
    nationalRegister: orNull(row.nationalRegister),
    birthDate: null,
    birthPlace: null,
    companyName: null,
    enterpriseNumber: null,
  };
}

/**
 * The landlord as a signing party. `users` holds one name column, so the last
 * whitespace-separated word is taken as the family name, which is how the rest
 * of this codebase reads that column. A landlord registered as a company signs
 * under the company name, with the VAT number as the enterprise number.
 */
function landlordParty(
  row: {
    name: unknown;
    email: unknown;
    street: unknown;
    streetNumber: unknown;
    box: unknown;
    postalCode: unknown;
    city: unknown;
    country: unknown;
    landlordType: unknown;
    vatNumber: unknown;
  } | null,
  language: LetterLanguage,
): LeaseParty {
  const name = text(row?.name);
  const parts = name.split(/\s+/).filter((part) => part !== "");
  const lastName = parts.length > 1 ? (parts[parts.length - 1] as string) : "";
  const firstName = parts.length > 1 ? parts.slice(0, -1).join(" ") : name;
  const isCompany = text(row?.landlordType) === "company";

  return {
    role: "landlord",
    signerKey: signerKeyFor("landlord", 0),
    firstName,
    lastName,
    secondGivenName: null,
    email: orNull(row?.email),
    addressLines: row
      ? addressLines(
          {
            street: row.street,
            streetNumber: row.streetNumber,
            box: row.box,
            postalCode: row.postalCode,
            city: row.city,
            country: row.country,
          },
          language,
        )
      : [],
    domicile: null,
    nationalRegister: null,
    birthDate: null,
    birthPlace: null,
    companyName: isCompany ? name || null : null,
    enterpriseNumber: isCompany ? orNull(row?.vatNumber) : null,
  };
}

/**
 * Load everything a lease document is written from, or null when the lease is
 * not there. No access check: see the module comment.
 */
export async function loadLeaseDocumentContext(
  leaseId: string,
): Promise<LeaseDocumentContext | null> {
  const db = getDb();

  const leaseRows = await db
    .select(LEASE_COLUMNS)
    .from(leases)
    .where(eq(leases.id, leaseId))
    .limit(1);
  const lease = leaseRows[0];
  if (!lease) return null;

  const propertyRows = await db
    .select(PROPERTY_COLUMNS)
    .from(properties)
    .where(eq(properties.id, lease.propertyId))
    .limit(1);
  const property = propertyRows[0] ?? null;

  const ownerRows = await db
    .select(OWNER_COLUMNS)
    .from(users)
    .where(eq(users.id, lease.ownerId))
    .limit(1);
  const owner = ownerRows[0] ?? null;

  const tenantRows = (await db
    .select(TENANT_COLUMNS)
    .from(leaseTenants)
    .innerJoin(tenants, eq(tenants.id, leaseTenants.tenantId))
    .where(eq(leaseTenants.leaseId, lease.id))) as TenantRow[];

  const ordered = orderTenantRows(tenantRows);
  const region = lease.region as LeaseRegion;
  const language = documentLanguage(ordered[0]?.language ?? null, region);

  const tenantParties = ordered.map((row, index) => tenantParty(row, index, language));
  const tenantIds: Record<string, string> = {};
  ordered.forEach((row, index) => {
    tenantIds[signerKeyFor("tenant", index)] = row.tenantId;
  });

  const premises: LeasePremises = {
    addressLines: property
      ? addressLines(
          {
            street: property.street,
            streetNumber: property.streetNumber,
            box: property.box,
            postalCode: property.postalCode,
            city: property.city,
            country: property.country,
          },
          language,
        )
      : [],
    // The designation of the premises is a sentence about what is let, which no
    // column holds. The address alone is not a designation.
    description: null,
    permittedActivity: null,
    // `properties` holds an EPC label, a certificate number and an expiry date,
    // but neither the date the certificate was drawn up nor the performance
    // index the Walloon decree names. An expiry date is not a certificate date
    // and a label is not an index, so both are asked for.
    epcCertificateDate: null,
    epcIndex: null,
    metersKind: null,
    meters: null,
  };

  const leaseMoney: LeaseMoney = {
    monthlyRent: money(lease.monthlyRent),
    monthlyCharges: lease.monthlyCharges === null ? 0 : money(lease.monthlyCharges),
    // Deliberately null, never read from the lease row. `leases.charges_type`
    // is a NOT NULL enum defaulting to "fixed" that no route, form or job has
    // ever written, so every lease says "fixed" whether or not that is true.
    // Printing it would put a billing method nobody chose into a signed
    // contract, so the landlord is asked instead (see leaseParticulars.ts).
    chargesType: null,
    chargesBreakdown: null,
    chargesAllocation: null,
    chargesCommon: null,
    chargesPrivate: null,
    quotities: null,
    deposit: money(lease.deposit),
    depositAccount: orNull(lease.depositAccount),
    paymentDay: lease.paymentDay,
    referenceRent: null,
  };

  return {
    leaseId: lease.id,
    ownerId: lease.ownerId,
    propertyId: lease.propertyId,
    region,
    leaseType: lease.type as LeaseType,
    language,
    landlord: landlordParty(owner, language),
    tenants: tenantParties,
    tenantIds,
    premises,
    money: leaseMoney,
    signingDate: lease.signingDate,
    startDate: lease.startDate,
    endDate: lease.endDate ?? null,
  };
}

/**
 * Who signs, in the order they are asked to. Pure, and what the send dialog
 * shows before a send, so the zero-based order is visible to a human before it
 * reaches the provider.
 *
 * A party with no email address is still listed. The send route refuses on it
 * with RECIPIENT_MISSING_EMAIL; hiding the row would leave the landlord
 * guessing which signer is the problem.
 */
export function buildRecipients(
  ctx: Pick<LeaseDocumentContext, "landlord" | "tenants" | "tenantIds">,
): DocumentRecipient[] {
  const name = (party: LeaseParty): string =>
    party.companyName
      ? party.companyName
      : `${party.firstName} ${party.lastName}`.trim();

  const recipients: DocumentRecipient[] = ctx.tenants.map((party, index) => ({
    signerKey: party.signerKey,
    role: "tenant",
    name: name(party),
    email: party.email ?? null,
    order: index,
    tenantId: ctx.tenantIds[party.signerKey] ?? null,
  }));

  recipients.push({
    signerKey: ctx.landlord.signerKey,
    role: "landlord",
    name: name(ctx.landlord),
    email: ctx.landlord.email ?? null,
    order: ctx.tenants.length,
    tenantId: null,
  });

  return recipients;
}
