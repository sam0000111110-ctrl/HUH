# HUH project map and per-part production needs

Snapshot of `main` at ec998eb (2026-12-05). Companion docs: `PRODUCTION_READINESS.md` (item list), `PRODUCTION_VERIFICATION.md` (how to prove each feature), `call-reliability/GAP_REVIEW.md`.

Evidence grades used on every claim:
- **V** verified: read in the repo at this commit, or a CI result.
- **I** inferred: follows from code shape or docs, not run.
- **U** unverified: needs a device, staging, or real traffic.

Nothing here was run on a device. CI proves compile, JVM unit tests, backend tests, Firestore rules on the emulator, and a Docker build. It proves no real UI, no real network, no real payment.

## 1. Map

```
Android app (Kotlin, Compose, minSdk 24, target 36)   app/            52.4k lines
  ui/ (screens, ViewModel, components)  39.4k   data/ (repository, Firestore, REST, Room)  5.6k
  calls/ (LiveKit engine, reliability) 3.8k   webrtc/, billing/, fcm/, ai/, util/
        |  Firebase Auth / Firestore / Storage / FCM / App Check      |  HTTPS REST + webhooks
        v                                                              v
Firebase project huh-2026                                  Backend (Node 20, one Docker container)  backend/
  firestore.rules (349 lines), storage.rules (58)             server.js 2.4k, ledgerStore.js 5.9k, callEngine 1.0k, ...
  chat, signaling, profiles                                    PostgreSQL (11 migrations): ledger, calls, paid media, ranks, subs
                                                               LiveKit (SFU + TURN), Google Play API + RTDN
Ops: deploy/ (Caddy, prod compose, backup.sh), scripts/, .github/workflows (ci.yml, call-reliability.yml)
Web: web/ (privacy, delete-account, index)     Store: store/google-play/     Docs: docs/
```

Sizes: V (wc -l). Backend has 24 route families under `/api` (27 admin route checks), 57 test files (335 cases). Android has 39 JVM test files and 1 placeholder instrumented test (`ExampleInstrumentedTest.kt`).

## 2. Cross-cutting findings (apply to many parts)

1. **No device or staging evidence exists for any feature.** V. Every part below is at best L1. Highest-value single action: one staging environment (Firebase, Postgres, LiveKit) and one two-phone pass using `PRODUCTION_VERIFICATION.md`.
2. **Backend is single-instance by design.** V. Call state, the rate limiter and the sweepers live in process memory. Scaling out needs shared state (Redis or Postgres), which is a cost decision.
3. **The largest files were split, but two are still hard to review.** V. Biggest files now: `AyerViewModel.kt` 3,193, `AyerRepository.kt` 2,010, `UserProfileStatsCards.kt` 1,623, `Real3DGlobe.kt` 1,375, `UserProfileScreen.kt` 1,352, `MatchActiveContent.kt` 1,300, `LiveStreamScreen.kt` 1,212. The splits done so far (profile cards out of `UserProfileScreen`, match content out of `MatchScreen`, tab bodies out of `AgenciesScreen`, ViewModel types and admin operations out of `AyerViewModel`) each moved code with no behaviour change and no user-visible gain. `AyerViewModel.kt` and `AyerRepository.kt` are the two that still hurt to review. Decided 2026-12-05: `ProfileScreen.kt` stays as it is; if it has to shrink, move settings rows, not dialog parameter types. Reversed 2026-12-11: the file is deleted. Nothing rendered it - its only trace was an unused import in `MainScreen.kt` - and its save called `updateAccountSettings` without a gender, which the old default turned into a blank that cleared a declared gender.

   **Finding, no action attached: `AyerViewModel` is over-coupled by construction.** Three features that each own messages (private chat, stream chat, match chat) sit in one class that also owns calls, streaming, coins and admin. They share one notice channel (`_uiNotice`, 58 non-chat writers) and one translation path (`aiTranslationService`, `_appLanguage`, `_isTranslationEnabled` also drive call subtitles); the stream functions create and tear down the stream chat observers; the match lifecycle owns `_currentMatchId` and `_matchChatMessages`. A chat module boundary does not exist in the code, so a split would have to invent one. Recorded 2026-12-16 after the chat-extraction step was stopped for that reason: 21 functions, 658 lines, 27 fields touched, 5 of them chat's alone. It should shape the next feature built there rather than be rediscovered.
4. **Hard-coded Arabic strings remain in code.** V. 570 Arabic string literals under `app/src/main/java`: 161 in `AyerRepository.kt`, 46 in `FirestoreChatService.kt`, 41 in `CallGovernanceManager.kt`, 31 in `Models.kt`, 24 in `AyerNotificationManager.kt`, 18 left in `AyerViewModel.kt`, 23 in `MatchScreen.kt`. Ten locale resource sets exist (1,312 keys each, V) and the ViewModel's copy now goes through them, so what remains is mostly data-layer and notification text that never reaches a resource lookup, plus some screen copy and the new paid-video UI. Non-Arabic users still see Arabic where those strings surface.
5. **No automated UI or instrumented tests.** V. Only one placeholder instrumented test; one file uses Roborazzi, for a greeting screenshot.
6. **Provider wiring is unfinished by design** (Firebase console steps, LiveKit, Play Console, hosting, Postgres, moderation key). These are owner items, listed per part.

