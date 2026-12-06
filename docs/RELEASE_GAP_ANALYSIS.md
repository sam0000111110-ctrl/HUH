# What stands between this repo and a Play production release

Written 6 December 2026 from the code, `docs/PRODUCTION_CHECKLIST.md`, `docs/PRODUCTION_READINESS.md`,
`docs/RELEASE_DEVICE_CHECKS.md`, `docs/PROVIDER_SETUP.md` and the call-reliability audit. Nothing here
comes from memory of what was done: anything already merged is marked **done** and not listed again.

Sizes are working estimates for one engineer: **h** = hours, **d** = a working day. They are honest,
not padded: a 2h item is 2h, a 3d item is not a week.

## 1. Work we do (code, docs, tests), in release-risk order

### Blocks a release outright

| # | Item | Size | Done means |
|---|---|---|---|
| 1 | The three call flags that still change nothing (`degradationLadder`, `causeAttribution`, `dataSaver`), each wired behind itself or deleted | 4-6d | Each has a call site behind its flag, a flag-off and flag-on test, and a device row; `FLAG_AUDIT.md` has no inert entry left. `dataSaver` is the expensive one: LiveKit 2.30.0 publishes the camera through `setCameraEnabled(Boolean)`, which takes no options, so a bitrate cap means rebuilding the camera publish path around an explicit track |
| 2 | The second-ring refusal surfaced on the call screen (the server already answers `CALL_ALREADY_IN_PROGRESS` with a plain message) | 2h | Tapping call while a call is running shows a notice, not a dead button |
| 3 | Every "not enough coins" message opens the store; a call that ends for `OUT_OF_COINS` says so, with a warning one minute before | 1d | Three spend sites and the call end branch; strings in all ten locales |
| 4 | A "request a refund" action on the paid-media sheet (the route is built and tested, nothing in the app calls it) | 4h | A buyer can ask without going through support, and the refusal sentence appears on the sheet |
| 5 | One scrub pass for accounts that still carry `email` and `dob` on the readable `users/{uid}` profile | 4h | A script that lists the documents and, after a dry run, removes the two fields; run against the real project before release |
| 6 | Firestore composite indexes file (`firestore.indexes.json`) | 2h | The file exists with the indexes the failing device queries name, and `firebase deploy --only firestore:indexes` succeeds |

### Blocks scale, or a second backend instance

| # | Item | Size | Done means |
|---|---|---|---|
| 7 | Replace the in-memory per-user rate limiter and the in-process call state dependency with an edge or Redis limit | 1-2d | Two instances behind a load balancer do not let a user double-spend the per-minute limit; or the deployment is documented as one instance and this is deferred with that note in `docs/RUNBOOK.md` |
| 8 | Deliver the call alerts: the rules already exist and are written up in `docs/call-reliability/ALERTS.md`, but nothing sends them anywhere | 2h | A scheduled job that reads `GET /api/admin/calls/monitoring` and the telemetry summary and sends anything new to the owner's channel; the rules themselves need no work |

### Small, but visible or blocking a store step

| # | Item | Size | Done means |
|---|---|---|---|
| 9 | `gradlew` and the wrapper jar committed | 30m | `./gradlew assembleDebug` works from a clean clone without a local Gradle |
| 10 | The buyer refund flow against real Postgres once, before paid media is switched on (the memory path is tested, the SQL path is not) | 2h | One staging run that requests, approves and refunds, with the seller/platform split and the cap behaving as they do in memory |
| 11 | Gift pricing: the admin endpoints exist (`server.js:1916,1921`) and no admin surface calls them | 1d | A screen (or a documented console-only path) that changes a gift price without a deploy; until then every price change is a code change |
| 12 | Release build hygiene: R8 mapping upload, `versionCode`/`versionName` scheme, keystore rotation note | 2h | Written in `docs/RUNBOOK.md` and exercised once on the internal track |

### Done, so not on this list

