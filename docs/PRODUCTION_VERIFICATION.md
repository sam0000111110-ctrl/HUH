# Production verification: how to know each feature is correct

Three separate questions, three separate kinds of evidence. A green CI answers only the first.

| Level | Question | Evidence | Who can give it |
| --- | --- | --- | --- |
| L1 Merged / CI | Does the code compile, and do the tests I wrote pass? | CI gate green on the merge commit (backend, firestore-rules, android compile + JVM tests, secret-scan, call fault matrix) | automated |
| L2 Device / staging | Does it work on real phones, real Firebase, real Postgres, real LiveKit? | The manual checks below, run on a staging project | Sam or a tester with two phones |
| L3 Live enablement | Does it behave with real users and real money? | Flag turned on for a small group, metrics watched, rollback ready | Sam only |

Rules that apply to everything below:
- Every flag ships OFF. With a flag off the behaviour must equal the previous build.
- Do not move to L3 for a feature until its L2 checks all pass.
- Rollback for every flag is the same: set the variable back to `false` (or unset it) and restart the backend. No data migration, no app release.
- Nothing in this file was run on a device. Everything marked L2 is unverified until someone does it.

## Prerequisites for any L2 check (provider wiring, not code)

1. Staging Firebase project: `google-services.json`, Auth, Firestore with `firestore.rules` deployed, Storage with `storage.rules` deployed (`firebase deploy --only firestore:rules,storage`).
2. Staging Postgres with `DATABASE_URL`, then `npm run migrate`. Confirm `/ready` is 200.
3. Backend deployed on staging with the variables for the feature under test.
4. Two Android phones signed in as two different test accounts, each with a coin balance.
5. For calls: LiveKit with TURN and the webhook configured as in `docs/CALL_RELIABILITY.md`.

## Enable order (recommended)

1. Staging prerequisites above.
2. `APP_CHECK_MONEY_MODE` in monitor mode, watch App Check metrics, then enforce.
3. Payments: Play billing and `PLAY_RECONCILE_ENABLED`, then check balances against Play.
4. `PAID_MEDIA_ENABLED` for images, then `PAID_MEDIA_TAKEDOWN_REFUND_ENABLED`. Off, an admin removal takes the content away and refunds nobody, so turn it on in the same change as images rather than after them.
5. `PAID_VIDEO_ENABLED` with `PAID_VIDEO_MIN_PRICE_COINS` (Sam sets the number).
6. `PAYOUTS_ENABLED` last of the money features, after KYC and tax decisions.
7. Call-reliability flags one at a time, in the order in the calls section.

## Per-feature matrix

Each row: what CI already proves (L1), what must be checked by hand (L2) with pass criteria, what turning it on means (L3), and the rollback.

### Paid images (staged reveal, `PAID_MEDIA_ENABLED`)