## 3. Parts, one by one

Format per part: what it is, state (grade), what it needs. "Owner" = Sam or a provider account. "Code" = work I can do in a PR.

### 3.1 App shell, navigation, ViewModel
- Single `MainActivity`, `MainScreen.kt` (721), `AyerViewModel.kt` (3,193) plus `AyerViewModelTypes.kt` (32) and `AyerViewModelAdmin.kt` (394), which hold its types and the admin operations as extension functions (V).
- Needs, code: continue splitting the ViewModel by domain (calls, wallet, chat, live), move the 18 remaining literals to resources, add ViewModel tests. Needs, owner: decision on whether to do more of this refactor before launch (U risk either way).

### 3.2 Auth, profile, age verification
- Google Sign-In, profile sync, owner-only identity doc, age gate with manual admin review (V code; rules tests V). Sign-in provider enabled in console: U.
- Needs, owner: enable Google provider; age check is decided: manual, self-declared date of birth, no ID provider (`AGE_VERIFICATION.md`); open question is auto-approve vs admin queue; real device sign-in, re-auth on delete.
- Needs, code: none blocking.

### 3.3 Random match and private chat
- Firestore chat service (1,155 lines), match backend `/api/match/*`, media to Storage with base64 fallback, refunds on failed match (tests V: `matchRefund`, `matchDocWiring`).
- Gaps: the client's chat queries each filter or sort on one field, so they need no composite index (V); the collection-group indexes the backend needs are in `firestore.indexes.json` and not yet deployed (per readiness doc). Storage bucket not enabled in console (per readiness doc).
- Needs: enable Storage and deploy `storage.rules` (owner); two-phone chat test incl. media, offline, block (U); `firebase deploy --only firestore:indexes` (owner).

### 3.4 Calls (LiveKit)
- Token minting, signaling, billing, reconciliation, recovery, rollout cohort, admission control, network watcher. call backend tests (callEngine, callReliability, callAdmission, callRollout and others) and a fault matrix in CI (V). Details in `GAP_REVIEW.md`.
- Gaps (V): interruption policy, degradation ladder, `CallNetworkPolicy`, signaling seq/dedupe/resender are present but not wired; foreground service type is `microphone|camera` in the manifest and must be checked against current Android docs; no alert rules file; no preflight before ringing; no battery-optimisation prompt.
- Needs: LiveKit project, TURN, webhook (owner); two-phone baseline incl. network switch and TURN-only before any flag (U); load run with `scripts/load` and a measured `CALL_MAX_CONCURRENT_CALLS` (owner decision, no default); the code gaps above behind flags.
- Decisions for Sam: automatic Wi-Fi to mobile data, SFU/second TURN provider, Redis. Not built.

### 3.5 Live streaming
- Backend `/api/streams`, LiveKit rooms, gifts, reports, moderation frame sampling every 45s (V code). `LiveStreamScreen.kt` 1,212 lines, `LiveStreamBrowse.kt` and the report dialog beside it.
- Needs: device test with host plus viewers (U); moderation provider key; viewer-count and room-cost limits under load (U, not measured); alert on LiveKit usage cost (owner).

### 3.6 Wallet, ledger, Play Billing
- Append-only ledger in Postgres (5.9k lines), immutability trigger, holds, reconcile job, Play verification, RTDN webhook, voided-purchase reconcile (V code, many adversarial tests V: `paymentsAdversarial`, `paymentsZeroTrust`, `wp1MoneySafetyAndProperty`).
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
- Behind `AGENCIES_ENABLED`, `PAYOUTS_ENABLED` (off). Payout hold, minimum payout 500 coins, 250 coins per USD (V constants). `AgenciesScreen.kt` 1,016 with its tab bodies in `AgenciesScreenTabs.kt` (299) (V).
- Needs: legal and tax decisions, KYC, named payout provider (owner). Keep off for first launch unless Sam decides otherwise. No payout has ever been executed against a real provider (V: none wired).

### 3.10 Moderation, reports, blocks
- Report, block, admin queues, stream sampling with local keyword fallback (V). `MODERATION_PROVIDER` empty by default.
- The report sheet offers a child-safety reason. Picking it sends the same report to `POST /api/reports`, which the backend opens as an urgent case (`isChildSafetyReport`, V: `childSafetyCases.test.js`), and the sender sees a child-safety confirmation instead of the ordinary "report sent" notice. Stream reports now reach that endpoint too, not only Firestore (V).
- Needs: image-scoring provider key; CSAM hash-matching provider (no code path exists, V); moderator staffing and response SLA; Play UGC policy contact (owner).

### 3.11 Push (FCM)
- Data-only pushes for incoming call, call end, chat preview (V code, `pushService.test.js`). Needs Admin key in host and a closed-app device test (U). Android 14+ full-screen intent behaviour for incoming calls is unverified (U).

