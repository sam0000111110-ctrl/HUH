-- WP5: Broadcast badge levels, per-user broadcaster stats, and stream session history.
BEGIN;

ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_number TEXT NOT NULL DEFAULT '';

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

-- Append-only broadcast session history. stream_id is unique so a session is
-- recorded exactly once even if an end signal is delivered twice.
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

INSERT INTO badge_levels (level, name_ar, name_en, min_broadcast_seconds, min_total_views) VALUES
    (1,  'موهبة صاعدة',  'Rising Talent',     18000,      100),
    (2,  'مذيع نشيط',    'Active Broadcaster', 72000,     500),
    (3,  'نجم الشاشة',   'Screen Star',        180000,    2000),
    (4,  'محترف البث',   'Broadcast Pro',      432000,    5000),
    (5,  'نجم ذهبي',     'Golden Star',        1080000,   15000),
    (6,  'أسطورة محلية', 'Local Legend',       2160000,   40000),
    (7,  'أيقونة',       'Icon',               4320000,   100000),
    (8,  'سوبر ستار',    'Superstar',          9000000,   250000),
    (9,  'أسطورة عالمية','Global Legend',      18000000,  600000),
    (10, 'ملك البث',     'Broadcast King',     36000000,  1500000)
ON CONFLICT (level) DO NOTHING;

COMMIT;
