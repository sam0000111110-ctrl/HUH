-- One bank transfer cannot be recorded against two payout requests.
--
-- The reference is the only thing tying a PAID row to money that actually left the bank, so a
-- second request carrying the same reference is a double payment on paper. The check in
-- reviewPayoutRequest refuses it, but two reviewers acting at the same moment both pass that
-- check; this index is what stops the second write.
--
-- Partial on two counts: only PAID rows carry a reference that must be unique, and NULL is not a
-- reference at all, so the pending and approved rows (and rejected ones) do not collide.
--
-- If a deployment already holds duplicate references among PAID rows, this migration stops with a
-- message naming the problem instead of leaving the table half-guarded.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM payout_requests
    WHERE status = 'PAID' AND payment_reference IS NOT NULL AND payment_reference <> ''
    GROUP BY payment_reference
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'payout_requests holds duplicate payment_reference values among PAID rows; resolve them before this migration can add the unique index';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS payout_requests_payment_reference_paid_uniq
  ON payout_requests (payment_reference)
  WHERE status = 'PAID';