Content deletion and its queue (**#238, #244**), the retention job for money, calls, streams and
moderation evidence (**#245, #246**), the empty and error states for chat list, chat thread, gift
feed, store pricing and wallet history (**#239, #240, #241, #242, #243**), the economy decisions and
the two paid-media price bounds (**#249, #252**), one outgoing call per account (**#253**), the VIP
badge (**#254**), the call-flag audit and the deleted `turnConfig` flag (**#247, #250**), the
`osSurvival` wake lock (**#251**), the HUH branding and the package decision doc (**#255**), the
paid-media refund path with its migration, tests and economy rows (**#257**), the `huh_sub_monthly`
Play steps (**#255**, `docs/PLAY_CONSOLE_SUBSCRIPTION.md`), and the flag audit corrected to say that
`signalingReliability` and `audioPriority` are real switches, not inert ones (**#258**).

## 2. Decisions or data only Sam can supply

| Item | Why it matters | What unblocks it |
|---|---|---|
| Operator legal name, postal address, contact email | The privacy policy, the deletion page and the Play listing cannot go live without them; every one of these is a marked placeholder today | Sam supplies the values; nothing else is missing |
| A domain for the legal pages and the app's public site | Same pages, and the Play listing URL | Sam picks and registers one |
| applicationId: keep `com.aistudio.ayer.live` or move before the first upload | It is permanent after the first upload and cannot be renamed | Deferred by Sam's decision; step 0 of `docs/PROVIDER_SETUP.md` states both options, the cost of each, and that doing nothing ships the old package with HUH as the display name only |
| Play Console account type (personal or business) | Determines the 12-tester closed test and the D-U-N-S requirement | Sam's answer in `docs/PROVIDER_SETUP.md` item 1 |
| Subscription SKU `huh_sub_monthly` plus its base plan price | The code and the store card are ready and hidden while `SUBSCRIPTIONS_ENABLED=false`; the SKU must exist before it can be bought | Sam creates it in Play Console |
| Coin pack product ids and prices in Play Console | Every purchase verifies against the console's product ids | Sam creates them; ids are already in `playBillingVerifier.js` |
| Play Developer API service account and RTDN Pub/Sub topic | Purchase verification and refunds/voids arrive through it | Sam creates them in the Cloud project and shares the key by vault |
| Firebase Admin key rotation | The current key went through a chat, so it is treated as exposed | Sam generates a new key, deletes the old one; the backend reads it from a mounted file |
| LiveKit host, TURN certificate and webhook | Calls work today on the host's default; TURN is what makes them work on UDP-blocking networks | Sam wires `livekit.yaml` (steps in `docs/CALL_RELIABILITY.md`) |
| Moderation provider choice and keys | Without a key only the built-in local check runs; the Data safety answer must name the provider | Sam picks a provider and supplies keys |
| Managed PostgreSQL and `DATABASE_URL` | The ledger, retention and account deletion all assume Postgres in production | Sam provisions it |
| KYC, tax and payment licensing for payouts and agencies | `PAYOUTS_ENABLED` and `AGENCIES_ENABLED` stay off until this is answered | Sam's legal answer |
| Age-verification ID storage, encryption and retention | The ID images are collected today; where they live and for how long is undecided | Sam's decision, then a small code change |
| Data safety form and content rating | Legal answers, not code | Sam or his lawyer |

## 3. Work that needs a real device or a console

| Item | Why it cannot be done here | Size |
|---|---|---|
| `docs/RELEASE_DEVICE_CHECKS.md`: 29 rows across permissions, cold start, live, chat, wallet and calls | CI compiles the app; it cannot see a phone. Two of the rows need the permission refused twice | 1d on a device |
| `docs/LOCALE_DEVICE_CHECKLIST.md`: layout and text in all ten locales | Only a device shows truncation and RTL breakage | 4h |
| Six call-reliability rows: recovery ladder, honest connected, fast death detection, interruptions, `osSurvival` locked screen, startup speed | Each needs two phones and a real network, and one needs airplane mode mid-call | 1d with two phones |
| TURN on a UDP-blocking network | Needs a real carrier or corporate Wi-Fi with UDP blocked | 2h once TURN is wired |
| Play Console: listing, screenshots, content rating, Data safety, permissions declarations (foreground service camera and microphone), 12-tester closed test if the account is personal | Console work, and the closed test needs 14 continuous days | 1-2d plus the 14-day test |
| Firebase console: Storage bucket for chat media, App Check Play Integrity registration, Auth provider check, AI Logic model check, backups/PITR | Console settings, some needing billing | 3h |
| App Check: run `APP_CHECK_MODE=shadow` for a day, watch the rejection lines, then `enforce` | Needs real traffic | 1d of wall time |
| Staging load run with `scripts/load/calls-load.mjs` to set `CALL_MAX_CONCURRENT_CALLS` | Needs a staging deployment | 4h |
| First internal-track upload and install from Play | The only proof that signing, the manifest and Play's own checks agree | 2h |

## 4. Genuinely unknown, and what would answer it

- **Whether the personal-account 12-tester rule applies to Sam's account.** Answer: the account type
  he picks in `docs/PROVIDER_SETUP.md` item 1; new personal accounts after 13 November 2023 are the
  ones affected.
- **Whether the `gemini-3.8-flash` model in `AiTranslationService` exists for this project.** Answer:
  the Firebase AI Logic page for the project, or one translation call from a device build.
- **What a real call costs in relayed minutes on the current LiveKit host.** Answer: the staging load
  run; no number in this repo is measured.
- **Whether Play will accept the foreground-service declaration as written.** Answer: the first
  internal-track review; the manifest currently declares microphone and camera types.
