-- Who made the approval decision, kept apart from reviewer_uid, which every later decision
-- overwrites. The payout PAID step refuses when the reviewer confirming the transfer is the one who
-- approved it, so the row has to name the approver separately from the last reviewer.
--
-- No default on the column: a default would invent an approver for rows nobody approved. The
-- backfill is safe for exactly this population, rows already APPROVED when this lands, because on
-- such a row the last decision was the approval, so reviewer_uid IS the approver. The two paths that
-- could make that false do not reach it: the clawback path only moves a row back to PENDING_REVIEW,
-- and the duplicate-approval path returns without overwriting reviewer_uid.
ALTER TABLE payout_requests ADD COLUMN IF NOT EXISTS approved_by TEXT;

UPDATE payout_requests SET approved_by = reviewer_uid WHERE status = 'APPROVED' AND approved_by IS NULL;
