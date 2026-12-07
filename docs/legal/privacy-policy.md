# HUH Privacy Policy (DRAFT for the owner's review)

> **Draft, not published, not legal advice.** Fill every `[[PLACEHOLDER]]` and have a lawyer in your jurisdiction check it before it goes live. The bracketed `[evidence: ...]` notes name the file or route that supports each claim. They are for the owner's checking and must be stripped from the published copy.

Last updated: `[[DATE]]`
Operator: `[[LEGAL ENTITY NAME]]`, `[[REGISTERED ADDRESS]]`
Privacy contact: `[[PRIVACY EMAIL]]`
Website: `[[DOMAIN]]`
Governing law and courts: `[[JURISDICTION]]`

## 1. What HUH is
HUH is a mobile app for adults (18 and over) with live streams, one-to-one chat, voice and video calls, matching, gifts and an in-app coin balance. [evidence: `docs/AGE_VERIFICATION.md`, `backend/src/server.js` `requireAgeVerified` on money and match routes]

## 2. What we collect

| Data | Where it comes from | Why we use it | Evidence |
|---|---|---|---|
| Name, email, profile photo, account id | Google sign-in through Firebase Authentication | Create and secure the account, show your profile | `LoginScreen.kt`, `AuthExtensions.kt`, `users` table in `backend/migrations/001_initial_schema.sql` |
| Date of birth, gender, country | You | Enforce the 18+ rule and matching choices | `users.dob`, `users.gender`, `users.country` (same migration) |
| Bio, profile settings (who can see you, who can message you) | You | Your profile and privacy choices | `users.bio`, `profile_visibility`, `direct_message_permission` |
| Age declaration and the time you accepted the terms and this policy | You | Prove the 18+ declaration and consent | `POST /api/age-verification/submit`, `users.accepted_terms_at`, `accepted_privacy_at` |
| Private messages, images and voice notes you send | You | Deliver them to the person you sent them to | Firestore `private_chats/{chatId}/messages`, Storage `private_chats/` (`FirestoreChatService.kt`, `StorageMediaHelper.kt`) |
| Paid images and videos you sell | You | Sell them to a buyer who pays | Storage `paid_media/`, `delivered_paid/` (`backend/src/paidMediaDelivery.js`, `routes/wallet.js`) |
| Stream chat and gifts in live streams | You | Show the chat, deliver gifts | `streams` documents, `gift_events` table |
| One still frame of your own camera every 45 seconds while you stream | The app, while you are live | Check the stream against the rules and end it if it breaks them | `StreamModerationSampler.kt` (`intervalMs = 45_000`), `POST /api/moderation/samples` |
| Call records: who called whom, start time, duration, how it ended, estimated cost | The app and the call server | Show call history, bill call minutes, handle abuse reports | `call_sessions`, `call_completions` tables, `backend/src/callEngine.js` |
| Call audio and video | Carried live by LiveKit | Make the call work. We do not record calls | `CallLiveKitEngine.kt`; no recording code exists in `backend/src` |
| Coin balance, purchases, gifts, spends, refunds | Google Play Billing and our server | Run the coin balance, keep accounting records | `wallet_accounts`, `ledger_entries`, `iap_transactions` tables, `PlayBillingManager.kt` |
| Reports and blocks you make, and reports about you | You and other users | Safety and moderation | `moderation_reports`, `user_blocks` tables |
| Device identifiers: push token, App Check token, a hashed device id | Your device | Send notifications, block abuse, limit one free daily claim per device | Firestore `users/{uid}/private_settings/notifications`, `AppCheckInterceptor`, `daily_device_claims`, `hashDeviceId` in `ledgerStore.js` |
| Network address (IP) | Your connection to our servers | Rate limiting, security, server access logs | `backend/src/hardening.js:29-38`, `deploy/Caddyfile:18-21` (request log to standard output) |
| Crash reports and diagnostics (release builds) | Firebase Crashlytics | Find and fix crashes | `app/build.gradle.kts:244`, debug build turns it off in `app/src/debug/AndroidManifest.xml` |
| Text you ask to translate | You, when you tap translate | Produce the translation | `AiTranslationService.kt` (Firebase AI Logic, Google Gemini) |

