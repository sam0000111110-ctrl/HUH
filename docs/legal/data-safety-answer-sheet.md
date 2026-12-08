# Play Console: Data safety answers

Status: **draft for the owner's review. Not legal advice.** Read from the code on `main` at `a78350e`, then checked again against the exact behaviour named in each row. Re-check against the build you upload: if a feature changes, this sheet changes.

Play's own definitions used here are from `https://support.google.com/googleplay/android-developer/answer/10787469` (fetched 8 Dec 2026):
- **Collect** means transmitting data off the device, including by an SDK.
- **Ephemeral** processing is data held only in memory for one request; it must still be entered in the form, but is not shown on the listing.
- Transfers to a **service provider** acting on the developer's instructions are **not** "sharing". A user-initiated transfer the user expects, such as paying through Google Play, is also not sharing.
- **Optional** means the user can use the app without providing it or can opt out. **Required** means the app's main function needs it.
- Data processed only on the device is out of scope.

## 1. Overview answers

| Question | Answer | Why |
|---|---|---|
| Does your app collect or share any of the required user data types? | **Yes** | sections 2 and 3 |
| Is all of the user data collected by your app encrypted in transit? | **Yes** | HTTPS only; cleartext is refused app-wide (`app/src/main/res/xml/network_security_config.xml:3`) |
| Do you provide a way for users to request that their data is deleted? | **Yes** | in app, and by the deletion page once `[[DOMAIN]]` exists |
| Delete account URL | `[[DOMAIN]]` + the page in `account-deletion-page.md` | the domain does not exist yet: owner fact |
| Have you committed to follow the Play Families Policy? | **No** | 18+ only |
| Independent security review | **No** | none has been done |
| Account creation | Google sign-in through Firebase Authentication | no other method exists |

## 2. Data types: collected

Columns match the form's questions in the order it asks them.

| Play category | Type | Collected | Shared | Ephemeral | Required or optional | Purposes |
|---|---|---|---|---|---|---|
| Personal info | Name | Yes | No | No | Required | App functionality, Account management |
| Personal info | Email address | Yes | No | No | Required | Account management, App functionality |
| Personal info | User IDs | Yes | No | No | Required | App functionality, Account management |
| Personal info | Phone number | Yes | No | No | Optional | Account management |
| Personal info | Other info (date of birth, gender, country) | Yes | No | No | Required (gender and country are optional fields) | Account management, Fraud prevention, security and compliance |
| Financial info | Purchase history | Yes | No | No | Optional | App functionality, Account management |
| Financial info | User payment info | **No** while withdrawals are off | n/a | n/a | n/a | see section 4 |
| Messages | Other in-app messages | Yes | No | No | Optional | App functionality |
| Photos and videos | Photos | Yes | No | No | Optional | App functionality |
| Photos and videos | Videos | Yes | No (service provider) | No | Required (the live frames; paid video is optional and off) | Fraud prevention, security and compliance; App functionality |
| Audio files | Voice or sound recordings | Yes | No | No | Optional | App functionality |
| App activity | Other user-generated content | Yes | No | No | Optional | App functionality, Fraud prevention, security and compliance |
| App activity | Other actions | Yes | No | No | Optional | App functionality, Fraud prevention, security and compliance |
| App info and performance | Crash logs | Yes | No | No | Optional | Analytics |
| Device or other IDs | Device or other IDs | Yes | No | No | Required | App functionality, Fraud prevention, security and compliance |

Where a type is part required and part optional, the answer is Required and the row says which part is optional: Play asks one answer per type, and the required use decides it.

What each row is, in the app:

- **Name, email, user ID**: from Google sign-in. The name and profile photo are on the readable profile; email and date of birth are kept in a private document only the account and administrators can read.
- **Phone number**: typed by the user in the profile, optional, stored on our server, cleared when the account is deleted, never shown on the public profile.
- **Other info**: date of birth and the 18+ declaration (required to use the app), gender and country (optional profile fields).
- **Purchase history**: coins bought through Google Play, gifts, spends, refunds, and the ledger behind them.
- **Other in-app messages**: private chat text, stream chat, message text sent to Google Gemini for translation when the user asks for it or while automatic translation is on (on by default in match chats, switchable).
- **Photos**: chat images, paid images, and the profile photo taken from the Google account.
- **Videos**: one frame of the broadcaster's own camera every 45 seconds while streaming, after an in-app notice the broadcaster must accept; and paid videos where that feature is on.
- **Voice recordings**: voice notes sent in chat. Call audio is not a recording and is covered in section 3.
- **Other user-generated content**: bio, stream chat messages, gifts.
- **Other actions**: matches, calls and who called whom, blocks, reports, unlocks.
- **Crash logs**: Crashlytics, release builds only.
- **Device or other IDs**: push token, app-integrity token, and a hashed device identifier used for the daily free-coin limit and the under-18 device lock.

