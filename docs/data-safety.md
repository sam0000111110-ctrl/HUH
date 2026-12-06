# Play Console: Data safety answers, matched to the code

This is the answer sheet for Play Console → App content → Data safety. It was derived from the app's code, not from the form's defaults. Re-check every row against the build you upload; if a feature is removed or added, this sheet changes with it.

Not legal advice.

## Security practices
- Data is encrypted in transit: HTTPS/TLS only, cleartext traffic disabled in `network_security_config.xml`.
- You provide a way to request deletion: in app (Profile → Delete account) and on the web page (`web/delete-account.html`). See `docs/account-deletion.md`.
- Deletion covers the types declared below: account and profile, chat messages the user sent, the chat images and voice notes those messages point at, streams, calls, reports, unlocks, and paid media nobody has bought. A stream chat under an open report is kept until the report closes. Purchase, gift and ledger records are kept for 5 years after the last transaction; call records for 12 months after the call; the record of a finished stream for 12 months, with the rank totals kept and the individual stream row removed; moderation evidence for 180 days, and longer while a report that depends on it is open. A database backup can hold the deleted rows for up to 14 days. `docs/account-deletion.md` lists every collection and field.
- Backups are disabled in the app (`allowBackup=false`, data extraction rules exclude the database and shared preferences).

## Data types

| Play category | Collected | Shared | Processed ephemerally | Required or optional | Purpose |
|---|---|---|---|---|---|
| Personal info → Name | Yes | Yes (Firebase) | No | Required | Account management, app functionality |
| Personal info → Email address | Yes | Yes (Firebase) | No | Required | Account management |
| Personal info → User IDs | Yes | Yes (Firebase) | No | Required | Account management, app functionality |
| Personal info → Other info (date of birth, gender, country) | Yes | Yes (Firebase) | No | Required (age gate) | Account management, safety |
| Photos and videos → Photos | Yes | Yes (Firebase) | No | Optional | App functionality (profile, chats) |
| Photos and videos → Videos | Yes, while you are live: one frame of your own camera every 45 s | Yes (the moderation provider) | No, we keep only the verdict | Required while live | Safety: detect a stream that breaks the rules and end it |
| Audio → Voice or sound recordings | Yes | Yes (Firebase) | No | Optional | App functionality (voice notes in chats) |
| Messages → In-app messages | Yes | Yes (Firebase, and Google's Gemini model when the user taps translate) | No | Optional | App functionality |
| Financial info → Purchase history | Yes | Yes (Google Play) | No | Optional | App functionality, accounting |
| App activity → Other in-app actions (friends, blocks, reports, gifts, stream chat) | Yes | Yes (Firebase) | No | Optional | App functionality, safety |
| App info and performance → Crash logs, diagnostics | Yes (release builds only) | Yes (Firebase Crashlytics) | No | Optional | Analytics, fixing crashes |
| Device or other IDs → Device or other IDs | Yes (FCM token, App Check token) | Yes (Firebase) | No | Required | Notifications, abuse prevention |

Audio and video during a call: carried by LiveKit, not recorded or stored by the app, so it is **processed ephemerally**, not collected. Declare it under "Audio → Voice or sound recordings" only if you later start recording calls.

Live-stream frames are the exception to that paragraph. While a user is live, the app takes one JPEG frame of that user's own camera every 45 seconds (`StreamModerationSampler.kt`, `intervalMs = 45_000`) and posts it to `POST /api/moderation/samples` (`AyerViewModelAdmin.kt`). The backend forwards the image to whichever provider is configured (`MODERATION_PROVIDER`, or the first key present among `GOOGLE_VISION_API_KEY`, `SIGHTENGINE_API_USER`/`_SECRET`, `OPENAI_API_KEY`); with no key the built-in local check runs and no image leaves the server. The image itself is not stored: `moderation_samples` keeps the labels, the risk score, the provider name and the action taken, not the bytes. Declare the frames as shared with the moderation provider, and name that provider in the listing once one is wired.

Not collected, do not declare: location (no location permission in the manifest), contacts, SMS or MMS, calendar, health and fitness, files and documents, web browsing history, installed apps.

## How each row was checked
- Permissions: `app/src/main/AndroidManifest.xml` (no location, contacts, SMS, storage, health or calendar permission is declared).
- SDKs: `app/build.gradle.kts` (Firebase Auth, Firestore, Storage, Messaging, Crashlytics, App Check with Play Integrity, Firebase AI Logic; no advertising or analytics SDK).
- Where data lands: the Firestore collection names in `FirestoreChatService.kt` and the Storage paths in `StorageMediaHelper.kt` (`private_chats/{chatId}/{uid}/{messageId}.ext`, plus `paid_media/` and `delivered_paid/` for paid images).
- What leaves the device: `BackendPlatformApi.kt` (the only HTTP surface) and `AiTranslationService.kt` (Gemini through Firebase AI Logic, called only when the user taps translate).
- Crash reports: the SDK is in every variant, but `app/src/debug/AndroidManifest.xml` sets `firebase_crashlytics_collection_enabled=false`, so nothing is uploaded from a debug build.

## Permissions and why they are asked
- `CAMERA`, `RECORD_AUDIO`: a video or voice call, and voice notes.
- `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MICROPHONE`, `FOREGROUND_SERVICE_CAMERA`: keep an active call alive when the app is in the background. Play requires the foreground service declaration to describe exactly this.
- `POST_NOTIFICATIONS`: incoming call and message alerts.
- `BLUETOOTH_CONNECT`: route call audio to a headset.
- `WAKE_LOCK`, `VIBRATE`, `MODIFY_AUDIO_SETTINGS`, `INTERNET`, `ACCESS_NETWORK_STATE`: calls and networking.

## Other App content answers
- **Target audience:** 18+ only. The app has age gating and adult content; do not opt in to the child-directed or mixed-audience settings.
- **Content rating questionnaire:** user-generated content, live video streaming, in-app chat, in-app purchases, and the ability to share images. Answer honestly; the rating follows from it.
- **UGC policy:** in-app reporting and blocking exist (`reports`, `blocks` collections) and streams have host moderation (kick, block). The listing must name a moderation contact.
- **Privacy policy URL:** the published version of `docs/privacy-policy.md`.
- **Account deletion URL:** the published version of `docs/account-deletion.md`.
- **Ads:** none. There is no advertising SDK in the build.
