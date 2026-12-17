-- 058: a treasury ledger row's balance_after is NULL on purpose.
--
-- The charge that writes a PLATFORM_REVENUE row held the treasury's wallet row, computed the next
-- balance from it, and recorded that number here. The treasury row is shared by every charge, so every
-- gift and every boost serialised on it: measured at 60 concurrent senders, 14 of 6757 gifts lost the
-- row for two seconds and answered 500 (docs/DEPLOY_RUNBOOK.md, "What the money path carries").
--
-- The charge stops touching that row. The treasury total becomes a materialised figure recomputed from
-- this table (backend/src/platformRevenueSnapshot.js), and this table stays the only authority.
--
-- A charge can no longer know the running total without taking the lock it is removing, so it records
-- NULL rather than a number that would look exact in an audit column and be wrong by up to the
-- recompute interval. On a PLATFORM_REVENUE row, NULL here means "not known at write time; sum this
-- table for the total". Every other entry type still records a non-negative balance, and the rule lives
-- in one constraint rather than in a convention.
ALTER TABLE ledger_entries ALTER COLUMN balance_after DROP NOT NULL;

ALTER TABLE ledger_entries DROP CONSTRAINT IF EXISTS ledger_entries_balance_after_check;

ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_balance_after_check CHECK (
  CASE
    WHEN entry_type = 'PLATFORM_REVENUE' THEN balance_after IS NULL OR balance_after >= 0
    ELSE NOT (balance_after IS NULL) AND balance_after >= 0
  END
);

COMMENT ON COLUMN ledger_entries.balance_after IS
  'Running balance after this entry. NULL on a PLATFORM_REVENUE row only: the charge no longer reads the treasury row, so it does not know the total at write time and does not invent one. The treasury total is sum(delta) over entry_type = ''PLATFORM_REVENUE'' in this table, materialised by backend/src/platformRevenueSnapshot.js; that table is the authority, not this column.';
