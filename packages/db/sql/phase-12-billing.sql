-- Phase 12 billing. Apply on m1 after mysqldump; idempotent; drizzle-kit is not
-- used on this MariaDB.
--
-- Hand-written on purpose: `drizzle-kit push` throws
-- `TypeError: reading 'checkConstraint'` while introspecting this MariaDB, and
-- `db:generate` replays a stale 0000 baseline. Every statement here is safe to
-- run more than once.
--
-- Mirrors packages/db/src/schema/billing.ts, users.ts (billing_exempt) and
-- communications.ts (communications_owner_channel_sent_idx). Keep both sides in
-- step when either changes.
--
-- Verify after applying with:
--   SHOW COLUMNS FROM users LIKE 'billing_exempt';
--   SHOW CREATE TABLE billing_accounts;
--   SHOW INDEX FROM communications WHERE Key_name = 'communications_owner_channel_sent_idx';

-- Exemption from every plan limit and charge. Default FALSE, so applying this
-- file changes nothing for existing accounts until the UPDATE at the bottom.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS billing_exempt BOOLEAN NOT NULL DEFAULT FALSE;

-- Mirror of the Stripe subscription, one row per user. If the foreign key fails
-- because users.id has a different character set or collation, drop the
-- CONSTRAINT line and apply the rest. Do not alter users.id to make the key fit.
CREATE TABLE IF NOT EXISTS billing_accounts (
  user_id VARCHAR(255) NOT NULL PRIMARY KEY,
  stripe_customer_id VARCHAR(255) NULL UNIQUE,
  stripe_subscription_id VARCHAR(255) NULL,
  subscription_status VARCHAR(32) NULL,
  onbeperkt_item_id VARCHAR(255) NULL,
  bank_tracking_item_id VARCHAR(255) NULL,
  bank_tracking_quantity INT NOT NULL DEFAULT 0,
  current_period_end TIMESTAMP NULL,
  cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT billing_accounts_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Serves the per landlord SMS fair-use count (owner, channel, month window).
CREATE INDEX IF NOT EXISTS communications_owner_channel_sent_idx
  ON communications (owner_id, channel, sent_at);

-- The owner's account is exempt. Matched on email on purpose: the id is here
-- only so the result can be cross-checked.
-- Expected prod user id: a1e2c837-8130-438a-9a12-c285dda5cf27
UPDATE users SET billing_exempt = TRUE WHERE email = 'jnuyens@gmail.com';

SHOW CREATE TABLE billing_accounts;
