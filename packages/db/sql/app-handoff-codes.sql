-- Phase 13: single-use handoff codes that carry an already-authenticated
-- identity from a Chrome Custom Tab into the Android app's WebView (MOB-04).
-- A row holds only SHA-256 digests: `challenge`, the hash of the verifier the
-- device keeps to itself, and `code_hash`, the hash of the 60 second code that
-- reaches the app either through the verified App Link or through the claim
-- fallback. The row is deleted the moment a code is exchanged, so single use
-- is enforced by the delete being atomic, and a dump of this table yields
-- nothing exchangeable.
-- Apply to the `rentular` MariaDB after a `mysqldump rentular` backup.
-- Idempotent: safe to run more than once.
--
-- Hand-written on purpose: `drizzle-kit push` throws
-- `TypeError: reading 'checkConstraint'` while introspecting this MariaDB, and
-- `db:generate` replays a stale 0000 baseline (phantom CREATE TABLE and
-- unrelated statements against tables that already exist).
--
-- Purely additive: one new table, no existing table or enum is touched.
-- Apply BEFORE deploying the code that reads the table.
--
-- Mirrors packages/db/src/schema/appHandoffCodes.ts. Keep both sides in step
-- when either changes; apps/api/src/__tests__/appHandoffDdl.test.ts asserts it.

CREATE TABLE IF NOT EXISTS app_handoff_codes (
  id VARCHAR(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  challenge CHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  code_hash CHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL DEFAULT NULL,
  user_id VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  provider VARCHAR(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  claim_expires_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  code_expires_at TIMESTAMP NULL DEFAULT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY app_handoff_codes_challenge_unique (challenge),
  UNIQUE KEY app_handoff_codes_hash_unique (code_hash),
  KEY app_handoff_codes_claim_expires_idx (claim_expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- claim_expires_at carries an explicit DEFAULT CURRENT_TIMESTAMP on purpose.
-- With explicit_defaults_for_timestamp off, MariaDB gives the first TIMESTAMP
-- column that has no NULL, DEFAULT or ON UPDATE attribute an implicit
-- "DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP". The fallback
-- confirmation and the claim both run UPDATEs on this table, so without the
-- explicit DEFAULT the claim window would silently extend itself on every
-- touch. The code always sets claim_expires_at on insert, so the value of the
-- default never matters; its presence is what suppresses the implicit clause.

-- No foreign key to users on purpose. A row lives at most ten minutes plus the
-- sweep, the exchange refuses when the user row is gone, and a constraint that
-- is rejected on a character set or collation mismatch (errno 150) would make
-- this file unsafe to apply unattended.

-- Verify afterwards:
--   SHOW CREATE TABLE app_handoff_codes;
--   SELECT COUNT(*) FROM app_handoff_codes;
-- The SHOW CREATE TABLE output must not contain ON UPDATE anywhere. If it
-- does, MariaDB added the implicit clause and the table has to be corrected
-- before the feature is deployed.
