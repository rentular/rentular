import { describe, it, expect } from "vitest";
import {
  LEASE_REGIONS,
  LEASE_TYPES,
  signerKeyFor,
  type LeaseDocumentParams,
  type LeaseMoney,
  type LeaseParty,
  type LeasePremises,
  type LeaseRegion,
  type LeaseType,
} from "../leaseDocumentTypes";
import {
  applyParticulars,
  depositCapMonths,
  listParticulars,
  type ParticularDescriptor,
} from "../leaseParticulars";

/** Every residential and student type, which is where the regional rules bite. */
const HOUSING_TYPES: LeaseType[] = [
  "residential_short",
  "residential_long",
  "residential_lifetime",
  "student",
];

function party(overrides: Partial<LeaseParty> = {}): LeaseParty {
  return {
    role: "tenant",
    signerKey: "tenant-0",
    firstName: "Sofie",
    lastName: "Peeters",
    secondGivenName: null,
    email: "sofie@example.com",
    addressLines: ["Dorpsstraat 4", "3000 Leuven"],
    domicile: null,
    nationalRegister: null,
    birthDate: null,
    birthPlace: null,
    companyName: null,
    enterpriseNumber: null,
    ...overrides,
  };
}

function landlordParty(overrides: Partial<LeaseParty> = {}): LeaseParty {
  return party({
    role: "landlord",
    signerKey: "landlord",
    firstName: "Jan",
    lastName: "Janssens",
    // The landlord of the fixtures is fully identified, so a test that wants to
    // look at one party's descriptors only sees the tenant's.
    secondGivenName: "Marie",
    domicile: "Kerkstraat 1, 3000 Leuven",
    nationalRegister: "85.07.30-123.45",
    birthDate: "1985-07-30",
    birthPlace: "Leuven",
    ...overrides,
  });
}

function premises(overrides: Partial<LeasePremises> = {}): LeasePremises {
  return {
    addressLines: ["Dorpsstraat 4", "3000 Leuven"],
    description: "Appartement met twee slaapkamers, badkamer, keuken en terras",
    permittedActivity: null,
    epcCertificateDate: "2023-05-01",
    epcIndex: "180",
    metersKind: "individual",
    meters: "EAN 541448820000000001",
    ...overrides,
  };
}

function money(overrides: Partial<LeaseMoney> = {}): LeaseMoney {
  return {
    monthlyRent: 850,
    monthlyCharges: 100,
    chargesType: "fixed",
    chargesBreakdown: "Gemeenschappelijke delen, lift, water",
    chargesAllocation: "Volgens de quotiteiten van de mede-eigendom",
    chargesCommon: "Lift en gemeenschappelijke delen, 60 EUR per maand",
    chargesPrivate: "Water, 40 EUR per maand",
    quotities: "45/1000",
    deposit: 1700,
    depositAccount: "BE68539007547034",
    paymentDay: 1,
    referenceRent: "820",
    ...overrides,
  };
}

function params(
  overrides: Partial<LeaseDocumentParams> = {},
): LeaseDocumentParams {
  return {
    region: "flanders",
    leaseType: "residential_long",
    language: "nl",
    landlord: landlordParty(),
    tenants: [party()],
    premises: premises(),
    money: money(),
    signingDate: "2026-01-15",
    startDate: "2026-02-01",
    endDate: null,
    documentDate: "2026-01-15",
    selectedClauseIds: [],
    clauseInputs: {},
    ...overrides,
  };
}

function keys(list: ParticularDescriptor[]): string[] {
  return list.map((d) => d.key);
}

function byKey(
  list: ParticularDescriptor[],
  key: string,
): ParticularDescriptor | undefined {
  return list.find((d) => d.key === key);
}

function requiredKeys(list: ParticularDescriptor[]): string[] {
  return list.filter((d) => d.required).map((d) => d.key);
}

/** A sample answer for a descriptor, good enough to satisfy the rule. */
function sampleAnswer(d: ParticularDescriptor): string {
  if (d.kind === "date") return "2024-01-01";
  if (d.kind === "choice") return (d.options ?? ["individual"])[0];
  return "antwoord";
}

