-- The moderation queue now lists low-trust reports first, then newest, so the open reports need an
-- index on that order. Partial, because the queue only ever pages PENDING_REVIEW rows.
CREATE INDEX IF NOT EXISTS moderation_reports_open_low_trust_idx
  ON moderation_reports (low_trust DESC, created_at DESC, id DESC)
  WHERE status = 'PENDING_REVIEW';
