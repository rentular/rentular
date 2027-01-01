import {
  mysqlTable,
  varchar,
  text,
  timestamp,
  date,
  decimal,
  int,
  mysqlEnum,
  boolean,
  index,
} from "drizzle-orm/mysql-core";
import { users } from "./users";
import { properties } from "./properties";
import { bankAccounts } from "./bankAccounts";

export const leases = mysqlTable("leases", {
  id: varchar("id", { length: 36 }).primaryKey().notNull(),
  ownerId: varchar("owner_id", { length: 255 })
    .notNull()
    .references(() => users.id),
  propertyId: varchar("property_id", { length: 36 })
    .notNull()
    .references(() => properties.id),
  type: mysqlEnum("type", [
    "residential_short",
    "residential_long",
    "residential_lifetime",
    "student",
    "commercial",
  ]).notNull(),
  region: mysqlEnum("region", ["flanders", "wallonia", "brussels"]).notNull(),
  status: mysqlEnum("status", ["draft", "active", "terminated", "expired"])
    .default("draft")
    .notNull(),
  signingDate: date("signing_date", { mode: "string" }).notNull(), // Date the contract was signed
  startDate: date("start_date", { mode: "string" }).notNull(),    // Date the lease actually starts
  endDate: date("end_date", { mode: "string" }),
  // Financial
  monthlyRent: decimal("monthly_rent", { precision: 10, scale: 2 }).notNull(),
  // Original contract rent — the fixed base for indexation. monthlyRent above
  // is the current (possibly indexed) rent shown across the app.
  baseRent: decimal("base_rent", { precision: 10, scale: 2 }),
  monthlyCharges: decimal("monthly_charges", { precision: 10, scale: 2 })
    .default("0.00")
    .notNull(),
  chargesType: mysqlEnum("charges_type", ["fixed", "provision"])
    .default("fixed")
    .notNull(),
  deposit: decimal("deposit", { precision: 10, scale: 2 }).default("0.00"),
  depositAccount: varchar("deposit_account", { length: 34 }), // Blocked IBAN
  // Payment
  paymentDay: int("payment_day").default(1).notNull(), // Day of month
  // How many days before the rent due date the daily job submits the SEPA
  // direct debit (D-02). 0 means on the due date itself.
  sepaLeadDays: int("sepa_lead_days").default(5).notNull(),
  paymentMethod: mysqlEnum("payment_method", [
    "gocardless",
    "bank_transfer",
    "manual",
  ])
    .default("bank_transfer")
    .notNull(),
  structuredCommunication: varchar("structured_communication", { length: 20 }), // +++xxx/xxxx/xxxxx+++
  // Bank account used for rent collection on this contract
  bankAccountId: varchar("bank_account_id", { length: 36 })
    .references(() => bankAccounts.id),
  // GoCardless mandate for SEPA direct debit collection
  gocardlessMandateId: varchar("gocardless_mandate_id", { length: 255 }),
  // Indexation
  indexationEnabled: boolean("indexation_enabled").default(true).notNull(),
  indexationBaseMonth: varchar("indexation_base_month", { length: 7 }), // YYYY-MM
  indexationBaseIndex: decimal("indexation_base_index", {
    precision: 8,
    scale: 2,
  }),
  currentMonthlyRent: decimal("current_monthly_rent", {
    precision: 10,
    scale: 2,
  }),
  lastIndexationDate: date("last_indexation_date", { mode: "string" }),
  // The earliest date indexation may first be applied, when the contract
  // postpones it past the first anniversary (a renovation lease, for example).
  // Null means the first anniversary. It never needs clearing: after the first
  // indexation the one-year gate from last_indexation_date is already later.
  indexationFirstDate: date("indexation_first_date", { mode: "string" }),
  // The applicableFrom date (YYYY-MM-DD) for which the landlord "indexation
  // due" digest was already sent. One alert per lease per anniversary year.
  indexationAlertSentFor: date("indexation_alert_sent_for", { mode: "string" }),
  // Set when the landlord pressed a snooze button in the indexation digest.
  // Null means no snooze: the normal once-per-anniversary rule applies.
  indexationSnoozedUntil: date("indexation_snoozed_until", { mode: "string" }),
  // The lease is registered. In Brussels an unregistered lease may not be indexed.
  leaseRegistered: boolean("lease_registered").default(false).notNull(),
  // Brussels EPB correction factor, stored when it is first applied. Later
  // indexations reuse it until a better EPB certificate (A++ to D) is recorded.
  brusselsEpcFactor: decimal("brussels_epc_factor", { precision: 12, scale: 9 }),
  brusselsEpcFactorLabel: varchar("brussels_epc_factor_label", { length: 4 }),
  brusselsEpcFactorSetAt: date("brussels_epc_factor_set_at", { mode: "string" }),
  // Wallonia, decree of 19 October 2022: PEB label in force from 1 November 2022
  // to 31 October 2023 ("none" without a certificate). Set by the landlord when
  // the label changed since, else stored at the first indexation.
  walloniaPebLabel2022: varchar("wallonia_peb_label_2022", { length: 4 }),
  // "Loyer adapté PEB" and the health index of the month before the anniversary
  // in that window (YYYY-MM). Stored at the first indexation; later indexations
  // use them as base rent and base index until the lease ends.
  walloniaAdaptedRent: decimal("wallonia_adapted_rent", { precision: 10, scale: 2 }),
  walloniaAdaptedIndex: decimal("wallonia_adapted_index", { precision: 8, scale: 2 }),
  walloniaAdaptedIndexMonth: varchar("wallonia_adapted_index_month", { length: 7 }),
  // Late payment administrative fee (per contract)
  latePaymentFeeEnabled: boolean("late_payment_fee_enabled").default(false).notNull(),
  latePaymentFeeAmount: decimal("late_payment_fee_amount", { precision: 10, scale: 2 }).default("15.00"),
  latePaymentFeeEnforcement: mysqlEnum("late_payment_fee_enforcement", [
    "soft",   // Waived if tenant pays within 7 days of the fee notice
    "strict", // Once charged, the fee and any interest remain due regardless
  ]).default("soft").notNull(),
  // Email the landlord (with action links) when rent on this contract is late
  landlordLateNotify: boolean("landlord_late_notify").default(true).notNull(),
  // Late-payment reminders muted for the whole contract until this date
  // (exclusive), e.g. the landlord agreed the tenant pays with the next rent.
  // Amounts stay owed and visible; from this date the reminders start over.
  remindersMutedUntil: date("reminders_muted_until", { mode: "string" }),
  remindersMutedNote: varchar("reminders_muted_note", { length: 500 }),
  // User id of the person who muted, and when
  remindersMutedBy: varchar("reminders_muted_by", { length: 255 }),
  remindersMutedAt: timestamp("reminders_muted_at"),
  // Older contract (start before it was added here): deposit and rent up to
  // then are presumed already paid. Asked on create, default yes. Kept on the
  // lease rather than applied once, because the deposit row is generated
  // lazily (on create, on a later edit, when a draft is activated, or by the
  // daily job) and the answer has to survive until that happens.
  priorPaymentsSettled: boolean("prior_payments_settled").default(true).notNull(),
  // Metadata
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  ownerPropertyIdx: index("leases_owner_property_idx").on(table.ownerId, table.propertyId),
  ownerIdx: index("leases_owner_idx").on(table.ownerId),
}));

// Many-to-many: a lease can have multiple tenants (co-tenants)
export const leaseTenants = mysqlTable("lease_tenants", {
  leaseId: varchar("lease_id", { length: 36 })
    .notNull()
    .references(() => leases.id),
  tenantId: varchar("tenant_id", { length: 36 }).notNull(),
  isPrimary: boolean("is_primary").default(false).notNull(),
});
