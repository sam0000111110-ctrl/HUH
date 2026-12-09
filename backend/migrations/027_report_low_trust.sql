-- A report filed by an account that had already spent its ordinary daily allowance, or whose type and
-- reason disagree about whether it is a safety report, is still filed and marked here so the queue can
-- order by it. This is a triage signal, never a reason to refuse the report.
ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS low_trust BOOLEAN NOT NULL DEFAULT FALSE;
