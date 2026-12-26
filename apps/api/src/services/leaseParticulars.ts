/**
 * What a lease still has to be told before it can be written, per region.
 *
 * This module is pure: no database, no PDF renderer, no filesystem, no clock. Every
 * fact arrives as a parameter, the signing date included, because one deposit
 * cap turns on it. It answers two questions and nothing else: which particulars
 * the region's statute requires in writing that the lease record cannot supply,
 * and what the deposit cap is for this configuration.
 *
 * ## The statutory list, row by row
 *
 * The rows are the research table "Mandatory written particulars, side by
 * side" (14-RESEARCH.md). Each cell is either already on the lease record or is
 * asked for here. A reviewer can check this module against the statute list
 * without reading the code below.
 *
 * | Particular                | Flanders (art. 8)              | Wallonia (art. 3 par. 1)                       | Brussels (CBL art. 218)              |
 * |---------------------------|--------------------------------|------------------------------------------------|--------------------------------------|
 * | Party name                 | lease record (tenants, users)  | lease record                                    | lease record                          |
 * | First two given names      | `<k>.secondGivenName`          | `<k>.secondGivenName`                           | not required                          |
 * | Domicile                   | `<k>.domicile`, required       | `<k>.domicile`, required                        | `<k>.domicile`, optional              |
 * | National register number   | `<k>.nationalRegister`, or the birth data instead | not required                 | not required                          |
 * | Date and place of birth    | `<k>.birthDate`, `<k>.birthPlace`, the other route of art. 8 | both required outright | not required              |
 * | Company name               | lease record (party)            | lease record                                   | lease record                          |
 * | Registered office          | `<k>.domicile`, labelled registeredOffice | same, required only when the enterprise number is unset | same, optional        |
 * | Enterprise number          | `<k>.enterpriseNumber`         | `<k>.enterpriseNumber`                          | `<k>.enterpriseNumber`                |
 * | Start date                 | lease record (`leases.start_date`) | lease record                                 | lease record                          |
 * | Duration                   | lease record (start and end date) | lease record                                 | not listed separately                 |
 * | Lease type                 | not required                    | lease record (`leases.type`)                   | not required                          |
 * | Designation of the premises| `premises.description`         | `premises.description`                          | `premises.description`                |
 * | Rent amount                | lease record (`monthly_rent`)   | lease record                                   | lease record                          |
 * | Charges arrangement        | `money.chargesType`             | `money.chargesType`, `money.chargesCommon`, `money.chargesPrivate`, `money.chargesAllocation` | `money.chargesType`, `money.chargesBreakdown`, `money.chargesAllocation`, `money.quotities` |
 * | Meters                     | not required                    | `premises.metersKind`                          | `premises.metersKind`, `premises.meters` |
 * | Energy certificate         | not required                    | `premises.epcCertificateDate`, `premises.epcIndex` | not required                      |
 * | Reference rent             | not required                    | not required                                   | `money.referenceRent`                 |
 * | Explanatory annex          | the document body refers to it (plan 08) | attached as an annex (plan 08)        | attached as an annex (plan 08)        |
 * | Number of originals        | not required                    | not required                                   | the document body states it (plan 08) |
 *
 * The commercial lease is outside all three decrees (the 1951 Act has its own
 * regime), so none of the rows above applies to it. It is asked for the
 * designation of the premises, the permitted activity and, for a company
 * party, the enterprise number.
 */

import type {
  LeaseDocumentParams,
  LeaseParty,
  LeaseRegion,
  LeaseType,
} from "./leaseDocumentTypes";

/** Hard cap on any single answer, before it reaches a document. */
const MAX_VALUE_LENGTH = 500;

/**
 * The Brussels deposit regime changed for leases concluded or renewed from this
 * date (ordonnance of 4 April 2024).
 */
const BRUSSELS_NEW_REGIME_FROM = "2024-11-01";

