-- 008: admin-editable paid gift catalog, public gift events, and account ranks.
--
-- Prices used to live in code (SERVER_GIFT_CATALOG). An admin now edits the catalog at
-- runtime, so it has to be a table the server reads before it prices a gift. The seed rows
-- match the shipped prices exactly, so an upgrade does not change what a gift costs.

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

-- One row per sent gift. Names are denormalized so the public feed and a profile's gift
-- history never depend on a later rename or a deleted account.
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
    is_public BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gift_events_created ON gift_events (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gift_events_recipient ON gift_events (recipient_uid, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gift_events_sender ON gift_events (sender_uid, created_at DESC);

-- Rank tiers: thresholds over the server-computed score. Editing these is an admin action
-- and is audited like any other economy change.
CREATE TABLE IF NOT EXISTS rank_tiers (
    tier TEXT PRIMARY KEY,
    name_ar TEXT NOT NULL,
    name_en TEXT NOT NULL DEFAULT '',
    min_score BIGINT NOT NULL CHECK (min_score >= 0),
    updated_by TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO gift_catalog (gift_id, name_ar, name_en, emoji, coins_cost, tier, animation_key, sound_key, sort_order)
VALUES
  ('gift_rose',    'وردة حمراء',   'Red Rose',    '🌹',  5,  'STANDARD',  'gift_rose',    'gift_rose',    10),
  ('gift_heart',   'قلب نيون',     'Neon Heart',  '💖',  15, 'STANDARD',  'gift_heart',   'gift_heart',   20),
  ('gift_crown',   'تاج الملوك',   'Royal Crown', '👑',  50, 'PREMIUM',   'gift_crown',   'gift_crown',   30),
  ('gift_diamond', 'ماسة زرقاء',   'Blue Diamond','💎',  100,'PREMIUM',   'gift_diamond', 'gift_diamond', 40),
  ('gift_car',     'سيارة رياضية', 'Sports Car',  '🏎️', 300,'LEGENDARY', 'gift_car',     'gift_car',     50),
  ('gift_rocket',  'صاروخ الفضاء', 'Space Rocket','🚀',  600,'LEGENDARY', 'gift_rocket',  'gift_rocket',  60)
ON CONFLICT (gift_id) DO NOTHING;

INSERT INTO rank_tiers (tier, name_ar, name_en, min_score)
VALUES
  ('BRONZE',   'برونزي',  'Bronze',   0),
  ('SILVER',   'فضي',     'Silver',   500),
  ('GOLD',     'ذهبي',    'Gold',     2000),
  ('PLATINUM', 'بلاتيني', 'Platinum', 6000),
  ('DIAMOND',  'ألماسي',  'Diamond',  15000),
  ('LEGEND',   'أسطوري',  'Legend',   40000)
ON CONFLICT (tier) DO NOTHING;