/** Answer every required descriptor, repeatedly, until nothing is required. */
function answerUntilSatisfied(start: LeaseDocumentParams): {
  final: LeaseDocumentParams;
  rounds: number;
} {
  let current = start;
  for (let round = 1; round <= 6; round += 1) {
    const list = listParticulars(current);
    const outstanding = list.filter((d) => d.required);
    if (outstanding.length === 0) return { final: current, rounds: round };
    const values: Record<string, string> = {};
    for (const d of outstanding) values[d.key] = sampleAnswer(d);
    current = applyParticulars(current, values);
  }
  return { final: current, rounds: 7 };
}

describe("depositCapMonths", () => {
  it("caps a Flemish residential lease at three months and a Flemish student lease at two", () => {
    expect(depositCapMonths("flanders", "residential_long", "2026-01-15")).toBe(
      3,
    );
    expect(
      depositCapMonths("flanders", "residential_short", "2026-01-15"),
    ).toBe(3);
    expect(
      depositCapMonths("flanders", "residential_lifetime", "2026-01-15"),
    ).toBe(3);
    expect(depositCapMonths("flanders", "student", "2026-01-15")).toBe(2);
  });

  it("caps every Walloon residential and student lease at two months", () => {
    for (const leaseType of HOUSING_TYPES) {
      expect(depositCapMonths("wallonia", leaseType, "2026-01-15")).toBe(2);
    }
  });

  it("caps Brussels at two months from 1 November 2024 and at three before it", () => {
    for (const leaseType of HOUSING_TYPES) {
      expect(depositCapMonths("brussels", leaseType, "2024-11-01")).toBe(2);
      expect(depositCapMonths("brussels", leaseType, "2025-06-30")).toBe(2);
      expect(depositCapMonths("brussels", leaseType, "2024-10-31")).toBe(3);
    }
  });

  it("has no cap for a commercial lease in any region", () => {
    for (const region of LEASE_REGIONS) {
      expect(depositCapMonths(region, "commercial", "2026-01-15")).toBeNull();
    }
  });
});

