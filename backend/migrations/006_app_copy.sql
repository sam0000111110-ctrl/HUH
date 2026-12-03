-- WP6: server-side overrides for app copy.
--
-- The app ships its own strings so every screen renders offline. Copy that changes
-- often (announcements, onboarding, legal links) is edited here instead, so changing a
-- sentence does not need a new release. A key that has no row falls back to the string
-- bundled in the app, which is why a bad or empty table can never blank a screen.
BEGIN;

CREATE TABLE IF NOT EXISTS app_copy_overrides (
    copy_key TEXT NOT NULL,
    lang TEXT NOT NULL,
    text TEXT NOT NULL,
    updated_by TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (copy_key, lang)
);

-- The read path asks for one language at a time.
CREATE INDEX IF NOT EXISTS app_copy_overrides_lang_idx ON app_copy_overrides (lang);

COMMIT;
