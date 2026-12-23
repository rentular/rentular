// Hosted plan limits and the public prices they belong to. Kept in shared so
// the API gates and the web upgrade hints quote the same numbers.
//
// Limits and charges only apply when billing is configured (see
// apps/api/src/lib/billing.ts isBillingEnabled). A self-hosted install leaves
// the Stripe environment empty and is unlimited.

// Gratis plan: active, non-archived properties a landlord may own. Going over
// the limit never deletes or hides anything; only creating another one stops.
export const FREE_PROPERTY_LIMIT = 3;

// Onbeperkt fair use: SMS a landlord may send per calendar month, counted in
// the account's timezone.
export const SMS_FAIR_USE_LIMIT = 50;

// Public prices, excl. VAT, in euro per month.
export const ONBEPERKT_PRICE_EUR = 19;
export const BANK_TRACKING_PRICE_EUR = 5;

// Belgian VAT added on top of both prices. One fixed rate for now: every
// customer is Belgian. Revisit when customers outside Belgium appear.
export const BILLING_VAT_RATE_PERCENT = 21;

// Error codes the API returns with a 402 so the web app can show the right
// message and upgrade link without parsing English text.
export type BillingErrorCode =
  | "PROPERTY_LIMIT"
  | "SMS_PLAN"
  | "SMS_LIMIT"
  | "BANK_TRACKING_CHECKOUT"
  | "BILLING_DISABLED"
  | "BILLING_EXEMPT";
