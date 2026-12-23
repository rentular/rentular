import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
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
