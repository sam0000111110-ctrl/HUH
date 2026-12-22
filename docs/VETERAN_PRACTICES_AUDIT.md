# What experienced teams do that HUH does not (and what it already does)

Audit only. No code changed, no PR opened. 19 December 2026, against `main` at `248d273`.

Sam's question: teams that ship apps like this must do things HUH has not done, tricks that make
the product better and cheaper, and there are certainly algorithms. It cannot be that the project
is exactly fine.

Short answer: **the project is closer to that standard than the question assumes.** Most of the
practices on the list below are already in the repo, some of them unusually well done (ledger
conservation check, leaderboard snapshot with a staleness guard, restore drills, a measured load
test). The real gaps are concentrated in three places: **realtime cost control (LiveKit), the
absence of any background job machinery, and the deploy shape.** And the biggest surprise for the
money question: **images are not where the money goes.** At 1,000 concurrent users the media
pipeline costs about **$1 a month**. LiveKit costs about **$100 an hour of full peak load**. Any
hour spent on image re-encoding before launch is an hour spent on the wrong problem.

### What the repo already does that most projects at this stage do not

Listed first, because the honest answer to "it cannot be that our project is exactly fine" is that
in several places it is better than fine:

- A ledger with unique idempotency keys, a global coin-supply conservation check, hourly
  reconciliation and a weekly restore drill (`reconcileLedger.js`, `deploy/crontab.example`).
- A measured load test with a documented pass line, which already found a real launch blocker on a
  fresh database (`docs/LOAD_TEST_2026-12-18.md`).
- One boot-time guard that gives all 43 outbound `fetch` call sites a deadline
  (`outboundHttp.js`), plus statement, lock and idle-in-transaction timeouts on every connection.
- JSON logs with redaction and request ids, Prometheus metrics, and alert rules with runbook anchors
  (`observability.js`, `deploy/alerts/huh-alerts.yml`).
- Firestore and Storage rules with their own test suites, and a rules diff process.
- Client-side adaptive stream, dynacast, data-saver bitrate caps, R8, baseline profiles,
  Crashlytics and offline Firestore cache.

## How to read this

Every row carries four things: what HUH does today with a `file:line`, the concrete value with the
**basis** of the number, the effort in hours, and the risk of adding it. The basis is one of:

- **measured** - a number this repository already measured (load test, seed, query timing), cited
  with the doc it lives in.
- **calculated** - arithmetic from the code and the vendor's published price, with both inputs named.
- **estimated** - my judgement, no number behind it.

What I could not do in this audit: run the app on a device, run a server, or run `EXPLAIN` against a
live Postgres (no PostgreSQL server binary in the audit environment, only `psql`). Database claims
below are therefore either quoted from the team's own measurements or read from the SQL and the
index list, and they say which.

Prices are the vendors' published rates on 19 December 2026; Appendix A lists them with URLs.

---

## The table

