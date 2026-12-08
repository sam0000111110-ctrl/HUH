# Play Data Safety answer sheet (DRAFT for the owner)

> **Draft, not legal advice.** For Play Console, App content, Data safety. Every row names the code that shows the app does it. Re-check against the exact build you upload. If a feature changes, this sheet changes. Several answers depend on the owner's choices, marked `[[DECISION]]`.

**Re-verified against main at `92d6980`.** The answers that can drift were checked again rather than assumed: payouts are off by default (`server.js:165`), the stream sampler takes one frame every 45 seconds (`StreamModerationSampler.kt:37`), automatic translation is on by default (`TranslationNotice.kt:54`), cleartext HTTP is refused app-wide (`res/xml/network_security_config.xml:3`), and the under-18 device lock exists and stores a device hash with the submitted date of birth (`ledgerStore.js:5688`, `:5716`).

Play's own rules used here (fetched `https://support.google.com/googleplay/android-developer/answer/10787469`):
- Transfers to a **service provider** that processes data on your behalf and on your instructions do not have to be declared as **sharing**.
- **Ephemeral** processing means only held in memory for the one request, never stored.
- A deletion request mechanism can be an in-app feature, and you may keep some data for legal or abuse reasons and still tick the box.

## 1. Section answers

| Question | Answer | Evidence |
|---|---|---|
| Does the app collect or share user data? | Yes | below |
| Is all collected data encrypted in transit? | Yes | `network_security_config.xml` (no cleartext), https-only checks in `app/src/main/java/com/example/calls/` |
| Can users request deletion? | Yes, in app and by URL | `UserProfileSettingsCards.kt:571`, `docs/legal/account-deletion-page.md` |
| Delete account URL | `https://[[DOMAIN]]/delete-account` | needs hosting |
| Independent security review | No | none exists |
| Committed to Play Families Policy | No. 18+ app | `docs/AGE_VERIFICATION.md` |
| Account creation methods | Google sign-in (OAuth) | `LoginScreen.kt` |

## 2. Data types

"Shared" below follows Play's service-provider exception. Firebase, LiveKit, our hosting provider and the moderation provider act only on our instructions. Google Play receives purchase data because you buy through it, which is a user-initiated transfer. Choose the more cautious "Yes" instead if your lawyer prefers. `[[DECISION]]`

| Play category | Collected | Shared | Ephemeral | Required | Purpose | Evidence |
|---|---|---|---|---|---|---|
| Personal info: Name | Yes | No | No | Required | Account management, App functionality | Firebase Auth profile, `users.display_name` |
| Personal info: Email address | Yes | No | No | Required | Account management | `users.email` |
| Personal info: User IDs | Yes | No | No | Required | Account management, App functionality | `users.uid` |
| Personal info: Other info (date of birth, gender, country) | Yes | No | No | Required | Account management, Fraud prevention and security | `users.dob`, `gender`, `country`, `POST /api/age-verification/submit` |
| Photos and videos: Photos | Yes | No | No | Optional | App functionality | profile photo, chat and paid images, Storage `private_chats/`, `paid_media/` |
| Photos and videos: Videos | Yes: one still frame of the broadcaster's own camera every 45 seconds while live (`StreamModerationSampler.kt:37`), and paid videos | No (service provider) `[[DECISION: see section 3]]` | The frame: the server keeps labels and score, not the image. Paid videos: not ephemeral | Frames: required while live. Paid video: optional | Fraud prevention and security (frames), App functionality (paid video) | `StreamModerationSampler.kt` `intervalMs = 45_000`, `moderationService.js`, `paidVideo.js` |
| Audio: Voice or sound recordings | Yes: voice notes in chats | No | No | Optional | App functionality | `FirestoreChatService.kt` `voiceFilePath`, Storage `private_chats/` |
| Messages: Other in-app messages | Yes | No | No | Optional | App functionality | Firestore `private_chats/{chatId}/messages`, stream chat |
| Messages: translated text | Text sent to Google Gemini to be translated. Two paths: a message the user taps translate on, and - while translation is switched on, which it is by default - the messages both people send in a match chat, translated automatically | No (service provider) | Yes, if Google does not keep it. `[[CONFIRM against Google's Firebase AI Logic terms]]` | Optional; the switch is on by default and is in the app's preferences | App functionality | `AiTranslationService.kt`, `_isTranslationEnabled` in `AyerViewModel.kt`, the switch in `ProfileScreen.kt`, the notice in `ui/screens/TranslationNotice.kt` |
| Financial info: Purchase history | Yes | No | No | Optional | App functionality, Account management | `iap_transactions`, `ledger_entries`, `PlayBillingManager.kt` |
| Financial info: Payment info | **No while payouts stay off** (cards never reach the app or server - Google Play takes the payment; no bank details are held until a host requests a payout) | n/a | n/a | n/a | n/a | `server.js:165` (`PAYOUTS_ENABLED`, default false), `playBillingVerifier.js`. **If payouts are switched on this row changes**: `server.js:1293-1295` then stores bank account holder, bank name and account/IBAN |
| App activity: In-app actions (friends, blocks, reports, gifts, matches, calls: who and when) | Yes | No | No | Optional | App functionality, Fraud prevention and security | `user_blocks`, `moderation_reports`, `gift_events`, `call_completions` |
| App info and performance: Crash logs, Diagnostics | Yes (release builds) | No (service provider) | No | Optional | Analytics (stability) | `app/build.gradle.kts:244`, debug off in `app/src/debug/AndroidManifest.xml` |
| Device or other IDs | Yes: push token, App Check token, a hashed device id | No | No | Required | App functionality, Fraud prevention and security | FCM token in `users/{uid}/private_settings/notifications`, `AppCheckInterceptor`, `daily_device_claims`, `underage_device_locks` |
| Calls: audio and video during a call | Carried by LiveKit, not recorded | No (service provider) | Yes | Required for calls | App functionality | `CallLiveKitEngine.kt`, no recording code in `backend/src` |

