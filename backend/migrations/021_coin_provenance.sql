-- 021: coin provenance subsets (design step 1a, schema only, no behaviour change)
--
-- points_balance stays the single spendable number, so the ledger insert sites, the hold and capture
-- arithmetic, the debt gate and CHECK (balance_after >= 0) keep working untouched. These columns
-- carve out the part of each balance that came from free coins, and the part of each earnings bucket
-- that a payout may actually draw. Every column defaults to 0, so nothing changes until step 1b
-- starts writing them.
--
-- The cross-column CHECKs are the point of the migration: drift becomes a failed write instead of a
-- reconcile finding. They live here and not only in reconcileLedger for that reason.
--
-- Idempotent: safe to re-run, and safe on a deployment that already carries part of it.

ALTER TABLE wallet_accounts
  ADD COLUMN IF NOT EXISTS free_coins_remaining INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS host_earnings_withdrawable_coins INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sub_agents_earnings_withdrawable_coins INTEGER NOT NULL DEFAULT 0;

ALTER TABLE ledger_holds
  ADD COLUMN IF NOT EXISTS free_coins_held INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'wallet_free_coins_within_balance') THEN
    ALTER TABLE wallet_accounts ADD CONSTRAINT wallet_free_coins_within_balance
      CHECK (free_coins_remaining >= 0 AND free_coins_remaining <= points_balance);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'wallet_host_withdrawable_within_earnings') THEN
    ALTER TABLE wallet_accounts ADD CONSTRAINT wallet_host_withdrawable_within_earnings
      CHECK (host_earnings_withdrawable_coins >= 0 AND host_earnings_withdrawable_coins <= host_earnings_coins);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'wallet_sub_agents_withdrawable_within_earnings') THEN
    ALTER TABLE wallet_accounts ADD CONSTRAINT wallet_sub_agents_withdrawable_within_earnings
      CHECK (sub_agents_earnings_withdrawable_coins >= 0 AND sub_agents_earnings_withdrawable_coins <= sub_agents_earnings_coins);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'hold_free_coins_within_amount') THEN
    ALTER TABLE ledger_holds ADD CONSTRAINT hold_free_coins_within_amount
      CHECK (free_coins_held >= 0 AND free_coins_held <= amount_coins);
  END IF;
END $$;
