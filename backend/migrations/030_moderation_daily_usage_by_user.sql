-- The daily moderation sample cap (MODERATION_DAILY_MAX_SAMPLES, MODERATION_DAILY_BUDGET_USD) is
-- one number for the whole day, and until now nothing measured who spent it. A single account
-- sending frames as fast as the route accepts them could exhaust it, and then every live room in
-- the app fell back to manual review with nothing checking it for the rest of the day. This table
-- is the per-account half of the same counter: one row per account per day, moved only by samples
-- a provider actually scored.
CREATE TABLE IF NOT EXISTS moderation_daily_usage_by_user (
    day_key TEXT NOT NULL,
    user_uid TEXT NOT NULL,
    sample_count INT NOT NULL DEFAULT 0 CHECK (sample_count >= 0),
    estimated_cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (estimated_cost_usd >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (day_key, user_uid)
);
