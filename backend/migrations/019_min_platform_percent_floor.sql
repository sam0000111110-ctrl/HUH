-- H155: the published commission floor is the enforced one.
--
-- `economy_config.min_platform_percent` is published to the admin console, which computes the
-- commission ceiling from it, while the split check in ledgerStore.js enforced the code's own
-- MIN_PLATFORM_PERCENT (15). Nothing in the application writes this column, so the only way to
-- create the disagreement was a direct SQL edit, and the row would then advertise a split the
-- server refuses.
--
-- Two guards, both in this change: this CHECK, so the column cannot hold a value below the floor
-- (or above 100), and normalizeMinPlatformPercent on the read path, so a row written before the
-- constraint reads as the floor rather than publishing a number nothing enforces.
--
-- Existing rows are raised to the floor rather than left to fail. 15 is what the money path has
-- been applying to every split all along, so this writes down the number already in force; it does
-- not overrule an operator who chose a higher one, which the WHERE clause leaves alone.
UPDATE economy_config
   SET min_platform_percent = 15,
       updated_at = NOW()
 WHERE min_platform_percent < 15
    OR min_platform_percent > 100;

ALTER TABLE economy_config
  DROP CONSTRAINT IF EXISTS economy_config_min_platform_percent_check;

ALTER TABLE economy_config
  ADD CONSTRAINT economy_config_min_platform_percent_check
  CHECK (min_platform_percent >= 15 AND min_platform_percent <= 100);