| # | Practice | HUH today | Evidence | Value (basis) | Effort | Risk | Verdict |
|---|---|---|---|---|---|---|---|
| 1 | Cache in front of the database | Partial: 10 s account-gate cache, leaderboard served from a snapshot table, call prewarm, app-copy cache. No Redis, and nothing imports the parked `stateStore.js`. | `server.js:672-675`, `server.js:1260`, `leaderboardSnapshot.js:1-40`, `stateStore.js` (no importers) | Low at 1,000: the gift catalog is cached in the app for the session (`AyerViewModel.kt:643-644`) and the leaderboard is already off the hot path. A cache would save a few hundred cheap queries a day. (calculated) | 4-8 | Low | Not worth it before launch |
| 2 | HTTP caching for public config | `Cache-Control: private, max-age=0, must-revalidate` on flags, catalog and pricing; gzip on JSON. | `routes/catalog.js:24-40`, `server.js:144` | A revalidation per app start, ~1 KB. Nothing. (calculated) | 1 | Low | Not worth it |
| 3 | Background job queue (durable, retried) | **Built 20 December; on by default since 22 December.** The eight `setInterval` loops and the leaderboard recompute were a schedule table in `main()`; five of them now run from a `background_jobs` table (migration 061) behind `BACKGROUND_JOBS_ENABLED`, the rest stay in-process (`docs/BACKGROUND_JOBS.md`). As audited: absent, and the only durable queue was the Firestore content-purge queue. | `backend/migrations/061_background_jobs.sql:33`, `backend/src/backgroundWork.js:412`, `contentPurge.js:1-20` | A heavy pass (ledger reconcile over 600k entries, retention purge) competes with request handling on the same 2 vCPU. No way to run work off-box. (measured seed size: `LOAD_TEST_2026-12-18.md`) | 16-24 | Medium | After launch |
| 4 | Push notifications off the request path | Absent. The call and chat routes `await` the FCM send with a 5 s timeout and swallow every failure. | `routes/calls.js:107,111,196,357`, `pushService.js:174-177`, `routes/push.js:135` | A slow FCM adds up to 5 s to "call someone"; a failed push is lost with no retry. At 1,000 users that is minutes of added latency a day and silent missed calls. (calculated) | 4-6 | Low | Before launch |
| 5 | Server-side image re-encode / thumbnails | **Built 20 December, off by default.** After an upload the backend decodes the image once and writes a 512 px WebP thumbnail and a re-encoded full copy beside it, and the chat bubble renders the thumbnail (`docs/IMAGE_PIPELINE.md`, behind `IMAGE_PIPELINE_ENABLED`). As audited: absent. The client still downscales to 720 px JPEG (`MediaImageHelper.kt:31`), still builds the four paid tiers itself (`MediaRenditionHelper.kt:22-24`), and the server still strips metadata and rebuilds the EXIF orientation tag on delivery (`imageNormalise.js:9-24`). | `backend/src/imagePipeline.js:40`, `backend/src/mediaDerivatives.js:64`; measured on two fixtures in `backend/test/imagePipeline.test.js`, not on a phone: a 145 KB 900x675 JPEG becomes a 15.3 KB thumbnail (-89%) and a 10.9 KB one becomes 1.5 KB (-86%). The full re-encode only helps when it is smaller, and is dropped otherwise | **~$1/month** for 1,000 paid photos plus 20k chat images, storage and egress (calculated, Appendix A). The value is UX (avatar lists load 720 px images) and moderation input size, not cost. | 8-16 | Medium | After launch |
| 6 | Media lifecycle rules | No bucket lifecycle policy. Objects are deleted on message deletion, account deletion and takedown, and never otherwise. Per-user media quota exists. | `paidMediaRetention.js`, `contentRetention.js:329-344`, `mediaQuota.js:17` | Chat media grows forever: at 20k images/month × 120 KB it is 29 GB/year ≈ $0.75/month. (calculated) | 2-4 | Low | After launch |
| 7 | Indexes for the hot queries | 58 indexes across 60 migrations, including partial and unique ones for payouts, moderation and idempotency. The one pathological query (creator leaderboard, 950 ms CPU) was measured and moved to a snapshot. | `migrations/007_hot_path_indexes.sql`, `056`, `leaderboardSnapshot.js:1-10` | Nothing to add before launch. The remaining per-request aggregate (`getStreamGiftTotals`) is only called on a stream summary screen. (read from callers) | 0 | - | Done |
| 8 | Pagination | Keyset on the gift feed and admin lists (`(created_at, id)` cursor); offset only in two admin queries. | `postgresLedgerStore.js:616-650`, `:1296,:1318` | Offset in an admin list of 20k rows is fine. (calculated) | 0 | - | Done |
| 9 | Connection pool, timeouts, transaction hygiene | Pool size from `PG_POOL_MAX`, connect/statement/lock/idle-in-transaction timeouts, reads outside transactions, no nested transactions. | `pgResilience.js:53`, `POSTGRES_POOL.md` | A measured deadlock at 50 concurrent was fixed by removing nested checkouts, not by a bigger pool. (measured) | 0 | - | Done |
| 10 | N+1 queries | None found in the wallet, gift, catalog, match or stream paths. The catalog read opens a transaction it does not need (`_withTx` at `postgresLedgerStore.js:47`). | `postgresLedgerStore.js:549-566` | One wasted BEGIN/COMMIT per catalog read, and the client caches the result anyway. (calculated) | 1 | Low | Optional |
| 11 | Matching algorithm | First-come-first-served with paid boosts ahead of the queue, hard gender/country filters, block list, 90 s heartbeat expiry. No recent-partner memory, no language preference, no wait-time aging. Queue is a process Map. | `realtimeEngine.js:404-427` (`_areCompatible`), `:401-632` (`joinMatchQueue`), `:300-312` (`_pruneStaleQueue`) | The same two users can be paired twice in a row; a restart drops everyone waiting (holds are released by the sweeper). Rematch avoidance is the one change users feel. (read from code) | 4-8 | Low | Rematch avoidance before launch |
| 12 | Stream discovery ranking | Sorted by viewer count, then start time. No personalization, no freshness decay, no follow signal. | `realtimeEngine.js:889-901` | At launch there may be 5-30 live streams; sorting by viewers is the right answer at that size. (estimated) | 0 | - | Not worth it |
| 13 | Leaderboard | Weighted score over activity + spend, recomputed every 30 s into a table, served by index scan, with a max-age fallback to the live query. | `leaderboardSnapshot.js:1-40`, `:395`, `migrations/056` | Turned a 4 s p95 into an index scan; the aggregate no longer runs on requests. (measured, `leaderboardSnapshot.js:3-9`) | 0 | - | Done |
| 14 | Anti-abuse scoring | Rules, not scores: 10 reports from accounts the target actually met auto-bans account + device with appeal, payment-pattern monitor, device hash, per-user and per-IP rate limits, App Check on money routes. | `ledgerRules.js:REPORT_THRESHOLD_BAN`, `paymentsMonitor.js:29`, `hardening.js:42-98` | No ML, and none is needed: at 1,000 users the report queue is human-sized. Missing: signup velocity per device/IP beyond the device hash. (estimated) | 4 | Low | After launch |
| 15 | Timeouts and retries on outbound calls | Every `fetch` gets a deadline via one boot-time guard (20 s default, 60 s upload, 120 s media); retries only where the call is idempotent. | `outboundHttp.js:179-181`, `:238` | 43 call sites covered by one wrapper. (measured: 43 counted in the file header) | 0 | - | Done |
| 16 | Circuit breakers | Absent. Nothing in `src/` implements a breaker; a dead provider is absorbed by per-call timeouts and manual fallback. | searched `circuit\|breaker` across `backend/src` | At 1,000 users the failure modes are already bounded by timeouts, and the moderation fallback records why. A breaker would shorten an outage's tail, not prevent it. (estimated) | 8 | Medium | After launch |
| 17 | Backpressure and load shedding | Call admission cap and stream admission with a 15 s queue; 503 with a message and `retryAfterSeconds`; no charge on refusal. No global admission control. | `CAPACITY_LIMITS.md`, `callEngine.js:864-870`, `realtimeEngine.js:209-269` | Measured pass line: 150 concurrent HTTP clients at p95 400 ms on 2 vCPU; breaks at 200. (measured, `LOAD_TEST_2026-12-18.md`) | 4-8 | Low | See polling, item 18 |
| 18 | Push instead of polling for matchmaking | Client polls `POST /api/match` every 2 s while waiting, with failure backoff. | `AyerViewModel.kt:1434` | 1,000 users waiting = 500 rps of polling against a measured 600 rps pass line. This is the single largest avoidable load on the backend. (calculated from `LOAD_TEST_2026-12-18.md` + code) | 2-4 | Low | **Before launch** |
| 19 | Rate limits that survive more than one process | Per-process fixed windows (IP, authed IP, user, money, payout). Design for Redis parked. | `hardening.js:42-98`, `DESIGN_SCALE_OUT.md` | Correct for one instance; wrong the day a second one exists. (read from code) | 0 now | - | When scaling out |
| 20 | Graceful degradation | Moderation provider down → sample recorded `PENDING_MANUAL_REVIEW` with the reason, stream continues. LiveKit down → calls cannot start (no fallback). Firebase down → auth fails closed. | `moderationService.js:457-500`, `realtimeEngine.js:272-295` | A LiveKit outage is a full call outage; that is acceptable (there is no second SFU) but should be an alert, not a discovery. (estimated) | 2 | Low | Add alert before launch |
| 21 | Health, readiness, metrics | `/health`, `/ready` (which asks the database), Prometheus `/metrics` behind a token, JSON logs with redaction and request ids. | `server.js:1052,1059,1071`, `observability.js:1-16` | An incident at 3 am is visible. (read from code) | 0 | - | Done |
| 22 | Graceful shutdown | **Fixed 19 December.** SIGTERM flips `/ready` to 503 at once, refuses new work with 503 + Retry-After, drains in-flight requests for `SHUTDOWN_GRACE_MS` (default 15 s), closes the pool and exits 0; a grace expiry logs what was still running and exits 1. | `server.js:2200`, `backend/src/gracefulShutdown.js` | A deploy could cut an in-flight call-charge request. Small but real on the money path. (calculated) | 2 | Low | Done |
| 23 | Migrations while serving | Separate `migrate` compose service that must succeed before the backend starts; no advisory lock; no `CONCURRENTLY`. | `deploy/docker-compose.prod.yml` (migrate service), `migrator.js` | Single instance: correct and simple. A redeploy is a short downtime, not a zero-downtime rollout. (read from code) | 4-8 | Medium | After launch |
| 24 | Rollback | Re-run `scripts/deploy.sh` on the previous commit; images are rebuilt, not tagged. | `scripts/deploy.sh` | Rollback time = one build + restart, minutes. No image registry, so no instant revert. (read from code) | 4 | Low | After launch |
| 25 | Alerts that wake someone | Prometheus rules for 5xx rate, p95, unhandled errors, no-traffic, with runbook links; call alerts to a webhook, off until `ALERT_WEBHOOK_URL` is set. No Prometheus instance is provisioned. | `deploy/alerts/huh-alerts.yml`, `alertDelivery.js:27` | The rules exist and nothing evaluates them until Sam's server runs a scraper. (read from code) | 2-4 | Low | Wire on the first deploy |
| 26 | Log aggregation | Docker `json-file` capped at 100 MB per container; nothing ships logs off the box. | `deploy/docker-compose.prod.yml` (logging blocks) | The last 100 MB survives; a week of traffic does not. (calculated) | 2-4 | Low | After launch |
| 27 | Money: idempotency, invariants, reconciliation | Unique idempotency key on every ledger row, balance check constraints, holds, global coin-supply conservation check, hourly ledger reconcile, Play void reconcile, two-person payouts. | `migrations/001:47-58`, `reconcileLedger.js:1-20`, `playReconciliation.js`, `crontab.example` | This is the strongest part of the repo: it is the pattern teams converge on, implemented. (read from code) | 0 | - | Done |
| 28 | Backups and restore drill | Nightly `pg_dump`, 14-day retention, optional off-box copy, weekly restore into a throwaway database. | `deploy/backup.sh`, `crontab.example` | RPO 24 h, and the restore is proven weekly rather than assumed. (read from code) | 0 | - | Done |
| 29 | Load testing | Mixed-workload harness with a documented pass line and a seeded 20k-user database; three measurement rounds in December. | `docs/LOAD_TEST_HARNESS.md`, `LOAD_TEST_2026-12-06.md`, `-17`, `-18` | Found a launch blocker (fresh database cannot charge) and set the 150-concurrent line. (measured) | 0 | - | Done |
| 30 | Product analytics | Absent. No analytics SDK in the app (Crashlytics only), no client event pipeline, no funnel or retention numbers. Server-side activity counters exist for ranks. | `app/build.gradle.kts:348` (crashlytics only), `daily_activity_counters` | Without it you cannot answer "which coin pack converts", "where users drop in the first session", or "does matching retain". That is pricing and product decisions made blind. (estimated) | 8-16 | Low | **Before launch** |
| 31 | Staging environment | Absent. There is local docker, CI, and a production compose file; nothing in between. | `docs/DEPLOY_RUNBOOK.md`, `deploy/` | Every release test so far is either local or production. (read from code) | 4-8 | Low | With the server |
| 32 | Realtime cost control (LiveKit plan, bitrate, visibility) | Adaptive stream and dynacast on; data-saver caps at 600 kbps on mobile data but is **off by default**; no publish cap otherwise; no cost metric or budget alert; the Ship plan's 1,000 concurrent connection ceiling equals the launch target exactly. | `CallLiveKitEngine.kt:48-50`, `CallNetworkPolicy.kt:22-25`, `callReliability.js:220`, LiveKit pricing (Appendix A) | ~$100 per hour of full 1,000-concurrent peak, of which ~$70 is bandwidth. A 540p cap cuts it to ~$71/hour (calculated). The plan ceiling is a hard wall at exactly the launch number. | 6-10 | Low | **Before launch** |

