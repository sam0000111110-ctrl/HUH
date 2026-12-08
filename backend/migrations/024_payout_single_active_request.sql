-- One active payout request per host. Both halves of the store already refuse a second one, but that
-- check runs in application code before the insert: two requests racing through it leave a host with
-- two pending payouts and the reviewer holding two rows for the same money. The partial unique index
-- makes the database the guard, so the case cannot exist whatever the code does.
CREATE UNIQUE INDEX IF NOT EXISTS payout_requests_one_active_per_uid
  ON payout_requests (uid) WHERE status IN ('PENDING_REVIEW', 'APPROVED');