## 3. Data types: processed but not stored

| Play category | Type | Collected | Shared | Ephemeral | Required or optional | Purposes |
|---|---|---|---|---|---|---|
| Audio files | Voice or sound recordings (call audio) | Yes | No (service provider: LiveKit) | **Yes** | Required for calls | App functionality |
| Photos and videos | Videos (call and stream video) | Yes | No (service provider: LiveKit) | **Yes** | Required for calls and streams | App functionality |

LiveKit carries the media between the people in the call or stream. Nothing in the backend records it and no recording feature exists.

## 4. Rows that change if a switched-off feature is turned on

Every feature below ships off, and the answers above assume they stay off for the build you upload.

| Feature | Default | What changes in this form |
|---|---|---|
| Withdrawals (`PAYOUTS_ENABLED`) | off | **User payment info becomes collected**: the route stores account holder name, bank name and IBAN/account number |
| Paid media (`PAID_MEDIA_ENABLED`) | off | Photos and Videos rows become Required for sellers, and Videos for buyers |
| Paid video (`PAID_VIDEO_ENABLED`) | off | as above |
| Daily missions (`MISSION_REWARDS_ENABLED`) | off | no change to data types |
| VIP subscription (`SUBSCRIPTIONS_ENABLED`) | off | Purchase history gains a subscription; no new type |
| Agencies (`AGENCIES_ENABLED`) | off | no change to data types |

## 5. Where the code cannot settle the answer

These are open questions, not guesses. Each one changes an answer above if it goes the other way.

1. **Does the moderation provider keep the frame, or use it for anything of its own?** The backend can send the frame to Google Cloud Vision, Sightengine or OpenAI, chosen by `MODERATION_PROVIDER`. If the provider keeps frames or trains on them, the Videos row becomes **Shared: Yes**. Read that provider's retention terms before filing, and record the answer here.
2. **Does Google keep the message text sent for translation?** Firebase AI Logic calls Gemini in the cloud. If Google retains it beyond the request, the Messages row loses "Ephemeral" (it is already declared as collected).
3. **How long are Firestore and Cloud Storage backups kept?** The 14-day figure in the policy and the deletion page comes from our own Postgres dump script. Firestore's backup and point-in-time-recovery settings are a project setting that is not in the repository.
4. **Is the IP address used to infer location?** Nothing in the code does this today; the address is used for rate limiting and written to the request log. If the operator ever uses the log for anything location-like, Play requires Approximate location to be declared.
5. **Is the Firebase sign-in record erased on deletion?** **Decided: yes, it is erased.** Deleting an account deletes the Firebase Authentication user as well as the profile, the content and the database row, so nothing that can sign in survives. The pages state that. Status: at `a78350e` the route still disables the record and revokes its sessions, and no call deletes a Firebase user exists yet. The answer above becomes true when that change lands, not before, so check the route before the form is submitted.
6. **Does the user's custom avatar leave the device?** It does not: the picked image stays in the app's local database. The only profile photo that leaves the device is the Google account photo URL.

## 6. Do not declare

Precise or approximate location (no location permission and no geolocation code), contacts, SMS or MMS, calendar, health and fitness, files and documents, web browsing history, installed apps, advertising ID, ID documents or selfies, and, while withdrawals stay off, bank details.

## 7. The rest of App content

- **Target audience**: 18 and over. Do not opt into child-directed or mixed audiences.
- **Ads**: none.
- **User-generated content**: yes. Report and block exist in the app, moderators act on reports, and live streams are checked automatically. The listing needs a moderation contact: `[[SUPPORT EMAIL]]`.
- **Financial features**: coins bought through Google Play and an optional subscription, both off unless switched on. No withdrawals, no loans, no crypto.
- **Gambling**: none. Coins buy features and gifts; nothing in the app is decided by chance.
- **Permissions and foreground services**: see `PLAY_CONSOLE_FACTS.md` and `content-rating-and-declarations.md`.