---

## 1. Caching

The question assumes a missing cache in front of Postgres. There is no Redis, and the one file that
would hold it (`backend/src/stateStore.js`) is parked and imported by nothing.

What is already cached, and why it is enough at this size:

- **Account gate** (`server.js:670-673`): 10 s TTL on profile status, role and a wallet snapshot. Every
  money POST and every admin request bypasses it (`server.js:1260`, `freshGate`), so a stale row can
  refuse work but never authorise a spend. `docs/CACHE_AND_MONEY.md` proves this cache by cache.
- **Leaderboard** (`leaderboardSnapshot.js`): the expensive aggregate moved off the request path into a
  table refreshed every 30 s, with a max-age guard that falls back to the live query rather than serving
  yesterday's board. This was the one genuinely expensive read, and it is solved.
- **Gift catalog**: cached in the app for the session (`AyerViewModel.kt:643-644,3214-3223`), refreshed on
  login, and the server read is a small table read. A server cache would save a handful of queries a
  minute.
- **Stream list**: served from process memory (`realtimeEngine.js:889-901`), no database at all.
- **Call prewarm, app copy, App Check keys, FCM tokens**: all cached with the same rule (can refuse,
  cannot permit).

What a cache would actually save at 1,000 concurrent: the remaining hot reads are wallet and ledger
rows behind authenticated screens. At the measured rate (600 rps pass line, p95 400 ms) the database is
not the constraint; the polling is (item 18). Adding Redis now buys a new failure mode and a new
deployment step for a saving measured in hundreds of cheap queries a day.

