-- 057: the leaderboard snapshot.
--
-- The creator leaderboard aggregated 1.8M activity rows on every request. Measured on the seeded
-- database (20,000 accounts), 946 ms of a 986 ms plan was the HashAggregate over the joined activity
-- rows; migration 056 removed the rest of the cost but could not touch that one, because no index
-- replaces a whole-table aggregate that runs per request.
--
-- So the aggregate runs in the background instead, and the read path becomes two index scans over a
-- table of about 20,000 rows. Nothing on the money path writes here: the snapshot is derived data,
-- written only by the recompute, and losing it costs a recompute rather than a coin.
--
-- Two tables, because the age of the snapshot has to be answerable without counting rows:
--
--   leaderboard_snapshot       one row per ranked account: its score and its position
--   leaderboard_snapshot_meta  exactly one row: when the last pass ran, how many rows it wrote, and
--                              how long it took
--
-- The read path refuses to serve a snapshot older than its configured maximum age and falls back to
-- the live query, so a recompute that dies degrades to the old latency instead of serving an ancient
-- board. An empty snapshot (the window right after boot) falls back the same way.

CREATE TABLE IF NOT EXISTS leaderboard_snapshot (
    uid TEXT PRIMARY KEY,
    score BIGINT NOT NULL CHECK (score > 0),
    rank_position INT NOT NULL CHECK (rank_position > 0),
    computed_at TIMESTAMPTZ NOT NULL
);

-- The page is "the first N positions", so the index is on the ordering the read uses.
CREATE INDEX IF NOT EXISTS idx_leaderboard_snapshot_position ON leaderboard_snapshot (rank_position);

CREATE TABLE IF NOT EXISTS leaderboard_snapshot_meta (
    id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    computed_at TIMESTAMPTZ NOT NULL,
    rows_written INT NOT NULL DEFAULT 0 CHECK (rows_written >= 0),
    duration_ms INT NOT NULL DEFAULT 0 CHECK (duration_ms >= 0)
);
