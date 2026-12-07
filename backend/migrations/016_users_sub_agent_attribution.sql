-- Which sub-agent a host belongs to, so an agency can be paid per sub-agent instead of per agency.
--
-- Nullable on purpose: a host with no attribution reads as "unknown", never as zero, and the
-- agency dashboard reports no revenue and no commission for a sub-agent that has no hosts
-- attributed to it rather than reporting 0 as if it had been computed.
ALTER TABLE users ADD COLUMN IF NOT EXISTS sub_agent_uid TEXT;

-- The dashboard reads this per agency owner, and the attribution is set when a host joins an
-- agency under one of its sub-agents.
CREATE INDEX IF NOT EXISTS idx_users_sub_agent_uid ON users (sub_agent_uid) WHERE sub_agent_uid IS NOT NULL;
