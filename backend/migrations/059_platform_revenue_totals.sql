-- 059: the treasury total, materialised from the ledger instead of carried on a locked row.
--
-- Before 058 every charge read the treasury wallet row, added its amount and wrote the new total
-- back, under the row lock that made every gift and boost serialise. 058 let the ledger row stop
-- recording that number; this table becomes where the number lives.
--
-- total_coins is a cache, not an authority: sum(delta) over entry_type = 'PLATFORM_REVENUE' is the
-- truth, and backend/src/platformRevenueSnapshot.js recomputes it. Two things keep the cache honest:
-- last_entry_id is a high-water mark, so a tick adds only the rows that appeared since the previous
-- tick, and a scheduled full rebuild compares the cache against the sum and corrects it, counting
-- the correction on platform_revenue_snapshot_drift_total.
--
-- One row, enforced by the CHECK, so a second treasury cannot appear by accident.
CREATE TABLE IF NOT EXISTS platform_revenue_totals (
    id TEXT PRIMARY KEY DEFAULT 'treasury' CHECK (id = 'treasury'),
    total_coins BIGINT NOT NULL DEFAULT 0,
    last_entry_id BIGINT NOT NULL DEFAULT 0 CHECK (last_entry_id >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON COLUMN platform_revenue_totals.total_coins IS
  'Cached treasury total. The authority is sum(delta) over ledger_entries where entry_type = ''PLATFORM_REVENUE''; a scheduled rebuild recomputes it and corrects this column when they disagree.';
COMMENT ON COLUMN platform_revenue_totals.last_entry_id IS
  'Highest ledger_entries.id already folded into total_coins. A tick adds only PLATFORM_REVENUE rows with a greater id, so a tick cannot count a row twice.';

INSERT INTO platform_revenue_totals (id, total_coins, last_entry_id, updated_at)
VALUES ('treasury', 0, 0, NOW())
ON CONFLICT (id) DO NOTHING;
