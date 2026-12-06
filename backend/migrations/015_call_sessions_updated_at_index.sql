-- Boot now reads every call row of the current UTC month, not only the newest 2,000, because the
-- monthly budget stop and the per-user minute caps are counted over the hydrated call map
-- (callEngine.js _computeUsageStats). Without this index that read is a full scan of
-- call_sessions on every start, and call_sessions grows for 12 months before retention purges it.
CREATE INDEX IF NOT EXISTS idx_call_sessions_updated_at
  ON call_sessions (updated_at DESC);
