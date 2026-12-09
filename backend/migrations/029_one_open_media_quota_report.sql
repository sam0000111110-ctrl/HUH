-- One open MEDIA_QUOTA report per account. The sweep files it from a read-then-insert, so two sweeps
-- at the same instant, or two server instances, both saw no open row and both inserted: a reviewer
-- got two rows for one account and had to dismiss one. The index is what makes the row decide.
CREATE UNIQUE INDEX IF NOT EXISTS moderation_reports_open_media_quota_idx
  ON moderation_reports (target_user_id)
  WHERE report_type = 'MEDIA_QUOTA' AND status = 'PENDING_REVIEW';
