import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "fs";
import { join } from "path";

// process.cwd() is apps/api when run via pnpm --filter=api
const MESSAGES_DIR = join(process.cwd(), "../web/messages");
const LOCALES = ["en", "nl", "fr", "de"] as const;

function loadMessages(locale: string): Record<string, unknown> {
  const raw = readFileSync(join(MESSAGES_DIR, locale, "common.json"), "utf-8");
  return JSON.parse(raw);
}

function flattenKeys(obj: Record<string, unknown>, prefix = ""): string[] {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "object" && v !== null && !Array.isArray(v)) {
      keys.push(...flattenKeys(v as Record<string, unknown>, key));
    } else {
      keys.push(key);
    }
  }
  return keys.sort();
}

describe("i18n completeness: communications keys (I18N-02)", () => {
  const messagesByLocale = Object.fromEntries(
    LOCALES.map((l) => [l, loadMessages(l)]),
  );
  const keysByLocale = Object.fromEntries(
    Object.entries(messagesByLocale).map(([l, m]) => [l, flattenKeys(m)]),
  );

  // Use English as the reference set
  const enKeys = keysByLocale.en;

  it("should have communications.* keys in all 4 locales", () => {
    for (const locale of LOCALES) {
      const commKeys = keysByLocale[locale].filter((k) => k.startsWith("communications"));
      expect(commKeys.length, `${locale} should have communications keys`).toBeGreaterThan(0);
    }
  });

  it("should have the same communications.* keys across all locales", () => {
    const enComm = enKeys.filter((k) => k.startsWith("communications"));
    for (const locale of ["nl", "fr", "de"] as const) {
      const localeComm = keysByLocale[locale].filter((k) => k.startsWith("communications"));
      const missingInLocale = enComm.filter((k) => !localeComm.includes(k));
      const extraInLocale = localeComm.filter((k) => !enComm.includes(k));
      expect(missingInLocale, `${locale} missing keys vs en`).toEqual([]);
      expect(extraInLocale, `${locale} extra keys vs en`).toEqual([]);
    }
  });

  it("should have matching top-level key count across all locales", () => {
    for (const locale of ["nl", "fr", "de"] as const) {
      const missing = enKeys.filter((k) => !keysByLocale[locale].includes(k));
      expect(missing, `${locale} missing keys vs en`).toEqual([]);
    }
  });
});

describe("i18n completeness: bankConnections keys (BANK-I18N)", () => {
  const messagesByLocale = Object.fromEntries(
    LOCALES.map((l) => [l, loadMessages(l)]),
  );
  const keysByLocale = Object.fromEntries(
    Object.entries(messagesByLocale).map(([l, m]) => [l, flattenKeys(m)]),
  );

  it("has bankConnections.* keys in all 4 locales", () => {
    for (const locale of LOCALES) {
      const keys = keysByLocale[locale].filter((k) => k.startsWith("bankConnections"));
      expect(keys.length, `${locale} should have bankConnections keys`).toBeGreaterThan(0);
    }
  });

  it("has the same bankConnections.* keys across all locales", () => {
    const enKeys = keysByLocale.en.filter((k) => k.startsWith("bankConnections"));
    for (const locale of ["nl", "fr", "de"] as const) {
      const localeKeys = keysByLocale[locale].filter((k) => k.startsWith("bankConnections"));
      const missing = enKeys.filter((k) => !localeKeys.includes(k));
      const extra = localeKeys.filter((k) => !enKeys.includes(k));
      expect(missing, `${locale} missing bankConnections keys vs en`).toEqual([]);
      expect(extra, `${locale} extra bankConnections keys vs en`).toEqual([]);
    }
  });

  it("has the renewal email template keys in all 4 locales", () => {
    const required = [
      "bankConnections.email.renewalWarning.subject7Day",
      "bankConnections.email.renewalWarning.subject1Day",
      "bankConnections.email.renewalWarning.body7Day",
      "bankConnections.email.renewalWarning.body1Day",
    ];
    for (const locale of LOCALES) {
      for (const key of required) {
        expect(keysByLocale[locale], `${locale} missing ${key}`).toContain(key);
      }
    }
  });

  it("has nav.bankConnections in all 4 locales", () => {
    for (const locale of LOCALES) {
      expect(keysByLocale[locale]).toContain("nav.bankConnections");
    }
  });
});

