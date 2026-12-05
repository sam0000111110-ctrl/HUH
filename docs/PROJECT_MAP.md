# HUH project map and per-part production needs

Snapshot of `main` at c7339fa (2026-12-05). Companion docs: `PRODUCTION_READINESS.md` (item list), `PRODUCTION_VERIFICATION.md` (how to prove each feature), `call-reliability/GAP_REVIEW.md`.

Evidence grades used on every claim:
- **V** verified: read in the repo at this commit, or a CI result.
- **I** inferred: follows from code shape or docs, not run.
- **U** unverified: needs a device, staging, or real traffic.

Nothing here was run on a device. CI proves compile, JVM unit tests, backend tests, Firestore rules on the emulator, and a Docker build. It proves no real UI, no real network, no real payment.

## 1. Map

```
Android app (Kotlin, Compose, minSdk 24, target 36)   app/            ~50k lines
  ui/ (screens, ViewModel, components)  37k   data/ (repository, Firestore, REST, Room)  5k
  calls/ (LiveKit engine, reliability) 3.7k   webrtc/, billing/, fcm/, ai/, util/
        |  Firebase Auth / Firestore / Storage / FCM / App Check      |  HTTPS REST + webhooks
        v                                                              v
Firebase project huh-2026                                  Backend (Node 20, one Docker container)  backend/
  firestore.rules (349 lines), storage.rules (58)             server.js 2.3k, ledgerStore.js 5.8k, callEngine 1.0k, ...
  chat, signaling, profiles                                    PostgreSQL (10 migrations): ledger, calls, paid media, ranks, subs
                                                               LiveKit (SFU + TURN), Google Play API + RTDN
Ops: deploy/ (Caddy, prod compose, backup.sh), scripts/, runner/, .github/workflows (ci.yml, call-reliability.yml)
Web: web/ (privacy, delete-account, index)     Store: store/google-play/     Docs: docs/
```

Sizes: V (wc -l). Backend has 24 route families under `/api` (26 admin routes), 51 test files (~320 test cases). Android has about 36 JVM test files and 1 empty instrumented test (`ExampleInstrumentedTest.kt`).

## 2. Cross-cutting findings (apply to many parts)

1. **No device or staging evidence exists for any feature.** V. Every part below is at best L1. Highest-value single action: one staging environment (Firebase, Postgres, LiveKit) and one two-phone pass using `PRODUCTION_VERIFICATION.md`.
2. **Backend is single-instance by design.** V. Call state, the rate limiter and the sweepers live in process memory. Scaling out needs shared state (Redis or Postgres), which is a cost decision.
3. **UI files are very large.** V. `UserProfileScreen.kt` 5,757 lines, `AyerViewModel.kt` 3,498, `MatchScreen.kt` 2,951, `LiveStreamScreen.kt` 1,610. Hard to review and test; regression risk on every change. Splitting is refactor work with no user-visible gain, so it needs a scope decision.
4. **Hard-coded Arabic strings remain in code.** V. 259 in `AyerViewModel.kt`, 18 in `UserProfileScreen`, 20 in `MatchScreen`, 13 in `LiveStreamScreen`, plus about 400 across components, and all of the new paid-video UI. Ten locale resource sets exist (924 keys each, V) but these strings bypass them, so non-Arabic users see Arabic.
5. **No automated UI or instrumented tests.** V. Only one placeholder instrumented test; Compose screenshot tests are limited to a greeting.
6. **Provider wiring is unfinished by design** (Firebase console steps, LiveKit, Play Console, hosting, Postgres, moderation key). These are owner items, listed per part.

## 3. Parts, one by one

Format per part: what it is, state (grade), what it needs. "Owner" = Sam or a provider account. "Code" = work I can do in a PR.

### 3.1 App shell, navigation, ViewModel
- Single `MainActivity`, `MainScreen.kt` (721), one giant `AyerViewModel` (V).
- Needs, code: split the ViewModel by domain (calls, wallet, chat, live), move its 259 literal strings to resources, add ViewModel tests. Needs, owner: decision on whether to do a refactor before launch (U risk either way).

### 3.2 Auth, profile, age verification
- Google Sign-In, profile sync, owner-only identity doc, age gate with manual admin review (V code; rules tests V). Sign-in provider enabled in console: U.
- Needs, owner: enable Google provider; age check is decided: manual, self-declared date of birth, no ID provider (`AGE_VERIFICATION.md`); open question is auto-approve vs admin queue; real device sign-in, re-auth on delete.
- Needs, code: none blocking.

