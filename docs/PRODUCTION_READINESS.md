# HUH production readiness: full item list

Status at 2026-12-03, checked against `main` (6a8c7f5) and the live Firebase project `huh-2026`.
Legend: DONE (in the repo, CI green), LIVE (done in a real system), PENDING-U (the owner must do it), PENDING-P (needs a provider account or key), UNVERIFIED (built but only a real device or real traffic can prove it).

## A. Firebase project (huh-2026)
| Item | State | Who |
|---|---|---|
| Android app registered (com.aistudio.ayer.live), google-services.json | LIVE, file stays local at app/google-services.json | owner |
| Firestore database "(default)", Standard, Native, me-west1 | LIVE | done |
| firestore.rules deployed to (default) | LIVE as last verified on 13 December (ruleset `015b67d1`, from main `945fdc6`); current state unverified. If the live ruleset is still `015b67d1`, it is stale: the file has moved 44 commits since, so that ruleset does not carry the private-chat access checks, the staff split, the revocation mark or the paid-media subcollections. The rule-by-rule diff and the deploy verdict for each one is `docs/FIRESTORE_RULES_DIFF.md` | owner (deploy) |
| firebase.json and the app use "(default)" | DONE (#23) | done |
| Firebase Auth: sign-in provider enabled | UNVERIFIED. App uses Google Sign-In (needs default_web_client_id from google-services.json, so Google must be enabled in Authentication, Sign-in method) | owner |
| SHA-1 and SHA-256 of the release keystore added | LIVE (owner added) | done |
| Play App Signing key SHA-256 added after the Play listing exists | PENDING-U, later | owner |
| Firebase AI Logic (Gemini translation) enabled for the project | UNVERIFIED. AiTranslationService calls model "gemini-3.8-flash" through Firebase AI Logic; check the model name exists and the API is enabled | owner and worker |
| Firestore collection-group indexes (firestore.indexes.json) | IN REPO, NOT DEPLOYED. The eight indexes the backend's collection-group queries need are in `firestore.indexes.json` and wired into `firebase.json`; `backend/test/firestoreIndexes.test.js` keeps the file in step with the code. Still owner: `firebase deploy --only firestore:indexes` | owner (deploy) |
| Firestore backups / PITR | PENDING-U (needs billing) | owner |
| Firebase Storage bucket for private-chat media (`storage.rules` in the repo) | PENDING-U: enable Storage in the huh-2026 console, then `firebase deploy --only storage`. Until then the app keeps the inline base64 fallback | owner |
| Cloud Messaging (FCM) enabled | LIVE by default with the project; the backend sends through FCM HTTP v1 with the same Admin key (no extra provider) | n/a |
| Crashlytics (release only) | DONE in code, UNVERIFIED on device | owner test |
| Admin SDK key rotation (key went through chat) | PENDING-U: generate a new key, put it in the host's secret store, delete the old key in Firebase. Worker can vault the new one if sent by vault link | owner |
| Accounts with `isAdmin=true` and a blank or `NONE` `admin_role` (H43) | UNKNOWN, needs a query on real data before H43 ships. Those accounts now hold no admin role at all - that is the fix, not a regression - so count them and decide who gets an explicit role before deploy. The client's own fixtures show the shape exists in real data | owner (data query) |

## B. Security and App Check
| Item | State | Who |
|---|---|---|
| Rules: email and dob owner-only (users/{uid}/private_settings/identity) | DONE (#24), rules deployed, 10 rules tests | done |
| Rules: coin balances never on the readable profile document | DONE: create rejects `pointsBalance`, `debtCoins`, `heldCoins`, `hostEarningsCoins`, `subAgentsEarningsCoins`, `totalAccumulatedPoints`, `totalPointsSpent`; the app writes none of them; 13 rules tests. Balances come from the backend ledger and the owner-only wallet. Legacy values on old documents can be removed from the console | done |
| App Check provider | DONE (#27): Play Integrity in release, debug provider in debug | done |
| App Check registration in Firebase console (Play Integrity, SHA-256) | PENDING-U | owner |
| App Check: link Cloud project in Play Console, enforce per product after metrics | PENDING-U, after Play listing | owner |
| Backend App Check verification (`X-Firebase-AppCheck`, RS256 against Google JWKS, modes off/shadow/enforce, 11 tests) | DONE, defaults to `off` | done |
| Turn App Check on for the API: set `FIREBASE_PROJECT_NUMBER`, run a day in `APP_CHECK_MODE=shadow`, watch `app-check shadow rejection` lines, then switch to `enforce` | PENDING-P | owner (no keys needed) |
| Secret scan, key patterns ignored in git and Docker | DONE | done |
| Dependabot, npm audit in CI | DONE | done |

## C. Backend (Node, backend/)
| Item | State | Who |
|---|---|---|
| Hardening: headers, rate limit, /live /ready /health, graceful shutdown, env validation | DONE | done |
| Structured JSON request logs (request id, route, status, latency, redacted fields) and Prometheus /metrics | DONE | done |
| Scrape /metrics: set `METRICS_TOKEN`, point the monitor at `/metrics` with the `x-metrics-token` header, alert on 5xx rate and p95 latency | PENDING-P | owner (no keys needed) |
| Dockerfile (non-root, healthcheck) | DONE | done |
| Admin queues (age reviews, payouts, host applications, reports, moderation samples) | DONE: keyset paging with `?limit=` (max 200, default 50) and `?cursor=`; responses carry `nextCursor`; payouts now filter status in SQL instead of after LIMIT; 6 tests | done |
| Hosting and TLS domain (for example Cloud Run in a region near the database) | PENDING-P | owner |
| PostgreSQL (managed, TLS), DATABASE_URL, PG_SSL=true, then `npm run migrate` (4 migrations) | PENDING-P | owner |
| Postgres TLS certificate verification | DONE: verified by default, `PG_SSL_CA` pins the provider CA (PEM or base64), the old accept-anything behaviour needs an explicit `PG_SSL_REJECT_UNAUTHORIZED=false` and is refused in production unless `PG_SSL_ALLOW_INSECURE=true`; startup warns when verification is off; 7 tests | done |
| Postgres pool and query limits, deadlock retry | DONE: pool max 20, idle/connect timeouts, `statement_timeout` 5s, `lock_timeout` 2s, idle-in-transaction 10s, `application_name`, all overridable; transactions retry twice on `40P01`/`40001`/`57P01` and never on business errors; 6 tests | done |
| Env vars set in the host: LIVEKIT_*, FIREBASE_PROJECT_ID=huh-2026, ADMIN_UIDS, GOOGLE_PLAY_SERVICE_ACCOUNT_JSON, Admin SDK JSON as a mounted secret, NODE_ENV=production, TRUST_PROXY=true behind the host's proxy | PENDING-P | owner (worker can write the exact list) |
| Admin UIDs: Firebase UIDs of the owner(s) after first sign-in | PENDING-U | owner |
| Rate limiter is per instance (memory) | KNOWN LIMIT: run one instance or add an edge/Redis limit | owner decision |
| Backups of PostgreSQL, ledger reconcile job scheduled | DONE in code: `deploy/backup.sh` (daily dump, retention, restore drill, off-box hook) and `deploy/crontab.example`; the owner sets `HUH_BACKUP_OFFBOX_CMD` so a copy leaves the machine. See `docs/BACKUP_AND_RESTORE.md` | owner sets off-box storage |
| Monitoring and alerts (uptime check on /ready, error log alerts) | NOT DONE | owner and worker |
| Backend tests | DONE: 40+ tests, CI green | done |

## D. Features, one by one
1. **Auth and profile.** Google Sign-In, profile sync (Firestore plus backend /api/auth/sync). Code DONE. Needs: Google provider enabled, CALL_BACKEND_URL, real device test. UNVERIFIED.
2. **1-on-1 calls (LiveKit).** Backend mints tokens, signals calls, accounts minutes. Needs a LiveKit project (URL, key, secret), the webhook set to POST https://<backend>/api/webhooks/livekit, and a device test with two phones. PENDING-P, UNVERIFIED. TURN is handled by LiveKit Cloud.
3. **Incoming call and message push (FCM).** DONE in code, UNVERIFIED on device. `backend/src/pushService.js` sends data-only pushes through FCM HTTP v1 with the same Firebase Admin service account: `/api/calls/initiate` pushes `incoming_call` to the callee, reject/end push `call_cancelled`/`call_ended` to the other party, and `POST /api/push/chat-notify` pushes a capped 120-character preview after the app writes the message (the app calls it from `AyerRepository.sendPrivateMessage`). Device tokens come from `users/{uid}/private_settings/notifications.fcmToken`; dead tokens are cleared automatically. Tunables: `PUSH_ENABLED` (default true), `PUSH_TIMEOUT_MS`, `PUSH_CALL_TTL_SECONDS`, `PUSH_CHAT_TTL_SECONDS`, `PUSH_CHAT_PER_MINUTE`. Needs the Admin SDK key mounted in the host and a real device test with the app closed.
4. **Random match chat and private chats.** Firestore plus backend /api/match/*; rules tested. Code DONE, UNVERIFIED on device. Images and voice notes upload to Firebase Storage (`private_chats/{chatId}/{uid}/{messageId}`) and the message document keeps only the download URL; inline base64 stays as the fallback for as long as the Storage bucket is not enabled. Voice playback accepts the https URL as well as a local file.
5. **Live streaming.** Backend /api/streams, LiveKit rooms, gifts, reports. Needs LiveKit and a device test. PENDING-P, UNVERIFIED.
6. **Points, wallet, gifts, daily bonus.** Backend ledger (append-only, tested). Needs PostgreSQL in production. PENDING-P. Mission rewards switch MISSION_REWARDS_ENABLED=false by default.
7. **Play Billing (coin packs).** Server verifies and acknowledges purchases, handles voided purchases and RTDN. Needs: Play Console app, in-app products ayer_coins_100, _550, _1200, _3000 created with matching prices, a Play service account with API access, RTDN Pub/Sub topic pushing to /api/billing/webhook/play-rtdn, license testers. PENDING-P and PENDING-U, UNVERIFIED. Refunds are now also reconciled on a timer against `purchases.voidedpurchases.list` (`PLAY_RECONCILE_ENABLED`, 6h interval, 7-day window), so a missed RTDN cannot leave coins credited; the clawback is the same one the webhook applies and is idempotent.
8. **Agencies, hosts, payouts.** Disabled by flags (PAYOUTS_ENABLED, AGENCIES_ENABLED, PAID_MEDIA_ENABLED all false). Turning on needs KYC, tax and payment-licence decisions; the payout route is decided (an Egyptian PSP, company not yet named). Keep off for launch unless the owner decides otherwise. PENDING-U (business decision).
9. **Age verification (18+).** App collects date of birth and sends it to the backend; with no external provider it goes to manual admin review (admin screen and queue exist). No ID image upload or ID-check provider exists in the code. Decided by Sam on 2026-12-05: manual, self-declared date of birth, no ID provider (see `docs/AGE_VERIFICATION.md`). Open: auto-approve adults or keep the admin queue. Privacy policy and Play data safety must say no identity document is collected.
10. **Moderation.** Sampling service with budget limits; with MODERATION_PROVIDER empty it falls back to the local keyword heuristic and manual review. The broadcaster now actually sends frames: `StreamModerationSampler` attaches to the host's LiveKit video track, turns a frame into a small JPEG every 45 seconds and posts it to `POST /api/moderation/samples`, and the backend ends the stream on a BLOCKED verdict. Still needed: a provider key (Google Vision, Sightengine or OpenAI) for image scoring, and a CSAM hash-matching provider (PhotoDNA/Cloudflare) which no code path covers yet. In-app report and block exist, admin screens exist. PENDING-P. **Off, and why:** the owner's decision is to launch paid images with no automated detection and wire detection after launch. `CHAT_MEDIA_MODERATION_ENABLED` stays false, so nothing scores a paid image today. The gate is wired end to end as of #924: the seller's send calls `verifyPaidChatUpload` after the upload, which asks `POST /api/chat/media-verify` only when the flag it read is on (`app/src/main/java/com/example/ui/AyerViewModel.kt:3999`), and the server refuses the request outright while the flag is off (`backend/src/routes/adminRoutes.js:742`). Turning the flag on has three consequences, and the second is a break rather than a benefit. With a provider key set - the process refuses to boot with the flag on and no key (`backend/src/hardening.js:155-156`) - a paid image sent from then on is scored, and a refused upload is deleted before anyone can buy it. A priced video is never scored, and it is not sold while the flag is on: the unlock refuses a video outright, before it looks for a clearance and before anything is charged (`PAID_VIDEO_NOT_MODERATED` at `backend/src/routes/wallet.js:548`), and the verify route refuses to score one (`CHAT_MEDIA_VIDEO_NOT_SCORED` at `backend/src/chatMediaClearance.js:263`), so no clearance document for a video can exist at all - the backfill goes through that same route and cannot clear one either. A purchase that already started is finished (`stagesAlreadyPaid` at `backend/src/routes/wallet.js:545`), so flipping the flag between a buyer's stages does not strand the coins already taken for stages they do not have. That carve-out exists for exactly one case: a buyer who paid stages 1..3 with the flag off and met the flip can never get stage 4, and cannot refund it either, because the buyer's refund route pays only for stages recorded as undelivered and a refusal here records none - the coins would simply stay with the seller. What the flag costs, then, is the whole paid-video product: turning it on stops new video sales until video moderation exists, and a video listed before the flip simply cannot be bought. The seller is not told at send time - the video send writes `mediaStoragePath` from its last tier without asking for a score (`app/src/main/java/com/example/ui/AyerViewModel.kt:4082`) and the listing is a client Firestore write - so the first sign is a buyer's refusal, and a guard on that send is the remaining piece (H244). And a paid image sent while the flag was off has no clearance either, and the gate cannot tell it from a new one, so turning the flag on with paid media already in place needs `backend/scripts/backfillPaidMediaClearance.mjs` run first against an operator-exported inventory of what is on sale. What does run at launch is the byte pass at delivery (`backend/src/imageNormalise.js`), which strips metadata (keeping only the EXIF orientation tag, so a portrait is not delivered sideways - the client never applies it itself), refuses anything that is not a JPEG and decides nothing about whether a picture is legal, plus report, block, takedown, refund and the audit rows behind them. Read "moderation exists" as "the machinery exists", never as "images are checked". In plain words, and this is the sentence to hold on to before upload: an image that is illegal can reach a buyer today, because nothing inspects the bytes; what limits the exposure is that reporting, removal, refunds and account bans all work - and "refunds" there means the buyer's own request, which is gated only on `paidMediaEnabled` (`backend/src/routes/wallet.js:248-249`), not an automatic takedown refund, which is off by default (`takedownRefundEnabled` at `backend/src/server.js:181`) and `POST /api/admin/paid-media/takedown` only refunds when the flag is on and the moderator also holds `PAYOUTS_REVIEW` (`backend/src/routes/adminRoutes.js:928`).
11. **Account deletion.** In app, backend DELETE /api/account, Firestore data removal, Auth delete; web page exists. DONE in code, UNVERIFIED on device (Auth may ask the user to sign in again first).
12. **AI translation (Firebase AI / Gemini).** See section A. UNVERIFIED.
13. **Admin console.** Admin screens inside the Android app (queues, call monitoring), gated by ADMIN_UIDS and claims. Needs the owner's UID in ADMIN_UIDS. PENDING-U.

## G. Localization and runtime copy
| Item | State | Who |
|---|---|---|
| Ten resource sets: `values/` (Arabic, the default and the fallback), en, es, fr, pt, de, ru, tr, hi, in | DONE (#82, #86). Every key is added to all ten in the same commit | done |
| `locales_config.xml` and `android:localeConfig` for the Android 13 per-app language picker | DONE (#81) | done |
| `UiText` so a ViewModel can hand a screen either a resource or a runtime string | DONE (#81) | done |
| Screens translated so far: shared badges and the incoming-call overlay (#82), login (#86) | DONE | done |
| Screens still hardcoded, in traffic order: profile, match chat, private chat, calls, live stream, wallet, admin | PENDING (worker, batches of two to four screens per PR) | worker |
| Copy overrides: `GET /api/config/copy`, admin `PUT /api/admin/copy` behind `APP_COPY_WRITE`, ETag/304 | DONE (#83). An empty table means "use the bundled strings" | done |
| Copy overrides in the app: fetch once per language at startup, cache on disk, bundled string as the fallback | DONE (#85) | done |
| No screen reads a copy override yet; announcements, onboarding and legal links are the first candidates | PENDING (worker) | worker |
| Chinese (Simplified or Traditional) | PENDING: needs a CJK font check on a real device before the resource set is added | owner test |
| RTL and LTR layout check on a device (German and Russian strings run long) | PENDING: only a device shows clipping | owner test |

## E. Google Play release
| Item | State | Who |
|---|---|---|
| Release keystore (C:\keys\huh-release.keystore) and signing config | DONE locally and in repo (#20); keep a backup of the keystore and its passwords | owner |
| versionCode and versionName (now 1 / 1.0) | raise on every upload | owner/worker |
| Build AAB: `gradle :app:bundleRelease` (needs CALL_BACKEND_URL https, google-services.json, keystore.properties) | PENDING-U, UNVERIFIED (R8 shrinking can break reflection; only a real release build shows it) | owner |
| Play Console developer account and app entry | PENDING-U | owner |
| Play App Signing (recommended) | PENDING-U | owner |
| Store listing: title, descriptions, icon 512, feature graphic, screenshots | PENDING-U (worker can draft text) | owner |
| Privacy policy URL, published from `docs/legal/privacy-policy.md`, with REAL entity, address, contact, retention, legal review | PLACEHOLDERS, PENDING-U | owner |
| Account deletion URL, published from `docs/legal/account-deletion-page.md` | placeholders, PENDING-U | owner |
| Data safety form | answers in `docs/legal/data-safety-answer-sheet.md`, PENDING-U to submit | owner |
| Content rating questionnaire (UGC, live video, chat, purchases) | answers in `docs/legal/content-rating-and-declarations.md`, PENDING-U | owner |
| Target audience 18+, ads declaration, government/finance declarations | PENDING-U | owner |
| Foreground service declarations, two services (microphone, camera), with demo videos | text in `docs/legal/content-rating-and-declarations.md`, PENDING-U | owner |
| UGC policy: report, block, moderation contact | code DONE; listing contact PENDING-U | owner |
| Testing track (internal, then closed testing: new personal accounts need a closed test with testers for a period before production) | PENDING-U | owner |
| Hosting for web pages: `firebase deploy --only hosting` to huh-2026 | NOT DONE. Worker can try with the Admin key once placeholders are replaced | owner then worker |

| Docs drift | DONE: `firebase-blueprint.json` no longer lists email, dob or pointsBalance on UserProfile and now declares PrivateIdentity and Wallet; the Gradle wrapper script/jar is still missing (run `gradle wrapper` once with a local Gradle to generate it, CI does not need it) | done |

## F. Quality gates still missing
- Real-device test pass: sign-in, profile, match, call, stream, purchase (license tester), push, delete account, release build with R8. PENDING-U (worker can write the test script).
- Instrumented and release smoke tests: none in repo.
- gradlew wrapper files not in repo (CI uses setup-gradle). Optional.

## G. Localization: the Arabic left on purpose (needs a decision, not a translation)
The localization pass moved user-facing copy into the 10 resource sets (ar base plus en, de, es, fr, hi, in, pt, ru, tr). What is still hard-coded Arabic in `AyerViewModel.kt` is data, not UI copy: each of these becomes a stored value on a profile, a stream, a report or a log row, so translating it changes what the app saves rather than what a screen shows. Sam decides each one.

| Where | Current value | Why it is not a string resource |
|---|---|---|
| default stream title | بثي المباشر | written into the stream record when a host starts without a title |
| default stream category | تعارف وسوالف | written into the stream record |
| default country for a new host profile | المملكة العربية السعودية | stored on the profile; the rest of the world sees this default |
| profile language default (two places) | العربية | stored on the profile; could follow the device locale instead |
| profile interests defaults | تعارف, دردشة | stored tags on the profile |
| profile bio default | صديق مقرب | stored bio |
| agency name on a host application | الوكالة الماسية | stored application value, and an agency is a real entity |
| emergency stop default reason | إيقاف طارئ لحماية السلامة (+18) | written to the moderation audit log |
| report reason defaults | سلوك غير لائق, محتوى مدفع غير لائق | stored in the report the moderator reads |
| fallback display name | سامر | a person's name used when a profile has none |
| LiveKit provider error | فشل الاتصال بغرفة LiveKit | internal diagnostic string, never shown in the UI |

Three ways to settle each: leave it as is (Arabic data default, simplest, keeps stored values stable), move it to a remote config value per language (more work, no client release needed to change it), or derive it from the device locale for the profile fields only (stream and report values would still need a fallback). The emergency-stop reason and the report reasons are moderation-side and read by staff, so leaving them Arabic is the least surprising.