/** Which label the client shows next to the input. */
export type ParticularLabelKey =
  | "premisesDescription"
  | "permittedActivity"
  | "nationalRegister"
  | "birthDate"
  | "birthPlace"
  | "secondGivenName"
  | "domicile"
  | "registeredOffice"
  | "enterpriseNumber"
  | "epcCertificateDate"
  | "epcIndex"
  | "referenceRent"
  | "chargesType"
  | "chargesBreakdown"
  | "chargesAllocation"
  | "chargesCommon"
  | "chargesPrivate"
  | "quotities"
  | "metersKind"
  | "meters"
  | "inventoryExpertName";

/** One answer the landlord still owes, described well enough to render. */
export interface ParticularDescriptor {
  /** Stable key, also the key `applyParticulars` reads. */
  key: string;
  labelKey: ParticularLabelKey;
  /**
   * `text_or_none` is a text input plus an explicit "there is none" answer,
   * sent as the key with an empty string.
   */
  kind: "text" | "date" | "choice" | "text_or_none";
  required: boolean;
  /** Whose answer this is, for a party descriptor. */
  subjectName: string | null;
  /** Set only for `choice`. */
  options: string[] | null;
  /** A value the dialog prefills and the landlord confirms. Never applied by code. */
  suggestion: string | null;
  /** Required only once another descriptor in this list has one of these values. */
  requiredWhen: { key: string; values: string[] } | null;
  /**
   * The either/or: this required descriptor stops being required once every key
   * it lists has been answered. Null everywhere except the Flemish
   * register-number-or-birth-data rule.
   */
  requiredUnless: string[] | null;
}

type ListParams = Pick<
  LeaseDocumentParams,
  | "region"
  | "leaseType"
  | "landlord"
  | "tenants"
  | "premises"
  | "money"
  | "selectedClauseIds"
  | "clauseInputs"
>;

const METERS_KIND_OPTIONS = ["individual", "collective", "mixed"];
const CHARGES_TYPE_OPTIONS = ["fixed", "provision"];

/** Choice keys and the only values they accept. */
const CHOICE_OPTIONS: Record<string, string[]> = {
  "premises.metersKind": METERS_KIND_OPTIONS,
  "money.chargesType": CHARGES_TYPE_OPTIONS,
};

/** Keys where the empty string is a real answer: "confirmed, there is none". */
const NONE_ABLE_KEYS = new Set([
  "money.chargesCommon",
  "money.chargesPrivate",
  "money.quotities",
]);

/** The per-party fields `applyParticulars` will write. */
const PARTY_FIELDS = new Set([
  "nationalRegister",
  "birthDate",
  "birthPlace",
  "secondGivenName",
  "domicile",
  "enterpriseNumber",
]);

function isNoneAbleKey(key: string): boolean {
  return NONE_ABLE_KEYS.has(key) || key.endsWith(".secondGivenName");
}

/** Unset for an ordinary field: never answered, or answered blank. */
function unset(value: string | null | undefined): boolean {
  return value === null || value === undefined || value === "";
}

/** Unanswered for a `text_or_none` field: the empty string is an answer. */
function unanswered(value: string | null | undefined): boolean {
  return value === null || value === undefined;
}

function partyName(party: LeaseParty): string {
  if (party.companyName) return party.companyName;
  return `${party.firstName} ${party.lastName}`.trim();
}

function addressSuggestion(party: LeaseParty): string | null {
  const lines = party.addressLines.filter((line) => line.trim() !== "");
  return lines.length > 0 ? lines.join(", ") : null;
}

function descriptor(
  fields: Pick<ParticularDescriptor, "key" | "labelKey" | "kind" | "required"> &
    Partial<ParticularDescriptor>,
): ParticularDescriptor {
  return {
    subjectName: null,
    options: null,
    suggestion: null,
    requiredWhen: null,
    requiredUnless: null,
    ...fields,
  };
}

/**
 * The deposit cap in months of rent, or null where the region sets none.
 *
 * Sources: Flemish arts. 37 and 62, Walloon arts. 62 and 82/1, and for Brussels
 * the regime that applies to leases concluded or renewed from 1 November 2024.
 *
 * The decision this phase takes: a generated lease whose stored deposit exceeds
 * the cap times the monthly rent is refused with `DEPOSIT_OVER_CAP`, not warned
 * about. A warning that can be clicked through will be.
 */
