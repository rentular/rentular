/**
 * Guard against the three-plan pricing coming back (D-10).
 *
 * Starter, Standard and Professional were removed in phase 12 together with
 * GET /stripe/plans and the old POST /stripe/checkout. Those routes read a
 * price id and a customer email straight out of the request body, which is how
 * a caller could have bought a cheaper plan or attached a subscription to
 * somebody else's email (T-12-07, T-12-17).
 *
 * This walks the API source and fails on any reappearance. Test files are
 * skipped: the test above you names the forbidden strings on purpose.
 */

import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, sep } from "node:path";

const SRC = join(__dirname, "..");

// Each forbidden pattern with the reason it is forbidden, so a failure says
// what to do instead rather than just printing a regex.
const FORBIDDEN: { pattern: RegExp; why: string; allow?: string[] }[] = [
  {
    pattern: /STRIPE_PRICE_(STARTER|STANDARD|PROFESSIONAL)/,
    why: "the three-plan prices are gone; use STRIPE_PRICE_ONBEPERKT or STRIPE_PRICE_BANK_TRACKING",
    // The owner-run setup script reads the old names for one reason: to
    // deactivate those prices at Stripe. The test below proves that is all it
    // does with them.
    allow: ["scripts/stripeSetup.ts"],
  },
  {
    pattern: /"\/plans"/,
    why: "GET /stripe/plans is gone; the web app reads prices from @rentular/shared",
  },
  {
    pattern: /customer_email/,
    why: "a checkout must use the customer id from billing_accounts, never an email from the request",
  },
];

function tsFiles(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (entry === "node_modules" || entry === "__tests__") continue;
    if (statSync(full).isDirectory()) {
      tsFiles(full, found);
      continue;
    }
    if (entry.endsWith(".ts")) found.push(full);
  }
  return found;
}

describe("the three-plan pricing stays removed (D-10)", () => {
  const files = tsFiles(SRC);

  it("finds the API source to scan", () => {
    expect(files.length).toBeGreaterThan(50);
  });

  for (const { pattern, why, allow } of FORBIDDEN) {
    it(`has no ${pattern.source} anywhere under src (${why})`, () => {
      const offenders = files
        .filter((file) => pattern.test(readFileSync(file, "utf8")))
        .map((f) => f.slice(SRC.length + 1).split(sep).join("/"))
        .filter((rel) => !(allow ?? []).includes(rel));
      expect(offenders, `${pattern.source} reappeared: ${why}`).toEqual([]);
    });
  }

  it("reads the old price names only to deactivate them", () => {
    const script = readFileSync(join(SRC, "scripts", "stripeSetup.ts"), "utf8");
    const refs = script
      .split("\n")
      .filter((line) => /STRIPE_PRICE_(STARTER|STANDARD|PROFESSIONAL)/.test(line));

    // Three env reads, all three feeding the same deactivation list.
    expect(refs).toHaveLength(3);
    for (const line of refs) expect(line).toContain("process.env.STRIPE_PRICE_");
    expect(script).toContain("const oldPriceIds");
    expect(script).toMatch(/prices\.update\(priceId, \{ active: false \}\)/);
    // They never become something a customer is charged for.
    expect(script).not.toMatch(/line_items[\s\S]{0,200}oldPriceIds/);
  });

  it("leaves no plan names in the Stripe router", () => {
    const router = readFileSync(join(SRC, "routes", "stripe.ts"), "utf8");
    for (const name of ["Professional", "Starter", "Standard", "PLANS"]) {
      expect(router, `routes/stripe.ts still mentions ${name}`).not.toContain(name);
    }
  });

  it("keeps the Stripe router down to the webhook", () => {
    const router = readFileSync(join(SRC, "routes", "stripe.ts"), "utf8");
    expect(router).toContain('stripeRouter.post("/webhook"');
    expect(router).not.toContain('stripeRouter.get("/plans"');
    expect(router).not.toContain('stripeRouter.post("/checkout"');
    expect(router).not.toContain('stripeRouter.get("/subscription"');
  });
});
