-- VIP monthly subscription: the first recurring product in the app.
--
-- Two tables, because the two facts are different. `subscriptions` is the current state of an
-- account's membership (what the app shows and what the perks read). `subscription_grants` is
-- the record of each period that was paid for, keyed on the Play order id: Google re-delivers
-- renewals and the client retries the same purchase token, so the grant has to be idempotent
-- independently of the current state row.
CREATE TABLE IF NOT EXISTS subscriptions (
    uid TEXT PRIMARY KEY,
    plan_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    active_until TIMESTAMPTZ NOT NULL,
    auto_renewing BOOLEAN NOT NULL DEFAULT FALSE,
    last_order_id TEXT,
    last_purchase_token TEXT,
    price_usd NUMERIC(10, 2) NOT NULL DEFAULT 0,
    verification_source TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS subscription_grants (
    grant_key TEXT PRIMARY KEY,
    uid TEXT NOT NULL,
    plan_id TEXT NOT NULL,
    purchase_token TEXT NOT NULL,
    order_id TEXT,
    coins_credited INTEGER NOT NULL CHECK (coins_credited >= 0),
    period_end TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_subscription_grants_uid ON subscription_grants (uid, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_subscriptions_active_until ON subscriptions (active_until);
