-- The destination a human confirmed for an account. A payout request cannot move money to a
-- different holder, bank or account number; a change goes through the admin route, which needs the
-- payout-review permission and a reason, and writes an audit row naming the old and new masked
-- destinations.
CREATE TABLE IF NOT EXISTS payout_destinations (
  uid TEXT PRIMARY KEY,
  bank_account_holder TEXT NOT NULL,
  bank_name TEXT NOT NULL,
  iban_encrypted TEXT NOT NULL,
  iban_masked TEXT NOT NULL,
  confirmed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_by TEXT
);
