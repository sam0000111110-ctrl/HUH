-- 007: indexes for query patterns that were scanning.
--
-- Each index below backs a query that exists in the code today:
--   * payout_requests(uid, created_at)  -> ledgerStore.getMyPayouts
--        SELECT * FROM payout_requests WHERE uid = $1 ORDER BY created_at DESC LIMIT 50
--      The only index on the table is (status, created_at), so a per-user read
--      scanned the whole table once payouts accumulate.
--   * users(host_status, updated_at DESC, uid DESC) -> ledgerStore.listHostApplications
--        SELECT * FROM users WHERE host_status = $1 ORDER BY updated_at DESC, uid DESC
--      Keyset pagination needs the composite order or it sorts every row.
--   * ledger_entries(uid, entry_type, created_at DESC) -> ledgerStore gift recipients
--        SELECT DISTINCT ... FROM ledger_entries WHERE uid = $1 AND entry_type = 'GIFT_SENT'
--      The (uid, created_at) index stops at uid; the entry_type filter is applied
--      per row over the user's whole ledger.
--
-- CREATE INDEX CONCURRENTLY is intentionally not used: the migrator runs these
-- inside a single transaction on boot, and CONCURRENTLY cannot run in one.

CREATE INDEX IF NOT EXISTS idx_payout_requests_uid_created
  ON payout_requests (uid, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_users_host_status_updated
  ON users (host_status, updated_at DESC, uid DESC);

CREATE INDEX IF NOT EXISTS idx_ledger_entries_uid_type_created
  ON ledger_entries (uid, entry_type, created_at DESC);
