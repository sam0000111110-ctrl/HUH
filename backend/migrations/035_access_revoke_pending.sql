-- A revocation mark that failed to reach Firestore leaves this set, so the account's next
-- authenticated request can land it. NULL means nothing is owed. Durable on the row, not in the
-- process: a restart must not lose a mark the rules depend on.
ALTER TABLE users ADD COLUMN IF NOT EXISTS access_revoke_pending_ms BIGINT;