describe("i18n copy for billing and bank tracking (BILL-05)", () => {
  const messagesByLocale = Object.fromEntries(
    LOCALES.map((l) => [l, loadMessages(l)]),
  ) as Record<string, Record<string, unknown>>;

  // The VAT phrase each locale is expected to use for the bank tracking price.
  const EXCL_VAT: Record<string, string> = {
    en: "excl. VAT",
    nl: "excl. btw",
    fr: "hors TVA",
    de: "zzgl. MwSt.",
  };

  // The three places that quote the bank tracking price.
  const PRICED_KEYS = [
    "terms.bankConnectionsClause",
    "bankConnections.pricingDisclosure",
    "marketing.pricingBankNote",
  ];

  // The wording from before Rentular billed bank tracking itself.
  const STALE_BILLING =
    /receives no portion|up to \u20ac4|\u20ac4 per|tot \u20ac4|jusqu'\u00e0 4|bis zu 4/i;

  // U+2013 (en dash) and U+2014 (em dash) are not allowed in product copy.
  const DASHES = /[\u2013\u2014]/;

  function getString(locale: string, path: string): string {
    const value = path
      .split(".")
      .reduce<unknown>(
        (node, part) => (node as Record<string, unknown> | undefined)?.[part],
        messagesByLocale[locale] as unknown,
      );
    expect(typeof value, `${locale} ${path} should be a string`).toBe("string");
    return value as string;
  }

  function flattenEntries(
    obj: Record<string, unknown>,
    prefix = "",
  ): Array<[string, string]> {
    const entries: Array<[string, string]> = [];
    for (const [k, v] of Object.entries(obj)) {
      const key = prefix ? `${prefix}.${k}` : k;
      if (typeof v === "object" && v !== null && !Array.isArray(v)) {
        entries.push(...flattenEntries(v as Record<string, unknown>, key));
      } else if (typeof v === "string") {
        entries.push([key, v]);
      }
    }
    return entries;
  }

  function bankConnectionsEntries(locale: string): Map<string, string> {
    const ns = messagesByLocale[locale].bankConnections as Record<string, unknown>;
    return new Map(flattenEntries(ns));
  }

  it("quotes 5 euro and the local VAT phrase in all 4 locales", () => {
    for (const locale of LOCALES) {
      for (const path of PRICED_KEYS) {
        const value = getString(locale, path);
        expect(value, `${locale} ${path} should name the amount`).toContain("5");
        expect(value, `${locale} ${path} should name the VAT phrase`).toContain(
          EXCL_VAT[locale],
        );
      }
    }
  });

  it("no longer says the provider bills up to 4 euro directly", () => {
    for (const locale of LOCALES) {
      for (const path of PRICED_KEYS) {
        expect(
          STALE_BILLING.test(getString(locale, path)),
          `${locale} ${path} still carries the old billing wording`,
        ).toBe(false);
      }
    }
  });

  it("has a distinct wording per locale for each priced key", () => {
    for (const path of PRICED_KEYS) {
      const values = LOCALES.map((l) => getString(l, path));
      expect(new Set(values).size, `${path} is not translated in every locale`).toBe(
        LOCALES.length,
      );
    }
  });

  it("has the bank connection notices translated in nl, fr and de", () => {
    for (const path of ["bankConnections.pricingDisclosure", "bankConnections.tosNotice"]) {
      const en = getString("en", path);
      for (const locale of ["nl", "fr", "de"]) {
        expect(getString(locale, path), `${locale} ${path} is still English`).not.toBe(en);
      }
    }
  });

  it("names the 50 SMS per month limit in all 4 locales", () => {
    for (const locale of LOCALES) {
      expect(
        getString(locale, "marketing.pricingSmsNote"),
        `${locale} marketing.pricingSmsNote should name the limit`,
      ).toContain("50");
    }
  });

  it("uses no en dash or em dash in the bank tracking and pricing copy", () => {
    for (const locale of LOCALES) {
      const checked: Array<[string, string]> = [
        ["terms.bankConnectionsClause", getString(locale, "terms.bankConnectionsClause")],
        ...[...bankConnectionsEntries(locale)].map(
          ([k, v]) => [`bankConnections.${k}`, v] as [string, string],
        ),
        ...flattenEntries(
          messagesByLocale[locale].marketing as Record<string, unknown>,
          "marketing",
        ).filter(([k]) => k.startsWith("marketing.pricing")),
      ];
      for (const [key, value] of checked) {
        expect(DASHES.test(value), `${locale} ${key} contains a dash character`).toBe(
          false,
        );
      }
    }
  });

  it("leaves at most 4 bankConnections values untranslated per locale", () => {
    const en = bankConnectionsEntries("en");
    for (const locale of ["nl", "fr", "de"]) {
      const localeEntries = bankConnectionsEntries(locale);
      const identical = [...en.entries()]
        .filter(([key, value]) => localeEntries.get(key) === value)
        .map(([key]) => key);
      expect(
        identical.length,
        `${locale} still matches en for: ${identical.join(", ")}`,
      ).toBeLessThanOrEqual(4);
    }
  });
});

