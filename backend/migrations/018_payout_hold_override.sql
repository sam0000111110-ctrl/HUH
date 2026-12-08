-- H138: the settlement hold the money path applies is an operator setting, not an env constant.
--
-- The column already existed and nothing read it: the payout path used
-- PAYOUT_SETTLEMENT_HOLD_HOURS (48h by default) while this number was only ever published to the
-- admin screen, so an operator could read a hold they could not change. It becomes the setting.
--
-- No host is moved by this migration. The 24 this column has carried was a published number that
-- nothing enforced; enforcing it now would silently halve every waiting period from 48 hours to 24
-- for everyone at once, which is a change to the withdrawal path nobody asked for. So existing rows
-- are set to NULL, which the money path reads as "no operator has chosen" and answers with the env
-- setting - still 48 hours, the hold in force today. An operator who wants 24 can then set it and
-- the screen will show the value that is actually applied.
ALTER TABLE economy_config ALTER COLUMN payout_hold_hours DROP NOT NULL;
ALTER TABLE economy_config ALTER COLUMN payout_hold_hours DROP DEFAULT;
UPDATE economy_config SET payout_hold_hours = NULL;
