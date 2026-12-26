-- Phase 14: digital signing of the rental agreement and the key receipt
-- through holosign.co. Three new tables and one enum restatement.
--   SIG-05  the completed PDF comes back from the provider and is stored on
--           the document row as bytes (completed_pdf LONGBLOB)
--   SIG-06  a webhook delivery whose signature or replay window failed is
--           recorded as rejected rather than dropped
--   SIG-14  the landlord's Holosign API key and webhook secret are stored
--           AES-256-GCM encrypted, three columns each, never in plaintext
--   SIG-16  an account request is durable polled state, not an awaited call
--
-- Apply to the `rentular` MariaDB after a `mysqldump rentular` backup.
-- Idempotent: safe to run more than once.
-- Apply BEFORE deploying the code that reads the tables.
--
-- m1 is a shared box carrying about forty unrelated databases. Every statement
-- below names a table inside `rentular` and nothing outside it is touched.
--
-- Queue: three earlier files are still unapplied on m1 and go first, in this
-- order:
--   1. packages/db/sql/sepa-collection.sql
--   2. packages/db/sql/phase-12-billing.sql
--   3. packages/db/sql/app-handoff-codes.sql
-- then this file.
--
-- max_allowed_packet: lease_documents.source_pdf and completed_pdf are written
-- with pool.execute on the binary protocol (one length prefix plus one copy of
-- the bytes), and writeLeaseDocumentBytes caps a stored blob at 12,000,000
-- bytes. The server value must therefore be at least 16777216. Read it with
--   SHOW VARIABLES LIKE 'max_allowed_packet';
-- before applying and stop if it is lower. Note that `mysqldump` carries its
-- own --max-allowed-packet, so verify a restore of the backup and not only the
-- dump.
--
-- Hand-written on purpose: `drizzle-kit push` throws
-- `TypeError: reading 'checkConstraint'` while introspecting this MariaDB, and
-- `db:generate` replays a stale 0000 baseline (phantom CREATE TABLE and
-- unrelated ALTER TABLE statements against tables that already exist).
--
-- Mirrors packages/db/src/schema/holosign.ts. Keep both sides in step when
-- either changes; apps/api/src/__tests__/holosignDdl.test.ts asserts it.
--
-- No foreign key on any of the three tables, on purpose. A constraint rejected
-- on a character set or collation mismatch (errno 150) would make this file
-- unsafe to apply unattended, and the application already refuses to act on a
-- row whose owner or lease has gone. The Drizzle module still declares
-- .references(() => users.id) on holosign_connections.owner_id for typing; the
-- DDL deliberately does not carry it.

