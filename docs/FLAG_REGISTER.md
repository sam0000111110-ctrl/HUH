# The flag register

Every switch in the backend that changes what the running product does, with its default, what turning
it on buys, the measurement we have, and what could go wrong. `node scripts/check-flag-register.mjs`
fails when a flag exists in the code and not on this page, so the page cannot quietly go stale.

Why it exists: most of what we improved on 17 December ships **dark**. The leaderboard snapshot, the
read-only money ensure, the batched gift reads, the pool instrumentation, the request tracing and the
boot-exit behaviour are all off by default, which is the right default and Sam's rule. But it means
`main` is not the configuration anybody measured, and turning them on is a decision that has to be
made from one page rather than from a scatter of pull requests.

**Nothing here is turned on by this document.** No default changes. The table says what each switch
does and what the evidence is; the decision is Sam's.

## How to read a row

- **Default** is what the code does with the variable unset, and it is the value the code uses, not the
  value a template suggests. Where the compose file passes its own default, both are given, because
  they differ for one flag.
- **Evidence** is the measurement that produced the change, with the number before and after, and the
  pull request or document it comes from. Where we have no measurement the row says `no measurement`
  and does not dress a design argument up as one.
- **Risk** is what goes wrong when it is on, not what goes wrong when it is off.
- **Needs** is the other flag or migration it has to be turned on with, or `independent`.

## 1. The launch page

The set to turn on for the first deploy, in this order. Each line says what it buys.

**This list is measured, and a recommendation in it is only as good as the last measurement of it.**
Every line was argued from a mechanism and then checked against a run. One did not survive the check:
`PG_INSTRUMENTATION_ENABLED` was on this list because the argument for it was sound, and the measurement
found it costs 10-19% of throughput, so it has moved to section 3. What this page claims to know is the
mechanism and the number behind each line, not that either stays true as the code changes.

| Order | Flag | What it buys |
|---|---|---|
| 1 | `LEADERBOARD_SNAPSHOT_ENABLED` (on by default) | the leaderboard stops taking the database down with it: p95 4,014 ms → 47 ms at 10 concurrent, and 0 server errors at 50 where the live query produced 31 |
| 2 | `MONEY_ACCOUNT_READONLY` | the gift stops rewriting the rows it only reads: that upsert was 628 ms of a 640 ms gift at 50 concurrent |
| 3 | `MONEY_BATCHED_GIFT_READS` | five fewer round trips per gift: p50 179 ms → 152 ms at 5 ms of added latency. Turn it on **after** `MONEY_ACCOUNT_READONLY`, which it was built on top of |
| 4 | `TREASURY_CREDIT_LAST` | the treasury credit becomes the last statement before COMMIT, so the one row every gift serialises on is not held while the activity counters and the gift event are written: 897 → 1,145 tx/s and p95 210 → 157 ms in the isolated gift benchmark, and in the full mix 78% of sampled active sessions at 200 concurrent are waiting on that row |
| 5 | `LEDGER_RETRY_LOCK_TIMEOUT` | a lock timeout becomes a bounded retry instead of a 500: 14 × 500 in 6,757 gift requests at 60 concurrent → 0 in 6,399, with 18 absorbed |
| 6 | `MONEY_READ_NO_LOCK` | two GET routes stop taking a write lock on the user row, so a wallet summary cannot 500 because a charge holds the row: 1 × 500 in 290 requests → 0 in 330, p95 1,254 ms → 909 ms |
| 7 | `OBSERVABILITY_EXTRAS_ENABLED` | the request id on every log line a request touches, and a counter for money operations that failed rather than were refused. It measured free: 669.4 rps at 100 concurrent, inside the 650.0-712.3 band the same configuration produced without it. The slow-statement line from `PG_INSTRUMENTATION_ENABLED` carries the id only when this is also on |
| 8 | `BOOT_EXIT_ON_STORE_FAILURE` | a database that is down at boot restarts the container instead of leaving a process that answers 200 on `/live` and 500 on everything that matters |
| 9 | `MATCH_POLL_BACKOFF_ENABLED` | the app stops asking for a partner every 2 s for the whole wait: it keeps 2 s for the first 8 s and then asks every 5 s, which is 500 rps → 233 rps at 1,000 waiting users, against a pass line of about 600 rps for the whole mix |
| 10 | `MATCH_QUALITY_ENABLED` | the queue stops pairing the same two people twice in a row: each account remembers the last five partners for 30 minutes and skips them while another candidate fits, and an account that has waited 60 s stops refusing a partner who never declared a gender, with its filter surcharge refunded. Rematch avoidance is the one matching change a user feels, and the only one here with no number behind it |

**Turn 1-6 on together, in one deploy, before real traffic.** They change how the money path and the
busiest read path behave under load, and the only honest way to know they hold is a load run at the
level you intend to serve (`backend/load/run.sh`). Order 3 depends on 2; the other five are
independent of each other.

**7 can go on at the same time as 1-6 or before them.** It changes no behaviour a user can see and no
throughput we can measure; it changes what you can see. There is no reason to deploy without it.

**8 is independent of all of them** and should be on from the first deploy.

**9 is independent of 1-8 and takes effect only in an app build that carries the schedule.** It is the
one row here that changes what the client sends rather than what the server does with a request: the
app's match screen polls `GET /api/match/poll` every two seconds for as long as the user waits, and at
1,000 waiting users that is 500 requests per second of pure waiting, most of the pass line. Nothing on
this page measured it, because the load harness is a client of its own and sends no match polls; the
numbers in its row are arithmetic from the loop the app runs, asserted in
`app/src/test/java/com/example/ui/MatchPollScheduleTest.kt`.

**10 is independent of 1-9 and needs no app build.** It changes what the server pairs, not what the
client sends, and it moves no price: a filter that aging waives is refunded through the refund path
that already exists for a filter that could not be met. Its effect is smallest while the queue is thin
- with two people waiting there is usually nobody to prefer - so the case for it grows with traffic,
and it is the one row here whose value cannot be read off a load run at all: what it buys is fewer
"I got the same person again" sessions, and nothing in this repository counts those (item 30 of
`docs/VETERAN_PRACTICES_AUDIT.md`: there is no product analytics).

**`PG_INSTRUMENTATION_ENABLED` is deliberately not on this list any more.** The argument for it was that
you cannot diagnose the first incident without it, and that argument still holds. What changed is that it
costs 10-19% of throughput, so it belongs off until there is something to diagnose: section 3 has the
measurement and the way to turn it on and off around an incident.

