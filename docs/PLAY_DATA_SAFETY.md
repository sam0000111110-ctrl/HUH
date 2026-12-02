# Play Data safety: draft answers

Draft derived from the code (Firestore collections, permissions, SDKs). Not legal advice. Check every row against the real behavior of the build you ship and the final privacy policy before submitting.

## Data handling summary
- Data is encrypted in transit (HTTPS/TLS only, cleartext disabled in `network_security_config.xml`).
- Users can request deletion in the app (profile screen) and on the web page `web/delete-account.html`. The app calls the backend `DELETE` account endpoint, deletes the user's Firestore data, then deletes the Firebase Auth account.
- Backups are disabled (`allowBackup=false`, data extraction rules exclude database and shared prefs).

## Data collected (all linked to the user, none used for advertising)
| Play category | What | Source in code | Purpose | Shared with third parties |
|---|---|---|---|---|
| Personal info: name, email, user IDs | Profile, Firebase Auth uid, email | `users` collection, Firebase Auth | Account, app functionality | Firebase/Google (processor) |
| Personal info: other (date of birth, gender, country if present) | Profile fields, age check | `users`, `age_verifications` | Age gating, safety | Firebase/Google; ID-check provider once wired |
| Photos and videos | Profile images, chat images | `MediaImageHelper`, chats | App functionality | Firebase/Google |
| Audio / video (live) | Call media streams | LiveKit calls | App functionality | LiveKit (processor). Not stored by the app |
| Messages: in-app messages | Chat, stream messages | `matches`, `private_chats`, `streams` | App functionality | Firebase/Google. Text may go to Firebase AI (Gemini) for translation when the user uses it |
| Financial info: purchase history | Coins and billing | Play Billing, backend ledger | Purchases, accounting | Google Play |
| App activity: in-app interactions | Friends, blocks, reports, activity | `friends`, `blocks`, `reports`, `activity` | Functionality, safety | Firebase/Google |
| App info and performance: crash logs, diagnostics | Crashlytics (release builds) | Crashlytics | Analytics, stability | Firebase/Google |
| Device or other IDs | FCM token, App Check token | Messaging, App Check | Notifications, abuse prevention | Firebase/Google |

Not collected by the code: precise or approximate location, contacts, SMS, calendar, health, files and docs, web browsing history. Verify when location or camera-roll features are added.

## Permissions declared and why
- CAMERA, RECORD_AUDIO: calls. FOREGROUND_SERVICE (microphone, camera): ongoing call. 
- POST_NOTIFICATIONS: call and message alerts. BLUETOOTH_CONNECT: headset audio. WAKE_LOCK, VIBRATE, MODIFY_AUDIO_SETTINGS: calls.
- Play needs a foreground service declaration for the microphone and camera types: describe it as an active 1-on-1 call kept alive while the app is in the background.

## Other Play Console items (human)
- Content rating questionnaire (user-generated content, live video, chat, in-app purchases).
- UGC policy: in-app reporting and blocking exist (`reports`, `blocks`); moderation contact must be in the listing.
- Privacy policy URL (hosted `web/privacy.html`, after the placeholders are filled) and account deletion URL (`web/delete-account.html`).
- Target audience 18+ if age gating stays; declare it.
