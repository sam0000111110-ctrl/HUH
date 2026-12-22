# HUH: efficiency, capacity and cost plan

Status: audit + plan. Written 2026-12-22 against `main` at `7599a6756e2247d8c28714a9d8423c3238c2e414`.
Nothing in this document is deployed, and no feature flag is turned on by it.

This answers one question: what do experienced engineers add to a product like HUH that makes it
faster, cheaper and harder to knock over, what of that are we missing, and what does each gap
cost us today. Every number below comes from either a measurement on our own schema or the code
itself, and each row says which.

How the measurements were made (so they can be repeated):

- PostgreSQL 16.2, the repository's own migrations (`backend/migrations/*.sql`, 62 files), no
  hand-written schema.
- Seed at roughly one year of a launched app: 100,000 users, 2,000,000 `ledger_entries`, 400,000
  `gift_events`, 200,000 `call_sessions`, 200,000 `audit_logs`, 300,000
  `daily_activity_counters`, 120,000 `user_devices`, 60,000 `iap_transactions`, 100,000
  `ledger_holds`, plus one heavy account carrying 200,000 ledger rows.
- The real `PostgresLedgerStore` and the real `createCallServer` driven against it, with a
  statement-counting wrapper around the pool. Medians of 3-5 runs, single 2 vCPU box.

Grades: **measured** = ran it here; **read** = established by reading the code; **open** = cannot
be established without a deployed environment.

---

## 1. What the audit found

### 1.1 The leaderboard is the one query that is actually expensive

| | |
|---|---|
| Where | `GET /api/ranks/leaderboard` → `CREATOR_LEADERBOARD_SQL` |
| Cost today | 604-754 ms of database time per request at 2M ledger rows; 4 statements, one of them is 600 ms of the total |
| Grade | measured |
| Why | The statement aggregates every wallet against every activity row (`wallet_accounts LEFT JOIN daily_activity_counters`, 100k x 300k) and ranks the result, on every request |
| Already known | Yes. `src/leaderboardSnapshot.js` was written for exactly this, with a background recompute into `leaderboard_snapshot` and a fallback when the snapshot is stale. Its own header records the earlier measurement (about 950 ms, p95 4,014 ms at 10 concurrent, 500s at 50) |
| What blocks the fix | `LEADERBOARD_SNAPSHOT_ENABLED` is off by default, so production serves the live aggregate |
| Fix | Turn the snapshot on (config, not code) and keep the live query as the fallback. No new infrastructure: it is one table and one background pass |
| Saving | ~600 ms of database CPU per board read, and the difference between a board that survives a busy hour and one that takes the rest of the API down with it (this exact query caused collateral 500s on wallet-summary, badges-me and the gift feed during the earlier 50-concurrent load run) |
| Needs Sam | Yes, one word: enable it |

### 1.2 The most-opened read in the app runs eleven statements, two of them the same one twice

| | |
|---|---|
| Where | `GET /api/wallet/summary` → `getWalletSummary` |
| Cost today | 11 statements, 3.5 ms, per call |
| Grade | measured |
| What is in there | `BEGIN`; `INSERT INTO users ... ON CONFLICT`; `INSERT INTO wallet_accounts ... ON CONFLICT`; `SELECT users ... FOR UPDATE`; `SELECT wallet_accounts ... FOR UPDATE`; the ledger page; `SELECT economy_config`; a `SUM` over the account's whole earning history; **`SELECT economy_config` again**; `SELECT subscriptions`; `COMMIT` |
| Why it matters | This is a GET. It takes two row locks on the caller's account (so it queues behind a gift charge for the same account), it writes two upserts to answer a read, and it reads the same config row twice in one transaction. At 200 requests/s that is 400 wasted round trips per second of pure duplication |
| Fix, part 1 (code, in this audit) | Read the economy config once and pass it down. Removes one statement from every wallet summary |
| Fix, part 2 (already written, off) | `MONEY_READ_NO_LOCK=true` makes the read path use `_readUserTx` instead: no upserts, no `FOR UPDATE`. The code and its rationale exist; the flag is off by default |
| Needs Sam | Part 2, yes: it changes locking behaviour on the money read path, so it is his call |