describe("listParticulars, Flemish register number or birth data (art. 8)", () => {
  const flemish = (tenant: LeaseParty): ParticularDescriptor[] =>
    listParticulars(params({ region: "flanders", tenants: [tenant] }));

  it("asks nothing of a party who has a national register number", () => {
    const list = flemish(party({ nationalRegister: "02.03.14-456.78" }));
    expect(keys(list)).not.toContain("tenant-0.nationalRegister");
    expect(keys(list)).not.toContain("tenant-0.birthDate");
    expect(keys(list)).not.toContain("tenant-0.birthPlace");
  });

  it("asks nothing of a party who has both a birth date and a birth place", () => {
    const list = flemish(
      party({ birthDate: "2002-03-14", birthPlace: "Gent" }),
    );
    expect(keys(list)).not.toContain("tenant-0.nationalRegister");
    expect(keys(list)).not.toContain("tenant-0.birthDate");
    expect(keys(list)).not.toContain("tenant-0.birthPlace");
  });

  it("asks all three of a party with nothing on record, each required, each naming the other route", () => {
    const list = flemish(party());
    expect(byKey(list, "tenant-0.nationalRegister")).toMatchObject({
      required: true,
      requiredUnless: ["tenant-0.birthDate", "tenant-0.birthPlace"],
    });
    expect(byKey(list, "tenant-0.birthDate")).toMatchObject({
      required: true,
      requiredUnless: ["tenant-0.nationalRegister"],
    });
    expect(byKey(list, "tenant-0.birthPlace")).toMatchObject({
      required: true,
      requiredUnless: ["tenant-0.nationalRegister"],
    });
  });

  it("names only the still-unset keys of the other route", () => {
    const list = flemish(party({ birthDate: "2002-03-14" }));
    expect(keys(list)).not.toContain("tenant-0.birthDate");
    expect(byKey(list, "tenant-0.nationalRegister")).toMatchObject({
      required: true,
      requiredUnless: ["tenant-0.birthPlace"],
    });
    expect(byKey(list, "tenant-0.birthPlace")).toMatchObject({
      required: true,
      requiredUnless: ["tenant-0.nationalRegister"],
    });
  });

  it("closes the rule through either route, and the server gate is the second listing", () => {
    const base = params({ region: "flanders", tenants: [party()] });

    const viaRegister = applyParticulars(base, {
      "tenant-0.nationalRegister": "02.03.14-456.78",
    });
    expect(keys(listParticulars(viaRegister))).not.toContain(
      "tenant-0.nationalRegister",
    );
    expect(keys(listParticulars(viaRegister))).not.toContain(
      "tenant-0.birthDate",
    );
    expect(keys(listParticulars(viaRegister))).not.toContain(
      "tenant-0.birthPlace",
    );

    const viaBirth = applyParticulars(base, {
      "tenant-0.birthDate": "2002-03-14",
      "tenant-0.birthPlace": "Gent",
    });
    expect(keys(listParticulars(viaBirth))).not.toContain(
      "tenant-0.nationalRegister",
    );
    expect(keys(listParticulars(viaBirth))).not.toContain("tenant-0.birthDate");
    expect(keys(listParticulars(viaBirth))).not.toContain(
      "tenant-0.birthPlace",
    );

    const halfBirth = applyParticulars(base, {
      "tenant-0.birthDate": "2002-03-14",
    });
    expect(requiredKeys(listParticulars(halfBirth))).toEqual(
      expect.arrayContaining([
        "tenant-0.nationalRegister",
        "tenant-0.birthPlace",
      ]),
    );

    expect(requiredKeys(listParticulars(base))).toEqual(
      expect.arrayContaining([
        "tenant-0.nationalRegister",
        "tenant-0.birthDate",
        "tenant-0.birthPlace",
      ]),
    );
  });

  it("leaves requiredUnless null on every descriptor outside the Flemish either/or", () => {
    for (const region of LEASE_REGIONS) {
      for (const leaseType of LEASE_TYPES) {
        const list = listParticulars(
          params({
            region,
            leaseType,
            tenants: [party({ companyName: null })],
            premises: premises({
              description: null,
              permittedActivity: null,
              metersKind: null,
              meters: null,
              epcCertificateDate: null,
              epcIndex: null,
            }),
            money: money({
              chargesType: null,
              chargesBreakdown: null,
              chargesAllocation: null,
              chargesCommon: null,
              chargesPrivate: null,
              quotities: null,
              referenceRent: null,
            }),
          }),
        );
        for (const d of list) {
          const flemishEitherOr =
            region === "flanders" &&
            ["nationalRegister", "birthDate", "birthPlace"].includes(
              d.labelKey,
            );
          if (!flemishEitherOr) expect(d.requiredUnless).toBeNull();
        }
      }
    }
  });
});

describe("listParticulars, Wallonia", () => {
  it("keeps birth date and birth place required outright, with no alternative", () => {
    for (const leaseType of HOUSING_TYPES) {
      const list = listParticulars(
        params({ region: "wallonia", leaseType, tenants: [party()] }),
      );
      expect(byKey(list, "tenant-0.birthDate")).toMatchObject({
        required: true,
        requiredUnless: null,
      });
      expect(byKey(list, "tenant-0.birthPlace")).toMatchObject({
        required: true,
        requiredUnless: null,
      });
      expect(keys(list)).not.toContain("tenant-0.nationalRegister");
    }
  });

  it("requires the PEB certificate date and the performance index when unset", () => {
    const list = listParticulars(
      params({
        region: "wallonia",
        premises: premises({ epcCertificateDate: null, epcIndex: null }),
      }),
    );
    expect(byKey(list, "premises.epcCertificateDate")).toMatchObject({
      required: true,
      kind: "date",
    });
    expect(byKey(list, "premises.epcIndex")).toMatchObject({ required: true });
  });
});

describe("listParticulars, Brussels reference rent", () => {
  it("requires the reference rent on every residential and student type when unset", () => {
    for (const leaseType of HOUSING_TYPES) {
      const list = listParticulars(
        params({
          region: "brussels",
          leaseType,
          money: money({ referenceRent: null }),
        }),
      );
      expect(byKey(list, "money.referenceRent")).toMatchObject({
        required: true,
        labelKey: "referenceRent",
      });
    }
    const answered = listParticulars(params({ region: "brussels" }));
    expect(keys(answered)).not.toContain("money.referenceRent");
  });
});