### 3.3 Random match and private chat
- Firestore chat service (1,155 lines), match backend `/api/match/*`, media to Storage with base64 fallback, refunds on failed match (tests V: `matchRefund`, `matchDocWiring`).
- Gaps: no `firestore.indexes.json` in the repo (V); the first indexed query on a real project can fail until an index is created (I). Storage bucket not enabled in console (per readiness doc).
- Needs: enable Storage and deploy `storage.rules` (owner); two-phone chat test incl. media, offline, block (U); add indexes after the device test lists errors (code).

### 3.4 Calls (LiveKit)
- Token minting, signaling, billing, reconciliation, recovery, rollout cohort, admission control, network watcher. call backend tests (callEngine, callReliability, callAdmission, callRollout and others) and a fault matrix in CI (V). Details in `GAP_REVIEW.md`.
- Gaps (V): interruption policy, degradation ladder, `CallNetworkPolicy`, signaling seq/dedupe/resender are present but not wired; foreground service type is `microphone|camera` in the manifest and must be checked against current Android docs; no alert rules file; no preflight before ringing; no battery-optimisation prompt.
- Needs: LiveKit project, TURN, webhook (owner); two-phone baseline incl. network switch and TURN-only before any flag (U); load run with `scripts/load` and a measured `CALL_MAX_CONCURRENT_CALLS` (owner decision, no default); the code gaps above behind flags.
- Decisions for Sam: automatic Wi-Fi to mobile data, SFU/second TURN provider, Redis. Not built.

### 3.5 Live streaming
- Backend `/api/streams`, LiveKit rooms, gifts, reports, moderation frame sampling every 45s (V code). `LiveStreamScreen.kt` 1,610 lines.
- Needs: device test with host plus viewers (U); moderation provider key; viewer-count and room-cost limits under load (U, not measured); alert on LiveKit usage cost (owner).

### 3.6 Wallet, ledger, Play Billing
- Append-only ledger in Postgres (5.8k lines), immutability trigger, holds, reconcile job, Play verification, RTDN webhook, voided-purchase reconcile (V code, many adversarial tests V: `paymentsAdversarial`, `paymentsZeroTrust`, `wp1MoneySafetyAndProperty`).
- Needs: managed Postgres with TLS, `npm run migrate`; Play Console products and service account, RTDN topic; license-tester purchase, refund and void test (U); reconcile output reviewed after a week of live data.
- Decisions for Sam: `FIRST_PURCHASE_BONUS_PERCENT`, rank gift discount, daily bonus cap (30 or 40), settlement hold hours. Not chosen by me.

### 3.7 Gifts, ranks, badges, VIP subscription
- Gift catalog (migration 008), ranks, badges, subscription behind `SUBSCRIPTIONS_ENABLED` (V). Server-priced; client uses server prices (`ServerPricingTest` V).
- Needs: Play subscription product (`docs/PLAY_CONSOLE_SUBSCRIPTION.md`), device purchase and renewal/cancel test (U), animation performance on low-end phones (U).

### 3.8 Paid media (images and video)
- Staged reveal, unlock, takedown refund, retention, moderation hooks, report flow; video added in #147-#150 behind `PAID_VIDEO_ENABLED` (V code and tests).
- Gaps: video renditions are cut on the seller's phone; the server checks size, order, type and path only (V), so content is not verified server-side and the VPS has no ffmpeg. Moderation is reports plus keyword/sample hooks, no hash matching.
- Needs: Storage enabled and rules deployed; two-phone buy/unlock/refund test (U); a moderation provider and CSAM hash matching before any live enablement (owner, provider).
- Decisions for Sam (parked, not built): platform cut % on paid images, paid-video price floor, max video price, auto-scan vs reports-only.

### 3.9 Agencies, hosts, payouts
- Behind `AGENCIES_ENABLED`, `PAYOUTS_ENABLED` (off). Payout hold, minimum payout 500 coins, 250 coins per USD (V constants).
- Needs: legal and tax decisions, KYC, named payout provider (owner). Keep off for first launch unless Sam decides otherwise. No payout has ever been executed against a real provider (V: none wired).

### 3.10 Moderation, reports, blocks
- Report, block, admin queues, stream sampling with local keyword fallback (V). `MODERATION_PROVIDER` empty by default.
- Needs: image-scoring provider key; CSAM hash-matching provider (no code path exists, V); moderator staffing and response SLA; Play UGC policy contact (owner).