export function depositCapMonths(
  region: LeaseRegion,
  leaseType: LeaseType,
  signingDate: string,
): number | null {
  if (leaseType === "commercial") return null;
  if (region === "flanders") {
    // Flemish art. 62 par. 1 for the student lease, art. 37 par. 1 for the rest.
    return leaseType === "student" ? 2 : 3;
  }
  // Walloon art. 62 par. 1 since the decret of 19 May 2023, art. 82/1 for students.
  if (region === "wallonia") return 2;
  // Brussels: two months from 1 November 2024, three under the old regime.
  return signingDate >= BRUSSELS_NEW_REGIME_FROM ? 2 : 3;
}

/**
 * The identity particulars of one party, in that region's own terms.
 *
 * Flemish decree art. 8 and Walloon decree art. 3 par. 1 both want the first
 * two given names and the domicile. They differ on how a natural person is
 * identified: Flanders takes the national register number or, failing that, the
 * date and place of birth; Wallonia takes the date and place of birth outright.
 * Brussels CBL art. 218 asks only for "the complete identity of the parties"
 * and names neither, so those answers are offered and not demanded.
 */
function partyDescriptors(
  party: LeaseParty,
  region: LeaseRegion,
): ParticularDescriptor[] {
  const out: ParticularDescriptor[] = [];
  const key = party.signerKey;
  const subjectName = partyName(party);

  if (party.companyName) {
    if (unset(party.enterpriseNumber)) {
      out.push(
        descriptor({
          key: `${key}.enterpriseNumber`,
          labelKey: "enterpriseNumber",
          kind: "text",
          required: true,
          subjectName,
        }),
      );
    }
    if (unset(party.domicile)) {
      // Walloon art. 3 par. 1 accepts the registered office in place of the
      // enterprise number, so it is only demanded when that is missing too.
      const required =
        region === "flanders"
          ? true
          : region === "wallonia"
            ? unset(party.enterpriseNumber)
            : false;
      out.push(
        descriptor({
          key: `${key}.domicile`,
          labelKey: "registeredOffice",
          kind: "text",
          required,
          subjectName,
          suggestion: addressSuggestion(party),
        }),
      );
    }
    return out;
  }

  if (region === "flanders") {
    // Flemish decree art. 8: the national register number or, failing that, the
    // date and place of birth. Either route alone is enough.
    const hasRegister = !unset(party.nationalRegister);
    const hasBirthData = !unset(party.birthDate) && !unset(party.birthPlace);
    if (!hasRegister && !hasBirthData) {
      const openBirthKeys: string[] = [];
      if (unset(party.birthDate)) openBirthKeys.push(`${key}.birthDate`);
      if (unset(party.birthPlace)) openBirthKeys.push(`${key}.birthPlace`);
      out.push(
        descriptor({
          key: `${key}.nationalRegister`,
          labelKey: "nationalRegister",
          kind: "text",
          required: true,
          subjectName,
          requiredUnless: openBirthKeys,
        }),
      );
      if (unset(party.birthDate)) {
        out.push(
          descriptor({
            key: `${key}.birthDate`,
            labelKey: "birthDate",
            kind: "date",
            required: true,
            subjectName,
            requiredUnless: [`${key}.nationalRegister`],
          }),
        );
      }
      if (unset(party.birthPlace)) {
        out.push(
          descriptor({
            key: `${key}.birthPlace`,
            labelKey: "birthPlace",
            kind: "text",
            required: true,
            subjectName,
            requiredUnless: [`${key}.nationalRegister`],
          }),
        );
      }
    }
  }

  if (region === "wallonia") {
    // Walloon decree art. 3 par. 1: the date and place of birth, with no
    // alternative route.
    if (unset(party.birthDate)) {
      out.push(
        descriptor({
          key: `${key}.birthDate`,
          labelKey: "birthDate",
          kind: "date",
          required: true,
          subjectName,
        }),
      );
    }
    if (unset(party.birthPlace)) {
      out.push(
        descriptor({
          key: `${key}.birthPlace`,
          labelKey: "birthPlace",
          kind: "text",
          required: true,
          subjectName,
        }),
      );
    }
  }

  // The first two given names: Flemish art. 8 and Walloon art. 3 par. 1.
  if (region !== "brussels" && unanswered(party.secondGivenName)) {
    out.push(
      descriptor({
        key: `${key}.secondGivenName`,
        labelKey: "secondGivenName",
        kind: "text_or_none",
        required: true,
        subjectName,
      }),
    );
  }

  // The domicile is its own answer. The correspondence address on the record is
  // offered as a suggestion the landlord confirms, never written by code.
  if (unset(party.domicile)) {
    out.push(
      descriptor({
        key: `${key}.domicile`,
        labelKey: "domicile",
        kind: "text",
        required: region !== "brussels",
        subjectName,
        suggestion: addressSuggestion(party),
      }),
    );
  }

  return out;
}

