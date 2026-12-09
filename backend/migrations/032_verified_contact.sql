-- A phone number or an email on an account is worth exactly what the proof behind it is worth. Both
-- are posted by the client, so neither is proof of anything; only the token's verified phone_number
-- claim (and, for email, email_verified) says the person controls it. The value now carries the flag
-- that says whether it was proved, so a screen can show "unverified" instead of presenting a typed
-- number as confirmed.
--
-- Everything already stored was client-posted, so both flags start false: no row becomes "verified"
-- because of this migration.
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_verified BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT FALSE;
