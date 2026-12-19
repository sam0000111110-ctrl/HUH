# Background jobs: a durable queue in the database that was already here

Status: built 20 December 2026, off by default (`BACKGROUND_JOBS_ENABLED`). Migration 061.
Code: `backend/src/jobQueue.js`, `backend/src/jobWorker.js`, `backend/src/backgroundJobs.js`,
`backend/src/backgroundWork.js`. Tests: `backend/test/jobQueuePostgres.test.js`,
`backend/test/jobWorker.test.js`, `backend/test/backgroundWork.test.js`.

## The problem this answers

`docs/VETERAN_PRACTICES_AUDIT.md` item 2 (background work) and item 3 of its ranked plan say the same
thing twice: five passes and the leaderboard recompute ran as `setInterval` calls inside the process
that serves users. Two costs follow from that.

- **Work in progress dies with the process.** A retention purge or a media-quota sweep that is
  halfway through when the container restarts leaves nothing behind: no row says it started, and the
  next boot waits a whole interval to try again. The only durable queue in the tree was the Firestore
  content-purge queue, which covers one pass.
- **Heavy passes share the request CPU.** On a two-vCPU box the hourly ledger reconcile and the
  purge loops run beside request handling with no record that they ran at all.

The fix that adds no service is a table in Postgres. The database is already deployed, already
backed up, and already trusted with the ledger; Redis, a broker or a managed queue would each be a
new bill and a new thing to run for a workload of five passes a day.

## The table

`background_jobs` (migration 061):

| Column | Why it exists |
|---|---|
| `kind` | the handler's name; a row is data, the code is what it means |
| `payload` | `jsonb`, so a job can carry what it needs without a migration per kind |
| `status` | `pending`, `running`, `succeeded`, `dead` |
| `run_at` | when it becomes due; a retry moves it forward instead of blocking the queue |
| `attempts` / `max_attempts` | the retry budget. `attempts` is raised **at claim time**, so a job whose handler crashes the process still burns an attempt and cannot loop forever |
| `locked_until` / `locked_by` | the lease and who holds it. `locked_until` is the visibility timeout; `locked_by` is why a stale worker cannot finish or fail a row another worker now owns |
| `last_error` | what the failure said, for whoever reads the dead-letter row |
| `dedupe_key` | a partial unique index over `pending`/`running`, so a recurring pass cannot queue behind itself |
| `finished_at` | when it succeeded or died; the scheduler reads it to decide what is due |

Indexes: the due set (`run_at, id` where pending), the expired leases (`locked_until` where running),
the live dedupe key, the dead-letter queue, and `finished_at` for pruning.

## The claim, and why it is one statement

```sql
WITH due AS (
  SELECT id FROM background_jobs
   WHERE (status = 'pending' AND run_at <= now())
      OR (status = 'running' AND locked_until IS NOT NULL AND locked_until < now())
   ORDER BY run_at ASC, id ASC
   FOR UPDATE SKIP LOCKED
   LIMIT $2
)
UPDATE background_jobs AS j
   SET status = 'running', attempts = j.attempts + 1, locked_by = $1,
       locked_until = now() + ($3::double precision * interval '1 millisecond'), updated_at = now()
  FROM due WHERE j.id = due.id
RETURNING j.id, j.kind, j.payload, j.attempts, j.max_attempts, j.run_at, j.locked_until;
```

`SELECT ... FOR UPDATE SKIP LOCKED` is the part that makes this safe with more than one worker: a row
another transaction holds is skipped rather than waited on, so eight workers polling at the same
instant take eight different rows and never the same one. `test/jobQueuePostgres.test.js` drives
exactly that: eight concurrent claims over twenty rows, twenty distinct ids, one attempt each.

The `OR` is the second half of the contract. A `running` row whose lease has expired is a job whose
worker died - the process was killed, the machine went away, the container was replaced mid-pass.
Nothing wrote `failed`, because there was nobody left to write it. The next claim takes it again with
its attempt count raised. That is the visibility timeout, and it is why a restart loses no work.