describe("listParticulars, domicile", () => {
  it("asks each natural party in Flanders and Wallonia for a domicile, suggesting the stored address", () => {
    for (const region of ["flanders", "wallonia"] as LeaseRegion[]) {
      for (const leaseType of HOUSING_TYPES) {
        const list = listParticulars(
          params({ region, leaseType, tenants: [party()] }),
        );
        expect(byKey(list, "tenant-0.domicile")).toMatchObject({
          labelKey: "domicile",
          kind: "text",
          required: true,
          suggestion: "Dorpsstraat 4, 3000 Leuven",
        });
      }
    }
  });

  it("still asks a tenant with no correspondence address, with a null suggestion", () => {
    const list = listParticulars(
      params({ region: "flanders", tenants: [party({ addressLines: [] })] }),
    );
    expect(byKey(list, "tenant-0.domicile")).toMatchObject({
      required: true,
      suggestion: null,
    });
  });

  it("lists the domicile in Brussels but does not require it", () => {
    const list = listParticulars(
      params({ region: "brussels", tenants: [party()] }),
    );
    expect(byKey(list, "tenant-0.domicile")).toMatchObject({
      labelKey: "domicile",
      required: false,
    });
  });

  it("never fills a domicile from the correspondence address by itself", () => {
    const before = params({ region: "flanders", tenants: [party()] });
    const after = applyParticulars(before, {});
    expect(after.tenants[0].domicile).toBeNull();
  });

  it("asks a company party for its registered office instead", () => {
    const company = party({
      companyName: "Immo Peeters BV",
      firstName: "",
      lastName: "",
      enterpriseNumber: "0123.456.789",
    });
    expect(
      byKey(
        listParticulars(params({ region: "flanders", tenants: [company] })),
        "tenant-0.domicile",
      ),
    ).toMatchObject({ labelKey: "registeredOffice", required: true });
    expect(
      byKey(
        listParticulars(params({ region: "wallonia", tenants: [company] })),
        "tenant-0.domicile",
      ),
    ).toMatchObject({ labelKey: "registeredOffice", required: false });
    expect(
      byKey(
        listParticulars(
          params({
            region: "wallonia",
            tenants: [party({ ...company, enterpriseNumber: null })],
          }),
        ),
        "tenant-0.domicile",
      ),
    ).toMatchObject({ labelKey: "registeredOffice", required: true });
    expect(
      byKey(
        listParticulars(params({ region: "brussels", tenants: [company] })),
        "tenant-0.domicile",
      ),
    ).toMatchObject({ labelKey: "registeredOffice", required: false });
  });

  it("asks a company party for an enterprise number instead of the natural-person fields", () => {
    const company = party({
      companyName: "Immo Peeters BV",
      firstName: "",
      lastName: "",
    });
    const list = listParticulars(
      params({ region: "flanders", tenants: [company] }),
    );
    expect(byKey(list, "tenant-0.enterpriseNumber")).toMatchObject({
      required: true,
    });
    expect(keys(list)).not.toContain("tenant-0.nationalRegister");
    expect(keys(list)).not.toContain("tenant-0.birthDate");
    expect(keys(list)).not.toContain("tenant-0.secondGivenName");
  });
});

describe("listParticulars, the first two given names", () => {
  it("asks each natural party in Flanders and Wallonia, as text or an explicit none", () => {
    for (const region of ["flanders", "wallonia"] as LeaseRegion[]) {
      for (const leaseType of HOUSING_TYPES) {
        const list = listParticulars(
          params({ region, leaseType, tenants: [party()] }),
        );
        expect(byKey(list, "tenant-0.secondGivenName")).toMatchObject({
          kind: "text_or_none",
          required: true,
        });
      }
    }
  });

  it("stops asking once the landlord confirmed there is none, or gave one", () => {
    const none = listParticulars(
      params({ region: "flanders", tenants: [party({ secondGivenName: "" })] }),
    );
    expect(keys(none)).not.toContain("tenant-0.secondGivenName");
    const given = listParticulars(
      params({
        region: "flanders",
        tenants: [party({ secondGivenName: "Elise" })],
      }),
    );
    expect(keys(given)).not.toContain("tenant-0.secondGivenName");
  });

  it("does not ask in Brussels", () => {
    const list = listParticulars(
      params({ region: "brussels", tenants: [party()] }),
    );
    expect(keys(list)).not.toContain("tenant-0.secondGivenName");
  });
});

