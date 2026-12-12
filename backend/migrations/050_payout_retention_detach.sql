-- P5-04: an account that ever requested a payout could not be deleted at all.
--
-- payout_requests.uid was NOT NULL REFERENCES users(uid) ON DELETE RESTRICT, and the deletion path
-- never removed those rows. So DELETE FROM users failed on the foreign key, the transaction rolled
-- back, `failed` climbed, and the same account was retried on every pass for ever with no alert -
-- while the bank details the row holds sat there with no retention window at all.
--
-- What this migration does about it is a decision, not a cascade:
--
--   * the payout row is a financial record and is KEPT. Deleting it would erase the evidence that
--     money left the platform, which is the record an accounting review or a chargeback asks for.
--   * the row is DETACHED from the person instead: uid becomes nullable with ON DELETE SET NULL, so
--     the delete can proceed, and uid_fingerprint keeps a keyed hash of the account so the rows of
--     one account can still be counted together for reconciliation without naming anyone.
--   * anonymised_at records when the detachment happened, so a reviewer can tell a live row from a
--     retained one.
--
-- The retention period for those rows is still an open question with the owner, recorded in
-- docs/RETENTION.md: this migration deliberately does not invent one and does not delete them.
--
-- The second half is the retry loop. A deletion that cannot succeed must not retry for ever
-- silently: users gains the three columns the purge needs to count attempts, keep the last error and
-- park an account that will never succeed, and the purge stops selecting a parked account and says
-- so in its run log.

ALTER TABLE payout_requests ALTER COLUMN uid DROP NOT NULL;

-- RESTRICT becomes SET NULL: the row survives the account, and the delete is no longer refused.
-- Dropped first so the statement is the same whether the constraint carries its default name or an
-- older one from a hand-patched database.
ALTER TABLE payout_requests DROP CONSTRAINT IF EXISTS payout_requests_uid_fkey;
ALTER TABLE payout_requests
  ADD CONSTRAINT payout_requests_uid_fkey
  FOREIGN KEY (uid) REFERENCES users(uid) ON DELETE SET NULL;

-- A keyed hash of the account the payout belonged to. Not reversible without the key, and enough to
-- group the retained rows of one account for reconciliation after the account itself is gone.
ALTER TABLE payout_requests ADD COLUMN IF NOT EXISTS uid_fingerprint TEXT;
ALTER TABLE payout_requests ADD COLUMN IF NOT EXISTS anonymised_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_payout_requests_uid_fingerprint
  ON payout_requests (uid_fingerprint, created_at DESC);

-- Why an account was parked, and how many times the purge tried. A row that can never be deleted is
-- a question for a person, not something to retry every night.
ALTER TABLE users ADD COLUMN IF NOT EXISTS retention_attempts INT NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS retention_last_error TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS retention_permanent_failure_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_users_retention_parked
  ON users (retention_permanent_failure_at)
  WHERE retention_permanent_failure_at IS NOT NULL;