/** The charges answers this region's statute wants in writing. */
function chargesDescriptors(params: ListParams): ParticularDescriptor[] {
  const out: ParticularDescriptor[] = [];
  const { region, leaseType, money } = params;

  // Flemish art. 60: a student lease carries an all-in rent and no separate
  // charges provision at all, so there is nothing to ask.
  if (region === "flanders" && leaseType === "student") return out;

  const hasCharges = money.monthlyCharges > 0;

  // The billing method, required in writing in all three regions (Flemish art.
  // 8, Walloon art. 3 par. 1, Brussels CBL art. 218).
  //
  // The obvious implementation is wrong. packages/db/src/schema/leases.ts
  // declares `chargesType` as a NOT NULL enum defaulting to "fixed", and a
  // search of apps/ and packages/ finds that declaration and no other use: no
  // route and no form ever writes it. Every lease ever created therefore says
  // "fixed" whether or not that is true, and printing it would put a billing
  // method nobody chose into a signed contract. So the answer is decided from
  // `params.money.chargesType` alone, the loader always passes null, the
  // descriptor carries no suggestion, and the answer lives on the document
  // row's inputs like every other particular. No schema change is made.
  if (hasCharges && money.chargesType === null) {
    out.push(
      descriptor({
        key: "money.chargesType",
        labelKey: "chargesType",
        kind: "choice",
        required: true,
        options: CHARGES_TYPE_OPTIONS,
        suggestion: null,
      }),
    );
  }

  // Brussels CBL art. 218: the list of charges, their amount, the calculation
  // basis, the calculation method and the quotities in a co-ownership.
  if (region === "brussels" && hasCharges && unset(money.chargesBreakdown)) {
    out.push(
      descriptor({
        key: "money.chargesBreakdown",
        labelKey: "chargesBreakdown",
        kind: "text",
        required: true,
      }),
    );
  }

  // Walloon art. 3 par. 1 wants the common and the private charges as two
  // separate items. The lease record holds one total, so they are two
  // questions. The empty string is "there are none of that sort", but a lease
  // that charges something has to say for what, so both come back when both
  // were answered none.
  if (region === "wallonia" && hasCharges) {
    const bothNone = money.chargesCommon === "" && money.chargesPrivate === "";
    if (unanswered(money.chargesCommon) || bothNone) {
      out.push(
        descriptor({
          key: "money.chargesCommon",
          labelKey: "chargesCommon",
          kind: "text_or_none",
          required: true,
        }),
      );
    }
    if (unanswered(money.chargesPrivate) || bothNone) {
      out.push(
        descriptor({
          key: "money.chargesPrivate",
          labelKey: "chargesPrivate",
          kind: "text_or_none",
          required: true,
        }),
      );
    }
  }

  // The calculation and allocation method, required once the charges are not a
  // lump sum (Walloon art. 3 par. 1, Brussels CBL art. 218).
  if (
    (region === "brussels" || region === "wallonia") &&
    hasCharges &&
    unset(money.chargesAllocation)
  ) {
    const nowRequired = money.chargesType === "provision";
    out.push(
      descriptor({
        key: "money.chargesAllocation",
        labelKey: "chargesAllocation",
        kind: "text",
        required: nowRequired,
        requiredWhen: nowRequired
          ? null
          : { key: "money.chargesType", values: ["provision"] },
      }),
    );
  }

  // The quotities of the let property in a co-ownership, whatever the charges
  // come to (Brussels CBL art. 218). The empty string is the landlord's
  // confirmation that the property is not part of a co-ownership.
  if (region === "brussels" && unanswered(money.quotities)) {
    out.push(
      descriptor({
        key: "money.quotities",
        labelKey: "quotities",
        kind: "text_or_none",
        required: true,
      }),
    );
  }

  return out;
}

