# The mixed load test

`backend/load/` holds the load harness for the HTTP API: a seeder, a load client, a ledger verifier
and one script that runs all three. It replaces the scratch file the 6 December numbers came from
(`docs/LOAD_TEST_2026-12-06.md`), which could not be run again because it was never in the
repository.

Everything here runs on one machine against a local PostgreSQL. No Firebase project, no LiveKit
cloud, no Play billing, no network call out. `docs/LOAD_TEST_HARNESS.md` is the full account: the
pass line and where each number comes from, the request mix and the client call site behind each
weight, which dependencies are real and which are not, and what the first run found.

## Run it

```
backend/load/run.sh
```

That starts the repo's PostgreSQL (docker compose `db`), migrates, seeds 20,000 accounts, starts
`src/server.js`, runs the load at 50 concurrent for 10 seconds, checks the ledger, and stops the
server. It takes about a minute, most of it seeding.

If you already have a database, point it there instead:

```
DATABASE_URL=postgres://huh:huh@127.0.0.1:55434/huh backend/load/run.sh
```

Other knobs: `LEVELS=10,50,100` (comma-separated concurrency), `DURATION_S=30`, `LOAD_ACCOUNTS`,
`LOAD_SKIP_SEED=1`, `LOAD_RESET_DB=1`.

Exit code is the verdict: `0` pass, `1` fail, `2` setup problem.

## Modes

`MODE` picks what the harness drives and which pass line judges it.

`mixed` (the default) is the app's own traffic and the capacity target. `gift-ramp` drives one money write
and nothing else, to find where that write stops:

```bash
MODE=gift-ramp LEVELS=20 DURATION_S=15 backend/load/run.sh
MODE=gift-ramp LEVELS=40 DURATION_S=15 backend/load/run.sh
```

It sends gift sends with a stream heartbeat beside them, because a gift needs a live stream to be
attributed to and without it every gift is refused as `STREAM_NOT_LIVE`. Its pass line is not the capacity
one: `minRps` is 0, because the ceiling is a number you read off the table rather than assert, and the
judgement is failures first (any 5xx fails the run) and latency second (p95 1500 ms, p99 3000 ms). Run the
levels in ascending order: the gift path carries about 230-270 a second on a 2-core box, and the first
lock timeouts appear around 40 concurrent senders.

That ramp is what produced the ceiling recorded in `docs/DEPLOY_RUNBOOK.md` under "What the money path
carries, and where it stops", including the `55P03` lock timeouts at 60 concurrent and the retry that
absorbs them (`LEDGER_RETRY_LOCK_TIMEOUT`).

## The three pieces, if you want them separately

```
DATABASE_URL=... node backend/load/seed.mjs --reset     # data at the audit's size
BASE_URL=http://127.0.0.1:8480 LEVELS=50 node backend/load/mixed-load.mjs --out /tmp/load.json
DATABASE_URL=... node backend/load/verify.mjs --result /tmp/load.json
```

`seed.mjs` refuses to touch a database that already holds accounts unless you pass `--reset`, and
refuses a non-loopback `DATABASE_URL` unless `LOAD_ALLOW_REMOTE_DB=1`. It truncates and writes 2.5M
rows; it should never be pointed at anything that matters.

## What the output looks like

The report prints correctness first and throughput second, and a run with failed requests says so
before it prints any rate:

```
CORRECTNESS
  server errors (5xx)        10
  timeouts                   40
  requests answered correctly 321 of 371

  FAILING ENDPOINTS
    ranks-leaderboard: 2 x 5xx, 40 x timeout, of 42
    wallet-summary: 4 x 5xx of 119
    ...

THROUGHPUT
  21.9 rps   p50 332ms   p95 1141ms   p99 2252ms

VERDICT: FAIL (correctness) - 10 server errors (5xx); 40 requests timed out
The throughput line above is NOT a capacity number.
```

`backend/test/mixedLoadVerdict.test.js` holds that rule still: 1,000 rps with 5% failures is
asserted to be a failed run.

## Measuring what a round trip costs

The database in production is on its own host, so every statement a request makes costs a network round
trip that a test on one machine never pays. `backend/load/pg-latency-proxy.mjs` puts that cost back:
it sits between the backend and Postgres and holds each chunk it receives from the client for a fixed
number of milliseconds, so one statement costs one delay and a request that makes 32 statements costs 32
delays. It delays per chunk, never per byte, so it models latency and not bandwidth. It is a measurement
tool: nothing under `src/` imports it and CI never runs it.

```bash
node backend/load/pg-latency-proxy.mjs --listen 6543 --upstream 5433 --delay-ms 5 &
DATABASE_URL=postgres://postgres@127.0.0.1:6543/huh_load backend/load/run.sh
```

Prove it before trusting it, with `backend/load/pg-latency-proxy-proof.mjs`, which sends the same 20
small statements through a direct connection and through the proxy at 1 ms and 5 ms:

```
direct       per statement 0.138 ms  (20 statements in 3 ms)
proxy +1ms   per statement 1.244 ms  (20 statements in 25 ms)
proxy +5ms   per statement 5.313 ms  (20 statements in 106 ms)
added by 1ms: 1.106 ms per statement
added by 5ms: 5.175 ms per statement
```

One added millisecond of round-trip latency costs one millisecond per statement, which is the property
the experiment depends on. Measured with it: a gift at 1 concurrent costs 8 ms at 0 ms of added latency,
46 ms at 1 ms and 179 ms at 5 ms, which is 32 round trips times the round-trip latency, give or take the
noise. At 50 concurrent the same added latency shows up as capacity (563 to 488 requests per second)
rather than as gift latency, because queueing inside the database dominates there.