**Verdict: not worth it before launch.** Revisit the day a second backend instance exists, because then
the cache is not about speed, it is about correctness of rate limits and the match queue
(`DESIGN_SCALE_OUT.md`).

## 2. Background work

There is no queue library in `backend/package.json` (one dependency: `pg`). Work that teams usually
put on a queue runs in one of three ways here:

| Work | Where it runs today | If the process restarts mid-way |
|---|---|---|
| Call billing sweep | a 15 s timer that calls `runSweeperTick` (`backend/src/backgroundWork.js:130`), or a claimed job when the queue is on | Rehydrates open calls from Postgres and bills the missing minutes (`RESTART_STATE.md`) |
| Push notifications | **Inside the request**, awaited, 5 s timeout, failures swallowed (`routes/calls.js:107`) | Lost. No retry, no record |
| Paid-image moderation | **Inside the upload request**, 60 s outbound budget (`chatMediaClearance.js:1-20`) | The seller sees an error; the object may be orphaned |
| Play purchase verification | Inside the request (correct: the buyer must see the result) | Idempotent by purchase token |
| Retention purge, content purge, media quota, unlock revoke, Play void reconcile, ledger reconcile | `setInterval` loops in the API process, one schedule table behind `BACKGROUND_JOBS_ENABLED` (`backend/src/backgroundWork.js:412`) | Resume on the next tick; content purge is durable in Firestore |
| Leaderboard snapshot | `setInterval` (`leaderboardSnapshot.js:395`) | Recomputes; the read falls back meanwhile |