We do **not** collect your precise or approximate location, contacts, SMS, calendar, health data, or files. The app declares no such permission. [evidence: `app/src/main/AndroidManifest.xml`, the location SDK line in `app/build.gradle.kts:261` is commented out]

If you were found to be under 18 when you declared your date of birth, we keep a record of that: a hashed device id, the date of birth you entered and the reason, so the same device cannot simply try again. [evidence: `underage_device_locks` table, `ledgerStore.js` around line 4949-4977]

We do **not** currently collect bank details or any payout information, because withdrawals are switched off. [evidence: `PAYOUTS_ENABLED=false` in `backend/.env.example:71`, `server.js:1126,1140` refuse payout routes while off] If withdrawals are ever offered, this policy must be updated first.

We do not use your data for advertising. We do not sell it. The app has no advertising SDK. [evidence: `app/build.gradle.kts`]

## 3. How we use it
- Run the app: accounts, profiles, matching, chat, streams, gifts, calls, notifications.
- Keep money correct: balances, purchases, gifts, call billing, refunds, fraud checks.
- Keep people safe: age checks, reports, blocks, moderation of streams and chats, suspension.
- Fix the app: crash reports.
- Meet legal duties: accounting and tax records.

## 4. Who can see your data

| Who | What they can see | Evidence |
|---|---|---|
| Other users | Your public profile (name, photo, bio, country, badges, level, whether you are live), your stream chat messages and gifts in a stream they watch, messages you send them | `profile_visibility`, `firestore.rules` |
| The person you chat with | The messages, images and voice notes you send them. Only the two people in a chat can read it | `firestore.rules` `private_chats` |
| Our administrators, by role | Super admins and moderation admins see reports, age declarations and moderation results. Finance admins see payment and billing records. Bank details are visible only to finance admins and each reveal is logged | `backend/src/authMiddleware.js` `ROLE_PERMISSION_MATRIX`, `PAYOUTS_IBAN_REVEAL` |
| Our service providers | See section 5 | |

## 5. Service providers we use

| Provider | What it handles | Evidence |
|---|---|---|
| Google Firebase: Authentication, Firestore, Storage, Cloud Messaging, Crashlytics, App Check | Sign-in, profiles, chats, media files, notifications, crash data, abuse prevention | `app/build.gradle.kts:226-254` |
| Google (Gemini through Firebase AI Logic) | The text of a message someone asks to translate. The message may be one they received from the other person in a private chat, so it can be their words, not the reader's | `ai/AiTranslationService.kt`, `PrivateChatScreen.kt` translate action |
| LiveKit | Call and stream audio and video in transit, room details needed to connect | `backend/src/livekitJwt.js`, `CallLiveKitEngine.kt` |
| Google Play | Purchases and subscriptions | `backend/src/playBillingVerifier.js` |
| Our moderation provider: `[[Google Cloud Vision / Sightengine / OpenAI, or "none, built-in check only"]]` | The still frames from live streams and the result | `backend/src/moderationService.js`, `docs/PROVIDER_SETUP.md`. In production the server refuses to start without a provider or an explicit local check |
| Our server hosting provider: `[[HOSTING PROVIDER AND REGION]]` | Our database and API | `deploy/`, `docker-compose` files |

These providers process data for us. We have not set up any advertising or analytics provider.

### Translating a message

When you tap translate on a message, that message's text is sent to Google Gemini through Firebase AI
Logic and the translation comes back. Two things follow from how the feature is built today, and this
policy states them plainly rather than leaving them implied:

- the message may have been written by the other person in the chat, so their words are sent even
  though they did not ask for a translation and are not told that it happened;
