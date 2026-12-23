import {
  mysqlTable,
  varchar,
  text,
  timestamp,
  mysqlEnum,
  json,
  index,
} from "drizzle-orm/mysql-core";
import { users } from "./users";
import { leases } from "./leases";

// Full communications history: every email, SMS, and letter sent through the system
export const communications = mysqlTable("communications", {
  id: varchar("id", { length: 36 }).primaryKey().notNull(),
  // Who sent it (the landlord/owner)
  ownerId: varchar("owner_id", { length: 255 })
    .notNull()
    .references(() => users.id),
  // Related lease (optional: some communications are property-wide)
  leaseId: varchar("lease_id", { length: 36 })
    .references(() => leases.id),
  // Channel
  channel: mysqlEnum("channel", ["email", "sms", "letter", "whatsapp", "signal", "internal"]).notNull(),
  // Type of communication
  type: mysqlEnum("type", [
    "payment_reminder_friendly",
    "payment_reminder_formal",
    "payment_reminder_final",
    "indexation_notification",
    "landlord_report",
    "custom",           // Manual message sent by landlord
    "welcome",          // New tenant welcome
    "lease_renewal",
    "lease_termination",
    "other",
    "indexation_alert", // Landlord/manager notice that an indexation is due
    "landlord_notification", // Late-payment, due-date and review notices to the landlord
    "due_date_sms",     // Short nudge to the tenant on the due date
    "tenant_reply",     // Email the tenant sent back to the contract's reply address
    "internal_note",    // Note for the contract history only, never sent to anyone
    "formal_notice",    // Registered formal notice of default, generated as a PDF and posted by the landlord
  ]).notNull(),
  // outbound: sent by the platform. inbound: received, e.g. a tenant reply.
  direction: mysqlEnum("direction", ["outbound", "inbound"]).default("outbound").notNull(),
  // Recipient info (for inbound rows: the sender)
  recipientName: varchar("recipient_name", { length: 255 }).notNull(),
  recipientEmail: varchar("recipient_email", { length: 255 }),
  recipientPhone: varchar("recipient_phone", { length: 50 }),
  // Content
  subject: varchar("subject", { length: 500 }), // For emails
  body: text("body").notNull(),
  // Status
  status: mysqlEnum("status", [
    "queued",
    "sent",
    "delivered",
    "failed",
    "bounced",
  ])
    .default("queued")
    .notNull(),
  // External reference (email queue job ID, SMS provider message ID, etc.)
  externalId: varchar("external_id", { length: 255 }),
  errorMessage: text("error_message"),
  // Metadata (attachments list, template variables used, etc.)
  metadata: json("metadata"),
  // Timestamps
  queuedAt: timestamp("queued_at").defaultNow().notNull(),
  sentAt: timestamp("sent_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  ownerIdx: index("communications_owner_idx").on(table.ownerId),
  leaseIdx: index("communications_lease_idx").on(table.leaseId),
  // Serves the per landlord SMS fair-use count: one range scan per send.
  ownerChannelSentIdx: index("communications_owner_channel_sent_idx").on(
    table.ownerId,
    table.channel,
    table.sentAt
  ),
}));