The flags that should stay **off** at launch, and why, are in section 3. The two that are already on and
matter for compliance are in section 5: `RETENTION_PURGE_ENABLED` is **off**, which means the retention
windows in `docs/RETENTION.md` are not enforced yet.

## 2. The flags to turn on

| Flag | Default | What turning it on changes | Evidence | Risk when on | Needs |
|---|---|---|---|---|---|
| `LEADERBOARD_SNAPSHOT_ENABLED` | `true` since 2026-12-22 (`LEADERBOARD_SNAPSHOT_DEFAULTS.enabled`); `false` restores the live query exactly | the creator leaderboard is served from a table a background pass fills, instead of aggregating every account and 1.8M activity rows per request | before: p95 4,014 ms at 10 concurrent, 31 server errors at 50, 36.3 rps. after: p95 47 ms at 10, 0 server errors at 50, 632 rps (`#1078`, `docs/LOAD_TEST_HARNESS.md`) | a snapshot older than `LEADERBOARD_SNAPSHOT_MAX_AGE_MS` is not served: the read falls back to the live query and logs it, so a dead recompute is slow rather than stale. Losing the table costs a recompute, not a coin: it is derived data and no money path writes it | migration 057 (runs in the deploy) and one recompute pass |
| `MONEY_ACCOUNT_READONLY` | `false` | a money transaction's account ensure becomes a read instead of an upsert that set `updated_at` and took the row lock | at 50 concurrent the upsert was 628 ms of a 640 ms gift, 160.3 ms mean over 3.92 calls; the load mix passes at 10 and 50 with the flag on and fails at 50 with it off (`#1080`) | a money route no longer creates an account row, so a caller with no account row gets an error instead of a silent creation. That is the decided policy: a money route never creates accounts. The row every gift and charge credits - the platform treasury - is created by migration 060 instead, and with the flag on a boot refuses a database where that row is missing (assertTreasuryRow in backend/src/migrator.js): without it the first gift on a fresh database answered 409 | migration 060 (the platform treasury row) |
| `MONEY_BATCHED_GIFT_READS` | `false` | the sender's and recipient's locks and the rank reads are batched into fewer statements. The treasury is deliberately **not** batched, because its lock would then be held for the whole charge | gift p50 179 ms → 152 ms at 5 ms of added round-trip latency, five round trips removed (`#1084`) | same rows, same lock order (users then wallets); the treasury stays out so gifts do not serialise against each other. Needs `MONEY_ACCOUNT_READONLY` first: it edits the same function and was developed on top of it | `MONEY_ACCOUNT_READONLY` |
| `LEDGER_RETRY_LOCK_TIMEOUT` | `false` | a transaction that hits the 2 s lock timeout (`55P03`) is retried, bounded, on the same idempotency key instead of surfacing a 500 | at 60 concurrent senders: flag off, 14 × 500 in 6,757 gift requests (0.21%), each after 2.01-2.03 s which is `PG_LOCK_TIMEOUT_MS` giving up; flag on, 0 × 500 in 6,399 with 18 absorbed by a retry that then succeeded (`#1085`) | it does not raise the ceiling, it turns a failure into a wait: in the retry case the user waits up to four seconds instead of two. Safe only because the retry re-runs the same idempotency key and takes the advisory lock, so an attempt that did commit cannot charge twice | independent; proven end to end by a Postgres test that holds the sender's row and asserts the gift succeeds and charges exactly once |
| `MONEY_READ_NO_LOCK` | `false` | `GET /api/wallet/summary` and `GET /api/badges/me` read the user and wallet rows without the ensure-upsert and without `FOR UPDATE`, so a read cannot queue behind a charge holding the same account's rows | 50 concurrent, full mix: flag off, 290 wallet-summary requests, 1 × 500 (`55P03` at 2,067 ms), p50 851 ms, p95 1,254 ms; flag on, 330 requests, 0 × 500, p50 656 ms, p95 909 ms (`#1088`). The PR calls the count a rare event rather than a clean before/after: across four runs the flag-off summaries produced 1, 0 and 1 lock-timeout 500s and the flag-on run none | **a summary read taken while a charge is in flight can show the balance from before that charge commits**, where the locking read would have waited for it. A deliberate change to what a read means: a wallet summary is a snapshot. The read still never creates or modifies a row | independent |
| `OBSERVABILITY_EXTRAS_ENABLED` | `false` | the request id reaches every log line a request causes, and a counter counts money operations that failed rather than being refused | measured free, not assumed free (`docs/LOAD_TEST_2026-12-17.md` section 3): alone with the three money flags on in every row, 669.4 rps at 100 concurrent, inside the 650.0-712.3 band the same configuration produced in two clean samples without it. It is also what makes the slow-statement line from `PG_INSTRUMENTATION_ENABLED` traceable to a request | a small cost on every log line, below what this box can resolve. Off is the old path, not a new one that behaves the same: no context is entered and no field is added | independent, but pairs with `PG_INSTRUMENTATION_ENABLED` |
| `BOOT_EXIT_ON_STORE_FAILURE` | `false` | a store that cannot initialise at boot logs one `store_init_failed` line and exits non-zero, so the container's restart policy retries, instead of serving 500s behind a 200 on `/live` | the defect is reproducible: with the flag off the process keeps answering `/live` 200 with the database unreachable, with it on it exits 1 (`backend/test/bootStoreFailure.test.js`, `#1079`) | a database that is briefly unavailable at boot restarts the container rather than running degraded, which is the intent. It does not retry inside the process; the supervisor does | independent |
| `TREASURY_CREDIT_LAST` | `false` | the platform revenue credit is the last statement before COMMIT in the gift transaction, so the single treasury row is not locked while the two activity counters and the gift event are written | isolated gift benchmark, 200 distinct senders, 6 s per cell: 897 tx/s at p95 210 ms with the credit where it is today, 1,145 tx/s at p95 157 ms with it last. With the treasury row removed entirely the same transaction does 2,351 tx/s at p95 39 ms, which is what the derived-treasury design is aiming at (`#1090`) | same statements, same transaction, same ledger rows; only the order changes, and nothing between the credit and the return writes. This is the safe half: the row is still the one serialisation point, and in the full mix 78% of sampled active sessions at 200 concurrent are waiting on it | independent |
| `MATCH_POLL_BACKOFF_ENABLED` | `false` | the app's match poll keeps its two-second interval for the first eight seconds of a wait and then asks every five seconds, instead of every two seconds for as long as the user waits. The interval belongs to the client (`MatchPollSchedule`, `app/src/main/java/com/example/ui/MatchPollSchedule.kt`); the flag reaches it as `featureFlags.matchPollBackoffEnabled` on `GET /api/config/flags` | **no measurement**: arithmetic from the loop the app runs, asserted in `MatchPollScheduleTest`. A user who waits a minute sends 30 polls at two seconds and 14 with the backoff (four in the first eight seconds, then one every five), so 1,000 waiting users are 500 rps before and 233 after, against a pass line of about 600 rps for the whole mix (`docs/LOAD_TEST_2026-12-18.md`). No load run has been made with it on, and the server's half of it is one boolean in the flag object | a partner who arrives after the user's eighth second of waiting is seen up to 3 s later than today, 1.5 s on average; that is the cost, and the fast window is there so the common case - somebody already in the queue - is unchanged. It does nothing in an app build that predates the schedule: an older client ignores the flag and polls as it always did. The match queue's own stale entry expires at 90 s without a poll, so the slower interval is nowhere near it | an app build carrying `MatchPollSchedule` |
| `MATCH_QUALITY_ENABLED` | `false` | two changes to the match queue, both in `realtimeEngine.js` and both off with this switch. (1) **Recent-partner memory**: each account remembers its last five partners for 30 minutes, and a candidate it met inside that window is skipped while another compatible candidate fits; when none fits, the same list is scanned again with the memory ignored, so the skip can never leave somebody waiting. (2) **Wait-time aging**: an account that has waited `MATCH_AGING_RELAX_AFTER_MS` (default 60 s) stops refusing a partner who never declared a gender at all, and its gender surcharge is refunded through the refund path H146 already left in the route, so the price of a match does not move. A partner who declared the *wrong* gender is still refused at any wait, and the queue order is untouched: a paid boost keeps its place ahead of a long waiter, because a boost has no refund path and demoting one would change what a buyer paid for | **no measurement of the outcome**: no rematch rate, no abandonment rate and no wait-time distribution exists, because nothing in this repository has a real population in it (item 30: no product analytics). What is proven is behaviour, in `backend/test/matchQuality.test.js`: 18 tests, including that with the flag off the same pair is paired twice in a row (the defect), that with it on the same pair is skipped while another candidate exists, that the skip yields when the queue is thin, that the memory expires, and that a 60 s waiter takes an undeclared partner with the surcharge refunded to the base price (a route-level test over the ledger: the partner pays 2 coins for a VOICE match, not 4). The Postgres side of that refund is the path `backend/test/moneyRecoveryPostgres.test.js` already drives on a real database | the aging half makes an account take a partner its filter would have refused. It pays the base price instead of the filtered price and the app's existing sentence says why ("the gender filter did not work because the other side declared no gender"), but an account that would rather keep waiting for its filter cannot. The memory half can skip a partner who was the only one available for a chat type, so a user can be paired with somebody they met instead of somebody new. Nothing here is turned on by this document | nothing: no migration, no other flag. `MATCH_AGING_RELAX_AFTER_MS` tunes the aging window; a non-positive or unreadable value falls back to 60 s |

