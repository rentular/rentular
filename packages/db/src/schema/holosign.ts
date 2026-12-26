import {
  mysqlTable,
  varchar,
  char,
  text,
  int,
  boolean,
  json,
  date,
  datetime,
  timestamp,
  mysqlEnum,
  customType,
  index,
} from "drizzle-orm/mysql-core";
import { users } from "./users";

/**
 * LONGBLOB. Drizzle 0.36 ships no blob column type for MySQL (the installed
 * mysql-core/columns directory has binary, varbinary, char, varchar, text and
 * json, but no blob of any size), so the type is declared here. This is the
 * first and only customType in this repo; if a second blob column is ever
 * needed it reuses this one rather than declaring another.
 *
 * Reading back needs no mapper: drizzle's mysql2 session installs a typeCast
 * that special-cases only TIMESTAMP, DATETIME and DATE, so mysql2's default
 * casting hands a BLOB column back as a Buffer.
 */
export const longblob = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "longblob",
});

// A landlord's own holosign.co account, either created through an account
// request that the landlord approved in Holosign or connected by pasting an API
// key. The API key and the webhook signing secret are stored AES-256-GCM
// encrypted (apps/api/src/lib/encryption.ts returns encrypted, iv and tag, so
// each secret takes three columns) and never leave the API. There is no
// plaintext key column by design.
//
// There is no foreign key in the hand-written DDL
// (packages/db/sql/holosign-signing.sql); the reference below documents the
// relationship for drizzle only.
export const holosignConnections = mysqlTable("holosign_connections", {
  id: varchar("id", { length: 36 }).primaryKey().notNull(),
  ownerId: varchar("owner_id", { length: 255 })
    .notNull()
    .unique()
    .references(() => users.id),
  // The address the connection was made with. A reconnect must reuse it,
  // because Holosign ties the account to the address, not to our row.
  email: varchar("email", { length: 254 }).notNull(),
  status: mysqlEnum("status", ["active", "reconnect_required", "revoked"])
    .default("active")
    .notNull(),
  source: mysqlEnum("source", ["account_request", "pasted"]).notNull(),
  accountRequestId: varchar("account_request_id", { length: 36 }),
  apiKeyEncrypted: text("api_key_encrypted"),
  apiKeyIv: varchar("api_key_iv", { length: 64 }),
  apiKeyAuthTag: varchar("api_key_auth_tag", { length: 64 }),
  // Per-landlord path segment of the webhook URL handed to Holosign, so one
  // landlord's deliveries cannot be replayed at another landlord's endpoint.
  webhookToken: varchar("webhook_token", { length: 64 }).notNull().unique(),
  webhookSecretEncrypted: text("webhook_secret_encrypted"),
  webhookSecretIv: varchar("webhook_secret_iv", { length: 64 }),
  webhookSecretAuthTag: varchar("webhook_secret_auth_tag", { length: 64 }),
  connectedAt: timestamp("connected_at").defaultNow().notNull(),
  lastError: text("last_error"),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// A pending or settled request to Holosign to create an account for a
// landlord. The row is the only correlation between our side and the provider
// (the account-request flow has no redirect carrying state), so it has to
// survive a restart and be polled rather than awaited.
export const holosignAccountRequests = mysqlTable(
  "holosign_account_requests",
  {
    id: varchar("id", { length: 36 }).primaryKey().notNull(),
    ownerId: varchar("owner_id", { length: 255 }).notNull(),
    providerRequestId: varchar("provider_request_id", { length: 36 })
      .notNull()
      .unique(),
    email: varchar("email", { length: 254 }).notNull(),
    status: mysqlEnum("status", [
      "pending",
      "approved",
      "declined",
      "expired",
      "collected",
      "failed",
    ])
      .default("pending")
      .notNull(),
    keyCollected: boolean("key_collected").default(false).notNull(),
    // Two meanings, one column: while status is pending this is the approval
    // deadline, once status is approved it is the key collection deadline.
    // Never render it without reading status in the same breath.
    expiresAt: datetime("expires_at"),
    declinedAt: datetime("declined_at"),
    lockedUntil: datetime("locked_until"),
    // Calendar day, in the schedule timezone, of the last POST to the
    // provider. A day, not an instant, because the per-day cap is counted in
    // calendar days.
    lastAskedOn: date("last_asked_on", { mode: "string" }),
    lastPolledAt: datetime("last_polled_at"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => ({
    ownerIdx: index("holosign_account_requests_owner_idx").on(table.ownerId),
    statusIdx: index("holosign_account_requests_status_idx").on(table.status),
  }),
);

// One document sent for signing: either the rental agreement or a key receipt.
// The bytes handed to the provider and the bytes that come back both live on
// the row, so a resend after a reconnect or a timeout goes out byte for byte
// unchanged under the same idempotency key.
export const leaseDocuments = mysqlTable(
  "lease_documents",
  {
    id: varchar("id", { length: 36 }).primaryKey().notNull(),
    leaseId: varchar("lease_id", { length: 36 }).notNull(),
    // The lease owner, whose Holosign connection does the sending.
    ownerId: varchar("owner_id", { length: 255 }).notNull(),
    kind: mysqlEnum("kind", ["agreement", "key_receipt"]).notNull(),
    source: mysqlEnum("source", ["generated", "uploaded"]).notNull(),
    status: mysqlEnum("status", [
      "draft",
      "sending",
      "sent",
      "partially_signed",
      "completed",
      "send_failed",
      "expired",
      "voided",
    ])
      .default("draft")
      .notNull(),
    attempt: int("attempt").default(1).notNull(),
    providerDocumentId: varchar("provider_document_id", { length: 36 }).unique(),
    language: mysqlEnum("language", ["nl", "fr", "de", "en"]).notNull(),
    // Clause ids, particulars, and for a key receipt the direction, handover
    // date, keys, meters and lock change. The receipt data lives here and
    // never on `leases`, because one lease produces two receipts.
    inputs: json("inputs"),
    // One entry per signer: key, role, name, email, order, signedAt, and that
    // signer's own completed-PDF delivery record, so one bad address cannot
    // make the others receive the email again.
    signers: json("signers"),
    anchors: json("anchors"),
    // The page count of the exact bytes in source_pdf, stored when the row is
    // created, so the field check at send time compares against the real
    // document and not against the highest anchor page.
    pageCount: int("page_count"),
    // Holds `<leaseId>:<kind>` while the row is draft, sending, sent or
    // partially_signed and is NULL on every terminal status. MariaDB allows
    // many NULLs in a unique index, so the index refuses a second open
    // document of the same kind on one lease even on a double submit, which no
    // application-level check can.
    openSlot: varchar("open_slot", { length: 80 }).unique(
      "lease_documents_open_slot_uq",
    ),
    // When the last send call to the provider was started, which lets the
    // reconciler tell a send still in flight from one that never arrived.
    sendRequestedAt: datetime("send_requested_at"),
    errorCode: varchar("error_code", { length: 64 }),
    retryAfterAt: datetime("retry_after_at"),
    // The exact bytes handed to the provider, generated or merged upload,
    // kept only until the document completes.
    sourcePdf: longblob("source_pdf"),
    sourcePdfSha256: char("source_pdf_sha256", { length: 64 }),
    sentAt: datetime("sent_at"),
    expiresAt: datetime("expires_at"),
    completedAt: datetime("completed_at"),
    completedPdf: longblob("completed_pdf"),
    completedPdfBytes: int("completed_pdf_bytes"),
    completedPdfSha256: char("completed_pdf_sha256", { length: 64 }),
    // Set once every signer has either received the completed PDF or used up
    // its delivery attempts. The per-signer record lives in `signers`.
    completedDeliveredAt: datetime("completed_delivered_at"),
    lastReconciledAt: datetime("last_reconciled_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => ({
    leaseKindIdx: index("lease_documents_lease_kind_idx").on(
      table.leaseId,
      table.kind,
    ),
    ownerIdx: index("lease_documents_owner_idx").on(table.ownerId),
    statusIdx: index("lease_documents_status_idx").on(table.status),
  }),
);
