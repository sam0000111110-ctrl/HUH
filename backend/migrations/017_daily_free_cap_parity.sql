-- The daily free-coin cap defaulted to 25 in this table while the code's
-- DAILY_FREE_REWARD_CAP_COINS is 30, and the two stores therefore disagreed: the in-memory store
-- capped at 30, Postgres at 25.
--
-- 25 is exactly what the three daily missions pay (10 + 10 + 5), so on Postgres the most engaged
-- user was told they were at the limit immediately after completing everything - the case the
-- constant's own comment and docs/SPEND_JOURNEY.md both say the cap exists to avoid. It bit the
-- moment an admin saved the commission config, because that INSERT leaves the cap column out and
-- takes this default.
--
-- The row is only rewritten while it still holds the old default: a deployment that chose its own
-- number keeps it. This fixes a stale default; it does not overrule an operator.
ALTER TABLE economy_config ALTER COLUMN daily_free_reward_cap_coins SET DEFAULT 30;

UPDATE economy_config
   SET daily_free_reward_cap_coins = 30,
       updated_at = NOW()
 WHERE daily_free_reward_cap_coins = 25;
