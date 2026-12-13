-- 052: the contact on an invite is erased once it is no longer needed.
--
-- An invite carries a phone number or an email address that somebody typed about another person. It
-- is needed to deliver the offer and to match it to an account at sign-up; once the offer is decided
-- it is not needed for anything. Migration 051 required every row to keep one, which made a decided
-- invite keep a stranger's contact for ever and survive either account's deletion.
--
-- The contact stays while the offer can still be answered. A decided invite may carry none, and the
-- purge and the account-deletion path erase it. What is left behind is a hash, so a later dispute
-- about which person an offer went to can still be answered without keeping the value.

ALTER TABLE agency_invites DROP CONSTRAINT IF EXISTS agency_invites_has_a_contact;

ALTER TABLE agency_invites ADD CONSTRAINT agency_invites_has_a_contact CHECK (
    state <> 'PENDING' OR invitee_phone <> '' OR invitee_email <> ''
);

-- When the contact was erased. NULL means it is still there, which is what the purge looks for.
ALTER TABLE agency_invites ADD COLUMN IF NOT EXISTS contact_cleared_at TIMESTAMPTZ;

-- A digest of the erased contact: the row still says which person the offer went to, without keeping
-- the number or the address.
ALTER TABLE agency_invites ADD COLUMN IF NOT EXISTS invitee_contact_hash TEXT;
