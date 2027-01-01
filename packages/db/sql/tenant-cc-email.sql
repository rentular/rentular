-- Tenant copy address: a second address that receives every written
-- communication to a tenant (a court-appointed administrator, a guarantor),
-- plus a free-text label saying who that is. Both null means no copy address,
-- so every existing tenant keeps behaving exactly as before.
-- Apply to the `rentular` MariaDB after a `mysqldump rentular` backup, and
-- BEFORE deploying the code: Drizzle names every column in its selects, so new
-- code against a database without these columns fails every tenant read.
-- Idempotent: safe to run more than once. Hand-written because the drizzle-kit
-- 0000 baseline is stale and `db:generate` would replay unrelated changes.

ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS cc_email VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL;

ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS cc_label VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL;