IP address is not a separate Play type. We use it for rate limiting and it is in the proxy request log (`backend/src/hardening.js:29-38`, `deploy/Caddyfile:18-21`). It is covered by the logs line in the Privacy Policy. `[[OWNER: if your host keeps these logs, state how long]]`

## 3. Choices only the owner can make
1. **Moderation provider.** The frame-sharing answer depends on which provider is wired and its retention terms (`docs/PROVIDER_SETUP.md`). With the built-in local check only, no image leaves the server. Before the console form is filed, confirm the provider and read its data-retention page. If the provider keeps frames or uses them for its own purposes, declare **Shared: Yes** for Videos.
2. **Service-provider reading.** The answers above use Play's service-provider exception. A more cautious form says "Shared: Yes (Firebase, LiveKit)". Either is defensible, pick one and keep the privacy policy the same.
3. **The broadcaster is not told about moderation sampling.** Frames leave the app to our server and can reach a third-party moderation provider, and nothing in the go-live flow says so. Play's user-generated-content rules expect users to know how their content is moderated; the fix is a one-line disclosure before going live, whose wording is prepared and waiting on the owner's decision. Declaring the collection is correct either way - this is about the notice, not the form.
4. **Under-18 device record.** `underage_device_locks` stores a hashed device id and the date of birth entered. Declared inside "Other info" and "Device IDs". It has no deletion period in the code.

## 4. Not collected, do not declare
Location (no permission, `app/src/main/AndroidManifest.xml`; location SDK commented out at `app/build.gradle.kts:261`), contacts, SMS, calendar, health and fitness, files and documents, web browsing history, installed apps, advertising ID, ID document images, selfies. [evidence: `docs/AGE_VERIFICATION.md`, manifest]

## 5. Other App content answers
- **Target audience:** 18 and over only. Do not opt into child-directed or mixed audiences.
- **Ads:** none.
- **User-generated content:** yes. In-app report and block exist (`moderation_reports`, `user_blocks`), and moderators act on reports. The listing needs a moderation contact `[[SUPPORT EMAIL]]`.
- **Permissions and why:** CAMERA and RECORD_AUDIO for calls and voice notes. FOREGROUND_SERVICE_MICROPHONE and FOREGROUND_SERVICE_CAMERA keep a call alive in the background. POST_NOTIFICATIONS for calls and messages. BLUETOOTH_CONNECT for headsets. USE_FULL_SCREEN_INTENT for incoming-call screens, which Play needs justified in the console as a calling app. `app/src/main/AndroidManifest.xml:5-16`
- **Financial features:** coins and an optional subscription bought through Google Play billing. No withdrawals, no loans, no crypto.
- **Gambling:** none. Coins buy features and gifts, not chance.
