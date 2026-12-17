# The load harness: what it measures, and what the first run said

Status: in the repository at `backend/load/`, runnable with one command, and run on 17 December 2026
against a real PostgreSQL. It replaces the harness the 6 December numbers came from, which lived in
`/tmp` and could not be reproduced.

This document is the record of the instrument, not a capacity claim. The numbers below were measured
on a two-core, 2 GB box with the server, the client and PostgreSQL on the same machine. They are a
floor for this setup, not a statement about production hardware.

## 1. The command

```
backend/load/run.sh
```

It starts the repo's PostgreSQL through docker compose, runs the real migrations, seeds the database,
starts `backend/src/server.js`, waits for `/live`, runs the load, verifies the ledger, and stops the
server it started. About a minute, most of it seeding. `backend/load/README.md` has the environment
knobs and the three pieces run separately.

If the machine already has a database, `DATABASE_URL=... backend/load/run.sh` uses it instead of
starting one. Nothing in this path talks to Firebase, LiveKit cloud, Play billing or any other paid
service.

## 2. The pass line

| Line | Number | Why that number |
| --- | --- | --- |
| Throughput | 600 rps | The product target is 1,000 concurrent users, each issuing a request about every 2 seconds (the match queue polls at 2s; screens refresh on open). Little's law gives 1,000 / 2 = 500 rps. 600 is that with 20% headroom, so a healthy instance is not sitting on its own ceiling the day it ships. |
| p95 | 400 ms | A fifth of the 2s poll period. A poll slower than that has spent enough of its own interval that the next one is late: the loop stops keeping time before it stops answering. |
| p99 | 1,000 ms | Half the poll period, the point where one request in a hundred is visibly late to a person watching the queue screen. |
| Server errors | 0 | Not a rate. One request the server accepted and could not answer is one user who saw an error. |
| Unexpected 4xx | 0 | A 4xx nobody predicted means the harness or the seed is wrong, and a run in that state is measuring the wrong thing. Business refusals that are expected (`BOOST_ALREADY_ACTIVE` on a second boost) are counted separately and are not errors. |

The verdict is two answers, printed in that order. Correctness is checked first, and a run with any
failed request prints `VERDICT: FAIL (correctness)` above the throughput line with the sentence "the
throughput line above is NOT a capacity number". A run where every request was answered correctly but
the line was missed prints `VERDICT: FAIL (capacity)`, which is a ceiling, not a defect.
`backend/test/mixedLoadVerdict.test.js` holds that rule: 1,000 rps with 5% failures is asserted to be
a failed run.

## 3. The mix, and why it is this mix

The weights come from what the app calls and how often, read from the client code, not from a list of
endpoints that happen to be fast.

| Endpoint | Weight | Where the client calls it |
| --- | --- | --- |
| `GET /api/wallet/summary` | 30% | Every wallet screen open, and again after each spend |
| `GET /api/match/poll` | 20% | Every 2s while a user is queued, the most frequent call in the app while it runs |
| `GET /api/ranks/leaderboard` | 10% | The leaderboard screen, page size 20 |
| `GET /api/gifts/feed` | 10% | Public feed on the home and stream screens |
| `GET /api/gifts` | 5% | The gift sheet, public |
| `GET /api/badges/me` | 5% | The profile screen |
| `GET /api/users/{uid}/public` | 5% | Opening another user's card |
| `GET /api/config/flags` | 3% | Launch and periodic refresh; kept small because it is cheap and a heavier weight would flatter the rps |
| `POST /api/wallet/gift` | 5% | Sending a gift. A real charge |
| `POST /api/wallet/spend` | 2% | Buying a profile boost. A real charge |
| `POST /api/streams/{id}/heartbeat` | 5% | Every 3s while a host is live |

What changed from the December test, and why it mattered:

- **It called `/api/ranks/me` and never `/api/ranks/leaderboard`.** Those are different queries: the
  first reads one account's counters, the second aggregates every account in the table. The audit
  found the second one answering 500 under load. The harness now calls the leaderboard at 10% and
  keeps `ranks/me` out, because the profile screen's own call is the cheap one and the leaderboard is
  the one that breaks.
- **It had no writes.** Both money paths are now in the mix, charged for real, and the ledger is
  checked afterwards.
