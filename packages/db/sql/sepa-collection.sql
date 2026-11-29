-- Automatic SEPA collection (PAY-04 / D-02, D-04, D-06, D-39): the per-lease
-- lead time plus three stamps on the payment row the debit belongs to.
--
-- leases.sepa_lead_days is how many days before the rent due date the daily
-- job submits the direct debit. 0 means submit on the due date itself. The job
-- clamps the resulting charge_date up to the mandate's
-- next_possible_charge_date, because GoCardless rejects a charge_date earlier
-- than that rather than rolling it forward (D-25).
--
-- payments.sepa_auto_retried_at: a non-NULL stamp means the one automatic
-- retry of a failed debit has already been used, so the daily job never
-- retries the same row twice (D-06). The manual retry button (PAY-05) is
-- unaffected.
--
-- payments.landlord_mandate_notified_at: one landlord notice per lease per
-- period when the mandate is missing or dead (D-04), stamped on the period's
-- own row the way landlord_notified_at and landlord_due_notified_at already
-- are.
--
-- payments.sepa_attempt is part of the GoCardless idempotency key. It goes up
-- by one only when GoCardless cancels this row's debit and the rent stays owed
-- (D-39), so the next collection of that row is a new payment to GoCardless
-- while a replay of the same collection is not.
--
-- No enum is touched by this file: payments.status already has `processing`
-- and communications.type already has `landlord_notification` (D-23).
-- Apply to the `rentular` MariaDB after a `mysqldump rentular` backup.
-- Idempotent: safe to run more than once.
--
-- Hand-written on purpose: `drizzle-kit push` throws
-- `TypeError: reading 'checkConstraint'` while introspecting this MariaDB, and
-- `db:generate` replays a stale 0000 baseline (phantom CREATE TABLE and
-- unrelated ALTER TABLE statements against tables that already exist).
--
-- Verify with:
--   SHOW COLUMNS FROM leases LIKE 'sepa_lead_days';
--   SHOW COLUMNS FROM payments LIKE '%notified_at';

ALTER TABLE leases
  ADD COLUMN IF NOT EXISTS sepa_lead_days INT NOT NULL DEFAULT 5;

ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS sepa_auto_retried_at TIMESTAMP NULL,
  ADD COLUMN IF NOT EXISTS landlord_mandate_notified_at TIMESTAMP NULL,
  ADD COLUMN IF NOT EXISTS sepa_attempt INT NOT NULL DEFAULT 0;
