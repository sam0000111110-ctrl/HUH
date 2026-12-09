-- Who changed the copy that changes without a release.
--
-- The overrides table answers what the copy says now and nothing else, so a legal link or a payment
-- sentence could be rewritten and there was no record of who did it or what it said before. One row
-- per write and per delete, written in the same transaction as the change itself.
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
