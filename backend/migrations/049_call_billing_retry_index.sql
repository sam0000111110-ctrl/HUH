-- Restart hydration must find known retry work even after its call falls outside recent history.
CREATE INDEX IF NOT EXISTS idx_call_sessions_ended_billing_retry ON call_sessions (call_id)
  WHERE payload_json @> '{"endedBillingRetry":true}';
