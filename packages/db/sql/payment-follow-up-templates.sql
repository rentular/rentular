-- Per-language reminder templates (NTF-05 / D-12, D-32): one JSON document per
-- channel, keyed language then level. Shapes:
--   email_templates: { "<lang>": { "<level>": { "subject": ..., "body": ... } } }
--   sms_templates:   { "<lang>": { "<level>": "..." } }
-- with lang in nl, fr, de, en and level in friendly, formal, final. Only the
-- keys the landlord actually overrode are present. A missing key means
-- "no override": the reminder falls back to the built-in default template in
-- the tenant's language (D-13), and "reset to default" (D-16) deletes the key
-- rather than storing a copy of the default.
-- The nine flat template columns (friendly_subject, friendly_body,
-- formal_subject, formal_body, final_subject, final_body,
-- sms_friendly_message, sms_formal_message, sms_final_message) are
-- deliberately left in place: the resolver reads the JSON first and falls back
-- to them, so a half-finished deploy cannot break the live reminder pipeline.
-- No enum is touched by this file.
-- Apply to the `rentular` MariaDB after a `mysqldump rentular` backup.
-- Idempotent: safe to run more than once.
--
-- Hand-written on purpose: `drizzle-kit push` throws
-- `TypeError: reading 'checkConstraint'` while introspecting this MariaDB, and
-- `db:generate` replays a stale 0000 baseline (phantom CREATE TABLE and
-- unrelated ALTER TABLE statements against tables that already exist).
--
-- Verify with:
--   SHOW COLUMNS FROM payment_follow_up_settings LIKE '%_templates';

ALTER TABLE payment_follow_up_settings
  ADD COLUMN IF NOT EXISTS email_templates JSON NULL,
  ADD COLUMN IF NOT EXISTS sms_templates JSON NULL;
