# The PostgreSQL connection pool: how big, and why

The backend opens one pool per process (`backend/src/pgResilience.js:buildPoolConfig`), and every
query, transaction and read goes through it. The size is not a number chosen here for the production
server: it is `PG_POOL_MAX`, an environment value the owner sets per deployment. This page is the
sizing guidance that number needs.

## The variables

| Variable | Default | What it does |
| --- | --- | --- |
| `PG_POOL_MAX` | 20 | Connections this process may hold open at once. |
| `PG_CONNECT_TIMEOUT_MS` | 5000 | How long a request waits for a free connection before it fails. This is the number that turns an undersized pool into errors. |
| `PG_IDLE_TIMEOUT_MS` | 10000 | When an idle connection is closed and returned to the server. |
| `PG_STATEMENT_TIMEOUT_MS` | 5000 | A single statement that runs longer than this is cancelled. `0` disables it, which is not recommended. |
| `PG_LOCK_TIMEOUT_MS` | 2000 | How long a statement waits on a lock before it gives up. |
| `PG_IDLE_IN_TX_TIMEOUT_MS` | 10000 | A transaction left open with nothing happening is rolled back, so a leaked `BEGIN` cannot pin a slot for ever. |

## How to size it

The server's own limit is the ceiling, and it counts **every** process:

```
max_connections (PostgreSQL)  >=  (PG_POOL_MAX x backend instances)
                                +  (connections for the migrate job and the reconcile script)
                                +  superuser_reserved_connections
                                +  headroom for psql, backups and monitoring
```

A single-instance deployment on a 1 GB managed Postgres, which commonly ships `max_connections = 100`,
therefore fits `PG_POOL_MAX` around 20-30 with room for a restore and a `psql` session. Two backend
instances at `PG_POOL_MAX=40` already use 80 of those 100 before the migrate job connects.

Two rules that matter more than the exact number:

1. **A pool that is too small is not "slow", it is wrong.** A request that cannot get a connection
   inside `PG_CONNECT_TIMEOUT_MS` fails outright. Undersizing turns load into 500s.
2. **A pool that is too big moves the queue to the database.** Every connection is a Postgres
   process; past the server's capacity, queries slow down for everyone, including the ones that were
   fine before.

## What the code does to keep the pool free

- **Reads do not open transactions.** `PostgresLedgerStore._read` (`backend/src/ledgerStore.js`)
  runs a read on a checked-out client without `BEGIN`/`COMMIT`, so the connection is returned between
  statements instead of being held for a whole transaction round trip. Reads that must agree with
  themselves - a balance and the ledger rows behind it - stay on `_withTx`.
- **No nested transactions.** A method that reads inside an open transaction takes the caller's
  client (`_getRankTiersTx`, `_getEconomyConfigTx`, ...). Asking the pool for a second connection
  while the first is still checked out is what deadlocked the pool in testing: at 50 concurrent
  requests with a pool of 20, requests waited the full connect timeout (500 s in the measurement);
  the same load was clean at a pool of 100. The fix there was the nesting, not a bigger pool.
- **Statement, lock and idle-in-transaction timeouts are set on every connection** (see the table),
  so one bad query cannot hold a slot indefinitely.
- **The ledger reconcile streams in batches** instead of reading every wallet and ledger row into
  memory (see `docs/LEDGER_RECONCILE.md`). It holds one connection for the duration of the pass, and
  it runs daily; that is the only long-lived reader in the backend.

## Choosing a number

Start from the target: 1,000 concurrent calls is the capacity goal (`docs/CAPACITY_LIMITS.md`), and
the database work per call is a few small statements per minute plus the per-minute billing write.
A pool of 20 serves that comfortably on a 4-vCPU managed instance with `max_connections` at its
default; raising `PG_POOL_MAX` does not raise the database's capacity, it only lets more requests
queue inside Postgres instead of in the app.

Measure before changing it: `PG_CONNECT_TIMEOUT_MS` failures in the log (`timeout exceeded when
trying to connect`) mean the pool is the bottleneck; slow queries with no connect failures mean the
database is, and a bigger pool makes that worse.

## What the pool was actually doing, measured

The paragraph above tells you to measure. Until this page had numbers, nothing did. With
`PG_INSTRUMENTATION_ENABLED=true` (`docs/TRACING_AND_COUNTERS.md`) the backend now records statement
duration, statements over `PG_SLOW_QUERY_MS`, failures by sqlstate, connection-acquire waits and pool
depth.

`backend/load/run.sh` at 50 concurrent for 10 s, real PostgreSQL 14 (`max_connections = 100`,
`superuser_reserved_connections = 3`), `PG_POOL_MAX` at its default of 20:

| Run | 5xx | Acquire failures | Statement timeouts (57014) | Lock timeouts (55P03) | p99 |
| --- | --- | --- | --- | --- | --- |
| instrumentation on, extras off | 52 | 0 | 75 | 1 | 4017 ms |
| instrumentation on, extras on | 54 | 0 | 76 | 3 | 4072 ms |

So on this machine the pool was not the bottleneck and raising `PG_POOL_MAX` would not have helped:
not one request failed waiting for a connection, and every failure was a statement that ran out of time
inside Postgres. The leaderboard's aggregate held the database long enough that 25 registration
`INSERT INTO users` took a median of 992 ms (max 1916 ms) without failing, which is the collateral
slowness the load harness reports on other endpoints.

That is a statement about this database on this machine, not a promise about production. The check is
the same one this page always prescribed: if `pg_pool_acquire_timeout_total` moves, the pool is the
bottleneck; if only `pg_slow_query_total` and `pg_query_errors_total{sqlstate="57014"}` move, the
database is.

## The migration job's pool

`backend/scripts/migrate.mjs` used to open a `Pool` with no configuration, so `pg` used its own
defaults: ten connections, no connect timeout, no statement timeout, no application name. It was
outside both the budget above and the timeouts that keep a stuck statement from pinning a slot.

It now takes `buildMigratePoolConfig`: capped at `PG_MIGRATE_POOL_MAX` (default 4) so the job cannot
take a server's worth of connections, and always with a connect timeout, because a migration that waits
for ever for a connection holds a deploy open with no error to show for it. `PG_CONNECT_TIMEOUT_MS=0`
is ignored here on purpose: to `pg` a zero is no timeout at all.