What is wrong with this at 1,000 users, in order of impact:

1. **A push failure is silent.** `.catch(() => {})` on every notify call. A missed call notification is
   invisible to the sender and to the operator. Fix: log it, and retry once.
2. **A slow FCM is user-visible.** The "call this person" request waits for the notification.
3. **Heavy jobs share the API process.** The hourly ledger reconcile streams 600k ledger entries; on a
   2 vCPU box that runs beside the request loop. At launch this is a latency spike once an hour, not an
   outage, but it is the reason a job runner is the first piece of infrastructure to add after launch.

What teams converge on: a Postgres-backed queue (pg-boss or a `jobs` table with `SELECT ... FOR UPDATE
SKIP LOCKED`) and a second container running only workers. That keeps the stack to two processes and no
new service. 16-24 hours including tests.

**Verdict: fire-and-forget push with a retry before launch (4-6 h); the queue itself after launch.**

## 3. Media pipeline

What exists, precisely:

- The **client** downscales every picked image to 720 px max and encodes JPEG at quality 82, shrinking
  quality to fit 175 KB only for the base64 fallback (`MediaImageHelper.kt:28-99`).
- **Paid images** are rendered client-side into four tiers at divisors 16/8/4/1 of the source, JPEG 85
  (`MediaRenditionHelper.kt:22-24,61-74`). Tier 4 is "the original" as the client decoded it, so a paid
  photo's best tier is 720 px too.
- **The server** never decodes pixels. On delivery it sniffs the type, walks JPEG markers, drops every
  metadata segment except a rebuilt orientation tag, ends the file at its own EOI and enforces the 5 MB
  and 24 MP ceilings (`imageNormalise.js:9-33`). The file says plainly that the pixel ceiling is
  advisory without a decoder.
- **No thumbnails, no WebP/AVIF, no server transcode, no lifecycle rules.** Deletion happens on message
  deletion, account deletion and takedown only.

What this costs, calculated from the vendor's published rates (Appendix A):

| Item | Volume assumed | Monthly cost |
|---|---|---|
| 1,000 paid photos, 4 tiers, 1.2 MB total each | 1.2 GB stored, viewed twice | $0.03 stored + $0.28 egress |
| 20,000 chat images at 120 KB | 2.4 GB stored | $0.06 + $0.28 egress |
| **Total** | | **≈ $0.65** |