## 3. The flags to leave off at launch

Most of these open a product surface. None of those has a performance measurement, because none of them
is a performance change: the reason to leave one off is that the thing it opens is not ready, and the
reason to turn one on is a decision about the product. Two rows are here for other reasons and say so:
`PG_INSTRUMENTATION_ENABLED` is a diagnostic that works and costs throughput, so it goes on around an
incident, and `PLATFORM_REVENUE_SNAPSHOT_ENABLED` is the largest money-path change of the day, which is
deliberately not in the launch order.

| Flag | Default | What turning it on changes | Evidence | Risk when on | Needs |
|---|---|---|---|---|---|
| `BACKGROUND_JOBS_ENABLED` | `false` | five recurring passes stop being `setInterval` calls in the API process and become rows in `background_jobs` (migration 061): the stale-call sweeper, the Play voided-purchase reconcile, the retention purge, the media-quota sweep and the leaderboard snapshot. A worker loop in the same process claims them with `SELECT ... FOR UPDATE SKIP LOCKED`, so a restart mid-pass no longer loses the pass, a crashed worker's job comes back when its lease expires, and a failure is retried with a backoff and finally dead-lettered with its error instead of disappearing into a log line | **no throughput measurement.** What is measured is behaviour, against a real PostgreSQL 16: eight concurrent claims over twenty rows take twenty distinct ids; an expired lease returns the same job with its attempt raised; two failures against a budget of two dead-letter the row with its error; a live dedupe key refuses a second enqueue and frees it when the first finishes (`backend/test/jobQueuePostgres.test.js`, 12 tests). With the flag off, the timer set, intervals and boot delays are held to a frozen table of what `main()` ran before (`backend/test/backgroundWork.test.js`) | the queue is at-least-once, so every moved pass can run twice: the sweeper bills on `(call_id, tick)` keys the ledger already de-duplicates, the Play reconcile is idempotent on the purchase token, the purge deletes by age, the quota sweep re-counts the bucket and never deletes paid media, and the snapshot recomputes derived data. A lease that expires while a handler is still running lets a second worker take the same job - bounded by `BACKGROUND_JOB_LEASE_MS` and the shorter `BACKGROUND_JOB_TIMEOUT_MS`. The worker shares the API process, so this buys durability, not CPU isolation | migration 061 in the deploy. `docs/BACKGROUND_JOBS.md` has the schema, the claim query, what a second run does per job, and what stays in-process |
| `PG_INSTRUMENTATION_ENABLED` | `false` | wraps the pool so statement wait time, statement time, idle and queued connections, and a give-up counter are recorded, and every statement slower than `PG_SLOW_QUERY_MS` is logged with the request id it belongs to. It is what produced the 628-of-640 attribution in `MONEY_ACCOUNT_READONLY`'s row (`#1077`) | measured on 17 December (`docs/LOAD_TEST_2026-12-17.md` section 3, `#1094`), each diagnostic flag alone with `MONEY_ACCOUNT_READONLY`, `MONEY_BATCHED_GIFT_READS` and `LEDGER_RETRY_LOCK_TIMEOUT` on in every row, 100 concurrent: 576.5 and 570.9 rps against 650.0 and 712.3 for the same configuration without it, reproduced twice, which is 10-19% of throughput for the per-query wrapper. At 200 concurrent it gave 583.9 and 543.4, and those cells are not comparable to anything, so no 200-concurrent figure is claimed. Read it as a direction with a range, not a precise cost: the same configuration measured 9.5% apart at 100 concurrent across the evening as the seed grew from about 940k to 962k ledger rows | two. The throughput above, and volume: one counter and one log line per slow statement, and `PG_SLOW_QUERY_MS=1` logs every statement. **Turn it on when there is something to diagnose and off again after**, which is a restart, not a setting to leave in place | `OBSERVABILITY_EXTRAS_ENABLED` for the request id on the slow-statement line |
| `PLATFORM_REVENUE_SNAPSHOT_ENABLED` | `false` | the treasury total stops being a wallet row every gift locks: the charge writes its ledger row and nothing else (`balance_after` NULL, migration 058), and the total is materialised from `sum(delta)` over `PLATFORM_REVENUE` rows into `platform_revenue_totals` (migration 059), folded in every 60 s and rebuilt every 15 min | the gift transaction, isolated, 50 concurrent, 200 distinct senders, 6 s cells, back to back in one configuration (`#1095`): as written 227.5 tx/s at p50 202 ms / p95 423 ms; this flag 352.5 at p50 143 / p95 188; the two cells repeated, 176.3 and 344.3. Through HTTP on the mixed load at 50 concurrent, same configuration: as written 216.0 rps at p95 481 ms; `TREASURY_CREDIT_LAST` 221.9 at 350; this flag 239.0 at 318. **Neither set is comparable to `TREASURY_CREDIT_LAST`'s 897 and 1,145**: that row was measured on a smaller seed, and these cells came out about 6× slower, which is unresolved. Read each set as a relative comparison inside one configuration, not as a ceiling. Proven on real data in the same PR: against the 378,665 coins of treasury revenue the load runs left in `huh_load` the materialised total was 159 behind, and a rebuild corrected it to 378,665, logged the correction and incremented `platform_revenue_snapshot_drift_total` in the same run | the reversal sums the ledger and the conservation check compares the materialised total against a live sum instead of folding the wallet column in; both are in this branch and both are needed, because with the flag on the column stops being maintained and a pass that trusted it would report a false mismatch. A treasury figure is up to 60 s stale while the fold lags, and past 300 s the reader sums the ledger rather than serving the snapshot. `balance_after` is NULL on `PLATFORM_REVENUE` rows, so any client DTO that reads it has to tolerate null | migrations 058 and 059 in the deploy. The two things that make it safe are the 300 s max-age fallback and the drift counter: if either is ever removed, the flag comes off. **Not in the launch order: turn it on after the first week of real traffic, deliberately, and run a rebuild first** |
| `PAYOUTS_ENABLED` | `false` | hosts and agencies can request a payout, and admins can review, approve and mark it paid | no measurement; a product gate | every payout needs two identities: the two-person rule refuses an approver who is also the payer, so with one admin every request waits for a second admin that does not exist | a second admin account (`docs/DEPLOY_RUNBOOK.md` section 1f) |
| `PAID_MEDIA_ENABLED` | `false` | buyers can unlock a paid image in a chat | no measurement | money moves on a content path whose moderation is off by default; the unlock gate and the refund lever are separate decisions | a moderation decision, and `PAID_MEDIA_TAKEDOWN_REFUND_ENABLED` decided either way |
| `PAID_MEDIA_TAKEDOWN_REFUND_ENABLED` | `false` | removing a paid image refunds the buyers automatically | no measurement | money leaves without a person looking at it. Off, a takedown removes the content and refunds nobody, and a buyer waits for a human | a policy decision; `PAID_MEDIA_ENABLED` |
| `PAID_VIDEO_ENABLED` | `false` | paid in-chat video | no measurement | closed even when on until `PAID_VIDEO_MIN_PRICE_COINS` is set. With `CHAT_MEDIA_MODERATION_ENABLED` on it stops entirely: nothing scores a video, so the unlock refuses one before the charge | `PAID_VIDEO_MIN_PRICE_COINS` |
| `AGENCIES_ENABLED` | `false` | agency invites, agency roles and the agency commission | no measurement | commission is real money on every gift through an agency; the invite path stores a contact somebody typed about another person | a commission decision (global floor and ceiling are already enforced) |
| `AGENT_REWARDS_ENABLED` | `false` | the agent badge, platform-funded rewards, and the agent-only transfer | no measurement | mints coins for an account, which is a stronger power than reviewing a withdrawal; the routes answer 503 when off rather than half-working | a rewards budget decision |
| `MISSION_REWARDS_ENABLED` | `false` | missions pay out coins | no measurement | mints coins on a schedule the product sets | a budget decision |
| `PRODUCT_ANALYTICS_ENABLED` | `false` | the app collects product analytics through Google Analytics for Firebase - app opens, matches, calls, streams, gifts, coin-pack purchases, paid-media unlocks - and the backend writes its two server-side product events (`purchase_verified`, `payout_reviewed`) as log lines | no measurement; this is a disclosure change, not a performance one. With it off the app collects nothing, which `AnalyticsGateTest.flagOffSendsNothing` counts, and the backend writes no line, which `backend/test/productAnalytics.test.js` counts | turning it on without first changing `docs/legal/privacy-policy.md` and the Play Data safety form is a misdeclaration: the policy currently says the app has no analytics software and does not derive location from an IP, and Google Analytics for Firebase does both. The app sends no name, phone number, message, media or free text, only an app-installation id; Google derives a coarse location from the masked IP; users can switch it off in privacy settings, and that switch stops what is sent from then on without deleting what was already sent | the privacy policy sentences and the three Data safety rows in `docs/PRODUCT_ANALYTICS.md` section 7, the property's retention setting, and Google Signals left off |
| `SUBSCRIPTIONS_ENABLED` | `false` | the VIP subscription card appears and the subscription can be bought | no measurement | the app hides the card when off, so the flag is the difference between a working purchase and a Play sheet that fails | the Play Console SKU |
| `CHAT_MEDIA_MODERATION_ENABLED` | `false` | every chat image is scored by the moderation provider before its URL is minted | no measurement; it is a cost, not a speed | **every scored image is a paid provider call.** It also stops paid video: nothing scores a video, so the unlock refuses one before the charge. Images already on sale need `backend/scripts/backfillPaidMediaClearance.mjs` first | a provider key and a budget; the boot refuses the flag without a key |
| `IMAGE_PIPELINE_ENABLED` | `true` since 2026-12-22, decided under the owner's standing delegation to take product decisions and reversible with one word; `false` restores today's behaviour exactly | after an upload the backend writes a 512 px WebP thumbnail and a re-encoded full copy beside a chat image, and `POST /api/chat/media-url` can be asked for either; a paid image gets a thumbnail under `paid_thumbs/` that its buyer may read **before** the charge, while the paid object itself stays unreadable | measured on two fixtures in `backend/test/imagePipeline.test.js`, not on a phone: a 145 KB 900x675 JPEG becomes a 15.3 KB thumbnail (-89%), and its full WebP copy comes out *larger* than the source so it is dropped and the original is kept; a 10.9 KB smooth JPEG becomes a 1.5 KB thumbnail and a 4.8 KB full copy (-56%). Nothing has been measured against real photos or a real device | the decoder is `sharp`, a native optional dependency: a platform with no prebuilt binary answers `503 IMAGE_PIPELINE_UNAVAILABLE` and counts `media_derivatives_total{outcome="encoder_unavailable"}`, and the image is never lost. On, every upload is decoded once by the server and up to two objects are stored beside it (about +12% storage per chat image, and roughly 10-15 MB on the image). **A paid thumbnail is readable by both chat participants before anyone pays** - that is the point of it and it is also a product change a buyer-visible preview depends on | nothing |
| `GENDER_FIELD_ENABLED` | `false` | the gender field appears on profiles | no measurement | a product and localisation decision, and a data-safety answer that has to match | nothing |
| `ADMIN_LIVE_HOST_PICKER_ENABLED` | `false` | the admin live-host picker lists hosts who are live now with their viewer counts | no measurement | admin surface only; the route answers 503 when off | nothing |
| `OFFLINE_WRITE_QUEUE_ENABLED` | `false` | the app keeps a failed write on disk and replays it later | no measurement | a replayed write is a second attempt at something the server already refused once; the queue is bounded but it is still a retry path on the client | nothing |
| `LIVEKIT_COST_CAPS_ENABLED` | `false` | the LiveKit tokens this server mints carry a publish cap in their metadata (960x540 / 900 kbps for a 1:1 call and a random-chat match, 1280x720 / 1.5 Mbps for a broadcast host; a viewer gets none because it publishes nothing; audio untouched), and the app reads it: `PublishCapPolicy` caps the camera's **bitrate and frame rate** in the publish defaults on every publish path. **It is a bitrate cap, not an enforced resolution cap** - `livekit-android` 2.30.0's `VideoEncoding` carries no width or height and the camera publishes through `setCameraEnabled`, which takes no capture options, so the resolution in the cap cannot be applied through that API. It is also cooperative: LiveKit does not refuse a publication above it, and `livekit_publish_cap_exceeded_total{kind}` is what tells us a client ignored it | **no measurement and no bill.** The saving is arithmetic, not measured: the audit's model of 720p at about 1.5 Mbps against a 900 kbps cap at LiveKit's published rates, and `docs/VETERAN_PRACTICES_AUDIT.md` row 32's `about USD 71/hour instead of about USD 100`. No LiveKit project has been run, no invoice read, and the Android side has not been compiled here - the PR's android job is its first compile | a client that publishes above the cap is counted, not stopped, and the app applies the bitrate only | nothing. `docs/LIVEKIT_COST.md` has the metrics, the alerts and what is unverified |
| `PUSH_ASYNC_SEND_ENABLED` | `false` (`resolvePushConfig`) | a push leaves the request path: the route that caused it answers before Firebase answers, the send runs in a bounded in-process queue with one retry on failure, and a failure is counted as `push_notification_failed_total{type,reason}` and logged with the notification kind and the reason | no throughput measurement, and **no delivery evidence either**. What is measured is the request's own latency against a stubbed provider that takes 150 ms per call: `POST /api/calls/initiate` takes 8 ms with the flag on and 303 ms with it off, and a provider that keeps failing produces one retry, one counter and one log line (`backend/test/pushAsyncSend.test.js`). Nothing in those tests proves a notification arrived, and the 8 ms is a stubbed round trip, not a delivered push. The only evidence for delivery, and for a retried send ringing once rather than twice, is the physical-device test that push already needs | a notification still queued when the process restarts is lost, which is what a failed send is today; the queue is bounded (`PUSH_ASYNC_QUEUE_MAX`, 5,000) and a full queue is counted as `push_notification_dropped_total` and dropped rather than delaying the request; the retry can ring a device twice, which the collapse key collapses into one ring. A real FCM send is not exercised by the test, so delivery itself is unverified until a device run | `PUSH_ENABLED` and the Firebase Admin key; turn it on in the same deploy that turns push on |

