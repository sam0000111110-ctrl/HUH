-- 053: the agent program - platform rewards, held gifts, agent-to-account transfers, and the
-- payout route an operator records for one agent.
--
-- Why a table for the issuance when the ledger row already exists: the ledger row is the coin. The
-- issuance is the decision - who paid, why, on whose authority - and one decision can carry both
-- coins and gifts. A gift is not a coin and must never appear in the ledger's supply arithmetic, so
-- the gifts hang off this row instead of off a second ledger entry.
--
-- Nothing here is a sale. There is no price column and no seller column on a transfer, on purpose:
-- an agent distributes what the platform gave it, and the app must never describe that as buying.

CREATE TABLE IF NOT EXISTS agent_reward_issuances (
    id TEXT PRIMARY KEY,
    uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
    coins BIGINT NOT NULL DEFAULT 0 CHECK (coins >= 0),
    gift_id TEXT,
    gift_quantity INT NOT NULL DEFAULT 0 CHECK (gift_quantity >= 0),
    reason_code TEXT NOT NULL CHECK (reason_code IN ('STREAM', 'ACTIVITY', 'INVITATION', 'OTHER')),
    note TEXT NOT NULL DEFAULT '',
    actor_uid TEXT NOT NULL DEFAULT '',
    client_request_key TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- An issuance that pays nothing is a client bug, not a record.
    CONSTRAINT agent_reward_issuance_pays_something CHECK (coins > 0 OR gift_quantity > 0),
    CONSTRAINT agent_reward_issuance_gift_pair CHECK (
      (gift_quantity = 0 AND gift_id IS NULL) OR (gift_quantity > 0 AND gift_id IS NOT NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS agent_reward_issuances_client_key
  ON agent_reward_issuances (uid, client_request_key);

CREATE INDEX IF NOT EXISTS agent_reward_issuances_uid_created
  ON agent_reward_issuances (uid, created_at DESC);

-- One row per gift the platform handed an agent. HELD until the agent passes it on, then
-- TRANSFERRED with the account it went to. The gift's catalog value is copied in at issue time so
-- the row still says what was given after the catalog price changes.
CREATE TABLE IF NOT EXISTS agent_gift_grants (
    id TEXT PRIMARY KEY,
    agent_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
    gift_id TEXT NOT NULL,
    gift_name TEXT NOT NULL DEFAULT '',
    coins_value BIGINT NOT NULL DEFAULT 0 CHECK (coins_value >= 0),
    issuance_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'HELD' CHECK (status IN ('HELD', 'TRANSFERRED')),
    transferred_to_uid TEXT,
    transferred_at TIMESTAMPTZ,
    transfer_key TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT agent_gift_grant_transfer_consistent CHECK (
      (status = 'HELD' AND transferred_to_uid IS NULL AND transferred_at IS NULL)
      OR (status = 'TRANSFERRED' AND transferred_to_uid IS NOT NULL AND transferred_at IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS agent_gift_grants_agent_status
  ON agent_gift_grants (agent_uid, status, created_at DESC);

CREATE INDEX IF NOT EXISTS agent_gift_grants_recipient
  ON agent_gift_grants (transferred_to_uid, transferred_at DESC)
  WHERE transferred_to_uid IS NOT NULL;

-- One agent's retry of one gift transfer answers with the grant it already moved.
CREATE UNIQUE INDEX IF NOT EXISTS agent_gift_grants_transfer_key
  ON agent_gift_grants (agent_uid, transfer_key)
  WHERE transfer_key IS NOT NULL;

-- One row per agent-to-account coin move. Both ledger halves point at it.
CREATE TABLE IF NOT EXISTS agent_coin_transfers (
    id TEXT PRIMARY KEY,
    from_uid TEXT NOT NULL,
    to_uid TEXT NOT NULL,
    coins BIGINT NOT NULL CHECK (coins > 0),
    note TEXT NOT NULL DEFAULT '',
    client_request_key TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT agent_coin_transfers_not_self CHECK (from_uid <> to_uid)
);

CREATE UNIQUE INDEX IF NOT EXISTS agent_coin_transfers_client_key
  ON agent_coin_transfers (from_uid, client_request_key);

CREATE INDEX IF NOT EXISTS agent_coin_transfers_to_uid
  ON agent_coin_transfers (to_uid, created_at DESC);

-- How one agent is paid, set by an operator. The money leaves through the manual payout that already
-- exists; this row is the route promised to this agent, and it is separate from payout_destinations
-- because a route like "cash to a wallet" has no bank account number to store.
CREATE TABLE IF NOT EXISTS agent_payout_methods (
    uid TEXT PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,
    method TEXT NOT NULL CHECK (method IN ('BANK_TRANSFER', 'WALLET_CASH', 'INSTAPAY', 'OTHER')),
    label TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    set_by TEXT NOT NULL DEFAULT '',
    set_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