### 1.3 Activity counting costs seven statements

| | |
|---|---|
| Where | `recordServerActivity`, called on every completed match and every completed call |
| Cost today | 7 statements, 1.4 ms per event (measured) |
| Grade | measured |
| What is in there | the same user upsert, wallet upsert and two `FOR UPDATE` reads as above, then one counter upsert |
| Fix | The counter upsert needs the account to exist (the foreign key already guarantees it), so the four setup statements are dead weight on a path that only ever runs for an existing account. Read the user without locking and fall back to creating it only when it is missing |
| Saving | 7 statements to 3, and no row locks taken to increment a counter |

### 1.4 Every mutating route pays for a user upsert it does not need

`assertUserCanOperate` is the same shape: 6 statements, 1.0 ms, on every mutating request. The same
fix applies (read first, create only on a miss), but it is money-adjacent, so it belongs in the
same change as 1.2 part 2 rather than on its own.

### 1.5 One long-lived map grows with every device that ever connects

| | |
|---|---|
| Where | `deviceSeenAt` (`src/server.js:258`), plus `emergencyStopHistory`, `accessRevokeRetryAt`, `underageLockRetryAt` |
| Cost today | Measured in isolation: 1,000,000 entries of this shape = **97 MB of heap, ~101 bytes per entry**. Nothing ever removes an entry |
| Grade | measured (memory per entry) / read (no eviction in the code) |
| Why it matters | A single process serving a million distinct devices carries ~100 MB of map it will never use again, and the process is restarted only on deploy. The rate limiter next door already solves this with `maxKeys` + `prune()`; these maps do not |
| Fix | Bound them the way `RateLimiter` is bounded: evict expired entries when the map passes a cap, and clear as the last resort |

### 1.6 Checked and found healthy (do not spend time here)

| Item | Result |
|---|---|
| Response compression | gzip at level 1, threshold 1 KB, weak ETag + 304. Measured payloads: wallet summary 7.9 KB → 1.4 KB in 0.61 ms; gift catalog 1.3 KB → 0.5 KB in 0.11 ms; leaderboard 3.3 KB → 0.55 KB in 0.09 ms. Brotli at quality 1 was **not** smaller than gzip at these sizes (1,454 vs 1,424 bytes on the wallet summary), so switching would cost CPU for nothing. Leave it |
| Connection pooling | `PG_POOL_MAX` 20 default with statement, lock and idle-in-transaction timeouts; the node-postgres guidance is to keep `max` small and make queries faster instead, which is where the wins in 1.1-1.3 are |
| Indexes | 64 indexes across 29 migrations. Every hot read in this audit is an index scan at 2M rows: gift feed page 2.1 ms, wallet page 3.5 ms, badge status 2.6 ms, blocked list 0.3 ms. The one heavy statement (1.1) is an aggregate no index removes |
| CI cost | The repository is public, so Actions minutes are not billed; workflows already cancel superseded runs, gate jobs on changed paths, and cache npm and Gradle |
| Android client | Match polling already backs off (2 s fast, 5 s slow, 10 s on repeated failure), call telemetry samples and flushes on intervals, images go through Coil with a bounded disk cache, and the release build carries a baseline profile |

### 1.7 Off by default: features that exist but ship the expensive path

These are not defects in the code. They are the reason production would behave worse than the
repository suggests.

| Flag | What it buys | Why it is off |
|---|---|---|
| `LEADERBOARD_SNAPSHOT_ENABLED` | the board stops running a 600 ms aggregate per request | off by default; needs one word from Sam |
| `MONEY_READ_NO_LOCK` | wallet summary stops locking and writing on a read | changes money-path locking; Sam's call |
| `IMAGE_PIPELINE_ENABLED` | a 512 px WebP thumbnail beside every chat image, so a list of twenty bubbles stops paying for twenty full-size JPEGs | every upload reads and re-encodes an object, which is CPU and storage; needs his budget |
| `CHAT_MEDIA_MODERATION_ENABLED` | private-chat images scored like live frames | each scored image is a provider call he pays for |
| `OFFLINE_WRITE_QUEUE_ENABLED` | failed writes replay from disk | off until a client build handles it |

