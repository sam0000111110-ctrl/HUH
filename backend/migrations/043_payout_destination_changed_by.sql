-- 043: who moved an account's payout destination, and when.
--
-- The two-person rule on payouts needs a recorded fact it can read: a destination change and the
-- approval of a payout at that destination have to be two different admins. Reconstructing that from
-- audit rows would be guessing at intent, so the destination row carries it directly. Written only
-- by the admin path, cleared when an approval confirms the change.
--
-- Both columns are nullable on purpose: a destination confirmed for the first time is a confirmation,
-- not a change, and a row written before this migration has no changer to name.

ALTER TABLE payout_destinations
  ADD COLUMN IF NOT EXISTS changed_by TEXT,
  ADD COLUMN IF NOT EXISTS changed_at TIMESTAMPTZ;
