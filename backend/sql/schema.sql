-- Authoritative PostgreSQL Schema for HUH / Ayer Production Backend
-- Synchronized with migrations 001..004 (WP-0, WP-2, WP-1, WP-3, WP-4). Financial tables strictly enforce ON DELETE RESTRICT and ledger_entries is append-only via trigger.

CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    filename TEXT NOT NULL,
    checksum TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
    uid TEXT PRIMARY KEY,
    display_name TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    phone_number TEXT NOT NULL DEFAULT '',
    phone_verified BOOLEAN NOT NULL DEFAULT FALSE,
    email_verified BOOLEAN NOT NULL DEFAULT FALSE,
    photo_url TEXT,
    bio TEXT NOT NULL DEFAULT '',
    country TEXT NOT NULL DEFAULT '',
    country_code TEXT NOT NULL DEFAULT '',
    gender TEXT NOT NULL DEFAULT '',
    dob TEXT,
    age_years INT NOT NULL DEFAULT 0,
    age_verified BOOLEAN NOT NULL DEFAULT FALSE,
    age_verification_status TEXT NOT NULL DEFAULT 'UNVERIFIED',
    is_admin BOOLEAN NOT NULL DEFAULT FALSE,
    admin_role TEXT NOT NULL DEFAULT 'NONE' CHECK (admin_role IN ('NONE', 'SUPER_ADMIN', 'FINANCE_ADMIN', 'MODERATION_ADMIN', 'AGENCY_MANAGER')),
    admin_permissions TEXT[], -- per-admin grants, migration 047 - NULL means the role's preset applies
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED', 'BANNED')),
    status_reason TEXT,
    status_updated_at BIGINT,
    status_updated_by TEXT,
    access_revoke_pending_ms BIGINT,
    -- Set at sign-out (migration 038): a token whose auth_time is older is refused.
    sessions_valid_after_ms BIGINT NOT NULL DEFAULT 0,
    underage_lock_pending_ms BIGINT,
    underage_locked BOOLEAN NOT NULL DEFAULT FALSE,
    underage_locked_reason TEXT,
    underage_locked_at BIGINT,
    is_agent BOOLEAN NOT NULL DEFAULT FALSE,
    is_host BOOLEAN NOT NULL DEFAULT FALSE,
    host_status TEXT NOT NULL DEFAULT 'NONE',
    agent_commission_percent INT NOT NULL DEFAULT 20,
    -- The primary agent's cut of an agent's commission share (migration 044). 10 is the shipped default.
    primary_cut_percent INT NOT NULL DEFAULT 10,
    host_commission_percent INT NOT NULL DEFAULT 50,
    agency_id TEXT NOT NULL DEFAULT '',
    agency_name TEXT NOT NULL DEFAULT '',
    -- The sub-agent this host is attributed to, or NULL when no attribution was recorded.
    sub_agent_uid TEXT,
    referral_code TEXT NOT NULL DEFAULT '',
    profile_visibility TEXT NOT NULL DEFAULT 'PUBLIC',
    direct_message_permission TEXT NOT NULL DEFAULT 'EVERYONE',
    accepted_terms_at BIGINT,
    accepted_privacy_at BIGINT,
    deleted_at BIGINT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- The send-coins switch, per account. Off means the option does not exist for that account.
    coin_transfer_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    coin_transfer_enabled_at TIMESTAMPTZ,
    coin_transfer_enabled_by TEXT,
    -- The deletion retry loop (migration 050). A soft-deleted account the purge could not remove
    -- counts its attempts, keeps the last error, and is parked once it can never succeed, so it
    -- stops being retried every night in silence.
    retention_attempts INT NOT NULL DEFAULT 0,
    retention_last_error TEXT,
    retention_permanent_failure_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_users_retention_parked
  ON users (retention_permanent_failure_at)
  WHERE retention_permanent_failure_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS wallet_accounts (
    uid TEXT PRIMARY KEY REFERENCES users(uid) ON DELETE RESTRICT,
    points_balance BIGINT NOT NULL DEFAULT 0 CHECK (points_balance >= 0),
    debt_coins BIGINT NOT NULL DEFAULT 0 CHECK (debt_coins >= 0),
    held_coins BIGINT NOT NULL DEFAULT 0 CHECK (held_coins >= 0),
    host_earnings_coins BIGINT NOT NULL DEFAULT 0 CHECK (host_earnings_coins >= 0),
    sub_agents_earnings_coins BIGINT NOT NULL DEFAULT 0 CHECK (sub_agents_earnings_coins >= 0),
    reserved_payout_coins BIGINT NOT NULL DEFAULT 0 CHECK (reserved_payout_coins >= 0),
    platform_revenue_coins BIGINT NOT NULL DEFAULT 0 CHECK (platform_revenue_coins >= 0),
    total_accumulated_points BIGINT NOT NULL DEFAULT 0 CHECK (total_accumulated_points >= 0),
    total_points_spent BIGINT NOT NULL DEFAULT 0 CHECK (total_points_spent >= 0),
    last_daily_claim_ms BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ledger_holds (
    hold_id TEXT PRIMARY KEY,
    uid TEXT NOT NULL REFERENCES users(uid) ON DELETE RESTRICT,
    purpose TEXT NOT NULL,
    reference_id TEXT,
    amount_coins BIGINT NOT NULL CHECK (amount_coins > 0),
    captured_coins BIGINT NOT NULL DEFAULT 0 CHECK (captured_coins >= 0),
    released_coins BIGINT NOT NULL DEFAULT 0 CHECK (released_coins >= 0),
    status TEXT NOT NULL DEFAULT 'ACTIVE',
    idempotency_key TEXT UNIQUE NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    settled_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_ledger_holds_uid_status ON ledger_holds (uid, status);
-- Admin host-application queue: keyset pagination by (updated_at, uid) per status (migration 007).
CREATE INDEX IF NOT EXISTS idx_users_host_status_updated ON users (host_status, updated_at DESC, uid DESC);

CREATE TABLE IF NOT EXISTS ledger_entries (
    id BIGSERIAL PRIMARY KEY,
    entry_uuid TEXT UNIQUE NOT NULL,
    uid TEXT NOT NULL REFERENCES users(uid) ON DELETE RESTRICT,
    entry_type TEXT NOT NULL,
    bucket TEXT NOT NULL DEFAULT 'POINTS',
    delta BIGINT NOT NULL,
    balance_after BIGINT CONSTRAINT ledger_entries_balance_after_check CHECK (CASE WHEN entry_type = 'PLATFORM_REVENUE' THEN balance_after IS NULL OR balance_after >= 0 ELSE NOT (balance_after IS NULL) AND balance_after >= 0 END),
    idempotency_key TEXT UNIQUE NOT NULL,
    reference_id TEXT,
    description TEXT NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ledger_entries_uid_created ON ledger_entries (uid, created_at DESC);
-- Gift recipients and other per-type ledger reads (migration 007).
CREATE INDEX IF NOT EXISTS idx_ledger_entries_uid_type_created ON ledger_entries (uid, entry_type, created_at DESC);

CREATE OR REPLACE FUNCTION prevent_ledger_entries_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'ledger_entries is append-only: % is forbidden', TG_OP
    USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_ledger_entries_immutable ON ledger_entries;
CREATE TRIGGER trg_ledger_entries_immutable
  BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW
  EXECUTE FUNCTION prevent_ledger_entries_mutation();

CREATE TABLE IF NOT EXISTS economy_config (
    id INT PRIMARY KEY DEFAULT 1,
    host_commission_percent INT NOT NULL DEFAULT 50,
    agent_commission_percent INT NOT NULL DEFAULT 20,
    platform_commission_percent INT NOT NULL DEFAULT 30,
    min_platform_percent INT NOT NULL DEFAULT 15,
    coins_per_usd INT NOT NULL DEFAULT 250,
    min_payout_coins INT NOT NULL DEFAULT 500,
    -- Nullable with no default since migration 018: NULL means "no operator has chosen", and the
    -- money path answers it with PAYOUT_SETTLEMENT_HOLD_HOURS (48 hours by default). The 24 that
    -- used to sit here was a published number nothing enforced, so a database built from this file
    -- applied a 24-hour hold that the migrations' database does not. An operator's number wins.
    payout_hold_hours INT,
    -- 30, not the 25 this file carried: 25 is exactly what the three daily missions pay, so the
    -- most engaged user was told they were at the limit the moment they finished them. Migration
    -- 017 sets both this default and the rows still holding 25.
    daily_free_reward_cap_coins INT NOT NULL DEFAULT 30,
    -- Nullable: the send-coins rate is its own commercial setting, and null means the option is not
    -- priced. It is not coins_per_usd, which is NOT NULL with a default and cannot express "unset".
    coin_transfer_coins_per_usd INT,
    updated_by TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT economy_config_coin_transfer_rate_positive
      CHECK (coin_transfer_coins_per_usd IS NULL OR coin_transfer_coins_per_usd > 0)
);

-- Earned coins leaving the app as money. One row per transfer, the rate copied in at send time.
CREATE TABLE IF NOT EXISTS coin_transfers (
    id TEXT PRIMARY KEY,
    uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
    coins INT NOT NULL CHECK (coins > 0),
    rate_coins_per_usd INT NOT NULL CHECK (rate_coins_per_usd > 0),
    usd_cents BIGINT NOT NULL CHECK (usd_cents >= 0),
    from_host_coins INT NOT NULL DEFAULT 0,
    from_agency_coins INT NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('COMPLETED')),
    client_request_key TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS coin_transfers_client_key
  ON coin_transfers (uid, client_request_key);

CREATE INDEX IF NOT EXISTS coin_transfers_uid_created
  ON coin_transfers (uid, created_at DESC);

-- The agent program (migration 053). A platform reward is a mint with a reason on it; a gift grant
-- is a gift the platform gave an agent and the agent may pass on; a coin transfer is one
-- agent-to-account move. None of these is a sale: no price, no seller.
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
    CONSTRAINT agent_reward_issuance_pays_something CHECK (coins > 0 OR gift_quantity > 0),
    CONSTRAINT agent_reward_issuance_gift_pair CHECK (
      (gift_quantity = 0 AND gift_id IS NULL) OR (gift_quantity > 0 AND gift_id IS NOT NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS agent_reward_issuances_client_key
  ON agent_reward_issuances (uid, client_request_key);

CREATE INDEX IF NOT EXISTS agent_reward_issuances_uid_created
  ON agent_reward_issuances (uid, created_at DESC);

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

CREATE UNIQUE INDEX IF NOT EXISTS agent_gift_grants_transfer_key
  ON agent_gift_grants (agent_uid, transfer_key)
  WHERE transfer_key IS NOT NULL;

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

-- Retired. Migration 054 emptied the label and note (a wallet route in this market is a phone
-- number, so free text there was an account identifier with a friendlier name), and 055 cleared the
-- rows: the owner's decision on 14 December 2026 is that the app has no withdrawal at all, an agent
-- transfers coins to the admin account like any other user, and he settles the money outside the
-- app. Nothing reads or writes this table. It stays because a drop is a one-way door on a rollback,
-- the same reason 054 kept payout_destinations.
CREATE TABLE IF NOT EXISTS agent_payout_methods (
    uid TEXT PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,
    method TEXT NOT NULL CHECK (method IN ('BANK_TRANSFER', 'WALLET_CASH', 'INSTAPAY', 'OTHER')),
    label TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    set_by TEXT NOT NULL DEFAULT '',
    set_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS daily_device_claims (
    device_hash TEXT NOT NULL,
    day_key TEXT NOT NULL,
    last_daily_claim_ms BIGINT NOT NULL DEFAULT 0,
    free_coins_claimed BIGINT NOT NULL DEFAULT 0 CHECK (free_coins_claimed >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (device_hash, day_key)
);

CREATE TABLE IF NOT EXISTS daily_activity_counters (
    uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
    day_key TEXT NOT NULL,
    activity_type TEXT NOT NULL,
    activity_count INT NOT NULL DEFAULT 0 CHECK (activity_count >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (uid, day_key, activity_type)
);

CREATE TABLE IF NOT EXISTS iap_transactions (
    id BIGSERIAL PRIMARY KEY,
    purchase_token TEXT UNIQUE NOT NULL,
    order_id TEXT,
    uid TEXT NOT NULL REFERENCES users(uid) ON DELETE RESTRICT,
    package_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    coins_credited BIGINT NOT NULL CHECK (coins_credited > 0),
    -- amount_micros is NOT revenue when amount_source is 'catalog_usd': it is our own USD price
    -- list, not what Google charged. Anything that sums this column must filter on amount_source.
    amount_micros BIGINT NOT NULL DEFAULT 0,
    currency_code TEXT NOT NULL DEFAULT 'USD',
    amount_source TEXT NOT NULL DEFAULT 'catalog_usd',
    revenue_micros BIGINT GENERATED ALWAYS AS (CASE WHEN amount_source = 'google_play' THEN amount_micros ELSE 0 END) STORED,
    purchase_state INT NOT NULL,
    acknowledged BOOLEAN NOT NULL DEFAULT FALSE,
    obfuscated_external_account_id TEXT,
    is_voided BOOLEAN NOT NULL DEFAULT FALSE,
    voided_at TIMESTAMPTZ,
    voided_reason TEXT,
    verification_source TEXT NOT NULL,
    verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- The rank score and the leaderboard sum purchases per account, so a fresh database needs the
-- same index migration 056 puts on an existing one. Without it that read scans the table once per
-- account, and the leaderboard scans it 20,000 times in one query.
CREATE INDEX IF NOT EXISTS idx_iap_transactions_uid ON iap_transactions (uid);

CREATE TABLE IF NOT EXISTS agencies (
    id TEXT PRIMARY KEY,
    owner_uid TEXT NOT NULL,
    name TEXT NOT NULL,
    country TEXT NOT NULL DEFAULT '',
    commission_percent INT NOT NULL DEFAULT 20 CHECK (commission_percent BETWEEN 1 AND 70),
    status TEXT NOT NULL DEFAULT 'ACTIVE',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agency_memberships (
    uid TEXT PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,
    agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'SUB_AGENT',
    parent_agent_uid TEXT,
    commission_percent INT NOT NULL DEFAULT 20,
    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- A sub-agent is invited as a real account, not minted as a uid (migration 051). The membership above
-- is written when the invitee accepts, against the account they signed up for and verified.
CREATE TABLE IF NOT EXISTS agency_invites (
    id TEXT PRIMARY KEY,
    agency_id TEXT NOT NULL,
    inviter_uid TEXT NOT NULL,
    invitee_phone TEXT NOT NULL DEFAULT '',
    invitee_email TEXT NOT NULL DEFAULT '',
    commission_percent INT NOT NULL,
    state TEXT NOT NULL DEFAULT 'PENDING'
      CHECK (state IN ('PENDING', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'CANCELLED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    decided_at TIMESTAMPTZ,
    accepted_uid TEXT,
    -- When the contact was erased (migration 052). NULL means it is still there.
    contact_cleared_at TIMESTAMPTZ,
    -- A digest of the erased contact, so the row still says which person the offer went to.
    invitee_contact_hash TEXT,
    -- The contact is needed while the offer can still be answered; a decided one may carry none.
    CONSTRAINT agency_invites_has_a_contact CHECK (
      state <> 'PENDING' OR invitee_phone <> '' OR invitee_email <> ''
    ),
    CONSTRAINT agency_invites_rate_range CHECK (commission_percent BETWEEN 0 AND 100),
    CONSTRAINT agency_invites_decision_consistent CHECK (
      (state = 'PENDING' AND decided_at IS NULL AND accepted_uid IS NULL)
      OR (state = 'ACCEPTED' AND decided_at IS NOT NULL AND accepted_uid IS NOT NULL)
      OR (state IN ('DECLINED', 'EXPIRED', 'CANCELLED') AND decided_at IS NOT NULL AND accepted_uid IS NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS agency_invites_one_pending_per_person
  ON agency_invites (inviter_uid, lower(invitee_phone), lower(invitee_email))
  WHERE state = 'PENDING';

CREATE INDEX IF NOT EXISTS agency_invites_pending_by_phone
  ON agency_invites (lower(invitee_phone)) WHERE state = 'PENDING';
CREATE INDEX IF NOT EXISTS agency_invites_pending_by_email
  ON agency_invites (lower(invitee_email)) WHERE state = 'PENDING';
CREATE INDEX IF NOT EXISTS agency_invites_by_inviter
  ON agency_invites (inviter_uid, created_at DESC);

CREATE TABLE IF NOT EXISTS payout_requests (
    id TEXT PRIMARY KEY,
    -- Nullable with ON DELETE SET NULL since migration 050: the row is a financial record and is
    -- kept, but it must not stop the account row from being deleted. Deleting the row would erase
    -- the evidence that money left; detaching it keeps that evidence and drops the person.
    uid TEXT REFERENCES users(uid) ON DELETE SET NULL,
    amount_coins BIGINT NOT NULL CHECK (amount_coins >= 0),
    usd_equivalent_cents BIGINT NOT NULL CHECK (usd_equivalent_cents >= 0),
    payout_method TEXT NOT NULL,
    -- Retired by migration 054, when the owner decided the platform holds no bank details: nothing
    -- reads or writes these four, and every stored value was cleared. They stay, with a default so
    -- an insert that does not name them is valid, because dropping a column is a one-way door in a
    -- deploy whose only path is this migration set. The bank details the payout needs are arranged
    -- with the owner, not stored here.
    bank_account_holder TEXT NOT NULL DEFAULT '',
    bank_name TEXT NOT NULL DEFAULT '',
    iban_or_account TEXT NOT NULL DEFAULT '',
    iban_masked TEXT NOT NULL DEFAULT '',
    from_sub_agents_coins BIGINT NOT NULL DEFAULT 0 CHECK (from_sub_agents_coins >= 0),
    from_host_coins BIGINT NOT NULL DEFAULT 0 CHECK (from_host_coins >= 0),
    earliest_review_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
    refund_adjustments JSONB NOT NULL DEFAULT '[]'::jsonb,
    status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
    reviewer_uid TEXT,
    approved_by TEXT,
    reviewer_note TEXT,
    payment_reference TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    reviewed_at TIMESTAMPTZ,
    cancelled_at TIMESTAMPTZ,
    client_request_key TEXT,
    -- A keyed hash of the account, so the retained rows of one account still group together for
    -- reconciliation after the account itself is gone. Set by the deletion path, never by a request.
    uid_fingerprint TEXT,
    anonymised_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_payout_requests_status ON payout_requests (status, created_at DESC);

-- One active request per host, enforced by the database rather than by the check in the store.
CREATE UNIQUE INDEX IF NOT EXISTS payout_requests_one_active_per_uid
  ON payout_requests (uid) WHERE status IN ('PENDING_REVIEW', 'APPROVED');
-- The key the client minted for one withdrawal attempt (migration 033). Partial, so the rows that
-- carry no key do not collide with each other.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_payout_request_client_key
  ON payout_requests (uid, client_request_key) WHERE client_request_key IS NOT NULL;
-- Per-user payout history (migration 007).
CREATE INDEX IF NOT EXISTS idx_payout_requests_uid_created ON payout_requests (uid, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payout_requests_uid_fingerprint
  ON payout_requests (uid_fingerprint, created_at DESC);

-- The destination a human confirmed for an account (migration 034).
--
-- Retired by migration 054: the admin route that wrote it, the store methods that read it and the
-- PAYOUTS_IBAN_REVEAL permission that opened a stored number are all gone, and the table was
-- emptied. It stays defined rather than dropped for the reason the migration gives - a drop is a
-- one-way door and the owner can decide it separately. Nothing reads or writes it.
CREATE TABLE IF NOT EXISTS payout_destinations (
    uid TEXT PRIMARY KEY,
    bank_account_holder TEXT NOT NULL,
    bank_name TEXT NOT NULL,
    iban_encrypted TEXT NOT NULL,
    iban_masked TEXT NOT NULL,
    confirmed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    confirmed_by TEXT,
    -- Who moved the destination, and when. Written only by the admin path, cleared when an approval
    -- confirms the change; the two-person rule reads these (migration 043).
    changed_by TEXT,
    changed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS age_verifications (
    uid TEXT PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,
    display_name TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    dob TEXT NOT NULL,
    age_years INT NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
    reviewer_uid TEXT,
    rejection_reason TEXT,
    accepted_terms_at BIGINT NOT NULL,
    accepted_privacy_at BIGINT NOT NULL,
    submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    reviewed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS call_governance_config (
    id INT PRIMARY KEY DEFAULT 1,
    config_json JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS call_sessions (
    call_id TEXT PRIMARY KEY,
    room_name TEXT NOT NULL,
    caller_id TEXT NOT NULL,
    callee_id TEXT NOT NULL,
    call_type TEXT NOT NULL,
    status TEXT NOT NULL,
    payload_json JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_call_sessions_status ON call_sessions (status, updated_at DESC);
-- Boot loads every call of the current month for the budget/minute caps, so this read must not scan.
CREATE INDEX IF NOT EXISTS idx_call_sessions_updated_at ON call_sessions (updated_at DESC);

CREATE TABLE IF NOT EXISTS call_alerts (
    alert_id TEXT PRIMARY KEY,
    dedup_key TEXT,
    payload_json JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_call_alerts_created ON call_alerts (created_at DESC);

CREATE TABLE IF NOT EXISTS call_completions (
    call_id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    call_type TEXT NOT NULL,
    caller_id TEXT NOT NULL,
    callee_id TEXT NOT NULL,
    payload_json JSONB NOT NULL,
    logged_at BIGINT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_call_completions_logged_at ON call_completions (logged_at DESC);

CREATE TABLE IF NOT EXISTS moderation_reports (
    id TEXT PRIMARY KEY,
    report_type TEXT NOT NULL,
    target_user_id TEXT,
    stream_id TEXT,
    reporter_uid TEXT NOT NULL,
    reason TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
    action_taken TEXT,
    reviewer_uid TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    reviewed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS user_blocks (
    blocker_uid TEXT NOT NULL,
    blocked_uid TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (blocker_uid, blocked_uid)
);

CREATE TABLE IF NOT EXISTS underage_device_locks (
    device_hash TEXT PRIMARY KEY,
    uid TEXT,
    dob_submitted TEXT,
    reason TEXT NOT NULL DEFAULT 'UNDERAGE_SUBMISSION',
    locked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS moderation_samples (
    id TEXT PRIMARY KEY,
    stream_id TEXT,
    user_uid TEXT NOT NULL,
    sample_type TEXT NOT NULL DEFAULT 'STREAM_FRAME',
    provider TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'CLEAN',
    risk_score DOUBLE PRECISION NOT NULL DEFAULT 0,
    labels_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    estimated_cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
    action_taken TEXT,
    reviewer_uid TEXT,
    details TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    reviewed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_moderation_samples_status_created ON moderation_samples (status, created_at DESC);

CREATE TABLE IF NOT EXISTS moderation_daily_usage (
    day_key TEXT PRIMARY KEY,
    sample_count INT NOT NULL DEFAULT 0 CHECK (sample_count >= 0),
    estimated_cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (estimated_cost_usd >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Per-account half of the same daily cap: one account cannot spend the whole day's allowance.
CREATE TABLE IF NOT EXISTS moderation_daily_usage_by_user (
    day_key TEXT NOT NULL,
    user_uid TEXT NOT NULL,
    sample_count INT NOT NULL DEFAULT 0 CHECK (sample_count >= 0),
    estimated_cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (estimated_cost_usd >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (day_key, user_uid)
);

CREATE TABLE IF NOT EXISTS audit_logs (
    id BIGSERIAL PRIMARY KEY,
    actor_uid TEXT NOT NULL,
    action TEXT NOT NULL,
    target_id TEXT,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One stream end is one row: the writer inserts ON CONFLICT DO NOTHING against this (041).
CREATE UNIQUE INDEX IF NOT EXISTS audit_logs_stream_ended_dedupe_key
    ON audit_logs ((details->>'dedupeKey'))
    WHERE action = 'STREAM_ENDED';

-- WP5: broadcast badges (see migrations/005_broadcast_badges.sql)
CREATE TABLE IF NOT EXISTS badge_levels (
    level INT PRIMARY KEY CHECK (level BETWEEN 1 AND 20),
    name_ar TEXT NOT NULL,
    name_en TEXT NOT NULL DEFAULT '',
    min_broadcast_seconds BIGINT NOT NULL DEFAULT 0 CHECK (min_broadcast_seconds >= 0),
    min_total_views BIGINT NOT NULL DEFAULT 0 CHECK (min_total_views >= 0),
    updated_by TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS broadcaster_stats (
    uid TEXT PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,
    total_broadcast_seconds BIGINT NOT NULL DEFAULT 0 CHECK (total_broadcast_seconds >= 0),
    total_views BIGINT NOT NULL DEFAULT 0 CHECK (total_views >= 0),
    current_level INT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS broadcast_sessions (
    id TEXT PRIMARY KEY,
    stream_id TEXT NOT NULL UNIQUE,
    host_uid TEXT NOT NULL,
    started_at_ms BIGINT NOT NULL,
    ended_at_ms BIGINT NOT NULL,
    duration_seconds BIGINT NOT NULL CHECK (duration_seconds >= 0),
    total_joins INT NOT NULL DEFAULT 0 CHECK (total_joins >= 0),
    peak_viewers INT NOT NULL DEFAULT 0 CHECK (peak_viewers >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_broadcast_sessions_host ON broadcast_sessions(host_uid);

-- Buyer refund requests for paid media: the queue an admin works through. `status` is free text
-- rather than a CHECK list, because the set grows (PENDING, APPROVED, REJECTED, FAILED, CANCELLED)
-- and a constraint that pins it turns a new outcome into a failed migration at deploy time.
CREATE TABLE IF NOT EXISTS media_refund_requests (
    id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL,
    buyer_uid TEXT NOT NULL,
    seller_uid TEXT,
    coins INTEGER NOT NULL,
    paid_at TIMESTAMPTZ,
    status TEXT NOT NULL DEFAULT 'PENDING',
    note TEXT NOT NULL DEFAULT '',
    reviewer_uid TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    decided_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_media_refund_requests_status ON media_refund_requests (status, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_media_refund_requests_pending ON media_refund_requests (message_id, buyer_uid) WHERE status = 'PENDING';
CREATE TABLE IF NOT EXISTS app_copy_overrides (
    copy_key TEXT NOT NULL,
    lang TEXT NOT NULL,
    text TEXT NOT NULL,
    updated_by TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (copy_key, lang)
);
CREATE INDEX IF NOT EXISTS app_copy_overrides_lang_idx ON app_copy_overrides (lang);

-- Who changed the copy, and what it said before (see migrations/031_app_copy_history.sql).
CREATE TABLE IF NOT EXISTS app_copy_history (
    id BIGSERIAL PRIMARY KEY,
    copy_key TEXT NOT NULL,
    lang TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('UPSERT', 'DELETE')),
    old_text TEXT,
    new_text TEXT,
    actor_uid TEXT,
    changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS app_copy_history_key_lang_idx ON app_copy_history (copy_key, lang, changed_at DESC);

CREATE TABLE IF NOT EXISTS gift_catalog (
    gift_id TEXT PRIMARY KEY,
    name_ar TEXT NOT NULL,
    name_en TEXT NOT NULL DEFAULT '',
    emoji TEXT NOT NULL DEFAULT '',
    coins_cost BIGINT NOT NULL CHECK (coins_cost > 0),
    tier TEXT NOT NULL DEFAULT 'STANDARD',
    animation_key TEXT NOT NULL DEFAULT '',
    sound_key TEXT NOT NULL DEFAULT '',
    sort_order INT NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    updated_by TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_gift_catalog_active_sort ON gift_catalog (is_active, sort_order);

CREATE TABLE IF NOT EXISTS gift_events (
    id TEXT PRIMARY KEY,
    sender_uid TEXT NOT NULL,
    sender_name TEXT NOT NULL DEFAULT '',
    recipient_uid TEXT NOT NULL,
    recipient_name TEXT NOT NULL DEFAULT '',
    gift_id TEXT NOT NULL,
    gift_name TEXT NOT NULL DEFAULT '',
    coins_cost BIGINT NOT NULL CHECK (coins_cost > 0),
    stream_id TEXT,
    is_public BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_gift_events_created ON gift_events (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gift_events_recipient ON gift_events (recipient_uid, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gift_events_sender ON gift_events (sender_uid, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gift_events_gift_id ON gift_events (gift_id);
-- The per-stream feed and the per-stream coin total both filter on stream_id and order by created_at,
-- so a fresh database needs the same index migration 045 puts on an existing one.
CREATE INDEX IF NOT EXISTS idx_gift_events_stream ON gift_events (stream_id, created_at DESC)
    WHERE stream_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS rank_tiers (
    tier TEXT PRIMARY KEY,
    name_ar TEXT NOT NULL,
    name_en TEXT NOT NULL DEFAULT '',
    min_score BIGINT NOT NULL CHECK (min_score >= 0),
    updated_by TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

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
ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS chat_id TEXT;
ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS message_id TEXT;
ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS priority TEXT NOT NULL DEFAULT 'NORMAL';
ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS content_hidden_at TIMESTAMPTZ;
ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS evidence_noted_at TIMESTAMPTZ;
ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS low_trust BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS moderation_reports_open_low_trust_idx ON moderation_reports (low_trust DESC, created_at DESC, id DESC) WHERE status = 'PENDING_REVIEW';
ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS external_report_ref TEXT;
ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS external_reported_at TIMESTAMPTZ;
ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS counts_toward_ban BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS trust_evidence TEXT;
CREATE INDEX IF NOT EXISTS idx_moderation_reports_counting_threshold ON moderation_reports (target_user_id, created_at DESC) WHERE counts_toward_ban;
CREATE INDEX IF NOT EXISTS idx_moderation_reports_priority ON moderation_reports (priority, created_at DESC) WHERE priority <> 'NORMAL';
CREATE UNIQUE INDEX IF NOT EXISTS moderation_reports_open_media_quota_idx ON moderation_reports (target_user_id) WHERE report_type = 'MEDIA_QUOTA' AND status = 'PENDING_REVIEW';

CREATE TABLE IF NOT EXISTS retention_purge_deletions (
    id BIGSERIAL PRIMARY KEY,
    -- Nullable since migration 013: the record windows purge rows that belong to no account
    -- (call and stream records), so a NOT NULL here refused those deletions.
    uid TEXT,
    table_name TEXT NOT NULL,
    row_count INT NOT NULL,
    money_cutoff TIMESTAMPTZ NOT NULL,
    purged_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_retention_purge_deletions_uid ON retention_purge_deletions (uid, purged_at DESC);
ALTER TABLE retention_purge_deletions ADD COLUMN IF NOT EXISTS window_name TEXT;
CREATE INDEX IF NOT EXISTS idx_retention_purge_deletions_window
  ON retention_purge_deletions (window_name, purged_at DESC);

CREATE INDEX IF NOT EXISTS idx_users_sub_agent_uid ON users (sub_agent_uid) WHERE sub_agent_uid IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS payout_requests_payment_reference_paid_uniq
  ON payout_requests (payment_reference)
  WHERE status = 'PAID';
ALTER TABLE wallet_accounts
  ADD COLUMN IF NOT EXISTS free_coins_remaining BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS host_earnings_withdrawable_coins BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sub_agents_earnings_withdrawable_coins BIGINT NOT NULL DEFAULT 0;
ALTER TABLE ledger_holds
  ADD COLUMN IF NOT EXISTS free_coins_held BIGINT NOT NULL DEFAULT 0;

-- =====================================================================
-- Objects below were missing from this file and are reproduced verbatim from backend/migrations,
-- which is the authoritative source (docs/DEPLOY_RUNBOOK.md). This file is the parity reference: a
-- fresh database built from it must match a freshly migrated one, and backend/test/schemaDrift.test.js
-- fails when the two disagree.
-- =====================================================================

-- 040: the report threshold, the device record it needs, the ban it applies, and the appeal that
-- is the only way back. The comments in migrations/040 carry the reasoning.
CREATE INDEX IF NOT EXISTS idx_moderation_reports_target_created
    ON moderation_reports (target_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS user_devices (
    device_hash TEXT NOT NULL,
    uid TEXT NOT NULL,
    last_seen_ms BIGINT NOT NULL,
    PRIMARY KEY (device_hash, uid)
);

CREATE INDEX IF NOT EXISTS idx_user_devices_uid ON user_devices (uid);

CREATE TABLE IF NOT EXISTS moderation_device_bans (
    device_hash TEXT NOT NULL,
    uid TEXT NOT NULL,
    reason TEXT NOT NULL,
    report_id TEXT,
    banned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    lifted_at TIMESTAMPTZ,
    lifted_by TEXT,
    PRIMARY KEY (device_hash, uid)
);

CREATE TABLE IF NOT EXISTS moderation_appeals (
    id TEXT PRIMARY KEY,
    uid TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'REPORT_THRESHOLD_BAN',
    statement TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'PENDING',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    decided_at TIMESTAMPTZ,
    decided_by TEXT,
    decision_note TEXT
);

CREATE INDEX IF NOT EXISTS idx_moderation_appeals_status ON moderation_appeals (status, created_at);

CREATE UNIQUE INDEX IF NOT EXISTS ux_moderation_appeals_open_per_uid
    ON moderation_appeals (uid) WHERE status = 'PENDING';

-- Coin provenance subset constraints and the ended-call retry index mirror production migrations.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'wallet_free_coins_within_balance') THEN
    ALTER TABLE wallet_accounts ADD CONSTRAINT wallet_free_coins_within_balance
      CHECK (free_coins_remaining >= 0 AND free_coins_remaining <= points_balance);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'wallet_host_withdrawable_within_earnings') THEN
    ALTER TABLE wallet_accounts ADD CONSTRAINT wallet_host_withdrawable_within_earnings
      CHECK (host_earnings_withdrawable_coins >= 0 AND host_earnings_withdrawable_coins <= host_earnings_coins);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'wallet_sub_agents_withdrawable_within_earnings') THEN
    ALTER TABLE wallet_accounts ADD CONSTRAINT wallet_sub_agents_withdrawable_within_earnings
      CHECK (sub_agents_earnings_withdrawable_coins >= 0 AND sub_agents_earnings_withdrawable_coins <= sub_agents_earnings_coins);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'hold_free_coins_within_amount') THEN
    ALTER TABLE ledger_holds ADD CONSTRAINT hold_free_coins_within_amount
      CHECK (free_coins_held >= 0 AND free_coins_held <= amount_coins);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_call_sessions_ended_billing_retry ON call_sessions (call_id)
  WHERE payload_json @> '{"endedBillingRetry":true}';

-- The commission floor migration 019 enforces. Without it a database built from this file accepts a
-- published floor below the 15 percent the money path has always applied, which is the one thing the
-- constraint exists to refuse. Named as the migration names it.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'economy_config_min_platform_percent_check') THEN
    ALTER TABLE economy_config ADD CONSTRAINT economy_config_min_platform_percent_check
      CHECK (min_platform_percent >= 15 AND min_platform_percent <= 100);
  END IF;
END $$;

-- The leaderboard snapshot (migration 057). The creator leaderboard's aggregate runs in the
-- background once per interval and writes (uid, score, position) here; the read path is two index
-- scans over these rows. `leaderboard_snapshot_meta` is one row and carries the age of the snapshot,
-- which the read path checks before it serves anything.
CREATE TABLE IF NOT EXISTS leaderboard_snapshot (
    uid TEXT PRIMARY KEY,
    score BIGINT NOT NULL CHECK (score > 0),
    rank_position INT NOT NULL CHECK (rank_position > 0),
    computed_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_leaderboard_snapshot_position ON leaderboard_snapshot (rank_position);

CREATE TABLE IF NOT EXISTS leaderboard_snapshot_meta (
    id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    computed_at TIMESTAMPTZ NOT NULL,
    rows_written INT NOT NULL DEFAULT 0 CHECK (rows_written >= 0),
    duration_ms INT NOT NULL DEFAULT 0 CHECK (duration_ms >= 0)
);

-- The durable background-job queue (migration 061). Five recurring passes run as rows here instead
-- of as setInterval calls in the API process: a claim is one UPDATE over SELECT ... FOR UPDATE SKIP
-- LOCKED, a crashed worker's lease expires and the row is claimable again, a failure backs off and
-- finally dead-letters, and a live dedupe key keeps a recurring pass from queueing behind itself.
-- docs/BACKGROUND_JOBS.md carries the contract and what a second run of each job does.
CREATE TABLE IF NOT EXISTS background_jobs (
    id BIGSERIAL PRIMARY KEY,
    kind TEXT NOT NULL CHECK (length(kind) > 0),
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'succeeded', 'dead')),
    run_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    attempts INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    max_attempts INT NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
    locked_until TIMESTAMPTZ,
    locked_by TEXT,
    last_error TEXT,
    dedupe_key TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_background_jobs_due ON background_jobs (run_at, id) WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_background_jobs_expired ON background_jobs (locked_until) WHERE status = 'running';

CREATE UNIQUE INDEX IF NOT EXISTS idx_background_jobs_live_dedupe ON background_jobs (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('pending', 'running');

CREATE INDEX IF NOT EXISTS idx_background_jobs_dead ON background_jobs (kind, finished_at DESC) WHERE status = 'dead';

CREATE INDEX IF NOT EXISTS idx_background_jobs_finished ON background_jobs (finished_at) WHERE status IN ('succeeded', 'dead');

-- The treasury total, materialised from the ledger (migration 059).
CREATE TABLE IF NOT EXISTS platform_revenue_totals (
    id TEXT PRIMARY KEY DEFAULT 'treasury' CHECK (id = 'treasury'),
    total_coins BIGINT NOT NULL DEFAULT 0,
    last_entry_id BIGINT NOT NULL DEFAULT 0 CHECK (last_entry_id >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
