// Using mysql2 schema as the default (MariaDB)
// For Postgres, a parallel schema set can be created or use drizzle-kit's dialect switching
import {
  mysqlTable,
  varchar,
  text,
  timestamp,
  int,
  boolean,
  mysqlEnum,
  primaryKey,
} from "drizzle-orm/mysql-core";

// Auth.js required tables
export const users = mysqlTable("users", {
  id: varchar("id", { length: 255 }).primaryKey().notNull(),
  name: varchar("name", { length: 255 }),
  email: varchar("email", { length: 255 }).unique().notNull(),
  emailVerified: timestamp("email_verified"),
  image: text("image"),
  // Password auth (bcrypt hash, null for OAuth-only users)
  passwordHash: varchar("password_hash", { length: 255 }),
  locale: varchar("locale", { length: 5 }).default("en"),
  // Personal WhatsApp number (E.164) for landlord/manager alerts. Null means
  // alerts go by email.
  whatsappNumber: varchar("whatsapp_number", { length: 32 }),
  indexationAlertsEnabled: boolean("indexation_alerts_enabled").default(true).notNull(),
  // Exempt from every plan limit and charge (owner accounts). A per-user flag,
  // never a hardcoded id, so more accounts can be marked later. Set only by
  // operator DDL on the server; no API route writes it.
  billingExempt: boolean("billing_exempt").default(false).notNull(),
  // Landlord classification: selects the Ponto application (individual -> PPM,
  // company -> CPM). Null is treated as individual. VAT is optional (companies).
  landlordType: mysqlEnum("landlord_type", ["individual", "company"]),
  vatNumber: varchar("vat_number", { length: 32 }),
  // Postal address, the sender block of letters
  street: varchar("street", { length: 255 }),
  streetNumber: varchar("street_number", { length: 20 }),
  box: varchar("box", { length: 20 }),
  postalCode: varchar("postal_code", { length: 10 }),
  city: varchar("city", { length: 255 }),
  country: varchar("country", { length: 2 }).default("BE"),
  // Subscription plan. Null means derived: paid above the free plan's property
  // limit, free otherwise (see apps/api/src/lib/bankProviderOptions.ts). Set by
  // an admin or the Stripe webhook.
  plan: mysqlEnum("plan", ["free", "paid"]),
  onboardingStep: int("onboarding_step").default(1),
  onboardingComplete: boolean("onboarding_complete").default(false),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// Password reset tokens
export const passwordResetTokens = mysqlTable("password_reset_tokens", {
  id: varchar("id", { length: 36 }).primaryKey().notNull(),
  userId: varchar("user_id", { length: 255 })
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  token: varchar("token", { length: 255 }).notNull().unique(),
  expires: timestamp("expires").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const accounts = mysqlTable(
  "accounts",
  {
    userId: varchar("user_id", { length: 255 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: varchar("type", { length: 255 }).notNull(),
    provider: varchar("provider", { length: 255 }).notNull(),
    providerAccountId: varchar("provider_account_id", { length: 255 }).notNull(),
    refreshToken: text("refresh_token"),
    accessToken: text("access_token"),
    expiresAt: int("expires_at"),
    tokenType: varchar("token_type", { length: 255 }),
    scope: varchar("scope", { length: 255 }),
    idToken: text("id_token"),
    sessionState: varchar("session_state", { length: 255 }),
  },
  (table) => ({
    compoundKey: primaryKey({
      columns: [table.provider, table.providerAccountId],
    }),
  })
);

export const sessions = mysqlTable("sessions", {
  sessionToken: varchar("session_token", { length: 255 }).primaryKey().notNull(),
  userId: varchar("user_id", { length: 255 })
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expires: timestamp("expires").notNull(),
});

export const verificationTokens = mysqlTable(
  "verification_tokens",
  {
    identifier: varchar("identifier", { length: 255 }).notNull(),
    token: varchar("token", { length: 255 }).notNull(),
    expires: timestamp("expires").notNull(),
  },
  (table) => ({
    compoundKey: primaryKey({
      columns: [table.identifier, table.token],
    }),
  })
);
