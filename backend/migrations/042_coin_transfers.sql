-- Earned coins leaving the app as money: a per-account switch, the rate the option quotes, and one
-- row per transfer.
--
-- The rate is its own column and deliberately not `coins_per_usd`: that column is NOT NULL with a
-- 250 default, so a nullable rate cannot live there, and the payout rate and the transfer rate are
-- two different commercial decisions that must be able to move apart.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS coin_transfer_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS coin_transfer_enabled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS coin_transfer_enabled_by TEXT;

ALTER TABLE economy_config
  ADD COLUMN IF NOT EXISTS coin_transfer_coins_per_usd INT;

-- Nullable on purpose: NULL means the option is not priced, and a transfer is refused until an
-- operator sets a rate. A zero or negative rate is refused by the CHECK rather than read as unset,
-- because "unset" and "free" must not be the same value.
ALTER TABLE economy_config
  DROP CONSTRAINT IF EXISTS economy_config_coin_transfer_rate_positive;
ALTER TABLE economy_config
  ADD CONSTRAINT economy_config_coin_transfer_rate_positive
  CHECK (coin_transfer_coins_per_usd IS NULL OR coin_transfer_coins_per_usd > 0);

CREATE TABLE IF NOT EXISTS coin_transfers (
    id TEXT PRIMARY KEY,
    uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
    coins INT NOT NULL CHECK (coins > 0),
    -- The rate in force at send time, copied onto the row. The setting can move afterwards; what
    -- the agent agreed to cannot.
    rate_coins_per_usd INT NOT NULL CHECK (rate_coins_per_usd > 0),
    usd_cents BIGINT NOT NULL CHECK (usd_cents >= 0),
    from_host_coins INT NOT NULL DEFAULT 0,
    from_agency_coins INT NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('COMPLETED')),
    -- The client's key for one attempt. The unique index below is what makes a resend answer with
    -- the first transfer instead of moving the coins twice, even when two resends race.
    client_request_key TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS coin_transfers_client_key
  ON coin_transfers (uid, client_request_key);

CREATE INDEX IF NOT EXISTS coin_transfers_uid_created
  ON coin_transfers (uid, created_at DESC);