describe("billing namespace (BILL-01 UI)", () => {
  const messagesByLocale = Object.fromEntries(
    LOCALES.map((l) => [l, loadMessages(l)]),
  ) as Record<string, Record<string, unknown>>;

  // U+2013 (en dash) and U+2014 (em dash) are not allowed in product copy.
  const DASHES = /[\u2013\u2014]/;

  // The keys the billing card needs, plus the hint strings the limit prompts use.
  const REQUIRED_KEYS = [
    "tab",
    "title",
    "description",
    "planFree",
    "planOnbeperkt",
    "planExempt",
    "planSelfHosted",
    "priceOnbeperkt",
    "vatNote",
    "propertiesUsage",
    "propertiesUnlimited",
    "smsUsage",
    "smsNotIncluded",
    "bankTracking",
    "bankTrackingNone",
    "upgrade",
    "manage",
    "cancel",
    "resume",
    "cancelConfirm",
    "cancelScheduled",
    "renewsOn",
    "statusPastDue",
    "checkoutSuccess",
    "checkoutCancelled",
    "errorGeneric",
    "loading",
    "propertyLimitTitle",
    "propertyLimitBody",
    "propertyLimitCta",
    "smsChannelHint",
    "smsLimitHint",
    "smsPlanRequired",
    "bankTrackingPaywallTitle",
    "bankTrackingPaywallBody",
    "bankTrackingContinue",
    "bankTrackingReady",
    "bankTrackingWaiting",
    "importSkippedPlanLimit",
  ];

  function billingNamespace(locale: string): Record<string, string> {
    const ns = messagesByLocale[locale].billing;
    expect(typeof ns, `${locale} should have a billing namespace`).toBe("object");
    return ns as Record<string, string>;
  }

  it("has every billing.* key in all 4 locales", () => {
    for (const locale of LOCALES) {
      const ns = billingNamespace(locale);
      for (const key of REQUIRED_KEYS) {
        expect(typeof ns[key], `${locale} billing.${key} should be a string`).toBe(
          "string",
        );
        expect(ns[key].trim(), `${locale} billing.${key} should not be empty`).not.toBe(
          "",
        );
      }
    }
  });

  it("has the same billing.* key set in all 4 locales", () => {
    const enKeys = Object.keys(billingNamespace("en")).sort();
    for (const locale of ["nl", "fr", "de"] as const) {
      expect(Object.keys(billingNamespace(locale)).sort(), `${locale} vs en`).toEqual(
        enKeys,
      );
    }
  });

  it("has settings.billingTab in all 4 locales", () => {
    for (const locale of LOCALES) {
      const settings = messagesByLocale[locale].settings as Record<string, unknown>;
      expect(typeof settings.billingTab, `${locale} settings.billingTab`).toBe("string");
    }
  });

  it("uses no en dash or em dash in any billing.* value", () => {
    for (const locale of LOCALES) {
      const ns = billingNamespace(locale);
      for (const [key, value] of Object.entries(ns)) {
        expect(DASHES.test(value), `${locale} billing.${key} contains a dash`).toBe(
          false,
        );
      }
    }
  });

  it("translates the long billing copy in nl, fr and de", () => {
    const translated = ["description", "propertyLimitBody", "bankTrackingPaywallBody"];
    const en = billingNamespace("en");
    for (const key of translated) {
      for (const locale of ["nl", "fr", "de"] as const) {
        expect(
          billingNamespace(locale)[key],
          `${locale} billing.${key} is still English`,
        ).not.toBe(en[key]);
      }
    }
  });

  it("keeps the placeholders of every billing.* value aligned with en", () => {
    const placeholders = (value: string) =>
      (value.match(/\{[a-zA-Z]+\}/g) ?? []).sort();
    const en = billingNamespace("en");
    for (const locale of ["nl", "fr", "de"] as const) {
      const ns = billingNamespace(locale);
      for (const key of REQUIRED_KEYS) {
        expect(
          placeholders(ns[key]),
          `${locale} billing.${key} placeholders differ from en`,
        ).toEqual(placeholders(en[key]));
      }
    }
  });

  it("quotes the locked bank tracking price in the nl paywall copy", () => {
    expect(billingNamespace("nl").bankTrackingPaywallBody).toContain(
      "5 euro per opgevolgd rekeningnummer per maand, excl. btw",
    );
  });
});