- there is no setting that turns this off. The only way to keep a message from being sent is not to
  tap translate.

Google processes that text as our service provider under its own terms for Firebase AI Logic. We do
not use it for advertising and we do not keep the translation beyond the message it belongs to.
`[[OWNER: confirm Google's retention for Firebase AI Logic and state it here]]`

## 6. Where it is stored and how it is protected
Account and content data is in Google Cloud (Firestore and Storage). Money, call, moderation and account records are in our own PostgreSQL database on `[[HOSTING PROVIDER AND REGION]]`. Traffic uses HTTPS and the app refuses plain HTTP in release builds. [evidence: `network_security_config.xml`, https-only checks in `app/src/main/java/com/example/calls/`] Paid images are withheld from the buyer until payment is settled. [evidence: `routes/wallet.js` unlock flow] The app does not back itself up to the cloud. [evidence: `AndroidManifest.xml` `allowBackup="false"`]

International transfers: Google and our hosting provider may process data in other countries. `[[OWNER: add the transfer wording your jurisdiction requires]]`

## 7. How long we keep it
Account data and content are kept while your account exists. The periods below are what the code is built to enforce. **Before publishing, confirm the purge job is switched on in production** (`RETENTION_PURGE_ENABLED`, see `docs/RETENTION.md`). It ships off.

| Record | Kept for | Evidence |
|---|---|---|
| Purchase, gift and ledger records | 5 years after your last transaction | `retentionPurge.js` `moneyRetentionYears` |
| Call records | 12 months after the call | `callRecordMonths` |
| Record of a finished stream | 12 months after it ends. Your total hours and views stay as totals | `streamRecordMonths`, `broadcaster_stats` |
| Moderation frames' results | 180 days, longer while a report about them is open | `moderationEvidenceDays`. The image itself is not stored, only labels, score, provider and action taken |
| A deleted account's database row | 30 days after deletion, if nothing else needs it | `softDeletedUserGraceDays` |
| Database backup | Up to 14 days after deletion | `[[CONFIRM: project backup setting, not in the repo]]` |

## 8. Deleting your account
Profile tab, then "Delete account", then confirm. You will be asked to sign in with Google again first, so a half-finished deletion cannot happen. [evidence: `UserProfileSettingsCards.kt:571`, `AccountDeletionReauth.kt`]

Deleted: your profile and sign-in, age declaration, blocks, friends list, push token, the messages you sent and the chat images and voice notes they point at, streams you hosted, calls you started, reports you filed, paid images nobody bought. [evidence: `DELETE /api/account` in `server.js:1097`, `contentRetention.js`, `paidMediaRetention.js`, `docs/account-deletion.md`]

Kept: purchase, gift and ledger records (5 years), call and stream records (12 months), moderation records, paid images a buyer already bought (the buyer's purchase), and a stream chat that is under an open report until the report closes. The other person in a match still sees an account called "deleted account". [evidence: `docs/account-deletion.md` section 4]

## 9. Your rights
You can see and edit your profile in the app, hide yourself, choose who can message you, block and report, and delete your account. For any other request about your data write to `[[PRIVACY EMAIL]]`. `[[OWNER: add the specific rights your jurisdiction gives, for example access, correction, portability, objection, and the authority people can complain to]]`

## 10. Children
HUH is for adults only. We ask for your date of birth, store it, and refuse anyone who enters an age under 18. Adults wait for review before they can spend or match. We do **not** collect an ID document or a selfie. A date of birth you type is a declaration and not proof, so we also rely on reports, blocks and admin bans. [evidence: `docs/AGE_VERIFICATION.md`, `server.js:1980`] If we learn an account belongs to a child, we close it.

## 11. Changes
If we change this policy in a way that matters we will tell you in the app before it applies.

## 12. Contact
`[[PRIVACY EMAIL]]`, `[[POSTAL ADDRESS]]`
