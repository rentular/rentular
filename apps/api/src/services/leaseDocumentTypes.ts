/**
 * The facts every lease and key receipt builder is given, and the shapes they
 * hand back.
 *
 * This module is pure and holds nothing but types, two const tuples and one
 * key function: no database, no PDF renderer, no filesystem, no clock. Every fact a
 * document states arrives as a parameter, the document date included, so the
 * same stored inputs always produce the same document. A builder that wanted
 * to look something up would have to be given it instead.
 */

import type { LetterLanguage } from "../lib/belgianFormat";
import type { LetterDocument } from "../lib/letterDocument";
import type { ClauseId } from "./leaseClauses";

/** The three residential lease statutes. There is no Belgian one. */
export const LEASE_REGIONS = ["flanders", "wallonia", "brussels"] as const;
export type LeaseRegion = (typeof LEASE_REGIONS)[number];

/** The lease types the `leases.type` column already carries. */
export const LEASE_TYPES = [
  "residential_short",
  "residential_long",
  "residential_lifetime",
  "student",
  "commercial",
] as const;
export type LeaseType = (typeof LEASE_TYPES)[number];

/**
 * One signing party.
 *
 * Field meanings the builders rely on:
 * - `secondGivenName`: null means not yet answered, the empty string means the
 *   landlord confirmed there is none.
 * - `domicile`: one printable line, the statutory domicile. Code never fills it
 *   from `addressLines`; the landlord confirms it.
 * - `addressLines`: the correspondence address the records hold.
 */
export interface LeaseParty {
  role: "landlord" | "tenant";
  signerKey: string;
  firstName: string;
  lastName: string;
  secondGivenName: string | null;
  email: string | null;
  addressLines: string[];
  domicile: string | null;
  /** Flemish art. 8 wants this, or failing it a birth date and place. */
  nationalRegister: string | null;
  /** YYYY-MM-DD */
  birthDate: string | null;
  birthPlace: string | null;
  companyName: string | null;
  enterpriseNumber: string | null;
}

/** What is let, as the lease has to designate it. */
export interface LeasePremises {
  addressLines: string[];
  description: string | null;
  /** Commercial leases only: what the tenant may do there. */
  permittedActivity: string | null;
  /** YYYY-MM-DD, the date of the last certificate. Walloon art. 3 par. 1. */
  epcCertificateDate: string | null;
  epcIndex: string | null;
  /** `mixed` means some meters are individual and some collective. */
  metersKind: "individual" | "collective" | "mixed" | null;
  /** Meter numbers and EAN codes. Brussels CBL art. 218. */
  meters: string | null;
}

/** Every amount and charge arrangement the lease states, in euro. */
export interface LeaseMoney {
  monthlyRent: number;
  monthlyCharges: number;
  /**
   * Lump sum or advance payments. null means the landlord has not been asked
   * yet, and it is null on every params object the loader builds: the
   * `leases.charges_type` column was never written by any route or form and
   * holds nothing but its default. See services/leaseParticulars.ts.
   */
  chargesType: "fixed" | "provision" | null;
  chargesBreakdown: string | null;
  chargesAllocation: string | null;
  /** Nature and monthly amount of the common charges. Walloon art. 3 par. 1. */
  chargesCommon: string | null;
  /** The same for the private charges. */
  chargesPrivate: string | null;
  /** Quotities of the let property in a co-ownership. Brussels CBL art. 218. */
  quotities: string | null;
  deposit: number;
  depositAccount: string | null;
  paymentDay: number;
  /** The Brussels reference rent, as published on loyers.brussels. */
  referenceRent: string | null;
}

/** Everything a lease document builder is given. All dates are YYYY-MM-DD. */
export interface LeaseDocumentParams {
  region: LeaseRegion;
  leaseType: LeaseType;
  language: LetterLanguage;
  landlord: LeaseParty;
  tenants: LeaseParty[];
  premises: LeasePremises;
  money: LeaseMoney;
  signingDate: string;
  startDate: string;
  endDate: string | null;
  documentDate: string;
  selectedClauseIds: ClauseId[];
  clauseInputs: { inventoryExpertName?: string };
}

/** Everything a key receipt builder is given. All dates are YYYY-MM-DD. */
export interface KeyReceiptParams {
  region: LeaseRegion;
  language: LetterLanguage;
  landlord: LeaseParty;
  tenants: LeaseParty[];
  premisesAddressLines: string[];
  /** `in` hands the keys to the tenant, `out` returns them to the landlord. */
  direction: "in" | "out";
  handoverDate: string;
  keys: Array<{ description: string; count: number }>;
  meters: Array<{ name: string; index: string }>;
  lockChange: "none" | "landlord" | "tenant";
  documentDate: string;
}

/** What a builder returns: a document, or the reason there is none. */
export type DocumentBuildResult =
  | { ok: true; document: LetterDocument; printedClauseIds: ClauseId[] }
  | { ok: false; code: "MISSING_PARTICULARS"; missing: string[] }
  | { ok: false; code: "DEPOSIT_OVER_CAP"; capMonths: number }
  | { ok: false; code: "CLAUSE_VOID"; clauseIds: ClauseId[] };

/** The stable per-party key: `landlord`, `tenant-0`, `tenant-1`. */
export function signerKeyFor(
  role: "landlord" | "tenant",
  index: number,
): string {
  return role === "landlord" ? "landlord" : `tenant-${index}`;
}