describe("signing catalogue (phase 14)", () => {
  const messagesByLocale = Object.fromEntries(
    LOCALES.map((l) => [l, loadMessages(l)]),
  ) as Record<string, Record<string, unknown>>;

  /**
   * Key and value pairs, flattened to dotted paths. The sibling helper
   * flattenKeys drops the values, which these assertions need.
   */
  function flattenEntries(
    obj: Record<string, unknown>,
    prefix = "",
  ): Array<[string, string]> {
    const entries: Array<[string, string]> = [];
    for (const [k, v] of Object.entries(obj)) {
      const key = prefix ? `${prefix}.${k}` : k;
      if (typeof v === "object" && v !== null && !Array.isArray(v)) {
        entries.push(...flattenEntries(v as Record<string, unknown>, key));
      } else if (typeof v === "string") {
        entries.push([key, v]);
      }
    }
    return entries;
  }

  function signingEntries(locale: string): Map<string, string> {
    const ns = messagesByLocale[locale].signing;
    expect(typeof ns, `${locale} should have a signing namespace`).toBe(
      "object",
    );
    return new Map(flattenEntries(ns as Record<string, unknown>, "signing"));
  }

  function wholeCatalogueEntries(locale: string): Array<[string, string]> {
    return flattenEntries(messagesByLocale[locale]);
  }

  /**
   * Keys that may legitimately read the same in a locale as in English.
   * Every entry needs its own reason: mistranslating a string to satisfy the
   * parity assertion is not an acceptable fix.
   */
  const SAME_AS_EN_ALLOWLIST: Array<{
    key: string;
    locales: string[];
    why: string;
  }> = [
    {
      key: "signing.send.meterName",
      locales: ["nl"],
      // "Meter" is the correct Dutch word for a meter, so nl matches en here.
      why: "Meter is the correct Dutch word",
    },
  ];

  /** Brand names and tokens that carry no translatable content. */
  const BRAND_TOKENS = ["Holosign", "PDF", "hsk_live_"];

  /** A value is skipped by rule when nothing translatable is left in it. */
  function isTokenOnly(value: string): boolean {
    let rest = value;
    for (const token of BRAND_TOKENS) rest = rest.split(token).join(" ");
    return !/\p{L}/u.test(rest);
  }

  // Built from escapes so this test file itself carries neither character.
  const DASHES = /[\u2014\u2013]/;

  const BANNED_WORDING =
    /qualified|gekwalificeerd|qualifi[ée]e?|qualifizierte[sr]?|qualifiziert|\bQES\b/i;

  /** Nothing is exempt from the banned-wording rule, and nothing should be. */
  const BANNED_WORDING_ALLOWLIST: string[] = [];

  /**
   * The lease, key receipt, signature page and signing text modules. These are
   * the surfaces SIG-08 covers beside the catalogues. Matching zero files is a
   * pass: the modules arrive later in the phase.
   */
  const TEXT_SOURCE_DIRS = ["src/services", "src/lib"];
  const TEXT_SOURCE_PREFIXES = [
    "lease",
    "studentLease",
    "commercialLease",
    "keyReceipt",
    "signaturePage",
    "signing",
  ];

  function textSourceFiles(): string[] {
    const found: string[] = [];
    for (const dir of TEXT_SOURCE_DIRS) {
      const abs = join(process.cwd(), dir);
      if (!existsSync(abs)) continue;
      for (const name of readdirSync(abs)) {
        if (name === "__tests__") continue;
        const file = join(abs, name);
        if (!statSync(file).isFile()) continue;
        if (!TEXT_SOURCE_PREFIXES.some((p) => name.startsWith(p))) continue;
        found.push(file);
      }
    }
    return found;
  }

  it("has the same non-empty signing.* key set in all 4 locales", () => {
    const enKeys = [...signingEntries("en").keys()].sort();
    expect(enKeys.length, "en should have signing keys").toBeGreaterThan(0);
    for (const locale of ["nl", "fr", "de"] as const) {
      expect(
        [...signingEntries(locale).keys()].sort(),
        `${locale} vs en`,
      ).toEqual(enKeys);
    }
    for (const locale of LOCALES) {
      const settings = messagesByLocale[locale].settings as Record<
        string,
        unknown
      >;
      expect(typeof settings.signingTab, `${locale} settings.signingTab`).toBe(
        "string",
      );
    }
  });

  it("leaves no signing.* value untranslated in nl, fr or de", () => {
    const en = signingEntries("en");
    for (const locale of ["nl", "fr", "de"] as const) {
      const localeEntries = signingEntries(locale);
      const untranslated = [...en.entries()]
        .filter(([key, value]) => {
          if (localeEntries.get(key) !== value) return false;
          if (isTokenOnly(value)) return false;
          return !SAME_AS_EN_ALLOWLIST.some(
            (a) => a.key === key && a.locales.includes(locale),
          );
        })
        .map(([key]) => key);
      expect(
        untranslated,
        `${locale} still matches en for these signing keys`,
      ).toEqual([]);
    }
  });

  it("allows exactly the one documented en collision", () => {
    // The allowlist is the single source for which key is exempt. Pointing it
    // at a different key does not widen the exemption: the assertion above
    // then reports the real collision instead.
    expect(SAME_AS_EN_ALLOWLIST).toHaveLength(1);
    expect(SAME_AS_EN_ALLOWLIST[0].locales).toEqual(["nl"]);
    for (const entry of SAME_AS_EN_ALLOWLIST) {
      expect(
        entry.key.startsWith("signing."),
        `${entry.key} is not a signing key`,
      ).toBe(true);
      expect(entry.why.trim(), `${entry.key} needs a reason`).not.toBe("");
    }
  });

  it("claims no qualified electronic signature anywhere in the catalogues", () => {
    expect(BANNED_WORDING_ALLOWLIST).toEqual([]);
    for (const locale of LOCALES) {
      for (const [key, value] of wholeCatalogueEntries(locale)) {
        if (BANNED_WORDING_ALLOWLIST.includes(key)) continue;
        expect(
          BANNED_WORDING.test(value),
          `${locale} ${key} claims a signature level Holosign does not produce`,
        ).toBe(false);
      }
    }
  });

  it("claims no qualified electronic signature in the phase text sources", () => {
    for (const file of textSourceFiles()) {
      const lines = readFileSync(file, "utf-8").split("\n");
      lines.forEach((line, i) => {
        expect(
          BANNED_WORDING.test(line),
          `${file}:${i + 1} claims a signature level Holosign does not produce`,
        ).toBe(false);
      });
    }
  });

  it("uses no en dash or em dash in any signing.* value", () => {
    for (const locale of LOCALES) {
      for (const [key, value] of signingEntries(locale)) {
        expect(
          DASHES.test(value),
          `${locale} ${key} contains a dash character`,
        ).toBe(false);
      }
    }
  });

  it("keeps the placeholders of every signing.* value aligned with en", () => {
    const placeholders = (value: string) =>
      [...new Set(value.match(/\{[a-zA-Z]+\}/g) ?? [])].sort();
    const en = signingEntries("en");
    for (const locale of ["nl", "fr", "de"] as const) {
      const localeEntries = signingEntries(locale);
      for (const [key, value] of en) {
        expect(
          placeholders(localeEntries.get(key) ?? ""),
          `${locale} ${key} placeholders differ from en`,
        ).toEqual(placeholders(value));
      }
    }
  });
});
