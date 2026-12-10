# Where every claim comes from

For checking, not for publishing. Each row names the file and line on `main` at `a606fe5` that makes the statement in `privacy-policy.md`, `terms-of-service.md` or `account-deletion-page.md` true. If a line number has moved, the name of the function or route next to it is the stable handle.

## Privacy Policy

| Claim | Evidence |
|---|---|
| 18+ app; date of birth collected and enforced | `backend/src/server.js:1251` (`POST /api/age-verification/submit`), `backend/migrations/001_initial_schema.sql:118` (`age_verifications`), `firestore.rules:442` (a client may only submit `ageYears >= 18`) |
| Name, email, photo, account id from Google sign-in | `app/src/main/java/com/example/data/remote/FirestoreChatService.kt:76` (email and photo from the Firebase user), `backend/src/server.js:1038` (`/api/auth/sync`) |
| Email and date of birth are not on the readable profile | `firestore.rules:88` (`profileHasNoNewPii`), `:92` (`isSafeUserSelfCreate` refuses `email` and `dob`), `app/src/main/java/com/example/data/remote/FirestoreChatService.kt:134` (`savePrivateIdentity`), `firestore.rules:187` (private settings readable by owner and admin only) |
| Phone number is optional, stored on our server, cleared on deletion | `backend/migrations/005_broadcast_badges.sql:4` (`phone_number`), `backend/src/server.js:1038`, `backend/src/ledgerStore.js:9962` (cleared in the deletion update), `backend/src/ledgerStore.js:1372-1380` (public profile selects only uid and display name) |
| Gender, country, bio | `backend/migrations/001_initial_schema.sql:4` (`users`), `app/src/main/java/com/example/data/repository/AyerRepository.kt:1122` (name, bio, country to Firestore) |
| Acceptance timestamps | `backend/migrations/001_initial_schema.sql:4` (`accepted_terms_at`, `accepted_privacy_at`), `backend/migrations/001_initial_schema.sql:118` |
| Private messages, images, voice notes | `app/src/main/java/com/example/data/remote/FirestoreChatService.kt:805` (messages path), `app/src/main/java/com/example/util/StorageMediaHelper.kt:70` (media path), `storage.rules:26` |
| Only the two people in a chat may read it | `firestore.rules:241-243` (the chat read rule: only a uid in `participantIds`), `storage.rules:21-24` (`isChatParticipant`) |
| Paid media withheld until paid, then copied to the buyer | `storage.rules:43` (nobody reads `paid_media/` from a client), `backend/src/paidMediaDelivery.js:20` (`delivered_paid/`), `storage.rules:61` (buyer and seller read, nobody writes) |
| Stream chat and gifts | `firestore.rules:379` (stream messages), `backend/migrations/008_gift_catalog_and_ranks.sql` (`gift_events`) |
| One camera frame every 45 seconds while live | `app/src/main/java/com/example/util/StreamModerationSampler.kt:37` (`intervalMs = 45_000L`), `backend/src/server.js:1437` |
| The broadcaster is told and must agree first | `app/src/main/java/com/example/util/ModerationDisclosure.kt:17`, `app/src/main/res/values-en/strings.xml:1660` (the sentence shown), `app/src/main/java/com/example/ui/screens/LiveStreamBrowse.kt:610` (records the answer), `app/src/main/java/com/example/util/StreamModerationSampler.kt:71` (no acceptance, no frames) |
| Only the result of a check is kept, not the image | `backend/migrations/004_wp4_identity_status_rbac_moderation.sql:25` (`moderation_samples` has no image column) |
| Call records | `backend/migrations/001_initial_schema.sql:139` (`call_sessions`), `backend/src/callEngine.js` |
| Calls and streams are not recorded | no recording or egress code exists in `backend/src`; media is carried by LiveKit (`backend/src/livekitJwt.js:17`, `app/src/main/java/com/example/calls/CallLiveKitEngine.kt`) |
| Coin balance, purchases, ledger | `backend/migrations/001_initial_schema.sql:47` (`ledger_entries`), `:64` (`iap_transactions`), `backend/src/playBillingVerifier.js` |
| Reports and blocks | `firestore.rules:418` (`reports`), `backend/migrations/001_initial_schema.sql` (`user_blocks`) |
| Translation, on by default in match chats | `app/src/main/java/com/example/ai/AiTranslationService.kt:79` (Gemini through Firebase AI Logic), `app/src/main/java/com/example/ui/AyerViewModel.kt:488`, `app/src/main/java/com/example/ui/screens/TranslationNotice.kt:42` |
| Push token and a short message preview | `backend/src/pushService.js:6` (`MAX_PREVIEW_CHARS = 120`), `backend/src/pushService.js:43` (`buildMessagePreview`) |
| Hashed device id, free-coin limit, under-18 lock | `backend/migrations/004_wp4_identity_status_rbac_moderation.sql:17` (`underage_device_locks`), `backend/migrations/004_wp4_identity_status_rbac_moderation.sql` (`daily_device_claims`) |
| App-integrity token | `app/build.gradle.kts:311` (`firebase.appcheck.playintegrity`), `backend/src/appCheck.js` |
| Crash reports, release builds only | `app/build.gradle.kts:302`, `app/src/debug/AndroidManifest.xml:7` |
| IP address for rate limiting and logs | `backend/src/hardening.js:27` (`getClientIp`), `deploy/Caddyfile:18` (access log) |
| No location permission or geolocation code | `app/src/main/AndroidManifest.xml:5` onwards (no location permission), `app/build.gradle.kts:318` (location SDK commented out) |
| No advertising SDK | `app/build.gradle.kts:275` to `:312` (the whole dependency list) |
| Screenshots blocked on sensitive screens | `app/src/main/java/com/example/ui/screens/ScreenCaptureGuard.kt:58` (`FLAG_SECURE`) |
| HTTPS only | `app/src/main/res/xml/network_security_config.xml:3` |
| The app does not back itself up | `app/src/main/AndroidManifest.xml:22` (`allowBackup="false"`) |
| Retention: 5 years money, 30 days deleted row, 12 months calls and stream rows, 180 days moderation | `backend/src/retentionPurge.js:46` (`RETENTION_DEFAULTS`) |
| Retention job ships off | `backend/src/retentionPurge.js:53` (`dryRun: true`), `:54` (`enabled: false`) |
| Backups up to 14 days | `deploy/backup.sh:21` (`HUH_BACKUP_KEEP_DAYS:-14`) |
| Deletion: route and what it removes | `backend/src/server.js:1397` (`DELETE /api/account`), `backend/src/contentRetention.js:34` (streams, calls, unlocks, messages and their media), `backend/src/accountDocuments.js:16` (private settings, blocks, badges, activity, the age declaration), `backend/src/friendCleanup.js:12` (both copies of a friendship), `backend/src/paidMediaRetention.js` (inventory, keeping what a buyer paid for) |
| Deletion: the account row is anonymised, not removed immediately | `backend/src/ledgerStore.js:9935` |
| Deletion: the profile document is emptied, not removed | `backend/src/profileAnonymize.js:18` (`ANONYMIZED_DISPLAY_NAME`), `:24` (`PROFILE_FIELDS_TO_REMOVE`), called from the deletion route in `backend/src/server.js` (#565, merged 8 Dec 2026) |
| Deletion: what the emptied profile document still holds | `backend/src/server.js:1420` ("the account's status, its role and the decisions taken about it stays"), `backend/src/profileAnonymize.js:48` (the write is a merge, so unnamed fields survive), `backend/src/profileAnonymize.js:52` (`merge: true`) |
| Deletion: email and date of birth go too, and the SQL row blanks them | `backend/src/profileAnonymize.js:24` (`email`, `dob` in the removal list), `backend/src/accountDocuments.js:11` (`private_settings/identity` is where the readable email and date of birth live, deleted with the subcollection), `backend/src/ledgerStore.js:9962` (`email=''`, `phone_number=''`, `dob=NULL`) |
| Deletion: the sign-in record is deleted | `backend/src/server.js:1405` (`DELETE /api/account` calls `deleteAuthUserForDeletedAccount`), `backend/src/accountAuthDeletion.js:33-57` (deletes the Auth user; a record that is already gone counts as done), `backend/src/firebaseAdminBridge.js:579` (`deleteUser`), `:587` (`accounts:delete`). The owner decided on 8 Dec 2026 that disabling was not enough for Play, and the route does the delete now. A failure falls back to the disable-and-revoke that was there before (`backend/src/accountAuthDeletion.js:44`), which locks the account instead of failing the request. |
| Under 18 refused, device recorded | `firestore.rules:442`, `backend/migrations/004_wp4_identity_status_rbac_moderation.sql:17`, `backend/src/ledgerStore.js` (`submitAgeVerification`) |

## Terms of Service

| Claim | Evidence |
|---|---|
| Coins are bought through Google Play and credited after Google confirms | `backend/src/server.js:1465` (`/api/billing/verify-play-purchase`), `backend/src/playBillingVerifier.js` |
| A refund or void takes coins back | `backend/src/playReconciliation.js`, `backend/src/server.js:2728` (admin void processing) |
| Prices come from the server; a changed paid-media price refuses the purchase | `backend/src/routes/wallet.js`, `backend/src/pricingCatalog.js` (`PRICE_CHANGED`) |
| Ledger is append-only | `backend/migrations/003_wp3_pg_parity_ledger_immutability_and_calls.sql` |
| Free coins are limited per account and per device | `backend/src/ledgerStore.js` (`claimDailyBonus`), `daily_device_claims` |
| Boost: 24 hours, one at a time | `backend/src/boost.js:6` (`BOOST_PRICE_COINS`), `:7` (`BOOST_DURATION_MS`), `backend/src/routes/wallet.js:138` (`BOOST_ALREADY_ACTIVE`) |
| Gifts are final; no reversal route exists | `backend/src/server.js:216` (`/api/wallet/gift`); no reverse route in `backend/src/routes/wallet.js` |
| Paid media refund: 24 hours, one per 30 days, failed delivery refunded at once | `backend/src/paidMediaRefund.js:18`, `:19`, `:20` |
| No cash-out: withdrawals and agencies off | `backend/src/server.js:177-184` (`payoutsEnabled`, `agenciesEnabled` default false), `backend/src/server.js:221` (`/api/payouts/request` is a money route and refuses while off) |
| A banned account cannot spend | `backend/src/ledgerStore.js:399` (`assertAccountActive`), applied on the wallet and call paths at `:436` and `:1222` |
| The stream can be ended automatically by the check | `backend/src/moderationService.js:22` (`PROHIBITED_TEXT_SIGNALS`), `backend/src/moderationService.js` (`shouldTerminateStream`), `backend/src/server.js:1437` |
| The broadcaster is told before frames are sent | `app/src/main/java/com/example/util/ModerationDisclosure.kt:17`, `app/src/main/res/values-en/strings.xml:1660` |
| Features that ship off | `backend/src/server.js:175` (`resolveFeatureFlags`) |

## Account deletion page

| Claim | Evidence |
|---|---|
| In-app path | `app/src/main/java/com/example/ui/screens/UserProfileScreen.kt:824` (the delete action, with reauthentication), `app/src/main/res/values-en/strings.xml:844` (button label), `:845` to `:847` (confirmation and its label), `app/src/main/java/com/example/util/AccountDeletionReauth.kt:28` |
| What is deleted, what is kept | the deletion rows in the Privacy Policy table above |
| Other people see "deleted account" | `backend/src/ledgerStore.js:9935` (`display_name='حساب محذوف'`) |
| Deletion by email | there is no such inbox yet: `[[PRIVACY EMAIL]]` is an owner fact |

| Users can report a person, a message, a stream or a call | `backend/src/server.js:1354` (`POST /api/reports`), `firestore.rules:418` (a report is created by its reporter and can only be read by them or an administrator) |
| Users can block a person | `backend/src/server.js:1381` (`POST /api/blocks`), `firestore.rules:191` (the blocks subcollection is the owner's and the administrator's) |
| Moderators act on reports | `backend/src/server.js:2741` (`GET /api/admin/reports`), `backend/src/authMiddleware.js` (the role to permission matrix) |
| No automated check exists on private chat images | no chat image is scored today, and that is the owner's decision rather than an omission. The chat-image gate sits on the upload path - `POST /api/chat/media-verify` (`backend/src/server.js:3018-3019`), `verifyChatMediaUpload` (`backend/src/chatMediaClearance.js:220`) - and ships disabled: `CHAT_MEDIA_MODERATION_ENABLED` defaults to false (`backend/src/server.js:189`), and no code in `app/` calls that route, so turning the flag on today would refuse every paid unlock instead of scoring anything. The sample route (`backend/src/server.js:2040-2050`) is not the same thing as the stream sampler that uses it, and it now accepts only what it can review: a caller-named `sampleType` is checked against the types this route may file (`:2049-2050`, `callerSampleTypeFor` in `backend/src/moderationService.js:575`), and anything else - `CHAT_MEDIA` included - is refused with `SAMPLE_TYPE_NOT_ALLOWED` rather than coerced, while a frame with no stream is refused with `SAMPLE_STREAM_REQUIRED` (`:2049-2050`), so an approval of a sample filed here cannot reach the chat-image review (`:4009`) that would answer `NO_CHAT_CONTEXT` (`backend/src/chatMediaClearance.js:67-68`), and no clearance document is written and no paid unlock is cleared. A signed-in client can still file a streamless `CHAT_TEXT` sample, which skips the interval pacing keyed on the stream (`:2062-2064`); its spend is bounded by the daily sample and USD budget and the per-account cap (`dailyMaxSamples`, `dailyBudgetUsd`, `dailyMaxSamplesPerAccount` at `backend/src/moderationService.js:424-431`). Nothing in `app/` posts chat images to it - the only caller is the stream sampler (`app/src/main/java/com/example/ui/AyerViewModelAdmin.kt:54-56`) - and the chat-image gate itself stays unreachable because its own route is disabled and has no caller. The missing validation of `sampleType` is H233. What a buyer is handed is decided from the bytes at delivery (`backend/src/imageNormalise.js`): metadata segments are stripped and anything that is not a JPEG is refused, and nothing on that path decides whether a picture is legal. The decision to launch with no automated detection, and to wire detection after launch, is recorded in `docs/PRODUCTION_READINESS.md`. |

## Data safety sheet

Each row's evidence is in the Privacy Policy table above. Two rows deserve their own note:

| Row | Evidence |
|---|---|
| Videos: one frame every 45 seconds, notice accepted first | `StreamModerationSampler.kt:37`, `:71`, `ModerationDisclosure.kt:17`, `app/src/main/res/values/strings.xml:1663` (`live_moderation_disclosure`) |
| Which provider receives the frame | `backend/src/moderationService.js:228` (`resolveModerationProvider`), `:48` (Google Cloud Vision endpoint), the Sightengine and OpenAI providers in the same file |
| LiveKit is a processor, not a third party | `https://livekit.com/legal/data-processing-addendum` (fetched 8 Dec 2026), section 2.2(a): "Customer is a Controller and appoints LiveKit as a Processor on behalf of Customer to process Customer Content." |
| LiveKit keeps no call or stream media | same addendum, Schedule 1, the User Content row: "Deleted after delivery, except where required by law, or where Customer enables recording or logging."; `https://livekit.com/security/overview` (fetched 8 Dec 2026): "Media is not persisted on LiveKit servers; it is decrypted in memory to perform forwarding and any opt-in server-side processing (recording, transcription) and then discarded."; no egress or recording code exists in `backend/src` |
| Google keeps translated text for 55 days | `https://ai.google.dev/gemini-api/docs/usage-policies` (fetched 8 Dec 2026): "Google retains the following data for fifty-five (55) days for the purposes of detecting and preventing violations of the Prohibited Use Policy", listing prompts, contextual information and output, and "It is not used to train or fine-tune any AI/ML models besides those used specifically for policy enforcement." |
| Which terms govern that retention | `app/src/main/java/com/example/ai/AiTranslationService.kt:79` (`Firebase.ai(backend = GenerativeBackend.googleAI())` selects the Gemini Developer API backend, not Vertex AI), `https://firebase.google.com/docs/ai-logic/data-governance` (fetched 8 Dec 2026): "Your use of Firebase AI Logic is governed by the Google Cloud Platform Terms of Service ... subject to the Generative AI Services terms", and "You choose the 'Gemini API' provider and models that you want to use, and any usage of those APIs is governed by their applicable terms of service." The 55-day figure is therefore the figure that applies to this app |
| The moderation providers the code implements | `backend/src/moderationService.js:127` (Google Cloud Vision SafeSearch, endpoint `:147`), `:196` (Sightengine, endpoint `:220`), `:248` (OpenAI moderation), `:291` (local keyword check, sends nothing off the device); selection order in `resolveModerationProvider` `:329` to `:346`; the startup warning when no key is set is `backend/src/hardening.js:149` |
| Why a processor transfer is not automatically "sharing" | `https://support.google.com/googleplay/android-developer/answer/10787469` (fetched 8 Dec 2026): transfers that "do not need to be disclosed as 'sharing'" include "Service providers. Transferring user data to a 'service provider' that processes it on behalf of the developer"; a service provider "means an entity that processes user data on behalf of the developer and based on the developer's instructions"; a provider "building advertising profiles across multiple customers based on your app data ... would not be considered 'service provider' activity". The Shared cells for the moderation provider and LiveKit therefore depend on those providers' terms, not on the code |