- **It weighted five cheap reads.** `config/flags` and `pricing` are cached reads; a mix made of them
  measures the cache. They are here at 3% and 0% respectively.

## 4. Real and not real

Real, and therefore part of what the numbers mean:

- **PostgreSQL.** A real server, the real schema from `backend/migrations/`, real indexes, the real
  statement timeout (5s by default, from `buildPoolConfig`).
- **The server.** `backend/src/server.js` with its real routing, auth middleware, rate limiters,
  ledger and transactions.
- **The writes.** Gifts and boosts move coins through the real ledger, and the verifier checks the
  rows afterwards.

Not real, and stated so nobody quotes the numbers as if they were:

- **Authentication.** `dev:` tokens, not Firebase ID tokens (`ALLOW_DEV_AUTH=true`, refused in
  production). The token-verification cost is not in these numbers.
- **Firestore.** No service account, so the admin bridge is unconfigured. Endpoints that read chat
  documents (paid media, stream chat rows) are not in the mix. A run that included them would be
  measuring a mock, or measuring 503s.
- **LiveKit.** A stream's room token is minted with dummy keys; no media is opened, and no viewer
  joins. The heartbeat path is the real route, the media is absent.
- **Play billing, push, moderation providers.** Not exercised.
- **The network.** Client, server and database share a machine. No TLS, no CDN, no proxy.
- **The per-IP rate limiter.** Every request in a loopback test comes from one IP, so
  `RATE_LIMIT_PER_IP_AUTH_PER_MINUTE` is raised for the run. This is the one limiter a single-machine
  test cannot satisfy honestly. The per-user and money limits stay at their production defaults, and
  the client rotates through 2,000 accounts so a user's own budget is respected: at 600 rps that is
  about 18 requests a minute per account against a 300 limit, and about 1.3 charges a minute against
  a 30 limit.

## 5. Seed size

`backend/load/seed.mjs`, defaults:

| Table | Rows | Why this size |
| --- | --- | --- |
| `users` | 20,000 | The audit's account count. The leaderboard's cost is a function of this number. |
| `wallet_accounts` | 20,000 | One per account, 5M coins each so a run spends rather than starves. |
| `daily_activity_counters` | 1,800,000 | 20,000 accounts x 30 days x 3 activity types. The leaderboard sums this table per account. |
| `ledger_entries` | 600,000 | 20,000 accounts x 30 entries, each ending on the balance the wallet row carries. |
| `iap_transactions` | 20,000 | One purchase per account. The leaderboard sums this table per account, and it has no index on `uid`. |
| `gift_events` | 100,000 | So the public feed reads a real table instead of an empty one. |

A load test against 100 rows passes forever and means nothing. The leaderboard's failure only exists
at this size: the query sums `iap_transactions` once per account, and at 20,000 accounts that is
20,000 sequential scans of a 20,000-row table.

## 6. What the first run said

Measured 17 December 2026 on a 2 vCPU / 2 GB machine, PostgreSQL 17.12 on the same box, 20,000
accounts seeded, warmup 3s, 10s per level, 2,000 accounts in the rotation.

| Level | rps | p50 | p95 | p99 | 5xx | Timeouts | Correct answers |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 10 concurrent | 22.2 | 11 ms | 52 ms | 95 ms | 20 | 0 | 228 of 248 |
| 50 concurrent | 21.9 | 332 ms | 1,141 ms | 2,252 ms | 10 | 40 | 321 of 371 |

**The leaderboard failure reproduces.** At 10 concurrent every one of the 20 leaderboard requests
answered 500 after 5.0 seconds; the server log shows `canceling statement due to statement timeout`.
At 50 concurrent the leaderboard's 42 requests produced 2 more 500s and 40 client-side timeouts, and
the failure spread to endpoints that are fine on their own: 4 x 500 on `wallet-summary`, 3 on
`badges-me`, 1 on `gifts-feed`. That is the "answers 500 to every caller under load" the audit
described, and it is worse than one broken route: the leaderboard's cost saturates the database and
takes the reads down with it.

Where the cost is, measured with `EXPLAIN (ANALYZE)` on the same seeded database:

- `SELECT SUM(coins_credited) FROM iap_transactions WHERE uid = ... AND NOT is_voided` is a
  **sequential scan of 20,000 rows, 4.05 ms**. The leaderboard runs that per account, so 20,000
  accounts is about 81 seconds of scanning inside one query, against a 5-second statement timeout.
  There is no index on `iap_transactions(uid)`.
- The activity aggregate over 1.8M rows takes 263 ms by comparison. The activity table is not the
  problem; the missing index is.

The ledger held up. After the 50-concurrent run: 30 gift charges and 13 boost charges answered 200,
and the ledger contains exactly 30 `GIFT_SENT` and 13 `BOOST_PROFILE` rows in the run window, no
duplicated idempotency key, and every seeded account's points balance still equal to its newest
`POINTS` ledger entry. The writes were slow and they were correct.

Two things about the throughput numbers, so they are not misread:

- 22 rps is not the server's ceiling. It is what the closed-loop client achieved while a tenth of its
  requests were spending 5 seconds each inside the leaderboard. The other endpoints' own percentiles
  at 10 concurrent (p95 52 ms across 248 requests) say the rest of the read path was healthy.
- Neither level is at or near the 1,000-user target. The harness prints that under the verdict rather
  than letting a pass at 50 read as a pass for the product.

## 7. What it does not cover

- Concurrency above what one box can drive: 1,000 concurrent users needs more file descriptors and
  more cores than this machine has.
- Multiple instances. Call state, the match queue and the rate limiters are per-process, so a
  two-instance run measures something this design does not have yet.
- Media: no LiveKit room is opened, no audio or video flows.
- Firebase and Firestore paths: sign-in verification, chat documents, paid media delivery.
- Production-shaped hardware, TLS, CDN and network latency.

## 8. What was verified, what was inferred, what was not tested

متحقق (ran it and read the result):

- The seed writes 20,000 / 1,800,000 / 600,000 / 20,000 / 100,000 rows in 30 seconds.
- The leaderboard answers 500 after 5.0s at 10 concurrent, 20 of 20 requests, and the server log
  records the statement timeout.
- At 50 concurrent the run records 10 server errors, 40 timeouts and 4 collateral 500s on
  `wallet-summary`.
- The ledger invariants pass: 30 `GIFT_SENT` and 13 `BOOST_PROFILE` entries, matching the 30 and 13
  charges the client counted, with no balance drift.
- `node --test test/mixedLoadVerdict.test.js` passes 8 of 8, including "1,000 rps with 5% failures is
  a failed run".

مستنتج (from reading the code and the plans, not from a run):

- The 500 is the statement timeout turning a too-slow query into an error, rather than the query
  itself failing. The log line says so; which part of the query is slow is inferred from the two
  `EXPLAIN` measurements above.
- The endpoint list and the weights come from the client's own call sites; how often a real user opens
  the leaderboard is a judgement, not a measurement.

غير متحقق (could not test here):

- `run.sh`'s docker compose path: this machine has no docker, so the run used an existing
  `DATABASE_URL` against a local PostgreSQL 17.12. The seeding, server start, load and verify steps
  were exercised; the container start was not.
- Any level above 50 concurrent on this hardware.
- Whether the same numbers hold on production-shaped hardware, behind TLS and a proxy.

## 9. What this changes about the 6 December numbers

Those numbers were produced by a harness that never called the leaderboard, never wrote anything, and
no longer exists. They describe the read path the app mostly uses, and they are still the best
measurement of it, but they are not a statement about the service's health: the endpoint that breaks
under load was not in the mix, so 609 rps with zero errors was true and misleading at the same time.
`docs/LOAD_TEST_2026-12-06.md` now says so at the top.

This harness adds the instrument. It does not fix the query. The fix (an index on
`iap_transactions(uid)`, or the leaderboard reading counters it already maintains) is a separate
change with its own review.

## 10. The leaderboard snapshot, measured with this harness

The harness found the leaderboard failing and then measured the two fixes. Both runs below use the
same harness, box, seed, mix and levels as section 6.

The first fix (migration 056, an index on `iap_transactions(uid)`) removed the scan but not the
aggregate: 946 ms of a 986 ms plan was still the HashAggregate over 1.8M joined activity rows. The
second fix stops running that aggregate on requests at all. One background pass per interval writes
`(uid, score, position)` for every account into `leaderboard_snapshot`; the read path is two index
reads over that table. The money path is untouched: nothing is written there when a gift or a boost
is charged.