## 4. The flags that must stay off

| Flag | Default | What turning it on changes | Evidence | Risk when on | Needs |
|---|---|---|---|---|---|
| `ALLOW_DEV_AUTH` | `false` | accepts `dev:` tokens with no Firebase verification | no measurement | **production refuses to start with it true** (`validateProductionEnv`). It needs both the flag and a non-production `NODE_ENV`, because an unset `NODE_ENV` used to count as "not production" | nothing: never on |
| `ALLOW_ADMIN_API_KEY_IN_PROD` | `false` | enables the shared `x-admin-key` console credential in production | no measurement | a shared secret plus an IP allowlist is not a session; it also requires the named actor uid to already hold a role in the ledger | nothing: only with an allowlist and a role, and not at launch |
| `ALLOW_MISSING_OBFUSCATED_ACCOUNT_ID` | `false` | lets a purchase token be credited to an account without the obfuscated id | no measurement | **it lets a purchase token be credited to any account**; production refuses to start with it true | nothing: never on |
| `ALLOW_UNAUTHENTICATED_RTDN` | `false` | accepts a Play developer notification with no signature | no measurement | an unsigned notification can void a purchase and create seller debt. Production refuses an unsigned RTDN whether or not this is set | nothing: never on. Use `PLAY_RTDN_AUTH=oidc` instead |

