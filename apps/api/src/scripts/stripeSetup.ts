/**
 * One-off Stripe setup for the Rentular pricing: the Onbeperkt product and
 * price, the per monitored bank account price, the 21% Belgian VAT rate and the
 * Customer Portal configuration.
 *
 * The owner runs this, not an agent, test mode first (D-11). Creating or
 * changing products touches a live payment account, so the default is a dry run
 * that only lists and prints.
 *
 *   cd apps/api
 *   STRIPE_SECRET_KEY=sk_test_... npx tsx src/scripts/stripeSetup.ts
 *   STRIPE_SECRET_KEY=sk_test_... npx tsx src/scripts/stripeSetup.ts --apply
 *
 * Flags:
 *   --apply         actually create what is missing. Without it nothing is written.
 *   --live          required alongside --apply when the key is a live key.
 *   --archive-old   also deactivate the old Starter, Standard and Professional
 *                   prices named in the environment. They are set inactive,
 *                   never deleted, so historical invoices keep resolving.
 *
 * Reruns create nothing: products and prices are found by lookup key, the tax
 * rate and the portal configuration by their metadata marker.
 */

import { fileURLToPath } from "node:url";
import { getStripeClient } from "../lib/stripe";

const ONBEPERKT_LOOKUP_KEY = "rentular_onbeperkt_monthly";
const BANK_TRACKING_LOOKUP_KEY = "rentular_bank_tracking_monthly";
const TAX_RATE_MARKER = "vat21";
const PORTAL_MARKER = "v1";

// Prices are in cents, excluding VAT (D-07, D-10, D-15).
const ONBEPERKT_CENTS = 1900;
const BANK_TRACKING_CENTS = 500;

const WEBHOOK_EVENTS = [
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.paid",
  "invoice.payment_failed",
];

interface Flags {
  apply: boolean;
  live: boolean;
  archiveOld: boolean;
}

function parseFlags(argv: string[]): Flags {
  return {
    apply: argv.includes("--apply"),
    live: argv.includes("--live"),
    archiveOld: argv.includes("--archive-old"),
  };
}

const webUrl = (): string => process.env.WEB_URL || "https://rentular.com";

function say(line: string): void {
  console.log(`[StripeSetup] ${line}`);
}

/** What the run produced, printed as env lines at the end. */
interface Results {
  onbeperktPriceId: string | null;
  bankTrackingPriceId: string | null;
  taxRateId: string | null;
  portalConfigurationId: string | null;
}

