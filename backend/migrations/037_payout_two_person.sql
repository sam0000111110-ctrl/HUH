-- Who made the approval decision, kept apart from reviewer_uid, which every later decision
-- overwrites. The payout PAID step refuses when the reviewer confirming the transfer is the one who
-- approved it, so the row has to name the approver separately from the last reviewer.
ALTER TABLE payout_requests ADD COLUMN IF NOT EXISTS approved_by TEXT;