## 5. The flags that are already on, and one that is not

These default to **on**. They are in the register because turning one off is also a decision, and
because two of them are the difference between a compliance promise and a promise.

| Flag | Default | What turning it on changes | Evidence | Risk when on | Needs |
|---|---|---|---|---|---|
| `CONTENT_PURGE_ENABLED` | `true` | the timer that drains the deleted-account content queue runs | no measurement | the queue grows instead of draining when off; a row that fails repeatedly parks for a human and shows on `/health` as `contentPurgeNeedsHuman` | nothing |
| `LEDGER_RECONCILE_ENABLED` | `true` | the hourly pass that compares the ledger against the balance snapshot runs | no measurement | drift goes unnoticed when off; the pass is also a cron line, so it runs twice if both are on, which is harmless | nothing |
| `MEDIA_QUOTA_ENABLED` | `true` | the storage-quota sweep runs. It flags accounts over quota and, only with `MEDIA_QUOTA_DELETE=true`, deletes | no measurement | paid media is never deleted by the sweep whatever the flag says, because removing bytes a buyer paid for is a refund decision | nothing |
| `PLAY_RECONCILE_ENABLED` | `true` | asks Google directly for purchases voided in the last few days and applies the clawback | no measurement | without it a refund depends on an RTDN arriving; with it a refund lands within the reconcile interval | `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` |
| `UNLOCK_REVOKE_SWEEP_ENABLED` | `true` | finishes the delivered-copy revocations a refund could not delete | no measurement | a growing `stillPending` is a Storage problem, not a queue to clear by hand | nothing |
| `RANK_GIFT_DISCOUNT_ENABLED` | `true` | the rank gift discount applies to gift pricing | no measurement | turning it **off** changes what a gift costs for ranked accounts, so the money-path tests that pin exact splits run with it off | nothing |
| `RETENTION_PURGE_ENABLED` | **`false`** | the pass that actually deletes records past their retention window | no measurement | **off, the windows in `docs/RETENTION.md` are not enforced.** It also ships with `RETENTION_PURGE_DRY_RUN=true`, so turning the flag on still deletes nothing until the dry run is turned off as well. This is a compliance decision, not a performance one | a decision about the dry run; `docs/RETENTION.md` |
| `PUSH_ENABLED` | `true` in code, **`false` in `deploy/docker-compose.prod.yml`** | push notifications are sent | no measurement | the code default is on and the compose passes `false` unless `.env` sets it, so a deployed stack has push **off** until someone sets it. That difference is deliberate and is the kind of thing this register exists to make visible | `FIREBASE_SERVICE_ACCOUNT_JSON` |
| `TRUST_PROXY` | `false` in code, **`true` in the compose** | reads the client address from `X-Forwarded-For`, skipping `TRUST_PROXY_HOPS` proxies | not a feature flag: a deployment switch | unset behind a proxy, every request carries the proxy's address and the whole platform shares one rate-limit bucket. Set without a proxy in front, a caller can forge its own address | the compose sets it because Caddy is the only thing in front |

