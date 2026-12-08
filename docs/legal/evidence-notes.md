# Where every claim comes from

For checking, not for publishing. Each row names the file and line on `main` at `a78350e` that makes the statement in `privacy-policy.md`, `terms-of-service.md` or `account-deletion-page.md` true. If a line number has moved, the name of the function or route next to it is the stable handle.

## Privacy Policy

| Claim | Evidence |
|---|---|
| 18+ app; date of birth collected and enforced | `backend/src/server.js:1245` (`POST /api/age-verification/submit`), `backend/migrations/001_initial_schema.sql:118` (`age_verifications`), `firestore.rules:387` (a client may only submit `ageYears >= 18`) |
| Name, email, photo, account id from Google sign-in | `app/src/main/java/com/example/data/remote/FirestoreChatService.kt:75` (email and photo from the Firebase user), `backend/src/server.js:1032` (`/api/auth/sync`) |
| Email and date of birth are not on the readable profile | `firestore.rules:87` (`profileHasNoNewPii`), `:92` (`isSafeUserSelfCreate` refuses `email` and `dob`), `app/src/main/java/com/example/data/remote/FirestoreChatService.kt:133` (`savePrivateIdentity`), `firestore.rules:176` (private settings readable by owner and admin only) |
| Phone number is optional, stored on our server, cleared on deletion | `backend/migrations/005_broadcast_badges.sql:4` (`phone_number`), `backend/src/server.js:1032`, `backend/src/ledgerStore.js:6818` (cleared in the deletion update), `backend/src/ledgerStore.js:4285` (public profile selects only uid and display name) |
| Gender, country, bio | `backend/migrations/001_initial_schema.sql:4` (`users`), `app/src/main/java/com/example/data/repository/AyerRepository.kt:1049` (name, bio, country to Firestore) |
| Acceptance timestamps | `backend/migrations/001_initial_schema.sql:4` (`accepted_terms_at`, `accepted_privacy_at`), `backend/migrations/001_initial_schema.sql:118` |
| Private messages, images, voice notes | `app/src/main/java/com/example/data/remote/FirestoreChatService.kt:812` (messages path), `app/src/main/java/com/example/util/StorageMediaHelper.kt:70` (media path), `storage.rules:26` |
| Only the two people in a chat may read it | `firestore.rules:236`, `storage.rules:26` (`isChatParticipant`) |
| Paid media withheld until paid, then copied to the buyer | `storage.rules:39` (nobody reads `paid_media/` from a client), `backend/src/paidMediaDelivery.js:20` (`delivered_paid/`), `storage.rules:57` (buyer and seller read, nobody writes) |
| Stream chat and gifts | `firestore.rules:336` (stream messages), `backend/migrations/008_gift_catalog_and_ranks.sql` (`gift_events`) |
| One camera frame every 45 seconds while live | `app/src/main/java/com/example/util/StreamModerationSampler.kt:37` (`intervalMs = 45_000L`), `backend/src/server.js:1426` |
| The broadcaster is told and must agree first | `app/src/main/java/com/example/util/ModerationDisclosure.kt:17`, `app/src/main/res/values-en/strings.xml:1640` (the sentence shown), `app/src/main/java/com/example/ui/screens/LiveStreamBrowse.kt:610` (records the answer), `app/src/main/java/com/example/util/StreamModerationSampler.kt:71` (no acceptance, no frames) |
| Only the result of a check is kept, not the image | `backend/migrations/004_wp4_identity_status_rbac_moderation.sql:25` (`moderation_samples` has no image column) |
| Call records | `backend/migrations/001_initial_schema.sql:139` (`call_sessions`), `backend/src/callEngine.js` |
| Calls and streams are not recorded | no recording or egress code exists in `backend/src`; media is carried by LiveKit (`backend/src/livekitJwt.js:17`, `app/src/main/java/com/example/calls/CallLiveKitEngine.kt`) |
| Coin balance, purchases, ledger | `backend/migrations/001_initial_schema.sql:47` (`ledger_entries`), `:64` (`iap_transactions`), `backend/src/playBillingVerifier.js` |
| Reports and blocks | `firestore.rules:375` (`reports`), `backend/migrations/001_initial_schema.sql` (`user_blocks`) |
| Translation, on by default in match chats | `app/src/main/java/com/example/ai/AiTranslationService.kt:79` (Gemini through Firebase AI Logic), `app/src/main/java/com/example/ui/AyerViewModel.kt:489`, `app/src/main/java/com/example/ui/screens/TranslationNotice.kt:42` |
| Push token and a short message preview | `backend/src/pushService.js:6` (`MAX_PREVIEW_CHARS = 120`), `backend/src/pushService.js:43` (`buildMessagePreview`) |
| Hashed device id, free-coin limit, under-18 lock | `backend/migrations/004_wp4_identity_status_rbac_moderation.sql:17` (`underage_device_locks`), `backend/migrations/004_wp4_identity_status_rbac_moderation.sql` (`daily_device_claims`) |
| App-integrity token | `app/build.gradle.kts:305` (`firebase.appcheck.playintegrity`), `backend/src/appCheck.js` |
| Crash reports, release builds only | `app/build.gradle.kts:295`, `app/src/debug/AndroidManifest.xml:7` |
| IP address for rate limiting and logs | `backend/src/hardening.js:27` (`getClientIp`), `deploy/Caddyfile:18` (access log) |
| No location permission or geolocation code | `app/src/main/AndroidManifest.xml:5` onwards (no location permission), `app/build.gradle.kts:312` (location SDK commented out) |
| No advertising SDK | `app/build.gradle.kts:268` to `:312` (the whole dependency list) |
| Screenshots blocked on sensitive screens | `app/src/main/java/com/example/util/SecurityUtils.kt:63` (`FLAG_SECURE`) |
| HTTPS only | `app/src/main/res/xml/network_security_config.xml:3` |
| The app does not back itself up | `app/src/main/AndroidManifest.xml:22` (`allowBackup="false"`) |
| Retention: 5 years money, 30 days deleted row, 12 months calls and stream rows, 180 days moderation | `backend/src/retentionPurge.js:47` (`RETENTION_DEFAULTS`) |
| Retention job ships off | `backend/src/retentionPurge.js:47` (`dryRun: true`, `enabled: false`) |
| Backups up to 14 days | `deploy/backup.sh:21` (`HUH_BACKUP_KEEP_DAYS:-14`) |
| Deletion: route and what it removes | `backend/src/server.js:1391` (`DELETE /api/account`), `backend/src/contentRetention.js:34` (streams, calls, unlocks, messages and their media), `backend/src/accountDocuments.js:16` (private settings, blocks, badges, activity, the age declaration), `backend/src/friendCleanup.js:12` (both copies of a friendship), `backend/src/paidMediaRetention.js` (inventory, keeping what a buyer paid for) |
| Deletion: the account row is anonymised, not removed immediately | `backend/src/ledgerStore.js:6818` |
| Deletion: the profile document is emptied, not removed | `backend/src/profileAnonymize.js:18` (`ANONYMIZED_DISPLAY_NAME`), `:25` (`PROFILE_FIELDS_TO_REMOVE`), called from the deletion route in `backend/src/server.js` (#565, merged 8 Dec 2026) |
| Deletion: the sign-in record is deleted | **Not yet true in the code.** At `a78350e` the route disables the Firebase user and revokes its tokens (`backend/src/firebaseAdminBridge.js:561`) and no call to delete a Firebase user exists. The owner decided on 8 Dec 2026 that the record must be erased for Play, and the route change is in flight. The pages state the decision, not the current code. |
| Under 18 refused, device recorded | `firestore.rules:387`, `backend/migrations/004_wp4_identity_status_rbac_moderation.sql:17`, `backend/src/ledgerStore.js` (`submitAgeVerification`) |

## Terms of Service

| Claim | Evidence |
|---|---|
| Coins are bought through Google Play and credited after Google confirms | `backend/src/server.js:1092` (`/api/billing/verify-play-purchase`), `backend/src/playBillingVerifier.js` |
| A refund or void takes coins back | `backend/src/playReconciliation.js`, `backend/src/server.js:2696` (admin void processing) |
| Prices come from the server; a changed paid-media price refuses the purchase | `backend/src/routes/wallet.js`, `backend/src/pricingCatalog.js` (`PRICE_CHANGED`) |
| Ledger is append-only | `backend/migrations/003_wp3_pg_parity_ledger_immutability_and_calls.sql` |
| Free coins are limited per account and per device | `backend/src/ledgerStore.js` (`claimDailyBonus`), `daily_device_claims` |
| Boost: 24 hours, one at a time | `backend/src/boost.js:6` (`BOOST_PRICE_COINS`), `:7` (`BOOST_DURATION_MS`), `backend/src/routes/wallet.js:124` (`BOOST_ALREADY_ACTIVE`) |
| Gifts are final; no reversal route exists | `backend/src/server.js:209` (`/api/wallet/gift`); no reverse route in `backend/src/routes/wallet.js` |
| Paid media refund: 24 hours, one per 30 days, failed delivery refunded at once | `backend/src/paidMediaRefund.js:18`, `:19`, `:20` |
| No cash-out: withdrawals and agencies off | `backend/src/server.js:172` (`payoutsEnabled`, `agenciesEnabled` default false), `backend/src/server.js:215` (`/api/payouts/request` is a money route and refuses while off) |
| A banned account cannot spend | `backend/src/ledgerStore.js:396` (`assertAccountActive`), applied on the wallet and call paths at `:436` and `:1222` |
| The stream can be ended automatically by the check | `backend/src/moderationService.js:22` (`PROHIBITED_TEXT_SIGNALS`), `backend/src/moderationService.js` (`shouldTerminateStream`), `backend/src/server.js:1426` |
| The broadcaster is told before frames are sent | `app/src/main/java/com/example/util/ModerationDisclosure.kt:17`, `app/src/main/res/values-en/strings.xml:1640` |
| Features that ship off | `backend/src/server.js:172` (`resolveFeatureFlags`) |

## Account deletion page

| Claim | Evidence |
|---|---|
| In-app path | `app/src/main/java/com/example/ui/screens/UserProfileScreen.kt:822` (the delete action, with reauthentication), `app/src/main/res/values-en/strings.xml:841` (button label), `:845` to `:847` (confirmation and its label), `app/src/main/java/com/example/util/AccountDeletionReauth.kt:28` |
| What is deleted, what is kept | the deletion rows in the Privacy Policy table above |
| Other people see "deleted account" | `backend/src/ledgerStore.js:6818` (`display_name='حساب محذوف'`) |
| Deletion by email | there is no such inbox yet: `[[PRIVACY EMAIL]]` is an owner fact |

| Users can report a person, a message, a stream or a call | `backend/src/server.js:1348` (`POST /api/reports`), `firestore.rules:375` (a report is created by its reporter and can only be read by them or an administrator) |
| Users can block a person | `backend/src/server.js:1375` (`POST /api/blocks`), `firestore.rules:180` (the blocks subcollection is the owner's and the administrator's) |
| Moderators act on reports | `backend/src/server.js:2709` (`GET /api/admin/reports`), `backend/src/authMiddleware.js` (the role to permission matrix) |
| No automated check exists on private chat images | `backend/src/server.js:1426` is the only moderation entry point and the client calls it only from the stream sampler (`app/src/main/java/com/example/ui/AyerViewModelAdmin.kt:53`); nothing in `app/src/main` posts a chat image to it |

## Data safety sheet

Each row's evidence is in the Privacy Policy table above. Two rows deserve their own note:

| Row | Evidence |
|---|---|
| Videos: one frame every 45 seconds, notice accepted first | `StreamModerationSampler.kt:37`, `:71`, `ModerationDisclosure.kt:17`, `strings.xml:1640` |
| Which provider receives the frame | `backend/src/moderationService.js:228` (`resolveModerationProvider`), `:48` (Google Cloud Vision endpoint), the Sightengine and OpenAI providers in the same file |