async function main(): Promise<void> {
  const flags = parseFlags(process.argv.slice(2));
  const stripe = getStripeClient();
  const results: Results = {
    onbeperktPriceId: null,
    bankTrackingPriceId: null,
    taxRateId: null,
    portalConfigurationId: null,
  };

  // 1. Which account and which mode.
  const balance = await stripe.balance.retrieve();
  say(`connected, livemode=${balance.livemode}`);
  if (flags.apply && balance.livemode && !flags.live) {
    throw new Error(
      "refusing to write to a live Stripe account without --live; run the test-mode key first"
    );
  }
  say(flags.apply ? "mode: APPLY, missing objects will be created" : "mode: dry run, nothing is written");

  // 2. Onbeperkt, EUR 19 per month excluding VAT.
  const onbeperktPrices = await stripe.prices.list({
    lookup_keys: [ONBEPERKT_LOOKUP_KEY],
    active: true,
    limit: 1,
  });
  if (onbeperktPrices.data[0]) {
    results.onbeperktPriceId = onbeperktPrices.data[0].id;
    say(`Onbeperkt price exists: ${results.onbeperktPriceId}`);
  } else {
    say(`Onbeperkt price missing (lookup key ${ONBEPERKT_LOOKUP_KEY}, ${ONBEPERKT_CENTS} cents/month excl. VAT)`);
    if (flags.apply) {
      const product = await stripe.products.create({
        name: "Rentular Onbeperkt",
        metadata: { plan: "onbeperkt" },
      });
      const price = await stripe.prices.create({
        product: product.id,
        currency: "eur",
        unit_amount: ONBEPERKT_CENTS,
        recurring: { interval: "month" },
        tax_behavior: "exclusive",
        lookup_key: ONBEPERKT_LOOKUP_KEY,
        nickname: "Onbeperkt 19 EUR/month excl. VAT",
      });
      results.onbeperktPriceId = price.id;
      say(`created Onbeperkt product ${product.id} and price ${price.id}`);
    }
  }

  // 3. Bank tracking, EUR 5 per monitored account per month excluding VAT.
  const bankPrices = await stripe.prices.list({
    lookup_keys: [BANK_TRACKING_LOOKUP_KEY],
    active: true,
    limit: 1,
  });
  if (bankPrices.data[0]) {
    results.bankTrackingPriceId = bankPrices.data[0].id;
    say(`bank tracking price exists: ${results.bankTrackingPriceId}`);
  } else {
    say(`bank tracking price missing (lookup key ${BANK_TRACKING_LOOKUP_KEY}, ${BANK_TRACKING_CENTS} cents per account/month excl. VAT)`);
    if (flags.apply) {
      const product = await stripe.products.create({
        name: "Rentular bank tracking",
        metadata: { plan: "bank_tracking" },
      });
      const price = await stripe.prices.create({
        product: product.id,
        currency: "eur",
        unit_amount: BANK_TRACKING_CENTS,
        recurring: { interval: "month", usage_type: "licensed" },
        tax_behavior: "exclusive",
        lookup_key: BANK_TRACKING_LOOKUP_KEY,
        nickname: "Bank tracking 5 EUR per account/month excl. VAT",
      });
      results.bankTrackingPriceId = price.id;
      say(`created bank tracking product ${product.id} and price ${price.id}`);
    }
  }

  // 4. One fixed 21% Belgian VAT rate on every invoice (D-15). Tax rates cannot
  //    be deleted and their percentage cannot change, so the marker in metadata
  //    is what keeps reruns from stacking duplicates.
  const taxRates = await stripe.taxRates.list({ active: true, limit: 100 });
  const existingRate = taxRates.data.find(
    (rate) =>
      rate.percentage === 21 &&
      rate.inclusive === false &&
      rate.country === "BE" &&
      rate.metadata?.rentular === TAX_RATE_MARKER
  );
  if (existingRate) {
    results.taxRateId = existingRate.id;
    say(`tax rate exists: ${existingRate.id} (21% BE, exclusive)`);
  } else {
    say("tax rate missing (21% BE, exclusive)");
    if (flags.apply) {
      const rate = await stripe.taxRates.create({
        display_name: "btw",
        percentage: 21,
        inclusive: false,
        country: "BE",
        description: "Belgische btw 21%",
        metadata: { rentular: TAX_RATE_MARKER },
      });
      results.taxRateId = rate.id;
      say(`created tax rate ${rate.id}`);
    }
  }

  // 5. Customer Portal. subscription_update stays disabled on purpose: a
  //    customer editing the bank tracking quantity would break the invariant
  //    that the quantity equals the number of monitored accounts.
  const configurations = await stripe.billingPortal.configurations.list({ limit: 100 });
  const existingConfig = configurations.data.find(
    (config) => config.metadata?.rentular === PORTAL_MARKER
  );
  if (existingConfig) {
    results.portalConfigurationId = existingConfig.id;
    say(`portal configuration exists: ${existingConfig.id}`);
  } else {
    say("portal configuration missing");
    if (flags.apply) {
      const config = await stripe.billingPortal.configurations.create({
        business_profile: {
          headline: "Rentular",
          privacy_policy_url: `${webUrl()}/privacy`,
          terms_of_service_url: `${webUrl()}/terms`,
        },
        default_return_url: `${webUrl()}/settings?tab=billing`,
        features: {
          customer_update: {
            enabled: true,
            allowed_updates: ["address", "name", "email", "tax_id"],
          },
          invoice_history: { enabled: true },
          payment_method_update: { enabled: true },
          subscription_cancel: {
            enabled: true,
            mode: "at_period_end",
            proration_behavior: "none",
          },
          subscription_update: { enabled: false },
        },
        metadata: { rentular: PORTAL_MARKER },
      });
      results.portalConfigurationId = config.id;
      say(`created portal configuration ${config.id}`);
    }
  }

  // 6. The pre-Phase-12 plans. Deactivated, never deleted, so the invoices that
  //    reference them keep resolving.
  const oldPriceIds = [
    process.env.STRIPE_PRICE_STARTER,
    process.env.STRIPE_PRICE_STANDARD,
    process.env.STRIPE_PRICE_PROFESSIONAL,
  ].filter((id): id is string => !!id);

  if (flags.archiveOld && oldPriceIds.length > 0) {
    say(`old prices to deactivate: ${oldPriceIds.join(", ")}`);
    if (flags.apply) {
      for (const priceId of oldPriceIds) {
        const price = await stripe.prices.retrieve(priceId);
        await stripe.prices.update(priceId, { active: false });
        const productId = typeof price.product === "string" ? price.product : price.product?.id;
        if (productId) await stripe.products.update(productId, { active: false });
        say(`deactivated price ${priceId}${productId ? ` and product ${productId}` : ""}`);
      }
    }
  } else if (oldPriceIds.length > 0) {
    say(`old prices found in the environment, pass --archive-old to deactivate them: ${oldPriceIds.join(", ")}`);
  }

  // 7. What to put in /var/www/rentular.com/.env, and what the webhook endpoint
  //    has to be subscribed to.
  console.log("");
  say("env lines (empty values mean the object was not created in this run):");
  console.log(`STRIPE_PRICE_ONBEPERKT=${results.onbeperktPriceId ?? ""}`);
  console.log(`STRIPE_PRICE_BANK_TRACKING=${results.bankTrackingPriceId ?? ""}`);
  console.log(`STRIPE_TAX_RATE_ID=${results.taxRateId ?? ""}`);
  console.log(`STRIPE_PORTAL_CONFIGURATION_ID=${results.portalConfigurationId ?? ""}`);
  console.log("");
  say("webhook endpoint events to enable:");
  for (const event of WEBHOOK_EVENTS) console.log(`  ${event}`);

  if (!flags.apply) {
    console.log("");
    say("dry run finished, nothing was created. Rerun with --apply to create what is missing.");
  }
}

// Only run when this module is the process entrypoint.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main()
    .then(() => process.exit(0))
    .catch((err: unknown) => {
      // Message only: a Stripe error object carries the request headers, which
      // hold the secret key.
      console.error(`[StripeSetup] failed: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    });
}