A lease is a guess about how long a job takes. It is deliberately much longer than any of these passes
needs (ten minutes by default, thirty for the retention purge's row) because the cost of guessing too
short is a second worker running the same pass; the cost of guessing too long is a delay after a
crash. Both are bounded, and both are written down here rather than discovered.

## Failure, retry, dead letter

A handler that throws (or returns `{ ok: false }`, which the job wrapper turns into a throw) gets its
row back to `pending` with `run_at` moved forward: 30 s, 60 s, 120 s, doubling to a 30-minute cap.
When `attempts` reaches `max_attempts` the row becomes `dead` and stays there with `last_error`. It is
never claimed again. An unknown `kind` - a row written by a newer build, or a handler that was renamed
- is dead-lettered on the spot with `NO_HANDLER`, because five retries will not teach the process a
handler it does not have.

Dead rows are read by a person. `prune` deletes `succeeded` rows after 7 days and `dead` rows after 30,
so the dead-letter queue survives long enough to be noticed and the table stays a queue rather than a
log.

## The recurring schedule

The scheduler does not keep its own clock state. Every tick asks one question per kind, in one
statement:

```sql
INSERT INTO background_jobs (kind, payload, run_at, max_attempts, dedupe_key)
SELECT $1, $2::jsonb, now(), $3, $1
 WHERE NOT EXISTS (
   SELECT 1 FROM background_jobs
    WHERE kind = $1
      AND (status IN ('pending', 'running')
           OR (status = 'succeeded' AND finished_at > now() - ($4::double precision * interval '1 millisecond')))
 )
ON CONFLICT DO NOTHING
RETURNING id, kind, status, run_at;
```

So "is this due" is answered by the table, not by a timer that a restart resets: a pass that was due
while the process was down is due on the first tick after it comes up, and a pass that already ran
inside its interval is not enqueued again. Two processes running this scheduler cannot double-enqueue,
because the `NOT EXISTS` sees the row the other just inserted and the unique index refuses the rest.

## At-least-once, and what a second run does

The queue promises at-least-once delivery, never exactly-once. A job can run twice: a lease that
expires while the handler is slow, a shutdown that releases a job the handler then finishes anyway, a
retry after a failure whose first attempt had in fact committed. Every handler therefore has to be
safe when it runs twice, and this is what each one does:

| Job | What a second run does |
|---|---|
| `stale-call-sweep` | bills minutes on `(call_id, tick)` keys the ledger already de-duplicates, and ends a call that is already ended by finding it already ended. The sweep is also the pass whose double-billing the money tests already cover (`backend/test/abandonedCallSweep.test.js`) |
| `play-reconcile` | asks Google for the same voided tokens again; `processVoidedPurchase` answers `alreadyVoided` for a token the first run clawed back |
| `retention-purge` | deletes by age: a row the first run deleted is not there, so the second run finds nothing to delete. Parked accounts are counted again in a metric, which is the one visible difference and it is a counter, not a deletion |
| `media-quota-sweep` | re-lists the bucket and re-counts: an account the first run brought under quota is under quota. Deletion is off unless `MEDIA_QUOTA_DELETE=true`, and paid media is never deleted by this sweep at all |
| `leaderboard-snapshot` | recomputes the same aggregate into the same derived table. The module's own advisory lock makes a concurrent second pass skip (`locked_elsewhere`) |

Anything added later has to answer this question in its own PR. A job that cannot answer it does not
go on the queue.

## Shutdown

`shutdown.onBegin` is synchronous, so it does the first half: every timer stops, the leaderboard
scheduler stops, and the worker stops claiming (`stopping = true`, the poll timer cleared, and a
`claimPending` flag so a claim that is already in the air is not mistaken for idle).

The second half runs in `closeResources`, after the HTTP drain: the worker gets a bounded wait
(1.5 s) for the job in its hands, then releases anything still running - `status` back to `pending`,
`locked_by` cleared, and the attempt it spent at claim time given back, because an interrupted run is
not a failure. Then the pool closes. A released job is claimable by the next worker's very next poll,
not after its lease expires.

The one thing this cannot do is stop a handler mid-query: a released job's handler keeps running
until its promise settles or the process exits, and its `complete` will find the row no longer its own
and change nothing. That is why the handlers are idempotent rather than merely careful.

## What stays in the process, and why

| Pass | Why it did not move |
|---|---|
| moderation watch | reads the in-memory room registry of this process; a job would run where the rooms are not |
| LiveKit cost meter | samples the same in-memory engine state, once a minute, and writes counters |
| ledger reconcile | streams the whole ledger through the store instance this process holds; the next candidate once the worker is its own container with its own store |
| content purge | already durable: the queue it drains is in Firestore, and this timer only decides when to drain it |
| unlock revoke sweep | database-driven and would move cleanly; it was not in the approved set for this change and is the simplest next addition |

## Turning it on

```bash
ssh root@<SERVER_IP> 'cd /opt/huh && nano deploy/.env'      # BACKGROUND_JOBS_ENABLED=true
ssh root@<SERVER_IP> 'cd /opt/huh/deploy && docker compose --env-file .env -f docker-compose.prod.yml up -d'
```

The deploy runs migrations, so migration 061 creates the table before the backend starts. Check it
took, in the boot log:

```
[ayer-calls-backend] background jobs: worker <host>-<pid>-<rand> running stale-call-sweep, play-reconcile, retention-purge, media-quota-sweep, leaderboard-snapshot; scheduler every 15000 ms
```

and in the table:

```sql
SELECT kind, status, count(*) FROM background_jobs GROUP BY 1, 2 ORDER BY 1, 2;
SELECT kind, attempts, max_attempts, last_error, finished_at FROM background_jobs WHERE status = 'dead' ORDER BY finished_at DESC;
```

Metrics: `background_job_claimed_total`, `background_job_succeeded_total{kind}`,
`background_job_failed_total{kind}`, `background_job_dead_total{kind}`, `background_job_released_total`,
`background_job_enqueued_total`.

Knobs (numbers, not flags): `BACKGROUND_JOB_POLL_MS` (5 000), `BACKGROUND_JOB_SCHEDULER_MS` (15 000),
`BACKGROUND_JOB_LEASE_MS` (600 000), `BACKGROUND_JOB_TIMEOUT_MS` (480 000). The timeout is shorter than
the lease on purpose: a hung handler is failed before its lease expires, so the retry does not race the
original.

## What this does not claim

- **It is not a second process yet.** At launch the worker runs inside the API process, which is the
  approved shape: the change buys durability and a record of what ran, not CPU isolation. The same
  loop can be a worker container later by pointing it at the same table; nothing in `jobWorker.js`
  assumes it is alone.
- **No load was measured with the flag on.** The five passes are the ones that already ran; what is
  new is a claim query and a few rows a minute (the sweeper is 5,760 rows a day, pruned after seven).
  That is arithmetic, not a measurement.
- **No dead-letter UI.** Reading `background_jobs WHERE status = 'dead'` is the interface.
- **Nothing here has run against a real deployment.** The Postgres tests run against PostgreSQL 16 on
  a real server; the process wiring is covered by `test/backgroundWork.test.js` with injected timers
  and a fake job factory, not by starting `node src/server.js`.