CREATE TABLE IF NOT EXISTS holosign_connections (
  id VARCHAR(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  owner_id VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  email VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  status ENUM('active','reconnect_required','revoked') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'active',
  source ENUM('account_request','pasted') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  account_request_id VARCHAR(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL DEFAULT NULL,
  api_key_encrypted TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL,
  api_key_iv VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL DEFAULT NULL,
  api_key_auth_tag VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL DEFAULT NULL,
  webhook_token VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  webhook_secret_encrypted TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL,
  webhook_secret_iv VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL DEFAULT NULL,
  webhook_secret_auth_tag VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL DEFAULT NULL,
  connected_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_error TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY holosign_connections_owner_id_unique (owner_id),
  UNIQUE KEY holosign_connections_webhook_token_unique (webhook_token)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One connection per landlord, which is what the unique key on owner_id says.
-- A reconnect updates the row in place and reuses `email`, because Holosign
-- ties the account to the address rather than to our row. There is no
-- plaintext key column at all: the API key and the webhook secret each take an
-- encrypted value plus an iv and an auth tag, matching what
-- apps/api/src/lib/encryption.ts returns. The iv and tag columns are
-- VARCHAR(64), following gocardless_connections and not the VARCHAR(50) of
-- import_sessions.

CREATE TABLE IF NOT EXISTS holosign_account_requests (
  id VARCHAR(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  owner_id VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  provider_request_id VARCHAR(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  email VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  status ENUM('pending','approved','declined','expired','collected','failed') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'pending',
  key_collected BOOLEAN NOT NULL DEFAULT 0,
  expires_at DATETIME NULL DEFAULT NULL,
  declined_at DATETIME NULL DEFAULT NULL,
  locked_until DATETIME NULL DEFAULT NULL,
  last_asked_on DATE NULL DEFAULT NULL,
  last_polled_at DATETIME NULL DEFAULT NULL,
  last_error TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY holosign_account_requests_provider_request_id_unique (provider_request_id),
  KEY holosign_account_requests_owner_idx (owner_id),
  KEY holosign_account_requests_status_idx (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- expires_at carries two meanings under one column: the approval deadline while
-- status is 'pending' and the key collection deadline once status is
-- 'approved'. Never read it without reading status in the same breath.
-- last_asked_on is a DATE and not a DATETIME because the per-day cap on asking
-- the provider again is counted in calendar days, in the schedule timezone.

CREATE TABLE IF NOT EXISTS lease_documents (
  id VARCHAR(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  lease_id VARCHAR(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  owner_id VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  kind ENUM('agreement','key_receipt') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  source ENUM('generated','uploaded') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  status ENUM('draft','sending','sent','partially_signed','completed','send_failed','expired','voided') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'draft',
  attempt INT NOT NULL DEFAULT 1,
  provider_document_id VARCHAR(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL DEFAULT NULL,
  language ENUM('nl','fr','de','en') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  inputs JSON NULL,
  signers JSON NULL,
  anchors JSON NULL,
  page_count INT NULL DEFAULT NULL,
  open_slot VARCHAR(80) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL DEFAULT NULL,
  send_requested_at DATETIME NULL DEFAULT NULL,
  error_code VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL DEFAULT NULL,
  retry_after_at DATETIME NULL DEFAULT NULL,
  source_pdf LONGBLOB NULL,
  source_pdf_sha256 CHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL DEFAULT NULL,
  sent_at DATETIME NULL DEFAULT NULL,
  expires_at DATETIME NULL DEFAULT NULL,
  completed_at DATETIME NULL DEFAULT NULL,
  completed_pdf LONGBLOB NULL,
  completed_pdf_bytes INT NULL DEFAULT NULL,
  completed_pdf_sha256 CHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL DEFAULT NULL,
  completed_delivered_at DATETIME NULL DEFAULT NULL,
  last_reconciled_at DATETIME NULL DEFAULT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY lease_documents_provider_document_id_unique (provider_document_id),
  UNIQUE KEY lease_documents_open_slot_uq (open_slot),
  KEY lease_documents_lease_kind_idx (lease_id, kind),
  KEY lease_documents_owner_idx (owner_id),
  KEY lease_documents_status_idx (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- open_slot holds '<lease_id>:<kind>' while the row is draft, sending, sent or
-- partially_signed and is NULL on every terminal status. MariaDB allows many
-- NULLs in a unique index, so lease_documents_open_slot_uq refuses a second
-- open document of the same kind on one lease even when two submits race,
-- which no application-level check can.
--
-- page_count is the page count of the exact bytes in source_pdf, stored when
-- the row is created, so the signature field check at send time compares
-- against the real document rather than against the highest anchor page.
--
-- send_requested_at records when the last send call to the provider was
-- started, which is what lets the reconciler tell a send still in flight from
-- one that never arrived.
--
-- The two LONGBLOB columns hold the bytes handed to the provider and the bytes
-- that came back. The source bytes are kept only until the document completes,
-- so a resend after a reconnect or a timeout goes out byte for byte unchanged
-- under the same idempotency key. They are written with pool.execute on the
-- binary protocol (packages/db/src/documentBytes.ts), never through a BullMQ
-- payload, which would turn a Buffer into {"type":"Buffer","data":[...]}.
--
-- Every TIMESTAMP column above carries an explicit DEFAULT CURRENT_TIMESTAMP.
-- With explicit_defaults_for_timestamp off, MariaDB gives the first TIMESTAMP
-- column that has no NULL, DEFAULT or ON UPDATE attribute an implicit
-- "DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP". These rows are
-- updated on every status change, so without the explicit DEFAULT the creation
-- time would silently move on every touch.

-- MariaDB stores ENUM values as ordinal indexes and has no ADD VALUE, so the
-- whole list is restated with 'rejected' appended LAST. Restating a superset in
-- the same order keeps existing rows intact and can be re-run without effect.
-- The order must stay byte-identical to the array in
-- packages/db/src/schema/webhookEvents.ts (asserted by
-- apps/api/src/__tests__/holosignDdl.test.ts). The NOT NULL and the
-- DEFAULT 'pending' are restated too, because MODIFY COLUMN replaces the whole
-- definition and would otherwise drop them.
ALTER TABLE webhook_events
  MODIFY COLUMN status ENUM(
    'pending',
    'processing',
    'processed',
    'failed',
    'skipped',
    'rejected'
  ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'pending';

-- Verify afterwards:
--   SHOW COLUMNS FROM holosign_connections;
--   SHOW COLUMNS FROM holosign_account_requests;
--   SHOW COLUMNS FROM lease_documents;
--   SHOW COLUMNS FROM webhook_events LIKE 'status';
-- Report the column count of each of the three new tables (16, 14 and 29) and
-- the status enum list, nothing else. No row contents leave the box.
-- None of the SHOW CREATE TABLE outputs may contain ON UPDATE anywhere. If one
-- does, MariaDB added the implicit clause and the table has to be corrected
-- before the feature is deployed.
