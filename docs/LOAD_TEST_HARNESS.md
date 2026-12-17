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
