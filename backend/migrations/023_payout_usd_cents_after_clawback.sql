-- A refund can claw a payout request back to zero, so its USD figure has to be allowed to reach zero
-- with it: the bank transfer is computed from usd_equivalent_cents, and a row that keeps the original
-- figure pays out for coins the request no longer holds. Both constraints move together.
ALTER TABLE payout_requests DROP CONSTRAINT IF EXISTS payout_requests_usd_equivalent_cents_check;
ALTER TABLE payout_requests ADD CONSTRAINT payout_requests_usd_equivalent_cents_check CHECK (usd_equivalent_cents >= 0);