describe("listParticulars, meters", () => {
  it("asks Wallonia for the meter arrangement and never for the meter numbers", () => {
    for (const leaseType of HOUSING_TYPES) {
      const list = listParticulars(
        params({
          region: "wallonia",
          leaseType,
          premises: premises({ metersKind: null, meters: null }),
        }),
      );
      expect(byKey(list, "premises.metersKind")).toMatchObject({
        required: true,
        kind: "choice",
        options: ["individual", "collective", "mixed"],
      });
      expect(keys(list)).not.toContain("premises.meters");
    }
  });

  it("asks Brussels for the arrangement, then conditionally for the numbers and EAN codes", () => {
    const unknown = listParticulars(
      params({
        region: "brussels",
        premises: premises({ metersKind: null, meters: null }),
      }),
    );
    expect(byKey(unknown, "premises.metersKind")).toMatchObject({
      required: true,
      options: ["individual", "collective", "mixed"],
    });
    expect(byKey(unknown, "premises.meters")).toMatchObject({
      required: false,
      requiredWhen: {
        key: "premises.metersKind",
        values: ["individual", "mixed"],
      },
    });

    for (const metersKind of ["individual", "mixed"] as const) {
      const list = listParticulars(
        params({
          region: "brussels",
          premises: premises({ metersKind, meters: null }),
        }),
      );
      expect(byKey(list, "premises.meters")).toMatchObject({ required: true });
    }

    const collective = listParticulars(
      params({
        region: "brussels",
        premises: premises({ metersKind: "collective", meters: null }),
      }),
    );
    expect(keys(collective)).not.toContain("premises.meters");
  });

  it("asks Flanders for neither", () => {
    for (const leaseType of HOUSING_TYPES) {
      const list = listParticulars(
        params({
          region: "flanders",
          leaseType,
          premises: premises({ metersKind: null, meters: null }),
        }),
      );
      expect(keys(list)).not.toContain("premises.metersKind");
      expect(keys(list)).not.toContain("premises.meters");
    }
  });
});

describe("listParticulars, the billing method", () => {
  it("asks it in all three regions on every residential and student lease that has charges", () => {
    for (const region of LEASE_REGIONS) {
      for (const leaseType of HOUSING_TYPES) {
        if (region === "flanders" && leaseType === "student") continue;
        const list = listParticulars(
          params({ region, leaseType, money: money({ chargesType: null }) }),
        );
        expect(byKey(list, "money.chargesType")).toMatchObject({
          labelKey: "chargesType",
          kind: "choice",
          options: ["fixed", "provision"],
          required: true,
          suggestion: null,
        });
      }
    }
  });

  it("does not ask it when there are no charges", () => {
    for (const region of LEASE_REGIONS) {
      const list = listParticulars(
        params({
          region,
          money: money({ monthlyCharges: 0, chargesType: null }),
        }),
      );
      expect(keys(list)).not.toContain("money.chargesType");
    }
  });

  it("asks no charges descriptor at all on a Flemish student lease", () => {
    for (const monthlyCharges of [0, 150]) {
      const list = listParticulars(
        params({
          region: "flanders",
          leaseType: "student",
          money: money({
            monthlyCharges,
            chargesType: null,
            chargesBreakdown: null,
            chargesAllocation: null,
            chargesCommon: null,
            chargesPrivate: null,
            quotities: null,
          }),
        }),
      );
      expect(keys(list).filter((k) => k.startsWith("money.charges"))).toEqual(
        [],
      );
      expect(keys(list)).not.toContain("money.quotities");
    }
  });

  it("never reads the billing method from the lease record, whichever way the column reads", () => {
    // The loader of plan 07 builds params this way: charges_type is NOT NULL with
    // default "fixed" and nothing ever wrote it, so it is not evidence of anything.
    const paramsFromLeaseRow = (
      row: { chargesType: "fixed" | "provision"; monthlyCharges: string },
      region: LeaseRegion,
    ): LeaseDocumentParams =>
      params({
        region,
        money: money({
          monthlyCharges: Number(row.monthlyCharges),
          chargesType: null,
          chargesBreakdown: null,
          chargesAllocation: null,
          chargesCommon: null,
          chargesPrivate: null,
        }),
      });

    for (const row of [
      { chargesType: "fixed" as const, monthlyCharges: "100.00" },
      { chargesType: "provision" as const, monthlyCharges: "100.00" },
    ]) {
      for (const region of LEASE_REGIONS) {
        const descriptor = byKey(
          listParticulars(paramsFromLeaseRow(row, region)),
          "money.chargesType",
        );
        expect(descriptor).toMatchObject({ required: true, suggestion: null });
      }
    }

    // The opposite direction: once the answer is on the params object, the
    // question is gone. That is the state the loader must never produce itself.
    for (const region of LEASE_REGIONS) {
      const list = listParticulars(
        params({ region, money: money({ chargesType: "fixed" }) }),
      );
      expect(keys(list)).not.toContain("money.chargesType");
    }
  });
});

