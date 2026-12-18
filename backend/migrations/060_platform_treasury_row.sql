-- 060: the platform treasury row exists from the first migration, not from the first gift.
--
-- Every gift and every charge credits the treasury: the charge calls
-- `_moneyEnsure(client, { uid: PLATFORM_TREASURY_UID })` before it writes the PLATFORM_REVENUE ledger
-- row (backend/src/ledger/postgresLedgerStore.js, `_creditPlatformRevenueTx`). With
-- MONEY_ACCOUNT_READONLY on - a flag on the launch page in docs/FLAG_REGISTER.md - that ensure is a
-- read: an account a charge touches has to exist already, because creating it while holding money
-- locks was the bug the flag removes.
--
-- Nothing created this row. The old upsert created it on the first charge a database ever took, which
-- is why every database that had traded already had it, and a database built from the migrations
-- alone had nothing. On a genuinely fresh database the first gift ever sent answered
-- 409 ACCOUNT_NOT_FOUND with the flag on. Measured on a clean seed on 18 December: 100% of gift sends
-- and 100% of boost purchases failed, at every concurrency level.
--
-- The values are the ones `_ensureUserTx` writes for the treasury uid, derived from that function
-- rather than invented here:
--   display_name  'خزينة المنصة'      (the treasury branch's name, not the caller's)
--   email ''      email_verified FALSE (a charge passes no address)
--   phone_number ''                   (sanitizePhoneNumber of nothing)
--   phone_verified FALSE
--   referral_code generateReferralCode('__platform__') = 'HUH-' + the first six hex characters of
--                 sha256('__platform__'), upper-cased. Written as that expression rather than as the
--                 literal so the row stays derived from the uid it names.
--   is_admin TRUE, admin_role 'SUPER_ADMIN'  (the treasury branch's role)
-- and the wallet row is inserted the way `_ensureUserTx` inserts it, with the table's own defaults.
--
-- ON CONFLICT DO NOTHING, twice: a database that has traded already has both rows, and this migration
-- has to change nothing there - not the display name, not the wallet balance, not the role. Running it
-- again after it has run creates nothing and overwrites nothing.
INSERT INTO users (uid, display_name, email, email_verified, phone_number, phone_verified, referral_code, is_admin, admin_role)
VALUES (
  '__platform__',
  'خزينة المنصة',
  '',
  FALSE,
  '',
  FALSE,
  'HUH-' || upper(substr(encode(sha256('__platform__'::bytea), 'hex'), 1, 6)),
  TRUE,
  'SUPER_ADMIN'
)
ON CONFLICT (uid) DO NOTHING;

INSERT INTO wallet_accounts (uid) VALUES ('__platform__') ON CONFLICT (uid) DO NOTHING;