## 6. Turning one on

The flags are environment variables in `deploy/.env` on the server, and the backend container loads
that file whole (`env_file` in `deploy/docker-compose.prod.yml`), so setting one there is enough.

```
ssh root@<SERVER_IP> 'cd /opt/huh && nano deploy/.env'
ssh root@<SERVER_IP> 'cd /opt/huh/deploy && ./compose.sh up -d'
```

`up -d` recreates the backend container; there is no restart-free path, and no migration is involved
except where a row above names one (the deploy runs migrations before the backend starts).

**Check it took.** `/health` returns the feature flags object for the flags in `resolveFeatureFlags`.
The performance and observability flags are not in that object, so check them in the log line the
feature writes when it starts, or ask the endpoint the flag changes:

- `LEADERBOARD_SNAPSHOT_ENABLED`: `GET /api/ranks/leaderboard` should answer from the snapshot; a
  fallback to the live query logs a line naming the reason.
- `PG_INSTRUMENTATION_ENABLED` and `OBSERVABILITY_EXTRAS_ENABLED`: `/metrics` gains the pool counters,
  and a slow statement logs with a request id.
- `BOOT_EXIT_ON_STORE_FAILURE`: `./deploy/compose.sh stop db` then watch the backend exit and restart;
  `./deploy/compose.sh start db` and it comes back. This is also the check that proves the flag works on the
  real host, and it has not been run there yet.
- `MONEY_ACCOUNT_READONLY` and `MONEY_BATCHED_GIFT_READS`: no visible difference in a healthy system.
  The way to know is a load run at the level you mean to serve, which is what produced the numbers in
  section 2.
- `MATCH_POLL_BACKOFF_ENABLED`: `/health` and `GET /api/config/flags` report it, and that is all the
  server can show. The effect is in the app, where a match screen left waiting past eight seconds asks
  every five seconds instead of every two; the `GET /api/match/poll` lines in the request log show it as
  a lower rate per waiting account.
- `MATCH_QUALITY_ENABLED`: `/health` and `GET /api/config/flags` report it. Nothing in a log line says
  a pair was skipped or a filter waived: the observable is who gets matched, which needs a second
  person waiting. The cheapest check is two accounts in the same chat type taking turns joining - with
  the flag on, the second join does not hand back the account it just met while a third is waiting.

## 7. What this register does not know

- **No flag here has been turned on in production**, because there is no production yet. Every number
  in section 2 was measured on a two-core box with the server, the client and PostgreSQL on the same
  machine, which is a floor and not a statement about the VPS.
- **`MATCH_POLL_BACKOFF_ENABLED` is arithmetic, not a measurement.** The 500 → 233 rps figure is the
  rate the app produces at 1,000 waiting users, worked out from the loop and asserted in a unit test. No
  run measured a real client population, because the load harness has no app in it and sends no match
  polls; and nothing measured what a slower poll cadence does to how quickly people actually get
  matched, which is the number that would settle the eight-second window.
