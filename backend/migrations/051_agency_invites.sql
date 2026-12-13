-- 051: a secondary agent is a real account that was invited, not a uid the server minted.
--
-- `recruitSubAgent` used to mint `sub_<10 hex>` and write the membership against it. Nothing created
-- an auth record, so the account the commission accrued to could never sign in: it could not set a
-- payout destination, could not withdraw, received no notification, had no chat identity, and could
-- never have agreed to anything. This table is the invite that replaces that path.
--
-- An invite is an offer addressed to one contact. It carries the offered rate, because the rate is a
-- term of the offer and must not move under the invitee's feet between the offer and the acceptance.
-- It carries the invitee's phone or email and nothing else: the person is not a user yet, so the only
-- personal data stored about them is what delivering the invite needs. The membership is written at
-- accept time, against the account the invitee signed up for and verified.
--
-- `state` is the whole lifecycle. EXPIRED is written when the row is read or acted on after
-- `expires_at`, so an invite is never accepted on a stale timestamp and no scheduler has to run for
-- that to hold.

CREATE TABLE IF NOT EXISTS agency_invites (
    id TEXT PRIMARY KEY,
    agency_id TEXT NOT NULL,
    inviter_uid TEXT NOT NULL,
    -- Only one of the two is used in practice; both empty is refused by the CHECK below, because an
    -- invite nobody can be shown to is not an invite.
    invitee_phone TEXT NOT NULL DEFAULT '',
    invitee_email TEXT NOT NULL DEFAULT '',
    -- The rate offered, frozen here. NOT NULL because an offer with no terms is not an offer.
    commission_percent INT NOT NULL,
    state TEXT NOT NULL DEFAULT 'PENDING'
      CHECK (state IN ('PENDING', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'CANCELLED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    decided_at TIMESTAMPTZ,
    -- The real account that accepted. No foreign key on purpose: this is the record of who agreed to
    -- what, and it has to survive the account being deleted.
    accepted_uid TEXT,
    CONSTRAINT agency_invites_has_a_contact CHECK (invitee_phone <> '' OR invitee_email <> ''),
    CONSTRAINT agency_invites_rate_range CHECK (commission_percent BETWEEN 0 AND 100),
    -- A decided invite always says when it was decided, and only an accepted one names an account.
    -- Without this a row could read "accepted" with nobody to attribute the acceptance to.
    CONSTRAINT agency_invites_decision_consistent CHECK (
      (state = 'PENDING' AND decided_at IS NULL AND accepted_uid IS NULL)
      OR (state = 'ACCEPTED' AND decided_at IS NOT NULL AND accepted_uid IS NOT NULL)
      OR (state IN ('DECLINED', 'EXPIRED', 'CANCELLED') AND decided_at IS NOT NULL AND accepted_uid IS NULL)
    )
);

-- One open offer per person per agency. Compared case-insensitively, because an address that differs
-- only in case is the same person and a second pending invite to them is the duplicate the create path
-- refuses anyway; this index is what holds when two creates race past that check.
CREATE UNIQUE INDEX IF NOT EXISTS agency_invites_one_pending_per_person
  ON agency_invites (inviter_uid, lower(invitee_phone), lower(invitee_email))
  WHERE state = 'PENDING';

-- The invitee's own list is "what is pending for this phone or this email", so both sides are indexed
-- on the same lower-cased form the query compares against.
CREATE INDEX IF NOT EXISTS agency_invites_pending_by_phone
  ON agency_invites (lower(invitee_phone)) WHERE state = 'PENDING';
CREATE INDEX IF NOT EXISTS agency_invites_pending_by_email
  ON agency_invites (lower(invitee_email)) WHERE state = 'PENDING';

-- The primary's own list, and the cap on how many open offers one account may hold.
CREATE INDEX IF NOT EXISTS agency_invites_by_inviter
  ON agency_invites (inviter_uid, created_at DESC);
