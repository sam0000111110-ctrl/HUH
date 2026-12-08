-- A host can withdraw their own payout request while it is still waiting or approved but unpaid.
-- The row needs the time it happened: reviewed_at stays null, because nobody reviewed it, and the
-- only other record would be the audit row.
ALTER TABLE payout_requests ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
