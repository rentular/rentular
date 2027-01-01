-- Deferred first indexation: the earliest date a contract allows indexation to
-- be applied, when it is later than the first anniversary (a renovation lease,
-- for example). Null means the first anniversary, so every existing lease keeps
-- behaving exactly as before.
-- Apply to the `rentular` MariaDB after a `mysqldump rentular` backup, and
-- BEFORE deploying the code: Drizzle names every column in its selects, so new
-- code against a database without this column fails every lease read.
-- Idempotent: safe to run more than once. Hand-written because the drizzle-kit
-- 0000 baseline is stale and `db:generate` would replay unrelated changes.

ALTER TABLE leases
  ADD COLUMN IF NOT EXISTS indexation_first_date DATE NULL;
