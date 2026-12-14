-- 054: the platform stops holding bank details.
--
-- The owner decided it: the account a payout goes to is arranged with him directly, and the app is
-- not to collect or store the IBAN or the account holder's name. The published privacy policy says
-- no bank details are held, and until this migration the code disagreed with it.
--
-- What this does, and what it deliberately does not:
--
--   * payout_requests: the four bank columns stop being written and the values already in them are
--     cleared. They are NOT dropped here. The deploy path is this migration set, so a drop is a
--     one-way door in production: a rollback to the previous build would have nowhere to put the
--     number back, and the owner's decision does not need that door closed today. A default of ''
--     keeps an insert that does not name them valid, which is exactly what the new code does.
--   * payout_destinations: emptied, not dropped, for the same reason. Nothing reads or writes it any
--     more (the admin route, the store methods and the permission that guarded it are gone).
--   * agent_payout_methods: the free-text label and note are emptied. They were the fields a wallet
--     number or an account nickname went into; the row keeps the method and the reason.
--   * audit_logs is left alone. It is append-only by trigger, and the audit rows that name a masked
--     account are history, not a store of bank details. Removing history is a retention decision,
--     not a schema one.
--
-- Idempotent: every statement is a no-op the second time it runs, and additive in the sense that
-- matters here - it removes no structure, so a deploy that has already applied it and a deploy that
-- never wrote a bank detail both end in the same state.

ALTER TABLE payout_requests ALTER COLUMN bank_account_holder SET DEFAULT '';
ALTER TABLE payout_requests ALTER COLUMN bank_name SET DEFAULT '';
ALTER TABLE payout_requests ALTER COLUMN iban_or_account SET DEFAULT '';

UPDATE payout_requests
   SET bank_account_holder = '',
       bank_name = '',
       iban_or_account = '',
       iban_masked = ''
 WHERE bank_account_holder <> ''
    OR bank_name <> ''
    OR iban_or_account <> ''
    OR iban_masked <> '';

DELETE FROM payout_destinations;

UPDATE agent_payout_methods
   SET label = '',
       note = ''
 WHERE label <> ''
    OR note <> '';
