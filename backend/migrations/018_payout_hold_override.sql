-- H138: the settlement hold the money path applies is an operator setting, not an env constant.
--
-- The column already existed and nothing read it: the payout path used
-- PAYOUT_SETTLEMENT_HOLD_HOURS (48h by default) while this number was only ever published to the
-- admin screen, so an operator could read a hold they could not change. It becomes the setting.
--
-- No value is rewritten here. A row that has never carried a chosen hold keeps the 24 it holds
-- today, and that number is now the enforced one; a row set to NULL falls back to the env setting.
ALTER TABLE economy_config ALTER COLUMN payout_hold_hours DROP NOT NULL;
ALTER TABLE economy_config ALTER COLUMN payout_hold_hours DROP DEFAULT;