### 3.11 Push (FCM)
- Data-only pushes for incoming call, call end, chat preview (V code, `pushService.test.js`). Needs Admin key in host and a closed-app device test (U). Android 14+ full-screen intent behaviour for incoming calls is unverified (U).

### 3.12 Admin console
- In-app admin screens (queues 900 lines, call dashboard 1,028), `/api/admin/*` 26 routes with keyset paging (V). Gated by `ADMIN_UIDS`.
- Needs: owner UIDs; decide whether to keep admin inside the consumer app (shipping admin UI to every user is an attack-surface choice, I); audit log review (not checked).

### 3.13 AI translation
- Firebase AI Logic, model `gemini-3.8-flash` (V in code). That name is listed on the current Firebase model page https://firebase.google.com/docs/ai-logic/models (V), but the same page warns older models are being routed to newer ones, so the pin needs a periodic check.
- Needs: AI Logic enabled in the project, per-user quota/cost cap, failure fallback test on device (U).

### 3.14 Backend platform
- Hardening, structured logs, `/metrics`, `/ready`, graceful shutdown, PG pool/timeouts, SSL verification, env validation (V, tested).
- Needs: hosting and TLS domain, managed Postgres, `METRICS_TOKEN` scrape, uptime alert on `/ready`, error-rate alerts (alert rules file is a pending code item), `TRUST_PROXY` set correctly, Admin key rotation (key was shared in chat, per readiness doc). Scale-out needs shared state (decision).

### 3.15 Firestore and Storage rules
- 349 + 58 lines, tested on the emulator in CI (V). Balances never client-writable (V).
- Needs: composite indexes file after a device test; periodic rules review as features land; rules deployed to the real project each release (owner step).

### 3.16 Data layer (Room, repository, REST client)
- `AyerRepository` 1,901, `BackendPlatformApi` 1,170, Room DB (V). Needs: Room migration test (no schema export test seen, I), offline and retry behaviour check, API error-code mapping check against `docs/API_CHANGES.md`.

### 3.17 Localization
- 10 resource sets, per-app language, runtime copy overrides (V). Gaps in section 2 item 4. Needs: move remaining literals to resources in batches (code), RTL/LTR and long-string clipping check on device (U), Chinese pending a font check.

### 3.18 CI and tests
- CI gate: backend tests, npm audit, Docker build, rules emulator, Android compile + JVM tests, lint + R8 release build (reported, not enforced, V), secret scan, call fault matrix (V).
- Needs: make lint and R8 enforced once clean; add an instrumented smoke test on an emulator; add coverage reporting; a pre-release checklist job.

### 3.19 Deploy and operations
- `deploy/` has Caddy, prod compose, daily `backup.sh` with restore drill; runbooks in `docs/` (V). Off-box backup copy needs `HUH_BACKUP_OFFBOX_CMD` (owner).
- Needs: a real deploy to staging, a restore drill actually performed (U), on-call/alert owner, incident runbook sections for payments and moderation.

### 3.20 Play release, store, legal, web
- Manifest, signing config, `versionCode = 1`, R8 on (V); store text drafts in `store/google-play/`; privacy and deletion pages in `web/` with placeholders (per readiness doc).
- Needs, owner: Play Console account, listing assets, real privacy-policy entity and contact, Data safety form (`docs/PLAY_DATA_SAFETY.md`), content rating, 18+ declaration, foreground service declaration, closed-test period, release-build smoke test with R8 (U), hosting deploy.

## 4. Order I would do it in

1. Staging environment and one two-phone pass (unblocks every U above).
2. Localization batches and the call-gap flags (pure code, flags off).
3. Moderation provider and CSAM hashing decision before any user-content feature is turned on.
4. Money features on in the order given in `PRODUCTION_VERIFICATION.md`, payouts last.

## 5. Open questions for Sam (money or scope, none decided here)

1. Refactor the giant UI and ViewModel files before launch, or after?
2. Admin console inside the consumer app, or a separate build/web page?
3. Moderation provider choice and budget; CSAM hash matching provider.
4. Age check is decided (manual, self-declared). Still open: auto-approve adults, or keep the admin queue.
5. Scale-out plan (Redis or shared state) and expected concurrent calls.
6. The parked economy items: platform cut % on paid images, paid-video price floor and max, daily bonus cap 30 or 40.
