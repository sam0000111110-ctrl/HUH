# Load scripts

## Mixed HTTP load against a real database: `backend/load/`

The harness for the API's ordinary traffic lives at `backend/load/` and runs with one command
(`backend/load/run.sh`). It seeds a real database at production size, drives the endpoints the app
actually calls including the money writes, and reports correctness separately from throughput. The
pass line, the mix and the first run's findings are in `docs/LOAD_TEST_HARNESS.md`.

The scripts below are for the call path specifically, and are separate from it.

# Call load scripts (staging only)

Status: written, syntax and helper functions unit-tested, **never run against a real server**. Every number they produce is a measurement of your staging setup. Mark results "measured on staging, date, setup" and never quote them as production capacity.

## 1. Signaling and call state: `calls-load.mjs`

Creates call pairs in waves (5, 10, 20, 40 by default), runs initiate, accept, heartbeats and end, and prints p50/p95/p99, error rate and the number of `SERVER_OVERLOAD` refusals. It stops when the error rate or p95 crosses a threshold and prints the last good concurrency.

Needs: a staging backend, at least 2 test users per concurrent call (Firebase ID tokens in `users.json`), `age-verified` test accounts, a coin balance if call billing is on.

```
BASE_URL=https://staging.example USERS_FILE=users.json WAVES=5,10,20,40 node scripts/load/calls-load.mjs
```

How to use the result: the last good concurrency on one backend instance, minus headroom (suggested 30 percent), is the candidate for `CALL_MAX_CONCURRENT_CALLS`. Sam decides the final number.

Limit: this only exercises our API and in-memory call state. It opens no media.

## 2. TURN and media: coturn / LiveKit TURN

LiveKit terminates TURN itself, so test it the way a client does. If you run coturn instead, `turnutils_uclient` (ships with coturn) loads it:

```
# TCP allocations with N parallel clients, long-term credentials for a test user
turnutils_uclient -T -n 100 -m 50 -l 170 -u TESTUSER -w TESTPASS turn.example.com
# TLS on 443
turnutils_uclient -T -S -p 443 -n 100 -m 50 -u TESTUSER -w TESTPASS turn.example.com
```
Watch on the TURN host: CPU, network throughput, number of allocations, and the relay port range running out. Capacity is the point where allocation errors or packet loss start.

For LiveKit media load use `lk load-test` from livekit-cli against staging. Not run by the author.

## 3. What to record

Date, backend instance size, number of instances (must be 1 today: call state is in memory), waves reached, first degradation point, what failed first, and the commit hash tested.
