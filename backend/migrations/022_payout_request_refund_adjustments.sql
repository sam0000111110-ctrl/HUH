-- A refund that lands after a payout request was reserved claws back part of the request, and a
-- request reduced below the payout minimum is rejected with the remainder returned to earnings. That
-- leaves rows whose amount is legitimately zero, so the positive-amount check has to allow zero; the
-- status and refund_adjustments carry the story of what happened to the original amount.
ALTER TABLE payout_requests DROP CONSTRAINT IF EXISTS payout_requests_amount_coins_check;
ALTER TABLE payout_requests ADD CONSTRAINT payout_requests_amount_coins_check CHECK (amount_coins >= 0);

-- One entry per refund that reduced this request: the message and buyer behind it, the amount
-- removed, the previous and new amount, whether the request was rejected, what went back to
-- earnings, and the admin who approved the amount being reduced.
ALTER TABLE payout_requests ADD COLUMN IF NOT EXISTS refund_adjustments JSONB NOT NULL DEFAULT '[]'::jsonb;