A WebP pipeline with thumbnails would cut bytes by roughly 30-40%. That is **about $0.25 a month** at
this size, and about $25 a month at 100,000 users. The parent audit's premise, that media is where the
money leaks, does not hold for this app: the media is small, client-compressed, and served from
Google's CDN.

What media work *is* worth doing, and why:

- **A 128 px avatar variant.** Friend lists and match cards load 720 px images. On a 3G connection a
  20-friend list is ~2 MB of avatars. That is a real first-session cost in Egypt and Saudi Arabia, which
  is the target market. Effort 8 h.
- **A server-side decode for the paid tier 4** if paid media is ever meant to be "the original photo".
  Today the buyer's top tier is a 720 px JPEG, which is a product decision nobody wrote down.
- **Moderation input size.** Every paid image is scored at upload; a 720 px JPEG is already small, so
  this is fine.

**Verdict: after launch. It is a UX item, not a cost item.**

## 4. Database craft

Read from the SQL and the index list, not from `EXPLAIN` (no server available in this environment).

- **Indexes:** 58, including the ones that matter: `ledger_entries(uid, created_at)`,
  `gift_events(created_at)`, `gift_events(recipient_uid, created_at)`, `gift_events(stream_id, created_at)`,
  `payout_requests(status, created_at)`, partial indexes for open reports, unique indexes for idempotency
  keys and one active payout per user.
- **The one query that scanned:** the creator leaderboard aggregated 1.8M activity rows per request
  (950 ms CPU, p95 4 s at 10 concurrent). It is now a snapshot table with an index scan, and the live
  query is kept byte-for-byte for the flag-off path and held by a test (`leaderboardSnapshot.js:1-10`).
- **Pagination:** keyset `(created_at, id)` on the gift feed with a one-row-over read to detect the next
  page. Offset survives only in two admin listings.
- **Transactions:** reads run outside `BEGIN`; money paths lock the wallet row `FOR UPDATE`; statement,
  lock and idle-in-transaction timeouts are set on every connection. A pool deadlock found at 50
  concurrent was fixed by removing nested checkouts, not by growing the pool (`POSTGRES_POOL.md`).
- **What I would still change:** `getGiftCatalog` opens a transaction for a read
  (`postgresLedgerStore.js:557-557`).
  `getStreamGiftTotals` runs three aggregates per call (`postgresLedgerStore.js:665-710`) but is
  only called from a summary screen; nothing else in the paths I read is a scan.

Materialised views would be the textbook answer for the leaderboard; the snapshot table is the same
idea with less operational weight, and it is already there.

**Verdict: nothing to add before launch.**

## 5. Algorithms that carry product value

**Random-chat matching** (`realtimeEngine.js:404-662`). Today: a Map of waiting users; on join, the queue
is sorted (boosted first, then join time) and scanned linearly for the first compatible partner;
compatibility is chat type, gender filter, country filter and block list; entries expire after 90 s
without a heartbeat.

What teams shipping this product do that HUH does not:

1. **Never re-pair the same two people in a session.** HUH has no memory of past partners; a user can be
   matched to the same stranger twice in a row, which reads as a broken app. Store the last N partners
   per user (a small table, or a TTL row) and exclude them. 2-4 h.
2. **Language preference.** Arabic-native positioning is the product's edge, but matching has no
   language signal at all. A soft preference (prefer, do not require) is cheap. 4 h.
3. **Wait-time aging.** A boost jumps the queue; a long wait does not. After 30 s a waiting user should
   outrank a fresh joiner, or the unlucky few wait forever. 2 h.
4. **Region buckets** instead of a full scan. At a queue of a few hundred the linear scan is free
   (microseconds); the sort per join is O(n log n). Not a problem at 1,000 users.

**Live-stream ranking** (`realtimeEngine.js:889-901`): viewer count, then start time. At launch scale
that is correct. Personalization and freshness decay only pay off with more supply than demand.

**Gift leaderboard**: weighted score, snapshot every 30 s, staleness guard. This is the pattern teams
converge on.

**Host/agency ranking**: derived from activity counters and spend, computed server-side, no client copy.

**Anti-abuse**: rules with human-sized consequences (10 confirmed reports → ban + appeal, payment
pattern monitor). An ML score would be unjustifiable at this data volume.

**Verdict: rematch avoidance and wait-time aging before launch (4-6 h together). The rest after.**

## 6. Reliability and cost at the edges

