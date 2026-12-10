-- The primary agent's cut of the commission an agent under him earns (migration 044).
-- One setting per primary account, set from the admin panel, 0 to 50. The split carves it out of
-- the agent share, so the agent's rate and the primary's cut are two numbers on two accounts and
-- the pair has to be checked whenever either one moves.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS primary_cut_percent INTEGER NOT NULL DEFAULT 10;