describe("listParticulars, charges in Brussels", () => {
  it("asks for the list and, with a provision, for the calculation method", () => {
    const list = listParticulars(
      params({
        region: "brussels",
        money: money({
          chargesBreakdown: null,
          chargesAllocation: null,
          chargesType: "provision",
        }),
      }),
    );
    expect(byKey(list, "money.chargesBreakdown")).toMatchObject({
      required: true,
    });
    expect(byKey(list, "money.chargesAllocation")).toMatchObject({
      required: true,
    });
  });

  it("makes the calculation method conditional while the billing method is unanswered", () => {
    const list = listParticulars(
      params({
        region: "brussels",
        money: money({
          chargesBreakdown: null,
          chargesAllocation: null,
          chargesType: null,
        }),
      }),
    );
    expect(byKey(list, "money.chargesAllocation")).toMatchObject({
      required: false,
      requiredWhen: { key: "money.chargesType", values: ["provision"] },
    });
  });

  it("asks for the quotities on every Brussels residential and student lease, charges or not", () => {
    for (const leaseType of HOUSING_TYPES) {
      for (const monthlyCharges of [0, 100]) {
        const list = listParticulars(
          params({
            region: "brussels",
            leaseType,
            money: money({ monthlyCharges, quotities: null }),
          }),
        );
        expect(byKey(list, "money.quotities")).toMatchObject({
          labelKey: "quotities",
          kind: "text_or_none",
          required: true,
        });
      }
    }
  });

  it("stops asking for the quotities after either answer", () => {
    for (const quotities of ["45/1000", ""]) {
      const list = listParticulars(
        params({ region: "brussels", money: money({ quotities }) }),
      );
      expect(keys(list)).not.toContain("money.quotities");
    }
  });

  it("never asks Flanders or Wallonia for the quotities", () => {
    for (const region of ["flanders", "wallonia"] as LeaseRegion[]) {
      for (const leaseType of HOUSING_TYPES) {
        const list = listParticulars(
          params({ region, leaseType, money: money({ quotities: null }) }),
        );
        expect(keys(list)).not.toContain("money.quotities");
      }
    }
  });
});

describe("listParticulars, charges in Wallonia", () => {
  it("asks for the common and the private charges as two separate items", () => {
    const list = listParticulars(
      params({
        region: "wallonia",
        money: money({ chargesCommon: null, chargesPrivate: null }),
      }),
    );
    expect(byKey(list, "money.chargesCommon")).toMatchObject({
      labelKey: "chargesCommon",
      kind: "text_or_none",
      required: true,
    });
    expect(byKey(list, "money.chargesPrivate")).toMatchObject({
      labelKey: "chargesPrivate",
      kind: "text_or_none",
      required: true,
    });
    expect(keys(list)).not.toContain("money.chargesBreakdown");
  });

  it("asks both again when both were answered none while the lease charges something", () => {
    const list = listParticulars(
      params({
        region: "wallonia",
        money: money({
          chargesCommon: "",
          chargesPrivate: "",
          monthlyCharges: 100,
        }),
      }),
    );
    expect(byKey(list, "money.chargesCommon")).toMatchObject({
      required: true,
    });
    expect(byKey(list, "money.chargesPrivate")).toMatchObject({
      required: true,
    });
  });

  it("accepts one of the two answered none", () => {
    const list = listParticulars(
      params({
        region: "wallonia",
        money: money({ chargesCommon: "Lift, 60 EUR", chargesPrivate: "" }),
      }),
    );
    expect(keys(list)).not.toContain("money.chargesCommon");
    expect(keys(list)).not.toContain("money.chargesPrivate");
  });

  it("follows the Brussels rule for the calculation method", () => {
    const provision = listParticulars(
      params({
        region: "wallonia",
        money: money({ chargesAllocation: null, chargesType: "provision" }),
      }),
    );
    expect(byKey(provision, "money.chargesAllocation")).toMatchObject({
      required: true,
    });
    const unknown = listParticulars(
      params({
        region: "wallonia",
        money: money({ chargesAllocation: null, chargesType: null }),
      }),
    );
    expect(byKey(unknown, "money.chargesAllocation")).toMatchObject({
      required: false,
      requiredWhen: { key: "money.chargesType", values: ["provision"] },
    });
  });
});

