-- Child-safety reports are urgent and carry a record of what was done, so nothing depends on memory.
-- No content is stored here: only ids, timestamps and the reference a person types after filing.
ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS priority TEXT NOT NULL DEFAULT 'NORMAL';
ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS content_hidden_at TIMESTAMPTZ;
ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS evidence_noted_at TIMESTAMPTZ;
ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS external_report_ref TEXT;
ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS external_reported_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_moderation_reports_priority ON moderation_reports (priority, created_at DESC) WHERE priority <> 'NORMAL';
