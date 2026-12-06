-- Migration 012: the one controlled way to delete money records that are past retention.
--
-- ledger_entries is append-only: migration 003 raises on any UPDATE or DELETE, which is what keeps
-- a balance from being rewritten after the fact. A retention period still has to be carried out
-- some day, so this migration adds a narrow, auditable exception:
--
--   * the exception is a session setting, not a role: only a connection that ran
--     `SET LOCAL huh.retention_purge = 'on'` inside its own transaction can delete, and the
--     setting dies with that transaction;
--   * UPDATE stays forbidden for everyone, including the purge;
--   * every delete that goes through the exception is written to retention_purge_deletions first,
--     so what was removed and when survives even after the row is gone.
--
-- Nothing else in the application sets the flag. backend/src/retentionPurge.js is the only writer.

CREATE TABLE IF NOT EXISTS retention_purge_deletions (
    id BIGSERIAL PRIMARY KEY,
    uid TEXT NOT NULL,
    table_name TEXT NOT NULL,
    row_count INT NOT NULL,
    money_cutoff TIMESTAMPTZ NOT NULL,
    purged_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_retention_purge_deletions_uid ON retention_purge_deletions (uid, purged_at DESC);

CREATE OR REPLACE FUNCTION prevent_ledger_entries_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('huh.retention_purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'ledger_entries is append-only: % is forbidden', TG_OP
    USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_ledger_entries_immutable ON ledger_entries;
CREATE TRIGGER trg_ledger_entries_immutable
  BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW
  EXECUTE FUNCTION prevent_ledger_entries_mutation();