describe("listParticulars, charges in Flanders", () => {
  it("asks for the billing method on the three residential types and nothing else about charges", () => {
    for (const leaseType of [
      "residential_short",
      "residential_long",
      "residential_lifetime",
    ] as LeaseType[]) {
      const list = listParticulars(
        params({
          region: "flanders",
          leaseType,
          money: money({
            chargesType: null,
            chargesBreakdown: null,
            chargesAllocation: null,
            chargesCommon: null,
            chargesPrivate: null,
            quotities: null,
          }),
        }),
      );
      expect(keys(list)).toContain("money.chargesType");
      expect(keys(list)).not.toContain("money.chargesBreakdown");
      expect(keys(list)).not.toContain("money.chargesAllocation");
      expect(keys(list)).not.toContain("money.chargesCommon");
      expect(keys(list)).not.toContain("money.chargesPrivate");
      expect(keys(list)).not.toContain("money.quotities");
    }
  });
});

describe("listParticulars, commercial leases", () => {
  it("asks only for the description, the permitted activity and a company's enterprise number", () => {
    for (const region of LEASE_REGIONS) {
      const list = listParticulars(
        params({
          region,
          leaseType: "commercial",
          premises: premises({
            description: null,
            permittedActivity: null,
            metersKind: null,
            meters: null,
            epcCertificateDate: null,
            epcIndex: null,
          }),
          money: money({
            chargesType: null,
            chargesBreakdown: null,
            chargesAllocation: null,
            chargesCommon: null,
            chargesPrivate: null,
            quotities: null,
            referenceRent: null,
          }),
          tenants: [
            party({
              companyName: "Bakkerij Peeters BV",
              firstName: "",
              lastName: "",
            }),
          ],
        }),
      );
      expect(keys(list).sort()).toEqual(
        [
          "premises.description",
          "premises.permittedActivity",
          "tenant-0.enterpriseNumber",
        ].sort(),
      );
    }
  });
});

describe("listParticulars, the premises description", () => {
  it("is required in every region and type when unset, with the permitted activity on top for commercial", () => {
    for (const region of LEASE_REGIONS) {
      for (const leaseType of LEASE_TYPES) {
        const list = listParticulars(
          params({
            region,
            leaseType,
            premises: premises({ description: null, permittedActivity: null }),
          }),
        );
        expect(byKey(list, "premises.description")).toMatchObject({
          labelKey: "premisesDescription",
          required: true,
        });
        if (leaseType === "commercial") {
          expect(byKey(list, "premises.permittedActivity")).toMatchObject({
            required: true,
          });
        } else {
          expect(keys(list)).not.toContain("premises.permittedActivity");
        }
      }
    }
  });
});

describe("listParticulars, the inventory expert name", () => {
  it("is required exactly when the clause is selected and the input is unset", () => {
    const withClause = listParticulars(
      params({
        selectedClauseIds: ["inventory_fixed_expert"],
        clauseInputs: {},
      }),
    );
    expect(byKey(withClause, "clause.inventoryExpertName")).toMatchObject({
      labelKey: "inventoryExpertName",
      required: true,
    });

    const answered = listParticulars(
      params({
        selectedClauseIds: ["inventory_fixed_expert"],
        clauseInputs: { inventoryExpertName: "Landmeter Devos" },
      }),
    );
    expect(keys(answered)).not.toContain("clause.inventoryExpertName");

    const notSelected = listParticulars(
      params({ selectedClauseIds: ["house_rules"] }),
    );
    expect(keys(notSelected)).not.toContain("clause.inventoryExpertName");
  });
});

