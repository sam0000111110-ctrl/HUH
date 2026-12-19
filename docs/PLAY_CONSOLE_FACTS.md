# Play Console facts, read from the code

Status: **draft for the owner.** Read from `app/src/main/AndroidManifest.xml`, `app/build.gradle.kts` and the app sources on `main` at `a78350e`. The console answers that depend on these facts are in `legal/content-rating-and-declarations.md` and `legal/data-safety-answer-sheet.md`. Account-side items (the form itself, products, the API access) are in `RELEASE_CHECKLIST.md`.

## App identity

| Fact | Value | Where |
|---|---|---|
| Package | `com.aistudio.ayer.live` | `app/build.gradle.kts:146` |
| Target API | 36 | `app/build.gradle.kts:148` |
| Compile API | 36, minor 1 | `app/build.gradle.kts:143` |
| Minimum API | 24 (Android 7.0) | `app/build.gradle.kts:147` |
| Version name | 1.0.0 | `app/build.gradle.kts:135-138` |
| Version code | 1000000, derived as major × 1,000,000 + minor × 1,000 + patch | `app/build.gradle.kts:139` |

## Permissions and why each exists

| Permission | Why | Console declaration |
|---|---|---|
| `INTERNET`, `ACCESS_NETWORK_STATE` | Talk to our server and Firebase | none |
| `CAMERA` | Video calls and live streams. Declared optional hardware: `uses-feature camera required="false"` | runtime request only |
| `RECORD_AUDIO` | Calls and voice notes | runtime request only |
| `MODIFY_AUDIO_SETTINGS` | Route call audio to the earpiece, speaker or headset | none |
| `WAKE_LOCK` | Hold the CPU during a call, and only while that option is on | none |
| `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MICROPHONE`, `FOREGROUND_SERVICE_CAMERA` | Keep a call, and a live broadcast, running when the app is not in front. Two services, both typed microphone and camera | **yes**: one declaration per service, see `legal/content-rating-and-declarations.md` section 3 |
| `POST_NOTIFICATIONS` | Incoming call and message alerts | runtime request |
| `USE_FULL_SCREEN_INTENT` | Ring an incoming call on a locked screen. Play grants this to calling apps that declare it | **yes**: the full-screen intent core functionality declaration, "calling" |
| `VIBRATE` | Ring and alerts | none |

No location, contacts, SMS, call log, phone state, storage, calendar, health or Bluetooth permission is declared. `BLUETOOTH_CONNECT` was removed in #568 and is not in the manifest.

## Foreground services

Both services are `exported="false"` and both declare `foregroundServiceType="microphone|camera"`.

| Service | When it runs | Notification | Line |
|---|---|---|---|
| `CallForegroundService` | Only during an active one-to-one call. Adds the camera type only for a video call | "Video call in progress" or "Voice call in progress", with **End call** and tap to return | `app/src/main/AndroidManifest.xml:84`, `FOREGROUND_SERVICE_TYPE_CAMERA` at `app/src/main/java/com/example/calls/CallForegroundService.kt:131` |
| `StreamForegroundService` | Only while the user is broadcasting, and only when the server-side switch for it is on | "You are live on HUH", with **Stop broadcast**, which takes the same path as the stop button | `app/src/main/AndroidManifest.xml:88`, `FOREGROUND_SERVICE_TYPE_CAMERA` at `app/src/main/java/com/example/calls/StreamForegroundService.kt:95` |

The earlier version of this file described one service. There are two.

## Exported components

`MainActivity` (launcher) is the only exported component. The incoming-call action receiver, both foreground services and the messaging service are not exported.

## Backup

`allowBackup="false"`, with `backup_rules.xml` and `data_extraction_rules.xml` present. The app does not back itself up to the cloud.

## SDKs in the release build

Firebase (Authentication, Firestore, Storage, Cloud Messaging, Crashlytics, App Check with Play Integrity, AI Logic, Google Analytics for Firebase), Google credentials and Google ID sign-in, Google Play Billing, Google Play In-App Review, LiveKit and WebRTC, Room, Retrofit and OkHttp with Moshi, Coil, Lottie, Media3, ZXing. No advertising SDK. Google Analytics for Firebase is in the build for product analytics, with collection off by default and a switch in privacy settings (`docs/PRODUCT_ANALYTICS.md`); Crashlytics is still the only crash reporter. The location SDK line is commented out at `app/build.gradle.kts:364`.

## Play Billing

Coins are consumable products bought through Play Billing. The server verifies every purchase with Google and credits from its own catalog, never from the client. A monthly subscription exists in the code and ships off until the product is created in the console. There are no withdrawals.

## Account deletion

| Fact | Value | Where |
|---|---|---|
| In-app path | Profile, then Account preferences, then **Delete account and all data permanently**, then confirm, then sign in with Google again | `app/src/main/java/com/example/ui/screens/UserProfileScreen.kt:848`, `app/src/main/res/values-en/strings.xml:850-856` |
| Server route | `DELETE /api/account`: closes the account, deletes the Firebase sign-in record, revokes sessions, deletes the user's content, anonymises the database row | `backend/src/routes/account.js:19-24` |
| What it deletes | messages and their media, streams, calls, reports, unlocks, friends on both sides, private settings, blocks, badges, activity, the age declaration, unsold paid media | `backend/src/contentRetention.js:34`, `backend/src/accountDocuments.js:16`, `backend/src/friendCleanup.js:12`, `backend/src/paidMediaRetention.js` |
| What it keeps | purchase and ledger records 5 years, call records 12 months, stream rows 12 months, moderation results 180 days, a stream chat under an open report, media a buyer paid for, backups 14 days | `backend/src/retentionPurge.js:54`, `deploy/backup.sh:21` |
| Deletion URL for the console | `[[DOMAIN]]` plus the page in `legal/account-deletion-page.md` | not hosted yet: there is no domain |

## Feature switches at submission time

All of these default to off and are set in the deployment environment (`backend/src/server.js:174-187`): `PAYOUTS_ENABLED`, `AGENCIES_ENABLED`, `PAID_MEDIA_ENABLED`, `PAID_VIDEO_ENABLED`, `PAID_MEDIA_TAKEDOWN_REFUND_ENABLED`, `MISSION_REWARDS_ENABLED`, `SUBSCRIPTIONS_ENABLED`, `OFFLINE_WRITE_QUEUE_ENABLED`, `ADMIN_LIVE_HOST_PICKER_ENABLED`. The Data safety answers assume they stay off; `legal/data-safety-answer-sheet.md` section 4 says what changes if one is turned on.

## Audience, ads and content

18 and over only, no ads, user-generated content with report and block, live video, in-app purchases. See `legal/content-rating-and-declarations.md`.
