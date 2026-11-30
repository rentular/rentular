import {
  mysqlTable,
  varchar,
  text,
  timestamp,
  date,
  decimal,
  mysqlEnum,
  boolean,
  int,
  json,
  index,
  uniqueIndex,
} from "drizzle-orm/mysql-core";
import { leases } from "./leases";
import { users } from "./users";

export const payments = mysqlTable("payments", {
  id: varchar("id", { length: 36 }).primaryKey().notNull(),
  leaseId: varchar("lease_id", { length: 36 })
    .notNull()
    .references(() => leases.id),
  status: mysqlEnum("status", [
    "pending",
    "processing",
    "paid",
    "failed",
    "cancelled",
    "refunded",
  ])
    .default("pending")
    .notNull(),
  amount: decimal("amount", { precision: 10, scale: 2 }).notNull(),
  dueDate: date("due_date", { mode: "string" }).notNull(),
  paidDate: date("paid_date", { mode: "string" }),
  method: mysqlEnum("method", [
    "gocardless",
    "bank_transfer",
    "cash",
    "other",
  ]).notNull(),
  // Belgian structured communication: +++xxx/xxxx/xxxxx+++
  structuredCommunication: varchar("structured_communication", { length: 20 }),
  // GoCardless reference
  gocardlessPaymentId: varchar("gocardless_payment_id", { length: 255 }),
  // Breakdown
  rentAmount: decimal("rent_amount", { precision: 10, scale: 2 }),
  chargesAmount: decimal("charges_amount", { precision: 10, scale: 2 }),
  // Late payment administrative fee & interest charged on this payment
  latePaymentFee: decimal("late_payment_fee", { precision: 10, scale: 2 }).default("0.00"),
  interestCharged: decimal("interest_charged", { precision: 10, scale: 2 }).default("0.00"),
  feeWaivedAt: date("fee_waived_at", { mode: "string" }), // If soft enforcement and tenant paid within grace period
  // Non-rent payment: mark incoming payments as not rent-related (e.g. deposit refund, utility reimbursement)
  isIgnored: boolean("is_ignored").default(false).notNull(),
  ignoreReason: text("ignore_reason"),
  // When the landlord was emailed that this payment is late (once per payment)
  landlordNotifiedAt: timestamp("landlord_notified_at"),
  // When the landlord was emailed the due-date heads-up (once per payment)
  landlordDueNotifiedAt: timestamp("landlord_due_notified_at"),
  // A non-NULL stamp means the one automatic retry of a failed debit has been
  // used, so the daily job never retries twice (D-06). The manual retry button
  // is unaffected.
  sepaAutoRetriedAt: timestamp("sepa_auto_retried_at"),
  // When the landlord was told the mandate needs attention: one notice per
  // lease per period, stamped on the period's own row (D-04).
  landlordMandateNotifiedAt: timestamp("landlord_mandate_notified_at"),
  // Part of the GoCardless idempotency key. Goes up by one only when
  // GoCardless cancels this row's debit and the rent stays owed (D-39), so the
  // next collection of this row is a new payment while a replay of the same
  // collection is not.
  sepaAttempt: int("sepa_attempt").default(0).notNull(),
  // When the landlord was emailed that the automatic third reminder is pending
  // (once per payment); the tenant gets it after the hold period
  landlordFinalNotifiedAt: timestamp("landlord_final_notified_at"),
  // Landlord clicked "hold": the automatic third reminder is never sent
  finalReminderHeldAt: timestamp("final_reminder_held_at"),
  // Metadata
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  leaseStatusIdx: index("payments_lease_status_idx").on(table.leaseId, table.status),
  leaseIdIdx: index("payments_lease_id_idx").on(table.leaseId),
  // One GoCardless payment id belongs to at most one row, so a replayed
  // submit cannot debit the tenant twice. MariaDB does not deduplicate NULLs
  // in a unique index, so rows without a GoCardless id are unaffected.
  gcPaymentIdUniq: uniqueIndex("payments_gc_payment_id_uniq").on(table.gocardlessPaymentId),
}));

export const paymentReminders = mysqlTable("payment_reminders", {
  id: varchar("id", { length: 36 }).primaryKey().notNull(),
  paymentId: varchar("payment_id", { length: 36 })
    .notNull()
    .references(() => payments.id),
  type: mysqlEnum("type", ["friendly", "formal", "final"]).notNull(),
  channel: mysqlEnum("channel", ["email", "sms", "whatsapp", "letter", "signal"]).notNull(),
  sentAt: timestamp("sent_at").defaultNow().notNull(),
  notes: text("notes"),
});

// Per-owner settings for automated payment follow-up
export const paymentFollowUpSettings = mysqlTable("payment_follow_up_settings", {
  id: varchar("id", { length: 36 }).primaryKey().notNull(),
  ownerId: varchar("owner_id", { length: 255 })
    .notNull()
    .unique()
    .references(() => users.id),
  // Enable/disable automated follow-up
  enabled: boolean("enabled").default(true).notNull(),
  // Escalation delays (days after due date)
  friendlyReminderDays: int("friendly_reminder_days").default(0).notNull(),
  formalReminderDays: int("formal_reminder_days").default(3).notNull(),
  finalReminderDays: int("final_reminder_days").default(6).notNull(),
  // Interest on late payments
  interestEnabled: boolean("interest_enabled").default(false).notNull(),
  annualInterestRate: decimal("annual_interest_rate", { precision: 5, scale: 2 }).default("3.75"),
  // SMS notifications (sent in addition to or instead of email)
  smsEnabled: boolean("sms_enabled").default(false).notNull(),
  // Send the tenant a friendly SMS on the rent due date (evening, ~19:15)
  smsDueReminderEnabled: boolean("sms_due_reminder_enabled").default(false).notNull(),
  smsFriendlyMessage: text("sms_friendly_message"), // Short SMS for friendly reminder
  smsFormalMessage: text("sms_formal_message"),
  smsFinalMessage: text("sms_final_message"),
  // Configurable email templates (support placeholders: {{tenantName}}, {{amount}}, {{dueDate}}, {{propertyName}}, {{daysPastDue}}, {{interestAmount}}, {{adminFee}}, {{totalOwed}}, {{ownerName}})
  friendlySubject: varchar("friendly_subject", { length: 500 }).default("Friendly reminder: rent payment due"),
  friendlyBody: text("friendly_body"),
  formalSubject: varchar("formal_subject", { length: 500 }).default("Payment overdue - action required"),
  formalBody: text("formal_body"),
  finalSubject: varchar("final_subject", { length: 500 }).default("Third reminder: rent payment"),
  finalBody: text("final_body"),
  // Per-language, per-level overrides (D-12, D-32). One JSON document per
  // channel, keyed language then level. A missing key means no override, so
  // the reminder falls back to the built-in default; the flat columns above
  // stay as a transition read path.
  emailTemplates: json("email_templates"),
  smsTemplates: json("sms_templates"),
  // Landlord payment overview report settings
  landlordReportEnabled: boolean("landlord_report_enabled").default(true).notNull(),
  landlordReportDays: varchar("landlord_report_days", { length: 50 }).default("3,7,15,28"),
  landlordReportSkipIfAllPaid: boolean("landlord_report_skip_if_all_paid").default(false).notNull(),
  // Metadata
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

