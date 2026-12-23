import {
  mysqlTable,
  varchar,
  char,
  timestamp,
  uniqueIndex,
  index,
} from "drizzle-orm/mysql-core";

// One-shot codes that carry an already-authenticated identity from a Chrome
// Custom Tab into the Android app's WebView (MOB-04). A row is inserted after
// the browser sign-in with the hash of a 60 second single-use code that travels
// to the app in the App Link; on the fallback leg a confirmation by the user
// clears that hash, and the Android app's claim with its verifier then stores
// the hash of a fresh 60 second code. The row is deleted the moment a code is
// exchanged, so single use is enforced by the delete being atomic. Only SHA-256
// digests are stored, never a code and never a verifier. There is no pepper on
// purpose (D-23: a 256 bit value that lives 60 seconds has no preimage risk,
// and apps/web has no pepper machinery), which is the one deliberate
// divergence from api_tokens.
//
// There is no foreign key to users here because the hand-written DDL in
// packages/db/sql/app-handoff-codes.sql carries none, and the two definitions
// must describe the same table.
export const appHandoffCodes = mysqlTable(
  "app_handoff_codes",
  {
    id: varchar("id", { length: 36 }).primaryKey().notNull(),
    // sha256 hex of the verifier the app keeps in app-private storage.
    challenge: char("challenge", { length: 64 }).notNull(),
    // sha256 hex of the current code. NULL only between a fallback
    // confirmation and the claim that mints a fresh code.
    codeHash: char("code_hash", { length: 64 }),
    // users.id of the account being handed over. No foreign key.
    userId: varchar("user_id", { length: 255 }).notNull(),
    // varchar, not an enum: a new provider must never need a MariaDB ALTER.
    provider: varchar("provider", { length: 32 }).notNull(),
    // End of the 10 minute claim window. Always set explicitly on insert.
    claimExpiresAt: timestamp("claim_expires_at").defaultNow().notNull(),
    // 60 seconds after the code was minted, at the browser return or at the
    // claim. NULL while no code is outstanding.
    codeExpiresAt: timestamp("code_expires_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => ({
    challengeUnique: uniqueIndex("app_handoff_codes_challenge_unique").on(
      table.challenge,
    ),
    codeHashUnique: uniqueIndex("app_handoff_codes_hash_unique").on(
      table.codeHash,
    ),
    claimExpiresIdx: index("app_handoff_codes_claim_expires_idx").on(
      table.claimExpiresAt,
    ),
  }),
);
