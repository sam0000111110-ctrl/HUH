-- 061: a durable background job queue, in the database that is already here.
--
-- Eight setInterval loops and the leaderboard recompute run inside the API process today. That has
-- two costs the audit named: work in progress is lost silently when the process restarts mid-pass,
-- and a heavy pass competes with request handling for the same CPU. The fix that adds no service is a
-- table in Postgres, which is already deployed, already backed up, and already the thing the ledger
-- trusts with money. Redis, a broker or a managed queue would each be a new bill and a new thing to
-- run for a workload of five passes a day.
--
-- The contract this table implements is at-least-once delivery, not exactly-once. A job is claimed by
-- one worker with SELECT ... FOR UPDATE SKIP LOCKED, runs, and is marked done; if the worker dies
-- before it finishes, `locked_until` expires and the next claim picks it up again. So a job can run
-- twice, and every handler has to be safe when it does: the retention purge deletes by age (a second
-- pass finds nothing), the Play reconcile is idempotent on the purchase token, the leaderboard writes
-- a derived snapshot, the media quota sweep re-counts the bucket, and the call sweeper bills on
-- (call_id, tick) keys the ledger already de-duplicates. `docs/BACKGROUND_JOBS.md` carries the table
-- of what a second run does for each one.
--
-- Columns, and why each exists:
--
--   kind         the handler's name; a row is data, the code is what it means
--   payload      jsonb, so a job can carry what it needs without a schema change per kind
--   run_at       when it becomes due; a retry moves it forward instead of blocking the queue
--   attempts     incremented at claim time, so a job that crashes its worker still burns an attempt
--   max_attempts the retry budget; past it the row goes to 'dead' rather than retrying forever
--   locked_until the visibility timeout: a crashed worker's job becomes claimable again after it
--   locked_by    which worker holds it, so a release can refuse to touch someone else's claim
--   last_error   the failure that was recorded, for whoever reads the dead-letter row
--   dedupe_key   a partial unique index over pending/running, so a recurring pass cannot queue
--                behind itself and a burst of enqueues cannot run the same pass twice at once
--   finished_at  when it succeeded or died; the scheduler uses it to decide what is due

CREATE TABLE IF NOT EXISTS background_jobs (
    id BIGSERIAL PRIMARY KEY,
    kind TEXT NOT NULL CHECK (length(kind) > 0),
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'succeeded', 'dead')),
    run_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    attempts INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    max_attempts INT NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
    locked_until TIMESTAMPTZ,
    locked_by TEXT,
    last_error TEXT,
    dedupe_key TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ
);

-- The claim query asks for due work in run_at order; the partial index keeps it off the finished
-- rows, which are the majority once the sweeper has run for a day.
CREATE INDEX IF NOT EXISTS idx_background_jobs_due
    ON background_jobs (run_at, id)
    WHERE status = 'pending';

-- Expired leases are claimed too, and they are a small set; this keeps that half of the OR cheap.
CREATE INDEX IF NOT EXISTS idx_background_jobs_expired
    ON background_jobs (locked_until)
    WHERE status = 'running';

-- One live row per dedupe key. A recurring pass is enqueued with its kind as the key, so a scheduler
-- tick that fires while the previous run is still queued or running inserts nothing.
CREATE UNIQUE INDEX IF NOT EXISTS idx_background_jobs_live_dedupe
    ON background_jobs (dedupe_key)
    WHERE dedupe_key IS NOT NULL AND status IN ('pending', 'running');

-- The dead-letter queue is read by a person, newest first, per kind.
CREATE INDEX IF NOT EXISTS idx_background_jobs_dead
    ON background_jobs (kind, finished_at DESC)
    WHERE status = 'dead';

-- Pruning deletes finished rows by age.
CREATE INDEX IF NOT EXISTS idx_background_jobs_finished
    ON background_jobs (finished_at)
    WHERE status IN ('succeeded', 'dead');
