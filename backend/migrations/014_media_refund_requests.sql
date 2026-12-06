-- Migration 014: the queue for buyer-initiated refunds of paid media.
--
-- A buyer who paid coins for a private image or video can ask for them back inside a 24-hour
-- window. When the delivery failed (the media is gone or never arrived) the refund is granted on
-- the spot and never reaches this table. When it did arrive, the request lands here for an admin
-- to approve or reject, because a human has to look at the case before coins move.
--
-- One row per ask, with the price frozen at request time: the ledger is the source of truth for
-- what was paid, and `coins` is what the buyer is owed if it is approved. `status` walks
-- PENDING -> APPROVED | REJECTED | FAILED (FAILED means approval could not pay, and `note` says
-- why, e.g. the monthly cap was already used by another refund).
--
-- The partial unique index makes a second pending ask for the same (message, buyer) impossible, so
-- a buyer holding the refresh button cannot fill the queue with duplicates.

CREATE TABLE IF NOT EXISTS media_refund_requests (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  buyer_uid TEXT NOT NULL,
  seller_uid TEXT,
  coins INTEGER NOT NULL,
  paid_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'PENDING',
  note TEXT NOT NULL DEFAULT '',
  reviewer_uid TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_media_refund_requests_status
  ON media_refund_requests (status, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_media_refund_requests_pending
  ON media_refund_requests (message_id, buyer_uid) WHERE status = 'PENDING';
