-- Migration 013: the record windows that are not tied to an account.
--
-- Migration 012 recorded deletions per account (uid NOT NULL) because the money window is counted
-- from an account's last transaction. The call, stream and moderation windows are counted from the
-- record itself, and one pass can remove rows belonging to many accounts, so a deletion row needs to
-- be able to say "this many rows of this table, at this cutoff, under this window" without naming a
-- single owner.
--
--   * uid becomes nullable: NULL means the deletion was a record-window batch, not one account.
--   * window_name names which window removed the rows (callCompletions, callSessions,
--     broadcastSessions, moderationEvidence), so a reader can tell them apart without parsing the
--     table name. Money and account deletions leave it NULL, exactly as before.
--
-- Nothing else changes: the ledger's append-only trigger, the dry-run default and the per-pass audit
-- row all stay as migration 012 left them.

ALTER TABLE retention_purge_deletions ALTER COLUMN uid DROP NOT NULL;

ALTER TABLE retention_purge_deletions ADD COLUMN IF NOT EXISTS window_name TEXT;

CREATE INDEX IF NOT EXISTS idx_retention_purge_deletions_window
  ON retention_purge_deletions (window_name, purged_at DESC);