describe("applyParticulars", () => {
  it("applies known keys, ignores unknown ones, trims and caps at 500 characters", () => {
    const before = params({
      premises: premises({ description: null }),
      tenants: [party()],
    });
    const after = applyParticulars(before, {
      "premises.description": "  Twee slaapkamers  ",
      "tenant-0.domicile": "x".repeat(600),
      "nonsense.key": "ignored",
    });
    expect(after.premises.description).toBe("Twee slaapkamers");
    expect(after.tenants[0].domicile).toHaveLength(500);
    expect(after).not.toHaveProperty("nonsense.key");
  });

  it("never mutates its input", () => {
    const before = params({
      premises: premises({ description: null }),
      tenants: [party()],
    });
    const snapshot = JSON.stringify(before);
    applyParticulars(before, {
      "premises.description": "Nieuw",
      "tenant-0.secondGivenName": "Elise",
      "money.chargesType": "provision",
    });
    expect(JSON.stringify(before)).toBe(snapshot);
  });

  it("ignores a choice value that is not one of its options", () => {
    const before = params({
      premises: premises({ metersKind: null }),
      money: money({ chargesType: null }),
    });
    const after = applyParticulars(before, {
      "premises.metersKind": "sometimes",
      "money.chargesType": "guesswork",
    });
    expect(after.premises.metersKind).toBeNull();
    expect(after.money.chargesType).toBeNull();
  });

  it("ignores an empty string everywhere except the four text_or_none keys", () => {
    const before = params({
      premises: premises({ description: null }),
      money: money({
        chargesCommon: null,
        chargesPrivate: null,
        quotities: null,
      }),
      tenants: [party()],
    });
    const after = applyParticulars(before, {
      "premises.description": "   ",
      "tenant-0.secondGivenName": "",
      "money.chargesCommon": "",
      "money.chargesPrivate": "",
      "money.quotities": "",
    });
    expect(after.premises.description).toBeNull();
    expect(after.tenants[0].secondGivenName).toBe("");
    expect(after.money.chargesCommon).toBe("");
    expect(after.money.chargesPrivate).toBe("");
    expect(after.money.quotities).toBe("");
  });

  it("never applies a suggestion of its own", () => {
    const before = params({ region: "flanders", tenants: [party()] });
    const suggested = byKey(
      listParticulars(before),
      "tenant-0.domicile",
    )?.suggestion;
    expect(suggested).toBe("Dorpsstraat 4, 3000 Leuven");
    expect(applyParticulars(before, {}).tenants[0].domicile).toBeNull();
  });

  it("stores the clause input and the landlord's own answers", () => {
    const before = params({ selectedClauseIds: ["inventory_fixed_expert"] });
    const after = applyParticulars(before, {
      "clause.inventoryExpertName": "Landmeter Devos",
      "landlord.domicile": "Kerkstraat 1, 3000 Leuven",
    });
    expect(after.clauseInputs.inventoryExpertName).toBe("Landmeter Devos");
    expect(after.landlord.domicile).toBe("Kerkstraat 1, 3000 Leuven");
  });
});

describe("listParticulars converges", () => {
  it("leaves nothing required once every required descriptor is answered, in all 12 housing pairs", () => {
    for (const region of LEASE_REGIONS) {
      for (const leaseType of HOUSING_TYPES) {
        const start = params({
          region,
          leaseType,
          landlord: landlordParty({ secondGivenName: null, domicile: null }),
          tenants: [
            party(),
            party({ signerKey: signerKeyFor("tenant", 1), firstName: "Tom" }),
          ],
          premises: premises({
            description: null,
            metersKind: null,
            meters: null,
            epcCertificateDate: null,
            epcIndex: null,
          }),
          money: money({
            chargesType: null,
            chargesBreakdown: null,
            chargesAllocation: null,
            chargesCommon: null,
            chargesPrivate: null,
            quotities: null,
            referenceRent: null,
          }),
          selectedClauseIds: ["inventory_fixed_expert"],
          clauseInputs: {},
        });
        const { final, rounds } = answerUntilSatisfied(start);
        expect(rounds).toBeLessThanOrEqual(6);
        expect(requiredKeys(listParticulars(final))).toEqual([]);
      }
    }
  });
});