- **`MATCH_QUALITY_ENABLED` is behaviour, not a number.** Its tests say what the queue does with the switch on and off; nothing says how many rematches or abandoned waits it removes, because the app reports no product events (item 30) and no load run carries a population of real users. Treat its launch row as a judgement with a bounded failure mode - the memory yields and the filter is refunded - not as a measured win. The window it runs on (five partners, 30 minutes, 60 s) is a starting point, not a finding.
- **The first three were measured with the others off**, one change at a time, on a mix that removed
  the leaderboard for the money runs because its timeouts contaminated every other endpoint.
  `MONEY_READ_NO_LOCK` was measured the other way round: with `MONEY_ACCOUNT_READONLY`,
  `MONEY_BATCHED_GIFT_READS` and `LEDGER_RETRY_LOCK_TIMEOUT` all on and the full mix, leaderboard
  included. So one combination has been measured and the others have not, and the launch order says
  "turn 1-6 on together" on the strength of six separate runs rather than one. `TREASURY_CREDIT_LAST` is
  the weakest of the six in that sense: it was measured on an isolated gift benchmark, 200 distinct
  senders, 6 s per cell, and the full-mix number in its row is a waiting-session share rather than a
  before-and-after of the same run.
- **The diagnostic cost was measured on 17 December, after this page was written**, on the same two-core
  box with the database on the same machine, each diagnostic flag alone with the three money flags on in
  every row, at 100 and 200 concurrent. Two things make the answer a range rather than a figure: the same
  configuration measured 650.0 and 712.3 rps at 100 concurrent in two clean samples, 9.5% apart, because
  the seed grew from about 940k to 962k ledger rows over the evening; and at 200 concurrent the cells are
  not comparable to each other at all. The only claims taken from it are that the pool instrumentation
  costs between a tenth and a fifth of throughput and that the request-id flag costs nothing this box can
  resolve. The record is `docs/LOAD_TEST_2026-12-17.md` section 3 (`#1094`), which prints every cell with
  its seed size and measures the noise band rather than assuming it.
- **`PUSH_ENABLED` and `TRUST_PROXY` differ between the code default and the compose.** Both are stated
  above rather than reconciled: reconciling them is a change, and this document does not change
  defaults.

## 8. The launch set as environment lines

Sections 1 to 5 argue each switch. This is the same decision as something to paste into `deploy/.env` on
the server, in the order section 1 gives, with one line per flag in plain terms. **Nothing here changes a
default in the code.** The file is the deployment's own configuration, it is gitignored, and the container
loads it whole (`env_file` in `deploy/docker-compose.prod.yml`), so a line here is the switch.

After pasting, recreate the container; there is no restart-free path:

```
ssh root@<SERVER_IP> 'cd /opt/huh && nano deploy/.env'
ssh root@<SERVER_IP> 'cd /opt/huh/deploy && ./compose.sh up -d'
```

### 8a. On at launch, in this order

```
LEADERBOARD_SNAPSHOT_ENABLED=true
MONEY_ACCOUNT_READONLY=true
MONEY_BATCHED_GIFT_READS=true
TREASURY_CREDIT_LAST=true
LEDGER_RETRY_LOCK_TIMEOUT=true
MONEY_READ_NO_LOCK=true
OBSERVABILITY_EXTRAS_ENABLED=true
BOOT_EXIT_ON_STORE_FAILURE=true
MATCH_QUALITY_ENABLED=true
```

| Order | Flag | What it does, plainly |
|---|---|---|---|
| 1 | `LEADERBOARD_SNAPSHOT_ENABLED` | the leaderboard is read from a table a background pass fills, instead of adding up every account and its activity rows on each request. It was taking four seconds at ten people and now takes 47 ms, and it stops being the thing that takes the database down |
| 2 | `MONEY_ACCOUNT_READONLY` | sending a gift stops writing the rows it only reads. That one write was almost the whole 640 ms a gift took at 50 people sending at once |
| 3 | `MONEY_BATCHED_GIFT_READS` | five fewer database round trips per gift, about 27 ms at 5 ms of network delay. Turn it on **after** 2, which it was built on top of |
| 4 | `TREASURY_CREDIT_LAST` | the platform's revenue row - the one every gift has to take a turn on - is written last in the transaction instead of held while everything else is written. 897 to 1,145 gifts a second in the isolated benchmark |
| 5 | `LEDGER_RETRY_LOCK_TIMEOUT` | a charge that hits the 2 s database lock timeout is retried on the same idempotency key instead of showing the user a 500. It turns a failure into a wait of up to four seconds; it does not make the database faster |
| 6 | `MONEY_READ_NO_LOCK` | the wallet summary and the badges route stop taking a write lock, so a summary cannot fail because a charge is holding the row. The trade is stated: a summary read during a charge can show the balance from just before it |
| 7 | `OBSERVABILITY_EXTRAS_ENABLED` | every log line a request causes carries the request id, and failed money operations are counted separately from refused ones. It measured free, and there is no reason to run without it |
| 8 | `BOOT_EXIT_ON_STORE_FAILURE` | a database that is down at boot makes the container exit and restart, instead of staying up answering 200 on the health probe and 500 on everything that matters |
| 10 | `MATCH_QUALITY_ENABLED` | the queue stops giving you the same person twice in a row, and stops leaving a filtered deck waiting for ever: after a minute it will take a partner who never declared a gender, and give back the coins the filter cost. The queue order and every price stay as they are |

Turn 1 to 6 on together in one deploy, before real traffic: they change the money path and the busiest
read path, and the only honest check is a load run at the level you mean to serve. 7 and 8 are
independent of them and of each other.

### 8b. Off at launch

```
PG_INSTRUMENTATION_ENABLED=false
PLATFORM_REVENUE_SNAPSHOT_ENABLED=false
PAYOUTS_ENABLED=false
PAID_MEDIA_ENABLED=false
PAID_MEDIA_TAKEDOWN_REFUND_ENABLED=false
PAID_VIDEO_ENABLED=false
AGENCIES_ENABLED=false
AGENT_REWARDS_ENABLED=false
MISSION_REWARDS_ENABLED=false
SUBSCRIPTIONS_ENABLED=false
CHAT_MEDIA_MODERATION_ENABLED=false
IMAGE_PIPELINE_ENABLED=true
GENDER_FIELD_ENABLED=false
ADMIN_LIVE_HOST_PICKER_ENABLED=false
OFFLINE_WRITE_QUEUE_ENABLED=false
LIVEKIT_COST_CAPS_ENABLED=false
```

These are the defaults already. Writing them out is the point: a deployment that states its off-switches
is one where nobody turns one on by adding a line and forgetting it.