It is behind `LEADERBOARD_SNAPSHOT_ENABLED`, off by default. Off, the store binds the statement it
has always run, character for character, and a test holds that text against a frozen copy. The
interval (`LEADERBOARD_SNAPSHOT_INTERVAL_MS`, default 30 s) and the maximum age a snapshot may have
before it is refused (`LEADERBOARD_SNAPSHOT_MAX_AGE_MS`, default 5 minutes) are configuration.

### Idle leaderboard latency

| | before the index | after the index | snapshot, flag on |
| --- | --- | --- | --- |
| `GET /api/ranks/leaderboard` | 500 after 5.0 s | 743 ms, 200 | 12 ms first call, then 4-5 ms |

### Levels, same harness and seed

| run | level | rps | p50 | p95 | p99 | 5xx | timeouts | correct |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| before the index | 10 | 22.2 | 11 ms | 52 ms | 95 ms | 20 | 0 | 228 / 248 |
| after the index | 10 | 29.7 | 11 ms | 3812 ms | 3985 ms | 0 | 0 | 359 / 359 |
| snapshot | 10 | 626.9 | 13 ms | 47 ms | 79 ms | 0 | 0 | 6277 / 6277 |
| before the index | 50 | 21.9 | 332 ms | 1141 ms | 2252 ms | 10 | 40 | 321 / 371 |
| after the index | 50 | 36.3 | 268 ms | 1065 ms | 1736 ms | 31 | 31 | 652 / 714 |
| snapshot | 50 | 632.0 | 38 ms | 290 ms | 1161 ms | 0 | 0 | 6392 / 6392 |

The leaderboard endpoint on its own, which is the row that matters:

| run | level | requests | answered | 5xx | timeouts | p50 | p95 | p99 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| before the index | 10 | 20 | 0 | 20 | 0 | - | - | - |
| after the index | 10 | 30 | 30 | 0 | 0 | 3812 ms | 4014 ms | 4057 ms |
| snapshot | 10 | 634 | 634 | 0 | 0 | 18 ms | 31 ms | 37 ms |
| before the index | 50 | 42 | 0 | 2 | 40 | - | - | - |
| after the index | 50 | 64 | 2 | 31 | 31 | 4791 ms | 5112 ms | 5112 ms |
| snapshot | 50 | 646 | 646 | 0 | 0 | 47 ms | 78 ms | 115 ms |

So the endpoint is inside the pass line at both levels: p95 31 ms and 78 ms against 400 ms, p99 37 ms
and 115 ms against 1,000 ms, zero 5xx. The collateral 500s on `wallet-summary`, `badges-me` and
`gifts-feed` are gone with it, because nothing on the read path is aggregating any more.

The whole run at 50 concurrent still fails one line: p99 1,161 ms against 1,000 ms. That tail is not
the leaderboard (p99 115 ms). It is the money writes: gift send p95 1,922 ms and p99 2,609 ms, boost
purchase p95 1,492 ms, both unchanged from the after-index baseline (gift send p50 1,136 ms, p95
1,933 ms there). Those are the slowest paths at 50 concurrent on this box and this change does not
touch them.

### What the recompute costs, and what it costs live traffic

| situation | pass duration | effect on the read path |
| --- | --- | --- |
| idle database, one pass | 786 ms | none: it runs once per interval |
| during a 50-concurrent run, 30 s interval | 1,179 ms | one pass per 30 s; 10 concurrent still passed at 626.9 rps |
| during a run, 3 s interval (a pass every 3 s) | 1,510-1,847 ms | 10 concurrent fell to 525.7 rps, p95 47 -> 53 ms; 50 concurrent 632 -> 561.6 rps |

The cost is the pass's CPU share. At the default 30 s a pass is about 4% of one core and the read
path does not show it; at 3 s it is about 27% of one core and throughput drops 16%. The options if a
deployment ever needs a shorter interval than its box can pay for: a longer interval (the read path
does not care), running the pass on its own connection with a lower `statement_timeout` so a slow
pass gives up rather than queueing, or moving the pass to a single dedicated worker. None of them is
built here.

### Staleness, end to end

