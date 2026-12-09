-- The underage lock lives in the ledger, and the rules read a mirror of it on the user document.
-- A mirror write that failed leaves this set, so the account's next authenticated request can land
-- it: the rule fails closed, so an unmirrored lock is an applicant refused for a field nobody
-- wrote. NULL means nothing is owed. Durable on the row, not in the process.
ALTER TABLE users ADD COLUMN IF NOT EXISTS underage_lock_pending_ms BIGINT;