| | Flag | What it does, plainly |
|---|---|---|
| | `PG_INSTRUMENTATION_ENABLED` | records how long every statement waited and ran, and logs the slow ones. It is the tool that found the 628 ms write in row 2 above, and it costs 10 to 19% of throughput. Turn it on around an incident and off again |
| | `PLATFORM_REVENUE_SNAPSHOT_ENABLED` | stops the treasury total being a row every gift locks, and adds it up from the ledger every minute instead. It is the largest money-path change there is; turn it on after the first week of real traffic, deliberately, and run a rebuild first |
| | `PAYOUTS_ENABLED` | hosts and agencies can ask for money and admins can approve and pay it. With one admin every request waits for a second identity that does not exist, so it stays off until there are two |
| | `PAID_MEDIA_ENABLED` | a buyer can unlock a paid image in a chat. Money moves on a content path whose moderation is off by default |
| | `PAID_MEDIA_TAKEDOWN_REFUND_ENABLED` | removing a paid image refunds its buyers automatically. Off, the content still goes and a buyer waits for a person |
| | `PAID_VIDEO_ENABLED` | paid in-chat video. Closed even when on until a minimum price is set, and it stops entirely once chat media moderation is on, because nothing scores a video |
| | `AGENCIES_ENABLED` | agency invites, agency roles and the commission on every gift through an agency. That commission is real money |
| | `AGENT_REWARDS_ENABLED` | the agent badge, platform-funded rewards, and the agent-only coin transfer. It mints coins for an account |
| | `MISSION_REWARDS_ENABLED` | missions pay out coins on a schedule the product sets |
| | `SUBSCRIPTIONS_ENABLED` | the VIP subscription card appears and the subscription can be bought. Off, the card is hidden rather than failing at the Play sheet |
| | `CHAT_MEDIA_MODERATION_ENABLED` | every chat image is scored by the provider before its link is handed out. Every scored image is a paid call, and it refuses paid video before the charge |
| | `IMAGE_PIPELINE_ENABLED` | the backend writes a WebP thumbnail and a re-encoded full copy beside every chat image, and a thumbnail beside every paid image that its buyer can see before paying. Off, the stored objects, the signed URLs and the app's behaviour are exactly what they are today |
| | `GENDER_FIELD_ENABLED` | the gender field appears on profiles. A product and data-safety decision |
| | `ADMIN_LIVE_HOST_PICKER_ENABLED` | the admin screen lists hosts who are live now. The route answers 503 while it is off |
| | `OFFLINE_WRITE_QUEUE_ENABLED` | the app keeps a write that failed and tries it again later. A retry path on the client, bounded, and still a retry |
| | `LIVEKIT_COST_CAPS_ENABLED` | the call, match and broadcast tokens this server mints carry a publish cap, and the app caps the camera's bitrate and frame rate to it. Off, the tokens and the app's publish settings are exactly what they were. It is a **bitrate** cap, not a resolution one, and it is cooperative: the server counts anyone who ignores it. The saving is arithmetic from the bitrate at published prices, not a measurement. The cost meter and the budget alert are always on and do not need it |

### 8c. The four that must never be on in production

```
ALLOW_DEV_AUTH=false
ALLOW_ADMIN_API_KEY_IN_PROD=false
ALLOW_MISSING_OBFUSCATED_ACCOUNT_ID=false
ALLOW_UNAUTHENTICATED_RTDN=false
```

| | Flag | What it does, plainly |
|---|---|---|
| | `ALLOW_DEV_AUTH` | accepts tokens that say `dev:` with no Firebase check. Production refuses to start with it true, and it needs a named non-production environment as well |
| | `ALLOW_ADMIN_API_KEY_IN_PROD` | turns on the shared `x-admin-key` console credential in production. A shared secret and an IP allowlist are not a session |
| | `ALLOW_MISSING_OBFUSCATED_ACCOUNT_ID` | lets a purchase be credited to an account that did not prove it is the one the purchase belongs to. Production refuses to start with it true |
| | `ALLOW_UNAUTHENTICATED_RTDN` | accepts a Play developer notification with no signature, which can void a purchase and create seller debt. The boot does not refuse this one; the notification route refuses an unsigned notification whether or not it is set, and `PLAY_RTDN_AUTH=oidc` is the supported way to authenticate one |

Three of these four are boot refusals rather than warnings: the process exits and names the variable. The
fourth is refused at the route, so a deployment that sets it gets a 401 on every notification instead of a
crash, which is quieter and worth knowing about.

### 8d. Already on, and the three that need a decision

| | Flag | What it does, plainly | Where it stands |
|---|---|---|---|
| | `CONTENT_PURGE_ENABLED` | drains the queue of content belonging to deleted accounts | on; off, the queue grows and `/health` shows what is parked |
| | `LEDGER_RECONCILE_ENABLED` | hourly pass comparing the ledger with the balance snapshot | on |
| | `MEDIA_QUOTA_ENABLED` | storage-quota sweep; it flags accounts over quota and only deletes with `MEDIA_QUOTA_DELETE=true` | on; paid media is never deleted by it whatever the flag says |
| | `PLAY_RECONCILE_ENABLED` | asks Google for purchases voided in the last few days and claws them back | on; needs the Play service account |
| | `UNLOCK_REVOKE_SWEEP_ENABLED` | finishes the delivered-copy revocations a refund could not delete | on |
| | `RANK_GIFT_DISCOUNT_ENABLED` | applies the rank discount to gift prices | on; turning it off changes what a gift costs |
| | `RETENTION_PURGE_ENABLED` | deletes records past their retention window | **off, and that is a compliance decision, not a default to leave alone.** It also ships with a dry run on, so turning the flag on still deletes nothing until the dry run is turned off too |
| | `PUSH_ENABLED` | sends push notifications for calls and messages | the code default is on and the compose passes `false`, so a deployed stack has push off until `.env` says otherwise. Setting it true needs the Firebase Admin key, and a build that has never received a push will not show a notification until the app registers |
| | `PUSH_ASYNC_SEND_ENABLED` | sends the push outside the request that caused it, retries once, and counts and logs a failure with its notification kind and reason | **off, and it only matters once `PUSH_ENABLED` is on.** Turn it on in the same deploy that turns push on, not before: with push off it changes nothing. It is in this table rather than on the launch list because enabling push is its own decision, and a paste-ready block that switched on async push for a feature nobody has turned on would be the kind of line somebody copies without reading. The one physical-device test push needs - a call to a closed app - is also the only evidence that a retried send rings once rather than twice |
| | `TRUST_PROXY` | reads the caller's address from `X-Forwarded-For` | the compose sets it true because Caddy is the only thing in front; do not set it by hand |
