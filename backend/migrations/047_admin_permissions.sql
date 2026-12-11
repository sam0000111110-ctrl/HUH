-- Per-admin permission grants.
--
-- The role stays what it is: a label and the preset the grant came from. This column is what the
-- checks read. NULL means "never materialised", and a NULL row resolves to its role's preset, so
-- every admin behaves exactly as before until something is granted. Kept as an array rather than a
-- JSON blob so a grant can be read with `= ANY` and inspected in psql.
ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_permissions TEXT[];