- **Timeouts**: every outbound call has a deadline via one wrapper (`outboundHttp.js`), including body
  reads; retries only on idempotent reads. This is done and unusually thorough.
- **Circuit breakers**: absent. The provider that matters is LiveKit; if it is down, calls fail at
  connect and the app shows an error. A breaker would convert a slow provider into a fast failure; it
  does not restore the call.
- **Backpressure**: call admission and stream admission with a queue and a clear 503
  (`CAPACITY_LIMITS.md`). No global admission, so a flood of cheap requests can still starve the process.
  The IP rate limiter (120/min) is the practical guard.
- **Polling** is the real load: 2 s match polling (`AyerViewModel.kt:1434`) at 1,000 waiting users is
  500 rps against a measured 600 rps pass line. Either lengthen the interval to 4-5 s (halves the load,
  barely noticeable) or move to a long-poll/SSE. 2-4 h. **This is the cheapest capacity win in the
  report.**
- **Graceful degradation**: moderation fails open to manual review and records why
  (`moderationService.js:457-500`) — good. Firebase auth down means nobody can log in — unavoidable.
  LiveKit down means no calls — unavoidable without a second SFU, but it should page someone.

**What breaks first at 2,000 concurrent, in order:**

1. **LiveKit plan ceiling.** Ship allows 1,000 concurrent connections. At 1,000 concurrent users the plan
   is exactly full; the next user cannot connect. Scale ($500/mo) raises it to 5,000.
2. **The backend process.** Measured 150 concurrent HTTP clients at p95 400 ms on 2 vCPU, 200 breaks the
   line. 2,000 concurrent users with 2 s polling is roughly 1,000+ rps, well past the measured 600.
   Mitigations in order of cost: cut polling (free), bigger box (4-8 vCPU), second instance (needs
   shared state, `DESIGN_SCALE_OUT.md`).
3. **The database** at that point: pool of 40 against a co-located Postgres on 2 vCPU. Move Postgres to a
   managed instance before adding a second backend.
4. **Moderation budget**: linear in streams and images; the daily cap fallback already exists.
5. **Firestore and Storage**: not a constraint at this size (see the cost table).

## 7. Deploy and operate

- **Health and readiness**: `/health` liveness, `/ready` asks the database and both stores
  (`server.js:1104-1116`). Compose and the deploy script wait on `/ready`. Good.
- **Graceful shutdown**: was timers cleared, listener closed, 10 s hard exit. Now `/ready` answers 503
  from the moment the signal lands, new work is refused with 503 + Retry-After, in-flight requests get
  `SHUTDOWN_GRACE_MS` to finish, the pool is closed, and the exit code says whether the drain finished
  (`server.js:2200`, `backend/src/gracefulShutdown.js`). Fixed 19 December; docs/RUNBOOK.md says
  what it does not cover (live calls and streams are not ended).
- **Migrations**: a separate service that must complete before the backend starts; checksums recorded; no
  advisory lock (safe with one migrator, unsafe with two). No `CREATE INDEX CONCURRENTLY` (documented
  reason: the migrator runs migrations in a transaction). At this data size that is seconds of lock, not
  minutes.
- **Rollback**: re-run the deploy script on the previous commit — a rebuild. Versioned images in a
  registry would make it a one-line revert. 4 h.
- **Logs and metrics**: JSON lines with redaction and request ids (`observability.js`), Prometheus
  metrics, alert rules with runbook anchors (`deploy/alerts/huh-alerts.yml`). Not wired: no Prometheus
  instance, no log shipping, `ALERT_WEBHOOK_URL` unset. On the first deploy these are three settings,
  not three projects.
- **What a real incident looks like today**: the process logs to a capped Docker file; if it dies,
  `restart: unless-stopped` brings it back; nobody is paged unless Sam wired the webhook.

## 8. Money-path craft

This is the part of the repo that most resembles what a payments team would build:

- **Idempotency**: every ledger row carries a unique `idempotency_key` (`migrations/001:55`); client-supplied
  keys for transfers, payouts, gifts and match settlements have their own unique indexes.
- **Invariants**: `balance_after >= 0` check constraint, wallet-row locks on spend, holds for matchmaking
  and calls, and a **global coin-supply conservation check** that sums every bucket plus paid-out coins
  against minted minus clawed-back coins (`reconcileLedger.js:1-20`). That is the invariant most ledgers
  never write down.
- **Reconciliation**: hourly ledger reconcile from cron, Play void reconciliation, a suspicious-pattern
  monitor that only displays, and a restore drill every Monday.
