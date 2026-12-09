-- A token minted before the account signed out has to stop working. Nothing bound a token to a
-- device, and logout was local to the client, so a captured token kept working until it expired.
--
-- auth_time on the token is when the person actually authenticated. A mark written at sign-out and
-- compared against it refuses every token issued before that moment, and lets a fresh sign-in
-- through, because a new authentication carries a newer auth_time.
ALTER TABLE users ADD COLUMN IF NOT EXISTS sessions_valid_after_ms BIGINT NOT NULL DEFAULT 0;