- L1: backend tests for unlock stages, seller gets 100%, idempotency per stage, price ceiling 1000, tier ownership, 48h settlement hold. Storage rules text tests. Android compiles.
- L2 on two phones, staging:
  1. Seller sends a locked image at price 100. Pass: the message appears for the buyer with no image bytes; reading `paid_media/...` from the buyer's account is denied (rules).
  2. Buyer unlocks stage 1. Pass: balance drops by 25, buyer sees the blurriest tier (this was a bug before #150: stages 1 to 3 were hidden), seller balance +25.
  3. Stages 2, 3, 4. Pass: each charges its slice, the total is exactly 100, each shows a sharper tier, the final is the original.
  4. Tap the same stage twice quickly. Pass: charged once.
  5. Buyer with too little balance. Pass: clear message, nothing charged.
  6. Kill the app after stage 2 and reopen. Pass: progress kept, stage 3 resumes.
- L3: enable for internal accounts first. Watch `/api/admin/payments-alerts` and the ledger reconcile job for mismatches. Expected: zero mismatches, hold respected.
- Rollback: `PAID_MEDIA_ENABLED=false`. Existing messages stay, unlocks return 503.

### Takedown and refund (`PAID_MEDIA_TAKEDOWN_REFUND_ENABLED`)

- L1: tests for seller-first refund, then the host's reserved payout when the earnings bucket is empty, platform covers only what neither can, 1 refund per buyer per 30 days.
- L2: report a paid image as a buyer, remove it as admin. Pass: buyer is refunded the amount paid, seller balance reduced first, platform covers any shortfall, bubble shows the removal notice, a second removal for the same buyer inside 30 days does not refund again.
- L3: enable after L2. Watch refund totals in the ledger.
- Rollback: set `false`. Removal still works and refunds stop, which leaves every buyer of that image charged for content that is gone; only do it if the refund path itself is the problem.

### Paid video (`PAID_VIDEO_ENABLED`, plus `PAID_VIDEO_MIN_PRICE_COINS`)

- L1: backend tests (flag, missing floor, stages and balance, floor, tier ownership, length/size/type). Storage rules text tests. Android compiles and JVM tests for stage math and cost slices.
- L2 on two phones, staging with `storage.rules` deployed:
  1. With the flag on but `PAID_VIDEO_MIN_PRICE_COINS` unset. Pass: unlock returns `VIDEO_PRICE_FLOOR_NOT_SET`, nothing charged.
  2. Set the floor. Seller picks a 10 second video. Pass: the cut finishes, four uploads succeed, a locked bubble is sent.
  3. Buyer pays stage 1. Pass: plays about 2.5 seconds, charge is 25% of the price. Stages 2 to 4: plays 5, 7.5, 10 seconds, charges add up to the price.
  4. Buyer reads `paid_media/...` directly. Pass: denied.
  5. A video over 30 seconds or a clip over 25MB. Pass: refused on the phone, and the server also refuses.
  6. Check the file lengths in Storage. Pass: the four files are about 25/50/75/100% of the duration. This is the check that matters most: the server does not inspect video, so a wrong cut is only caught here.
  7. Report plus takedown of a paid video. Pass: same refund behaviour as images.
- Known limits: renditions are made by the seller's phone, so a modified client could upload wrong files (reports and refund cover this). The server checks size, order, type and path ownership only, not duration or content. Transformer output size is not capped at encode time.
- L3: Sam decides the floor value and max price first. Start with internal accounts.
- Rollback: `PAID_VIDEO_ENABLED=false`.

### Payments, billing, reconcile, payouts

- L1: ledger and billing tests, Play verifier tests with mocks, reconcile tests.
- L2: real Play purchase on a licensed tester account. Pass: coins credited once, a replayed token is not credited twice, refund through Play reverses. Real Postgres: run the migrations twice, restart mid-write, confirm balances unchanged.
- L3: `PAYOUTS_ENABLED` only after KYC, tax and licensing decisions. Watch payments-alerts daily for the first week.
- Rollback: `PAYOUTS_ENABLED=false` stops new payouts, it does not claw back paid ones.

### Child-safety case path (no flag, urgent priority only)

A report with type or reason `CHILD_SAFETY` is stored as urgent, logged and counted; admins list cases and record three steps (content hidden, evidence noted, external report filed with its reference). Migration `011_child_safety_cases.sql`.
- L1: `backend/test/childSafetyCases.test.js` covers the memory store fully; the Postgres store is tested only with a fake pool that checks the SQL parameters. The SQL has never run on a real Postgres.
- L2: run `npm run migrate` on staging, create a `CHILD_SAFETY` report through the API, list it, record the three steps, confirm the audit rows and the alert firing.
- Not built: automatic filing with NCMEC, content hashing, an app report reason that sends `CHILD_SAFETY`, an admin screen. Legal duties are for Sam and a lawyer.
- Rollback: nothing to turn off. The new columns are additive.

### Play RTDN authentication (`PLAY_RTDN_AUTH`, default `secret`)

A Pub/Sub push subscription cannot send the `x-rtdn-secret` header the route checks today; it can send a Google-signed OIDC token (https://cloud.google.com/pubsub/docs/authenticate-push-subscriptions). `PLAY_RTDN_AUTH=oidc` (or `either` while switching) makes the route accept that token. Needs `PLAY_RTDN_OIDC_AUDIENCE` (the audience set on the subscription) and `PLAY_RTDN_OIDC_EMAIL` (the push auth service account); without both it fails closed.
- L1: `backend/test/rtdnOidc.test.js` (valid token, wrong audience, wrong email, wrong issuer, expired, bad signature, unconfigured, all three modes on the real route) with a locally generated key. Google's real JWKS was not contacted by any test.
- L2: create the push subscription with an auth service account and audience, press Send Test Message in Play Console (Monetize > Monetization setup), expect the delivery to return 200 in `either` mode. Then a real refund in a license-tester account must claw back coins.
- L3: after a week of clean deliveries in `either`, switch to `oidc`.
- Rollback: `PLAY_RTDN_AUTH=secret` (the default) and restart.

### Calls (reliability flags)

Everything is unit tested and simulated in CI only. CI cannot see a real call. Before ANY call flag is on for anyone, run this baseline on two devices with the flags OFF, and record the numbers. It is the control the later results are compared against.

Baseline and integrated path, two real phones on different networks (one Wi-Fi, one mobile data), staging backend, LiveKit with TURN:

1. Call connects. Pass: audio both ways, connect time recorded (target p50 under 2 s, p95 under 5 s after accept).
2. Mid-call network switch (Wi-Fi off, phone falls to mobile data). Pass criteria to record: does it recover, how long, does the other side see "reconnecting" or a hang-up. With flags off this is the baseline, not a pass/fail.
3. Airplane mode for 3, 10 and 30 seconds. Record the same.
4. TURN-only: block UDP on the router or use a network that only allows 443. Pass: the call connects and the selected candidate type is `relay`. This proves the TURN setup.
5. Lock screen for 10 minutes mid-call. Record whether audio survives.
6. GSM call, Bluetooth connect and disconnect, another app taking the microphone. Record behaviour.
7. Muted peer: a call where the other side is silent must not hide a real failure.

Then per flag, in this order, on the same two phones, comparing to the baseline. Only flags that are wired to the call are meaningful; see the gap review for which those are today.

| Order | Flag | Pass criteria on device | Rollback |
| --- | --- | --- | --- |
| 1 | `telemetry` | A call produces one timeline with a reason code; no visible battery or data change; nothing sent when off | `false` |
| 2 | `graceHangup` | 3 second airplane mode: call stays, peer sees "reconnecting", returns | `false` |
| 3 | `stateMachine` | Kill the app mid-call, reopen within the rejoin window: rejoin to the same call; no stuck "busy" afterwards | `false` |
| 4 | `incomingCallUi` | Answer and decline from the notification; ring acknowledged; a stale call does not ring | `false` |
| 5 | `honestConnected` | "Connected" never shows while audio does not flow both ways | `false` |
| 6 | `fastDeathDetection` | Peer's network cut: noticed within `packetStallMs`, not 30 s | `false` |
| 6b | `networkChangeTrigger` | Wi-Fi off mid-call (falls to mobile data): logcat tag `CallNetworkWatcher` shows SWITCHED and the recovery step starts at once; the call itself is still reconnected by LiveKit; no effect when the flag is off | `false` |
| 7 | `startupSpeed` | Faster join after accept, measured against baseline | `false` |
| 8 | `interruptions` / `osSurvival` | GSM call and locked screen checks above | `false` |
| later | other flags | Only after the gap review shows they are wired | `false` |

Rollout and proof (L3, Sam decides): `CALL_ROLLOUT_PERCENT` gives a stable cohort per user (users outside it are the control group and stay on the old behaviour; app-side flags only, server-global flags are not split, see `docs/CALL_RELIABILITY.md`), 5%, 25%, 100% with enough calls at each step, automatic or manual stop if disconnect rate, start success or connect time gets worse than the control. Targets from the spec: start success 98%+, unplanned drops under 1%, recovery within 10 s in 90%+, one-way audio under 0.5%. These are targets, not measured numbers.

### Load and capacity (calls)

- L1: `admissionControl` unit tests (flag off changes nothing, cap refuses only new calls). Load script helpers unit tested.
- L2: run `scripts/load/calls-load.mjs` on staging (see `scripts/load/README.md`), and the TURN and LiveKit load recipes there. Pass: the script reports the last good concurrency with no errors; write the date, setup and commit next to the number. Today the backend must run as ONE instance because call state is in memory.
- L3: Sam sets `CALL_MAX_CONCURRENT_CALLS` from that measurement minus headroom, then turns on `CALL_RELIABILITY_ADMISSION_CONTROL`. Pass: when the cap is hit, new calls get `SERVER_OVERLOAD` and running calls continue. Rollback: flag `false`.

## Status of this file

Updated as work lands. Call-gap items are listed in `docs/call-reliability/GAP_REVIEW.md` once that PR merges.

### Local data (Room) and the offline write queue

The app keeps a local Room database (`com.example.data.local.AyerDatabase`, version 12) with seven tables: `users`, `transactions`, `notifications`, `call_records`, `call_governance_config`, `call_admin_alerts` and `pending_writes`. The server stays the source of truth; the local copy is a cache so screens open without a round trip.

- L1: the offline write queue (`data/offline/OfflineWriteQueue.kt`) sits behind the server flag `offlineWriteQueue`, which defaults to off. Its rules are unit tested on the JVM (`OfflineWriteQueueTest`): replay order is the order the writes were made, the same idempotency key is stored once, a failed write backs off 5s, 10s, 20s up to a 15 minute ceiling, a write is dropped after 5 attempts, and the queue stops taking writes at 200.
- L1 (wired path): `submitLiveStreamReport` enqueues a report that failed to reach Firestore, and `drainOfflineQueue()` replays due writes oldest first and stops at the first failure so ordering is never broken. The screen still shows the failure it showed before, so what the user sees does not change; the report is simply sent later. Firestore writes a report by document id (`reports/{id}`), so a replay cannot create a second report.
- L1 (audit, no code): outside that one path there is still no retry and no backoff anywhere under `app/src/main/java/com/example/data/`. Every other failed write is reported to the screen and dropped.
- L2: nothing here has run on a device with a real database. Two things need a device: that `MIGRATION_11_12` produces a table Room accepts on an install that was already on 11, and that a report queued in airplane mode is really sent on reconnect.
- Not built: an offline queue for any write other than the stream report; a "pending sync" indicator in the UI; a `MigrationTest` (it needs a version 11 schema as the "from" side, which is now committed, so it can be written the next time the database changes).

## What changed on 2026-12-05

- Lint and the R8 release build are now enforced in CI as two separate steps (`ci.yml`, PR #168). They used to run as one Gradle invocation with `continue-on-error`, so a lint failure meant the R8 build never ran at all. Both now fail the Android job: proven on PR #168, where "Lint (enforced)" and "R8 release build (enforced)" both ran and passed.
- The Room schema gate is in the same job: if a build regenerates `app/schemas` and the committed file differs, the job fails instead of letting a migration be written against a stale baseline (PR #170).
- The offline write queue is in main behind `offlineWriteQueue`, off by default (PR #171). What still needs a device is listed in the Room section above.
- CI runs on GitHub-hosted runners only. There is no self-hosted runner, no repository variable that moves a job onto one, and no fallback watchdog: the repo is public, and a fork PR can change workflow files, so nothing from this repo runs on a machine of Sam's. `docs/local-ci.md` keeps the local `./scripts/ci-local.sh` pipeline you run yourself before pushing.
- Localization: the hard-coded Arabic copy in the live-stream UI is being moved into the 10 locale resource sets, one screen per PR. Done so far: rate dialog, live-stream report dialog, moderation sheet, share sheet, emoji picker (emote names and category chips included). Enforced lint now fails CI on any missing or malformed translation, which is how a bad `%` in one translated string was caught before merge.