Measured on the same database with the flag on, `LEADERBOARD_SNAPSHOT_INTERVAL_MS=1000` and
`LEADERBOARD_SNAPSHOT_MAX_AGE_MS=2000`:

- fresh snapshot: 200 in 14 ms;
- the advisory lock held by another session for 12 s, so every pass skipped (`leaderboard_snapshot_skipped`,
  reason `locked_elsewhere`) and the snapshot aged past its maximum: the read fell back to the live
  query, 200 in 766 ms, and logged `leaderboard_snapshot_fallback` with `reason: "stale"`, `ageMs:
  6462`, `maxAgeMs: 2000`;
- lock released: the next pass wrote and the read was 14 ms again.

A restart does not empty it, because the snapshot is a table. A crashed pass leaves the previous
snapshot in place until its age passes the limit, and then the read falls back. Two instances cannot
write at once: the advisory lock makes the second skip. An in-memory deployment has no pool and the
pass reports `no_pool` rather than failing.

### What is still not covered

The 50-concurrent tail belongs to the money writes, and this change does not touch them. Nothing here
measures a deployment above the box this ran on, two instances of the snapshot scheduler against a
real second replica, or a production-shaped Postgres. The recompute's cost grows with the number of
accounts and activity rows; the interval is the knob, and it is configuration for exactly that reason.

### Rebased onto main at cca9f43e, with everything merged

The numbers above were measured on the branch as it was cut. Main then took the pool, counters and
tracing work, the read-only money ensure and the batched gift reads, so the branch was rebased onto
cca9f43e and the same harness run again on the result, at 10 and 50 concurrent with the full mix.

| configuration | level | rps | p50 | p95 | p99 | 5xx | timeouts | correct | verdict |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| main as it stands (flag off) | 10 | 28.7 | 12 ms | 3961 ms | 4104 ms | 0 | 0 | all | fail (capacity) |
| main as it stands (flag off) | 50 | 35.9 | 267 ms | 1176 ms | 2210 ms | 31 | 28 | 650 / 709 | fail (correctness) |
| this branch (flag on) | 10 | 488.0 | 15 ms | 54 ms | 83 ms | 0 | 0 | 4887 / 4891 | fail (capacity: 488 rps) |
| this branch (flag on) | 50 | 653.7 | 36 ms | 259 ms | 1162 ms | 1 | 0 | 6602 / 6617 | fail (correctness: one gift send) |

The leaderboard's own numbers on the same runs:

| configuration | level | requests | answered | 5xx | p50 | p95 | p99 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| main as it stands | 10 | 30 | 30 | 0 | 3992 ms | 4160 ms | 4170 ms |
| main as it stands | 50 | 63 | 4 | 31 (+28 timeouts) | 4894 ms | 5104 ms | 5104 ms |
| this branch | 10 | 502 | 502 | 0 | 17 ms | 33 ms | 51 ms |
| this branch | 50 | 675 | 675 | 0 | 39 ms | 71 ms | 96 ms |

Idle `GET /api/ranks/leaderboard` with the flag on: 744 ms before the first pass lands (the read
falls back to the live query), then 13.7, 9.1, 6.8, 6.3 ms once it has.

Three things in that table that are not about this change, and that a launch number has to say out
loud:

1. **The 488 rps at 10 concurrent is the client, not the server.** The harness is closed-loop: ten
   workers, one request each in flight. At a mean latency of about 20 ms one worker can complete
   about 50 requests a second, so ten of them top out near 500 whatever the server can do. The same
   mix at 50 concurrent reached 653.7 rps. The 600 rps line is only reachable at a concurrency high
   enough to keep the client busy, and this is the reason the level matters as much as the rate.
2. **Main as it stands fails the leaderboard's line by ten times** (p95 4160 ms against 400 ms at 10
   concurrent) and takes the whole run down with it at 50 (31 server errors, 28 timeouts). With the
   flag on, the same endpoint answers p95 33 ms and 71 ms with no failures.
3. **One gift send failed at 50 concurrent with the flag on**, out of 308: `canceling statement due to
   lock timeout` on `POST /api/wallet/gift`. The ledger invariants still pass, so it charged nothing.
   That failure is in the money path, which this change does not touch; it appears here because the
   snapshot lets the run push 308 gift sends through in ten seconds instead of 32. The flag-off run
   never reached it.