---

## 2. What mature systems in this category do that we do not

Researched against primary sources; the practical version of each is in section 3.

**Capacity and isolation.** The lesson in every public postmortem of this shape is that the
failure is not the load, it is the shared fate: one endpoint saturating the database takes every
other endpoint with it. Convex's June 2025 outage is the clean recent example - a hot path without
isolation spread to the whole product, and the fix was to bound and isolate, not to add capacity
([postmortem](https://news.convex.dev/how-convex-took-down-t3-chat-june-1-2025-postmortem/)).
We have the same shape today: one process, one pool, and a board query that can hold the pool
(measured: it already did, at 50 concurrent, before the snapshot was written).

**Connection pooling.** node-postgres' own guidance is to keep `max` small (20-25 for a
4-instance service against a 200-connection server) and to fix the queries rather than raise the
pool, because a starved pool is a symptom
([guide](https://node-postgres.com/guides/pool-sizing)). Our default of 20 is right; the work is in
1.2-1.4. Above one instance, the standard next step is PgBouncer in transaction mode rather than
more per-instance connections.

**Event loop discipline.** Node's own guide is explicit that synchronous work in the request path
blocks everything else ([Node.js](https://nodejs.org/learn/asynchronous-work/dont-block-the-event-loop)).
We compress synchronously (`zlib.gzipSync`) on every response; at our measured payload sizes that
is 0.06-0.6 ms, so it is not a problem today, and this document records that so nobody "optimises"
it later. It would become one if payloads grew (for example a 50-row ledger page at 8 KB is fine;
a 200-row one would not be).

**Firestore cost model.** Firestore bills per document read and per listener delivery, with a
50,000-reads-per-day free tier
([pricing](https://firebase.google.com/docs/firestore/pricing)), and real-time listeners are the
expensive way to read at scale
([Google Cloud](https://cloud.google.com/firestore/docs/real-time_queries_at_scale)). The client
holds 26 snapshot listeners. Every one of them re-reads on change and is billed. This is the item
we have never measured, and it is where a busy launch would show up as a surprise bill rather than
a slow screen.

**Live streaming economics.** LiveKit Cloud bills connection minutes per participant plus outbound
bandwidth per GB ([LiveKit KB](https://kb.livekit.io/articles/3947254704-understanding-livekit-cloud-pricing)),
and a self-hosted distributed deployment requires Redis as the shared store
([LiveKit docs](https://docs.livekit.io/transport/self-hosting/distributed/)). Two consequences for
us: a stream's cost scales with viewers x minutes, so a viewer cap and an idle-stream sweep are
cost controls and not only product features; and the moment we run a second backend instance we
need Redis for the LiveKit side anyway, which is the same dependency the shared room state needs.

**Mobile client efficiency.** Android's guidance is to batch and defer network work, to use
WorkManager for anything that must survive the process, and to keep radio wake-ups rare
([Android](https://developer.android.com/develop/connectivity/minimize-effect-regular-updates)).
Our match poll (2 s while waiting) is the one regular radio wake-up in the product and it is
already backed off; the call heartbeat is the other and it is bounded by the call's length.

**Moderation throughput.** The pattern that holds at scale is: score asynchronously, keep a
bounded queue with a dead-letter path, and never let a provider's latency sit in a user's request
(Yelp's photo-moderation write-up is the canonical version:
[Yelp Engineering](https://engineeringblog.yelp.com/2021/05/moderating-promotional-spam-and-inappropriate-content-in-photos-at-scale-at-yelp.html)).
We score live frames on a timer and private images not at all, which is a product decision; the
queue mechanics (`background_jobs` with claim, retry and dead) already exist.

---

## 3. The plan, ordered by value per unit of risk

Phase 0 is what this audit already changed. Phase 1 needs nothing from Sam. Phase 2 needs one
decision each. Phase 3 is the architecture work, and it is the only part that costs money.

### Phase 0 - done in this audit (patches attached to the report)

| # | Change | Effect |
|---|---|---|
| 0.1 | Read the economy config once per wallet summary | one fewer statement on the most-opened read |
| 0.2 | Count activity without the user upsert and the row locks | 7 statements to 3 on every completed match and call |
| 0.3 | Bound the device and emergency-stop maps | removes an unbounded ~100 MB-per-million-devices growth |

### Phase 1 - no decision needed, do next

| # | Item | Why | Effort | Risk |
|---|---|---|---|---|
| 1.1 | Put a per-route statement timeout and a per-route pool budget on the board and the admin aggregates | the measured 600 ms statement can hold the pool; the fix is isolation, not speed | 1 day | low |
| 1.2 | Add a 30 s TTL cache in front of `badge_levels`, `rank_tiers` and `economy_config` | each is a 1-2 statement read per request today; three of them sit on profile screens | half a day | low (admin edits appear up to 30 s later) |
| 1.3 | Measure Firestore reads per active user for one week on staging | the only unbilled unknown left, and the one that turns into money | 1 day | none |
| 1.4 | Cap concurrent streams per host and idle-stream sweep tuning | LiveKit bills viewers x minutes; an abandoned stream is a bill | 1 day | low |
| 1.5 | Alert on the numbers this audit measured (board ms, pool waiting, wallet summary statements) | none of it is visible in production today | 1 day | none |

### Phase 2 - one decision each

| # | Item | The decision | Cost of leaving it |
|---|---|---|---|
| 2.1 | Enable the leaderboard snapshot | one word | ~600 ms of database CPU per board read, and the collateral 500s the load test already produced |
| 2.2 | Enable `MONEY_READ_NO_LOCK` | one word | every wallet read takes two row locks and writes two upserts |
| 2.3 | Enable the image pipeline | CPU + storage per upload | every chat image list pays for full-size originals |
| 2.4 | A staging environment and one real capacity test | a server, a day | we still have no measured number for calls, streams or 1,000 concurrent users |

### Phase 3 - architecture, costs money

| # | Item | What it buys | What it costs | Risk |
|---|---|---|---|---|
| 3.1 | Shared state (Redis) instead of in-process Maps for matches, streams and rate limits | more than one backend instance, deploys without cutting live streams | one managed Redis (~$10-30/mo at launch size) plus the migration | high: touches the match and stream state machine |
| 3.2 | Split the read paths from the money paths (separate pool or separate process for aggregates) | a board query can no longer starve a gift charge | more moving parts | medium |
| 3.3 | Move presence and typing off Firestore listeners to the backend | the largest untracked Firestore bill | new socket or SSE path | medium |

---

## 4. What is still unknown

- No number exists for calls, stream viewers or 1,000 concurrent users. This audit measured the
  database, not the media path.
- Firestore reads and writes per user are unmeasured (1.3).
- Every measurement here is on a seeded database, not on production data with its real
  distribution. The shapes are right; the absolute numbers will move.
- The Android client was read, not profiled on a device.

## 5. Sources

- node-postgres pool sizing: https://node-postgres.com/guides/pool-sizing
- Node.js, Don't Block the Event Loop: https://nodejs.org/learn/asynchronous-work/dont-block-the-event-loop
- Firestore pricing: https://firebase.google.com/docs/firestore/pricing
- Firestore real-time queries at scale: https://cloud.google.com/firestore/docs/real-time_queries_at_scale
- LiveKit Cloud pricing components: https://kb.livekit.io/articles/3947254704-understanding-livekit-cloud-pricing
- LiveKit distributed self-hosting (Redis): https://docs.livekit.io/transport/self-hosting/distributed/
- Convex / T3 Chat postmortem, June 2025: https://news.convex.dev/how-convex-took-down-t3-chat-june-1-2025-postmortem/
- Android, minimize the effect of regular updates: https://developer.android.com/develop/connectivity/minimize-effect-regular-updates
- Yelp, photo moderation at scale: https://engineeringblog.yelp.com/2021/05/moderating-promotional-spam-and-inappropriate-content-in-photos-at-scale-at-yelp.html
