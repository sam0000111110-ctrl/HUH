-- Migration 062: a report counts toward the automatic ban only when it was allowed to.
--
-- Ten distinct reporters inside seven days bans an account and the devices it has been seen on. That
-- count is now the count of filings whose reporter had actually met the target (a chat or a call the
-- server saw) and whose account was old enough to be a person rather than a throwaway. The verdict is
-- taken where the chat and the call can be read - the report route, src/reportTrust.js - and stored on
-- the row, so the count stays one query and the queue can say why a filing did not count.
--
-- Existing rows are backfilled as not counting. They were filed under the old rule, and there is no
-- relationship evidence to re-evaluate them against; a count that includes them would let a wave of
-- reports filed before this deploy still ban someone. A ban already applied is untouched - this
-- migration changes what a future threshold is reached by, not what happened.
ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS counts_toward_ban BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS trust_evidence TEXT;

-- The threshold reads (target, window, counting) on every filing.
CREATE INDEX IF NOT EXISTS idx_moderation_reports_counting_threshold
  ON moderation_reports (target_user_id, created_at DESC)
  WHERE counts_toward_ban;
