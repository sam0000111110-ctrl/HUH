# Play Console: Data safety answers, matched to the code

This is the answer sheet for Play Console → App content → Data safety. It was derived from the app's code, not from the form's defaults. Re-check every row against the build you upload; if a feature is removed or added, this sheet changes with it.

Not legal advice.

## Security practices
- Data is encrypted in transit: HTTPS/TLS only, cleartext traffic disabled in `network_security_config.xml`.
- You provide a way to request deletion: in app (Profile → Delete account) and on the web page (`web/delete-account.html`). See `docs/account-deletion.md`.
- Deletion covers only what `docs/account-deletion.md` lists. Chat messages, chat media and stream records are not deleted today (gap G4 there), so the "data deletion" answers below are only correct once that gap closes or the retention is declared.
- Backups are disabled in the app (`allowBackup=false`, data extraction rules exclude the database and shared preferences).

## Data types

| Play category | Collected | Shared | Processed ephemerally | Required or optional | Purpose |
|---|---|---|---|---|---|
| Personal info → Name | Yes | Yes (Firebase) | No | Required | Account management, app functionality |
| Personal info → Email address | Yes | Yes (Firebase) | No | Required | Account management |
| Personal info → User IDs | Yes | Yes (Firebase) | No | Required | Account management, app functionality |
| Personal info → Other info (date of birth, gender, country) | Yes | Yes (Firebase) | No | Required (age gate) | Account management, safety |
| Photos and videos → Photos | Yes | Yes (Firebase) | No | Optional | App functionality (profile, chats) |
| Audio → Voice or sound recordings | Yes | Yes (Firebase) | No | Optional | App functionality (voice notes in chats) |
| Messages → In-app messages | Yes | Yes (Firebase, and Google's Gemini model when the user taps translate) | No | Optional | App functionality |
| Financial info → Purchase history | Yes | Yes (Google Play) | No | Optional | App functionality, accounting |
| App activity → Other in-app actions (friends, blocks, reports, gifts, stream chat) | Yes | Yes (Firebase) | No | Optional | App functionality, safety |
| App info and performance → Crash logs, diagnostics | Yes (release builds only) | Yes (Firebase Crashlytics) | No | Optional | Analytics, fixing crashes |
| Device or other IDs → Device or other IDs | Yes (FCM token, App Check token) | Yes (Firebase) | No | Required | Notifications, abuse prevention |

Audio and video during a call: carried by LiveKit, not recorded or stored by the app, so it is **processed ephemerally**, not collected. Declare it under "Audio → Voice or sound recordings" only if you later start recording calls.

Not collected, do not declare: location (no location permission in the manifest), contacts, SMS or MMS, calendar, health and fitness, files and documents, web browsing history, installed apps.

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
