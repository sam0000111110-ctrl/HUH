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
