import {
  mysqlTable,
  varchar,
  timestamp,
  int,
  boolean,
} from "drizzle-orm/mysql-core";
import { users } from "./users";

// Mirror of the landlord's Stripe subscription. Rentular only stores what it
// needs to answer "which plan is this account on" and "how many monitored bank
// accounts is it paying for". Amounts, tax, proration and invoices stay in
// Stripe. Written by the Stripe webhook after re-fetching the subscription,
// never from a success_url query string.
//
// One row per user, keyed on the user id, so the plan check is a primary key
// lookup. No row means the account is on Gratis.
export const billingAccounts = mysqlTable("billing_accounts", {
  userId: varchar("user_id", { length: 255 })
    .primaryKey()
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  stripeCustomerId: varchar("stripe_customer_id", { length: 255 }).unique(),
  stripeSubscriptionId: varchar("stripe_subscription_id", { length: 255 }),
  // Stripe subscription status verbatim (active, trialing, past_due,
  // canceled, incomplete, ...). Null until the first subscription exists.
  subscriptionStatus: varchar("subscription_status", { length: 32 }),
  // Subscription item ids. The Onbeperkt item decides the plan; the bank
  // tracking item carries the per monitored account quantity.
  onbeperktItemId: varchar("onbeperkt_item_id", { length: 255 }),
  bankTrackingItemId: varchar("bank_tracking_item_id", { length: 255 }),
  bankTrackingQuantity: int("bank_tracking_quantity").default(0).notNull(),
  // End of the paid period, read from the subscription item (the Stripe API
  // version in use has no top-level current_period_end on Subscription).
  currentPeriodEnd: timestamp("current_period_end"),
  cancelAtPeriodEnd: boolean("cancel_at_period_end").default(false).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});