### 3.12 Admin console
- In-app admin screens (queues 900 lines, call dashboard 1,037), `/api/admin/*` 27 route checks with keyset paging (V). Gated by `ADMIN_UIDS`.
- Needs: owner UIDs; decide whether to keep admin inside the consumer app (shipping admin UI to every user is an attack-surface choice, I); audit log review (not checked).

### 3.13 AI translation
- Firebase AI Logic, model `gemini-3.8-flash` (V in code). That name is listed on the current Firebase model page https://firebase.google.com/docs/ai-logic/models (V), but the same page warns older models are being routed to newer ones, so the pin needs a periodic check.
- Needs: AI Logic enabled in the project, per-user quota/cost cap, failure fallback test on device (U).

### 3.14 Backend platform
- Hardening, structured logs, `/metrics`, `/ready`, graceful shutdown, PG pool/timeouts, SSL verification, env validation (V, tested).
- Needs: hosting and TLS domain, managed Postgres, `METRICS_TOKEN` scrape, uptime alert on `/ready`, error-rate alerts (alert rules file is a pending code item), `TRUST_PROXY` set correctly, Admin key rotation (key was shared in chat, per readiness doc). Scale-out needs shared state (decision).

### 3.15 Firestore and Storage rules
- 349 + 58 lines, tested on the emulator in CI (V). Balances never client-writable (V).
- Needs: `firebase deploy --only firestore:indexes` (owner, file is in the repo); periodic rules review as features land; rules deployed to the real project each release (owner step).

### 3.16 Data layer (Room, repository, REST client)
- `AyerRepository` 2,010, `BackendPlatformApi` 1,172, Room DB version 12 (V). Schema export is committed (`app/schemas/`, versions 11 and 12) and CI fails if a build regenerates it, so a schema change has to be committed with the code (V).
- Migration testing: `AyerDatabaseMigrationTest` builds the version-11 database from the committed schema, runs `MIGRATION_11_12` on real SQLite under Robolectric, and compares the result with `12.json` (tables, columns, types, nullability, primary key, unique indices). The loop covers every declared migration whose two endpoint schemas are committed, so a new migration joins it by being listed. 8 -> 9, 9 -> 10 and 10 -> 11 still cannot be checked: their endpoint schemas were never exported (V).
- Needs: offline and retry behaviour check on a device, API error-code mapping check against `docs/API_CHANGES.md`, and a DAO-level round trip for the offline queue (the migration test is structural only).

### 3.17 Localization
- 10 resource sets, 1,312 keys each, per-app language, runtime copy overrides (V). Gaps in section 2 item 4. Needs: move remaining literals to resources in batches (code), RTL/LTR and long-string clipping check on device (U), Chinese pending a font check.

### 3.18 CI and tests
- CI gate: backend tests, npm audit, Docker build, rules emulator, Android compile + JVM tests, lint and the R8 release build (both enforced, V), Room schema freshness, secret scan, call fault matrix (V).
- Needs: an instrumented smoke test on an emulator; coverage reporting; a pre-release checklist job; and a second backend instance or shared state so a scale-out can be tested (decision, part 2).

### 3.19 Deploy and operations
- `deploy/` has Caddy, prod compose, daily `backup.sh` with restore drill; runbooks in `docs/` (V). Off-box backup copy needs `HUH_BACKUP_OFFBOX_CMD` (owner).
- Needs: a real deploy to staging, a restore drill actually performed (U), on-call/alert owner, incident runbook sections for payments and moderation.

### 3.20 Play release, store, legal, web
- Manifest, signing config, `versionCode = 1`, R8 on (V); store text drafts in `store/google-play/`; privacy and deletion pages in `web/` with placeholders (per readiness doc).
- Needs, owner: Play Console account, listing assets, real privacy-policy entity and contact, Data safety form (`docs/legal/data-safety-answer-sheet.md`), content rating, 18+ declaration, foreground service declaration, closed-test period, release-build smoke test with R8 (U), hosting deploy.

## 4. Order I would do it in

1. Staging environment and one two-phone pass (unblocks every U above).
2. Localization batches and the call-gap flags (pure code, flags off).
3. Moderation provider and CSAM hashing decision before any user-content feature is turned on.
4. Money features on in the order given in `PRODUCTION_VERIFICATION.md`, payouts last.

## 5. Open questions for Sam (money or scope, none decided here)

1. How much more of the UI/ViewModel refactor before launch? The ViewModel split, the profile cards, the match content and the agencies tabs are done; `AyerViewModel.kt` and `AyerRepository.kt` are the two large files left.
2. Admin console inside the consumer app, or a separate build/web page?
3. Moderation provider choice and budget; CSAM hash matching provider.
4. Age check is decided (manual, self-declared). Still open: auto-approve adults, or keep the admin queue.
5. Scale-out plan (Redis or shared state) and expected concurrent calls.
6. The parked economy items: platform cut % on paid images, paid-video price floor and max, daily bonus cap 30 or 40.