/** Every particular still unset for this configuration. */
export function listParticulars(params: ListParams): ParticularDescriptor[] {
  const { region, leaseType, landlord, tenants, premises, money } = params;
  const out: ParticularDescriptor[] = [];

  if (unset(premises.description)) {
    out.push(
      descriptor({
        key: "premises.description",
        labelKey: "premisesDescription",
        kind: "text",
        required: true,
      }),
    );
  }

  if (leaseType === "commercial") {
    if (unset(premises.permittedActivity)) {
      out.push(
        descriptor({
          key: "premises.permittedActivity",
          labelKey: "permittedActivity",
          kind: "text",
          required: true,
        }),
      );
    }
    for (const party of [landlord, ...tenants]) {
      if (party.companyName && unset(party.enterpriseNumber)) {
        out.push(
          descriptor({
            key: `${party.signerKey}.enterpriseNumber`,
            labelKey: "enterpriseNumber",
            kind: "text",
            required: true,
            subjectName: partyName(party),
          }),
        );
      }
    }
    return [...out, ...clauseInputDescriptors(params)];
  }

  for (const party of [landlord, ...tenants]) {
    out.push(...partyDescriptors(party, region));
  }

  // Walloon art. 3 par. 1: the date of the last PEB certificate where one is
  // required, plus the performance index of the let property.
  if (region === "wallonia") {
    if (unset(premises.epcCertificateDate)) {
      out.push(
        descriptor({
          key: "premises.epcCertificateDate",
          labelKey: "epcCertificateDate",
          kind: "date",
          required: true,
        }),
      );
    }
    if (unset(premises.epcIndex)) {
      out.push(
        descriptor({
          key: "premises.epcIndex",
          labelKey: "epcIndex",
          kind: "text",
          required: true,
        }),
      );
    }
  }

  // The meter arrangement: Walloon art. 3 par. 1 wants to know whether the
  // meters are individual or collective, Brussels CBL art. 218 wants the meter
  // numbers and EAN codes on top wherever individual meters exist.
  if (region === "wallonia" && premises.metersKind === null) {
    out.push(
      descriptor({
        key: "premises.metersKind",
        labelKey: "metersKind",
        kind: "choice",
        required: true,
        options: METERS_KIND_OPTIONS,
      }),
    );
  }
  if (region === "brussels") {
    if (premises.metersKind === null) {
      out.push(
        descriptor({
          key: "premises.metersKind",
          labelKey: "metersKind",
          kind: "choice",
          required: true,
          options: METERS_KIND_OPTIONS,
        }),
      );
      if (unset(premises.meters)) {
        out.push(
          descriptor({
            key: "premises.meters",
            labelKey: "meters",
            kind: "text",
            required: false,
            requiredWhen: {
              key: "premises.metersKind",
              values: ["individual", "mixed"],
            },
          }),
        );
      }
    } else if (
      (premises.metersKind === "individual" ||
        premises.metersKind === "mixed") &&
      unset(premises.meters)
    ) {
      out.push(
        descriptor({
          key: "premises.meters",
          labelKey: "meters",
          kind: "text",
          required: true,
        }),
      );
    }
  }

  // Brussels CBL art. 218: the reference rent or the interval around it, as
  // published on loyers.brussels. No table in this repo holds it.
  if (region === "brussels" && unset(money.referenceRent)) {
    out.push(
      descriptor({
        key: "money.referenceRent",
        labelKey: "referenceRent",
        kind: "text",
        required: true,
      }),
    );
  }

  out.push(...chargesDescriptors(params));
  out.push(...clauseInputDescriptors(params));
  return out;
}