- **Payouts**: reserved balance, 48 h settlement hold, APPROVED before PAID, two-person rule available,
  destination changes do not revert to an old destination.
- **What is missing**, honestly: no automated payout execution (deliberate: an admin marks PAID after
  the bank transfer), and no reconciliation between Firestore chat documents and Storage objects, so an
  object whose document failed to write is orphaned until account deletion. Neither is a launch risk.

**Verdict: done. Do not touch it for this audit.**

---

## 9. What is not worth doing at this size

Said plainly, because the question invites a wish list:

- **A Redis cache layer.** No read in the app is expensive enough; the one that was is fixed.
- **CDN in front of the API.** Caddy + gzip + small JSON. The CDN that matters (Firebase Storage) is
  already Google's.
- **DB partitioning, read replicas, sharding.** 600k ledger rows at 20k users; a single Postgres handles
  10M rows of this shape without noticing.
- **Kubernetes, service mesh, multi-region.** One VPS and a compose file is the right size.
- **ML ranking for streams or matching.** Not enough supply or data; the rules-based version is
  defensible.
- **A message queue for chat.** Firestore is the transport, the client listens directly, and the cost is
  dollars a month.
- **Distributed tracing.** One backend process. Request ids in logs are the 90% answer.
- **Server-side image transcoding as a cost measure.** See the $0.65 table.
- **A/B testing framework.** Product analytics first (item 30); you cannot A/B without events.

## 10. Ranked plan

**Before launch (about 25-35 hours total):**

| # | Work | Hours | Why now |
|---|---|---|---|
| 1 | LiveKit: pick the plan for the real ceiling, set publish caps (540p calls, 720p streams), turn on a cost metric and a budget alert | 6-10 | The plan's 1,000-connection ceiling is the launch target; bandwidth is ~$70 of the ~$100 peak hour |
| 2 | Match polling: 2 s → 4-5 s, or long-poll | 2-4 | Halves the largest avoidable load against a measured 600 rps line |
| 3 | Push: fire-and-forget with one retry and a log line | 4-6 | A lost call notification is invisible today |
| 4 | Matching: recent-partner exclusion + wait-time aging | 4-6 | Users notice being paired with the same person twice |
| 5 | Product analytics events (signup, first match, first gift, purchase, retention) | 8-16 | Pricing and product decisions are blind without it |
| 6 | Graceful shutdown: readiness flip + drain | 2 | Done 19 December |
| 7 | Wire the existing alert rules and the call-alert webhook on the first deploy | 2-4 | The rules exist; nothing evaluates them |

**After launch (in order):**

1. Job runner (pg-boss or a jobs table) and a worker container — 16-24 h.
2. Versioned images + rollback — 4 h; staging on a second small VPS — 4-8 h.
3. Log shipping — 2-4 h.
4. Async paid-image moderation — 8 h.
5. Avatar thumbnails and WebP — 8 h.
6. Circuit breakers — 8 h.
7. Shared state (Redis) when a second instance appears — 24-40 h, design already written.

---

## Appendix A - prices used (19 December 2026)

| Service | Rate | Source |
|---|---|---|
| LiveKit Cloud, Ship plan | $50/mo, 1,000 concurrent connections, 150,000 WebRTC minutes, 250 GB downstream included | livekit.com/pricing |
| LiveKit WebRTC participant minute | $0.0005 after the included minutes | livekit.com/pricing |
| LiveKit downstream data | $0.12/GB after 250 GB ($0.10 on Scale) | livekit.com/pricing |
| Firebase Storage | $0.026/GB stored, $0.12/GB downloaded (legacy bucket; the `firebasestorage.app` bucket bills at Cloud Storage rates) | firebase.google.com/pricing |
| Firestore | $0.03 per 100k reads, $0.09 per 100k writes, $0.12/GB egress | cloud.google.com/firestore/pricing |
| Google Vision SafeSearch | $1.50 per 1,000 images after the first 1,000 | cloud.google.com/vision/pricing |

Model assumptions for the realtime numbers: 720p publish at the SDK default (~1.5 Mbps high simulcast
layer), 1.0 Mbps received per participant in a 1:1 call, 32 kbps audio, stream viewers watching
full-screen at 1.5 Mbps. Peak shape: 400 users in 200 calls + 600 viewers across 6 streams = 1,000
concurrent. Every realtime number is **calculated**, not measured on a live deployment.

## Appendix B - the same thing in Arabic, for Sam

انظر التقرير المرسل؛ الملخص العربي مكتوب هناك بنفس ترتيب هذا الملف.
