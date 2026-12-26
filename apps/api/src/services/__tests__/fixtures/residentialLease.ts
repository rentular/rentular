/**
 * A residential lease with every particular of every region answered, shared
 * by the lease text tests and the rendered lease PDF test.
 *
 * Els Janssens lets a two bedroom flat at Hoogstraat 12 in Leuven to Jan Maria
 * Peeters from 1 January 2027. Every value the Flemish, Walloon and Brussels
 * statutes want in writing is filled in, so a test that removes one value is
 * testing that one value and nothing else.
 *
 * The landlord's `secondGivenName` is the empty string on purpose: that is the
 * answer "there is none", and it is what proves the party line is printed with
 * one given name and no stray gap or comma.
 */

import {
  signerKeyFor,
  type LeaseDocumentParams,
  type LeaseMoney,
  type LeaseParty,
  type LeasePremises,
  type LeaseRegion,
} from "../../leaseDocumentTypes";

/** An override that may touch one field of `premises` or `money`. */
export type ParamsOverride = Partial<
  Omit<LeaseDocumentParams, "premises" | "money">
> & {
  premises?: Partial<LeasePremises>;
  money?: Partial<LeaseMoney>;
};

export function tenantParty(
  index: number,
  over: Partial<LeaseParty> = {},
): LeaseParty {
  return {
    role: "tenant",
    signerKey: signerKeyFor("tenant", index),
    firstName: "Jan",
    lastName: "Peeters",
    secondGivenName: "Maria",
    email: "jan.peeters@example.com",
    addressLines: ["Kerkstraat 1", "3000 Leuven"],
    domicile: "Kerkstraat 1, 3000 Leuven",
    nationalRegister: "85.01.01-123.45",
    birthDate: "1985-01-01",
    birthPlace: "Leuven",
    companyName: null,
    enterpriseNumber: null,
    ...over,
  };
}

export function landlordParty(over: Partial<LeaseParty> = {}): LeaseParty {
  return {
    role: "landlord",
    signerKey: signerKeyFor("landlord", 0),
    firstName: "Els",
    lastName: "Janssens",
    // The landlord confirmed there is no second given name.
    secondGivenName: "",
    email: "els.janssens@example.com",
    addressLines: ["Hoogstraat 12", "3000 Leuven"],
    domicile: "Hoogstraat 12, 3000 Leuven",
    nationalRegister: "70.03.12-234.56",
    birthDate: "1970-03-12",
    birthPlace: "Hasselt",
    companyName: null,
    enterpriseNumber: null,
    ...over,
  };
}

/** The fixture value of the Walloon common and private charges items. */
export const COMMON_CHARGES =
  "onderhoud van de gemeenschappelijke delen en de lift, 60,00 euro per maand";
export const PRIVATE_CHARGES = "water en verwarming, 40,00 euro per maand";

/** The fixture value of the Brussels charges list and allocation method. */
export const CHARGES_BREAKDOWN =
  "onderhoud van de gemeenschappelijke delen, lift, gemeenschappelijke verlichting en water";
export const CHARGES_ALLOCATION =
  "volgens de aandelen van het goed in de gemeenschappelijke delen";

/** The fixture value of the Brussels meter numbers and EAN codes. */
export const METER_CODES =
  "elektriciteit 541234567 met EAN 541448800000012345, aardgas 598765432 met EAN 541448800000054321";

export function completeParams(
  region: LeaseRegion,
  over: ParamsOverride = {},
): LeaseDocumentParams {
  const { premises, money, ...rest } = over;
  return {
    region,
    leaseType: "residential_long",
    language: "nl",
    landlord: landlordParty(),
    tenants: [tenantParty(0)],
    premises: {
      addressLines: ["Hoogstraat 12", "3000 Leuven"],
      description:
        "een appartement op de tweede verdieping met twee slaapkamers, een badkamer, een keuken, een woonkamer en een kelderberging",
      permittedActivity: null,
      epcCertificateDate: "2023-05-14",
      epcIndex: "168 kWh/m2",
      metersKind: "individual",
      meters: METER_CODES,
      ...premises,
    },
    money: {
      monthlyRent: 1150,
      monthlyCharges: 100,
      chargesType: "fixed",
      chargesBreakdown: CHARGES_BREAKDOWN,
      chargesAllocation: CHARGES_ALLOCATION,
      chargesCommon: COMMON_CHARGES,
      chargesPrivate: PRIVATE_CHARGES,
      quotities: "85/1000",
      deposit: 2300,
      depositAccount: "BE68 5390 0754 7034",
      paymentDay: 5,
      referenceRent: "1.040,00 euro tot 1.260,00 euro",
      ...money,
    },
    signingDate: "2026-12-01",
    startDate: "2027-01-01",
    endDate: "2035-12-31",
    documentDate: "2026-12-01",
    selectedClauseIds: [],
    clauseInputs: {},
    ...rest,
  };
}
