-- Provenance subsets must use the same range as their parent balances. Keep the existing
-- defaults, NOT NULLs and subset checks: free coins greater than spendable balance are drift,
-- not a backfill value we can safely accept. Widening preserves all existing values.
ALTER TABLE wallet_accounts
  ALTER COLUMN free_coins_remaining TYPE BIGINT,
  ALTER COLUMN host_earnings_withdrawable_coins TYPE BIGINT,
  ALTER COLUMN sub_agents_earnings_withdrawable_coins TYPE BIGINT;

ALTER TABLE ledger_holds ALTER COLUMN free_coins_held TYPE BIGINT;
