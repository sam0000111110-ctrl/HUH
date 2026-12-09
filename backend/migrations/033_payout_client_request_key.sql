-- A payout request the client minted a key for. The transport can resend a POST whose connection
-- dropped after the server committed: without a stored key that resend either becomes a second
-- request or, more often, a 409 for a request that is already in review, which tells the host their
-- withdrawal failed while their money is being held.
--
-- Nullable and additive: a caller that sends no key keeps the old behaviour exactly, and every row
-- written before this migration stays valid. The index is partial so the many nulls do not collide.
ALTER TABLE payout_requests ADD COLUMN IF NOT EXISTS client_request_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_payout_request_client_key
  ON payout_requests (uid, client_request_key) WHERE client_request_key IS NOT NULL;