/** The free-text input a selected clause needs before it can be printed. */
function clauseInputDescriptors(params: ListParams): ParticularDescriptor[] {
  if (
    params.selectedClauseIds.includes("inventory_fixed_expert") &&
    unset(params.clauseInputs.inventoryExpertName)
  ) {
    return [
      descriptor({
        key: "clause.inventoryExpertName",
        labelKey: "inventoryExpertName",
        kind: "text",
        required: true,
      }),
    ];
  }
  return [];
}

/**
 * Apply the landlord's answers to a params object and hand back a new one.
 *
 * Unknown keys are ignored, values are trimmed and capped, a choice value
 * outside its options is ignored, and the empty string is ignored for every key
 * but the four `text_or_none` ones, where it is stored and means "confirmed,
 * there is none". A suggestion is never applied here: only a value the client
 * actually sent is.
 *
 * `requiredUnless` is not evaluated here. The browser uses it to relax the
 * required mark as the landlord types; on the server the next
 * `listParticulars` simply stops listing a rule that is satisfied, which is why
 * the Flemish either/or is written as "stop listing once one route is
 * complete" and not as optional fields.
 */
export function applyParticulars(
  params: LeaseDocumentParams,
  values: Record<string, string>,
): LeaseDocumentParams {
  const next: LeaseDocumentParams = {
    ...params,
    landlord: { ...params.landlord },
    tenants: params.tenants.map((tenant) => ({ ...tenant })),
    premises: { ...params.premises },
    money: { ...params.money },
    clauseInputs: { ...params.clauseInputs },
    selectedClauseIds: [...params.selectedClauseIds],
  };

  for (const [key, raw] of Object.entries(values)) {
    if (typeof raw !== "string") continue;
    const value = raw.trim().slice(0, MAX_VALUE_LENGTH);
    if (value === "" && !isNoneAbleKey(key)) continue;
    const options = CHOICE_OPTIONS[key];
    if (options && !options.includes(value)) continue;

    switch (key) {
      case "premises.description":
        next.premises.description = value;
        continue;
      case "premises.permittedActivity":
        next.premises.permittedActivity = value;
        continue;
      case "premises.epcCertificateDate":
        next.premises.epcCertificateDate = value;
        continue;
      case "premises.epcIndex":
        next.premises.epcIndex = value;
        continue;
      case "premises.metersKind":
        next.premises.metersKind = value as
          | "individual"
          | "collective"
          | "mixed";
        continue;
      case "premises.meters":
        next.premises.meters = value;
        continue;
      case "money.referenceRent":
        next.money.referenceRent = value;
        continue;
      case "money.chargesType":
        next.money.chargesType = value as "fixed" | "provision";
        continue;
      case "money.chargesBreakdown":
        next.money.chargesBreakdown = value;
        continue;
      case "money.chargesAllocation":
        next.money.chargesAllocation = value;
        continue;
      case "money.chargesCommon":
        next.money.chargesCommon = value;
        continue;
      case "money.chargesPrivate":
        next.money.chargesPrivate = value;
        continue;
      case "money.quotities":
        next.money.quotities = value;
        continue;
      case "clause.inventoryExpertName":
        next.clauseInputs = {
          ...next.clauseInputs,
          inventoryExpertName: value,
        };
        continue;
      default:
        break;
    }

    const separator = key.lastIndexOf(".");
    if (separator <= 0) continue;
    const signerKey = key.slice(0, separator);
    const field = key.slice(separator + 1);
    if (!PARTY_FIELDS.has(field)) continue;
    const party =
      next.landlord.signerKey === signerKey
        ? next.landlord
        : next.tenants.find((tenant) => tenant.signerKey === signerKey);
    if (!party) continue;
    switch (field) {
      case "nationalRegister":
        party.nationalRegister = value;
        break;
      case "birthDate":
        party.birthDate = value;
        break;
      case "birthPlace":
        party.birthPlace = value;
        break;
      case "secondGivenName":
        party.secondGivenName = value;
        break;
      case "domicile":
        party.domicile = value;
        break;
      case "enterpriseNumber":
        party.enterpriseNumber = value;
        break;
      default:
        break;
    }
  }

  return next;
}
