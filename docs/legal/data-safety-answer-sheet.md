# Play Console: Data safety answers

Status: **draft for the owner's review. Not legal advice.** Read from the code on `main` at `903c4704` (10 Dec 2026), then checked again against the exact behaviour named in each row. The Location and App interactions rows and the Analytics purpose on the Device or other IDs row were added on 19 Dec 2026 with the product-analytics disclosure (`docs/PRODUCT_ANALYTICS.md`), and they are the three deltas that disclosure needs. Every category the form asks about is answered here: a data type that is not in the table in section 2 or section 3 is named in section 6 as not collected, and a type whose answer changes when a switched-off feature is turned on is in section 4. The sheet was first written against `a606fe5`; that anchor was already stale when it was written (about thirty of the citations in `evidence-notes.md` were wrong at `a606fe5` itself), so re-check by the symbol each row names, not by the line number. Re-check against the build you upload: if a feature changes, this sheet changes. **Do not submit the form while any Shared cell says Conditional.**

Play's own definitions used here are from `https://support.google.com/googleplay/android-developer/answer/10787469` (fetched 8 Dec 2026):
- **Collect** means transmitting data off the device, including by an SDK.
- **Ephemeral** processing is data held only in memory for one request; it must still be entered in the form, but is not shown on the listing.
- Transfers to a **service provider** acting on the developer's instructions are **not** "sharing". A user-initiated transfer the user expects, such as paying through Google Play, is also not sharing.
- **Optional** means the user can use the app without providing it or can opt out. **Required** means the app's main function needs it.
- Data processed only on the device is out of scope.

## 0. Three things the form treats differently

The form asks about collection and about sharing, and they are not the same question. Keeping them apart is what decides the Shared column.

| Question | What it means here | Where it is disclosed |
|---|---|---|
| What leaves the device | Any data the app sends off the device, including data sent to a company that handles it for us. This is the **Collected** column. It does not change because a provider handles the data on our behalf | privacy policy section 5, and the in-app notice for stream frames |
| What a processor handles for us | Google Firebase, LiveKit, the hosting provider and whichever moderation provider is chosen receive data and act on our instructions | privacy policy section 5, and the in-app notice |
| What Play counts as sharing | A transfer to a third party. Play exempts a transfer to a **service provider** that processes the data on the developer's behalf and on the developer's instructions | this sheet's **Shared** column |

Play's own words, from the guide cited above: transfers that "do not need to be disclosed as 'sharing'" include "Service providers. Transferring user data to a 'service provider' that processes it on behalf of the developer", and a service provider "means an entity that processes user data on behalf of the developer and based on the developer's instructions". The same page says an SDK provider "building advertising profiles across multiple customers based on your app data ... would not be considered 'service provider' activity" and would have to be disclosed as sharing.

So the Shared column is a question about each recipient's role, and a role is read off that recipient's own terms, not off the code. Where the terms have not been read, the cell says **Conditional** and names what would settle it. A Conditional cell is not an answer, and the form is not submitted while one is there. The privacy policy's list of who receives data, and the in-app notice, are not governed by this exemption: they stay as written either way. Two of those roles are now read from the providers' own published terms on 8 Dec 2026, with the quoted sentences in `evidence-notes.md`: LiveKit's and Google's. The moderation provider's is not, because the code supports three of them and which one production runs is a deployment fact, not a code fact (section 5, item 1).

## 1. Overview answers

| Question | Answer | Why |
|---|---|---|
| Does your app collect or share any of the required user data types? | **Yes** | sections 2 and 3 |
| Is all of the user data collected by your app encrypted in transit? | **Yes** | HTTPS only; cleartext is refused app-wide (`app/src/main/res/xml/network_security_config.xml:3`) |
| Do you provide a way for users to request that their data is deleted? | **Yes** | in app, and by the deletion page once `[[DOMAIN]]` exists |
| Delete account URL | `[[DOMAIN]]` + the page in `account-deletion-page.md` | the domain does not exist yet: owner fact |
| Have you committed to follow the Play Families Policy? | **No** | 18+ only |
| Independent security review | **No** | none has been done |
| Account creation | Google sign-in through Firebase Authentication | no other method exists: `app/src/main/java/com/example/ui/screens/LoginScreen.kt:466` (`signInWithCredential` with a Google credential) is the only sign-in call in the app |

## 2. Data types: collected

Columns match the form's questions in the order it asks them.

| Play category | Type | Collected | Shared | Ephemeral | Required or optional | Purposes |
|---|---|---|---|---|---|---|
| Location | Approximate location | Yes | No | No | Optional | Analytics |
| Personal info | Name | Yes | No | No | Required | App functionality, Account management |
| Personal info | Email address | Yes | No | No | Required | Account management, App functionality |
| Personal info | User IDs | Yes | No | No | Required | App functionality, Account management |
| Personal info | Phone number | Yes | No | No | Optional | Account management |
| Personal info | Phone number (of a person you invite to your agency, not your own) | **Only when the agency program is on** (it ships off) | No | No | Optional | Account management |
| Personal info | Email address (of a person you invite to your agency, not your own) | **Only when the agency program is on** (it ships off) | No | No | Optional | Account management |
| Personal info | Other info (date of birth, country) | Yes | No | No | Required (country is an optional field) | Account management, Fraud prevention, security and compliance |
| Financial info | Purchase history | Yes | No | No | Optional | App functionality, Account management |
| Financial info | User payment info | **No** while withdrawals are off | n/a | n/a | n/a | see section 4 |
| Messages | Other in-app messages | Yes | No | No | Optional | App functionality |
| Photos and videos | Photos | Yes | No | No | Optional | App functionality |
| Photos and videos | Videos | Yes | **Conditional**: the code supports three providers (Google Cloud Vision SafeSearch, Sightengine, OpenAI) and production runs whichever one its credentials select, so which terms apply is a deployment fact. No if that provider processes the frame only on our instructions; yes if it keeps or reuses it (section 5, item 1) | No | Required (the live frames; paid video is optional and off) | Fraud prevention, security and compliance; App functionality |
| Audio files | Voice or sound recordings | Yes | No | No | Optional | App functionality |
| App activity | Other user-generated content | Yes | No | No | Optional | App functionality, Fraud prevention, security and compliance |
| App activity | Other actions | Yes | No | No | Optional | App functionality, Fraud prevention, security and compliance |
| App activity | App interactions | Yes | No | No | Optional | Analytics |
| App info and performance | Crash logs | Yes | No | No | Optional | Analytics |
| Device or other IDs | Device or other IDs | Yes | No | No | Required | App functionality, Fraud prevention, security and compliance, Analytics |

Where a type is part required and part optional, the answer is Required and the row says which part is optional: Play asks one answer per type, and the required use decides it.

What each row is, in the app:

- **Name, email, user ID**: from Google sign-in. The name and profile photo are on the readable profile; email and date of birth are kept in a private document only the account and administrators can read.
- **Phone number**: typed by the user in the profile, optional, stored on our server, cleared when the account is deleted, never shown on the public profile.
- **Invited agent contact**: with the agency program on, a manager types one person's phone number or email address to invite them to the agency. It leaves the manager's device and is stored on our server in the invitation record, which is the only place it lives: it is used to address the invitation and to match it to the account that signs up with that contact, and it is not shown to anyone else. It is erased 30 days after the invitation is accepted, declined, cancelled or expires, and what stays is a hash of the contact, not the contact; the hash is deleted 5 years after the contact was, the same period as our money records. The person is not sent an SMS or an email; if they already have a HUH account with that verified contact, the invitation reaches them as an app notification. The form's two rows above carry the same answer, because an invitation uses one or the other.
- **Other info**: date of birth and the 18+ declaration (required to use the app), and country (an optional profile field). A gender control exists in the app behind `GENDER_FIELD_ENABLED` (default off, section 8), and the write path exists with it, so while the flag is off nothing is written and the column stays empty; the field is read from `users/{uid}` and `users.gender` and sent as `userGender` in a match request when present (`app/src/main/java/com/example/ui/AyerViewModel.kt:1449`). This row names date of birth and country while the flag is off; if the flag is turned on, a record holds a gender and the row gains it.
- **Purchase history**: coins bought through Google Play, gifts, spends, refunds, and the ledger behind them.
- **Other in-app messages**: private chat text, stream chat, message text sent to Google Gemini for translation when the user asks for it or while automatic translation is on (on by default in match chats, switchable).
- **Photos**: chat images, paid images, and the profile photo taken from the Google account.
- **Videos**: one frame of the broadcaster's own camera every 45 seconds while streaming, after an in-app notice the broadcaster must accept; and paid videos where that feature is on.
- **Voice recordings**: voice notes sent in chat. Call audio is not a recording and is covered in section 3.
- **Other user-generated content**: bio, stream chat messages, gifts.
- **Other actions**: matches, calls and who called whom, blocks, reports, unlocks.
- **Crash logs**: Crashlytics, release builds only.
- **Approximate location**: not read from the device. Google Analytics for Firebase "derives coarse location data from the masked IP addresses of the device" (`https://support.google.com/analytics/answer/11582702`, read 19 Dec 2026), and the app has no location permission and no geolocation code, so a precise position is never available to it. This exists only while usage analytics is on, and the person's switch turns it off.
- **App interactions**: the app's own usage events (app open, sign-up completed, match started, call started and ended, stream started and ended, gift sent, coin-pack purchase started and completed, paid media purchased), plus the session, lifecycle and in-app-purchase events the analytics SDK sends itself. Off unless the server flag `PRODUCT_ANALYTICS_ENABLED` is on and the person has not turned the switch off.
- **Device or other IDs**: push token, app-integrity token, a hashed device identifier used for the daily free-coin limit and the under-18 device lock, and the analytics SDK's own random app-instance identifier. Analytics is a purpose on this row because of that identifier.

## 3. Data types: processed but not stored

| Play category | Type | Collected | Shared | Ephemeral | Required or optional | Purposes |
|---|---|---|---|---|---|---|
| Audio files | Voice or sound recordings (call audio) | Yes | No (service provider: LiveKit, terms read 8 Dec 2026) | **Yes** | Required for calls | App functionality |
| Photos and videos | Videos (call and stream video) | Yes | No (service provider: LiveKit, terms read 8 Dec 2026) | **Yes** | Required for calls and streams | App functionality |

LiveKit carries the media between the people in the call or stream. Nothing in the backend records it and no recording feature exists: there is no egress or recording code in `backend/src` (`backend/src/livekitJwt.js:18` only mints a room-scoped token). Its addendum settles the role: the customer "appoints LiveKit as a Processor on behalf of Customer to process Customer Content", and the media is "deleted after delivery, except where required by law, or where Customer enables recording or logging". So both rows are **No**, on one condition the repository cannot show: the LiveKit project must have no recording, egress or logging turned on, because a recording the customer enables is exactly what breaks it.

## 4. Rows that change if a switched-off feature is turned on

Every feature below ships off, and the answers above assume they stay off for the build you upload.

| Feature | Default | What changes in this form |
|---|---|---|
| Withdrawals (`PAYOUTS_ENABLED`) | off | **No change to data types.** The route takes an amount and a route label and stores neither a bank account number nor an account holder's name: the platform holds no bank details to declare (`backend/src/server.js`, the `PAYOUTS_ENABLED` gate on `POST /api/payouts/request`; migration `054_retire_bank_details.sql` cleared what the columns held and the code stopped writing them). Where the money is sent is arranged with the owner outside the app |
| Paid media (`PAID_MEDIA_ENABLED`) | off | Photos and Videos rows become Required for sellers, and Videos for buyers |
| Paid video (`PAID_VIDEO_ENABLED`) | off | as above |
| Daily missions (`MISSION_REWARDS_ENABLED`) | off | no change to data types |
| VIP subscription (`SUBSCRIPTIONS_ENABLED`) | off | Purchase history gains a subscription; no new type |
| Agencies (`AGENCIES_ENABLED`) | off | **Two data types are added when it is on, both about a person who is not the user**: Personal info → Phone number and Personal info → Email address. An agency manager types one of them to invite someone, and it is stored on our server in the invitation record until the invitation is decided, then erased 30 days later. Enter both as Optional, Account management, not shared. Nothing else in the form changes |
| Chat-image scanning (built and wired, behind a switch that ships off) | off | Photos gains a processor transfer like the stream frames, and the same Shared question applies: Conditional until that provider's terms are read. The switch is `CHAT_MEDIA_MODERATION_ENABLED`, default false (`backend/src/server.js:195`), and the route it gates is `POST /api/chat/media-verify` (`backend/src/routes/calls.js:436`). It scores an image and never a video: with the switch on a paid video cannot be bought (`PAID_VIDEO_NOT_MODERATED`, `backend/src/routes/wallet.js:544`), so no video is collected for scoring |
| Product analytics (`PRODUCT_ANALYTICS_ENABLED`) | off | **Approximate location and App interactions are added, and Analytics is added to the Device or other IDs purposes.** The three are entered in this sheet now rather than later, because the flag is a server setting: it can be turned on for a release without a new app build, so a form that left them out would be wrong the moment it is flipped. With the flag off nothing is sent, and declaring the data anyway is the safe direction. Advertising ID stays **No** because the manifest disables its collection and removes the merged permission (`app/src/main/AndroidManifest.xml:26` and `:59`); if either is dropped, that answer changes with it |

## 5. Where the code cannot settle the answer

These are open questions, not guesses. Each one changes an answer above if it goes the other way.

1. **Which moderation provider does production run, and what do its terms say?** The code implements three named providers and one local fallback: Google Cloud Vision SafeSearch (`backend/src/moderationService.js:132`, `VisionSafeSearchProvider`), Sightengine (`:196`, `SightengineProvider`), OpenAI moderation (`:248`, `OpenAIModerationProvider`), and a keyword-only local check (`:299`, `LocalHeuristicModerationProvider`) that sends nothing off the device. `resolveModerationProvider` (`:337`) uses `MODERATION_PROVIDER` when it is set, otherwise the first provider whose credentials exist in that order, otherwise the local check, and the startup check warns when no key is configured (`backend/src/hardening.js:150`). So the provider is a deployment fact: whoever holds the production environment variables knows it, and the repository cannot. Once it is known, read that one provider's terms for the two things that matter, whether it processes the frame only on our instructions and whether it keeps or reuses it, and the Videos cell stops being Conditional. The other two providers' terms are then not needed. If chat-image scanning ships, it raises the same question for the Photos row and gets the same treatment.
2. **Does Google keep the message text sent for translation?** Yes, for 55 days, and this is settled by the code rather than by a console setting. The app builds its model with `Firebase.ai(backend = GenerativeBackend.googleAI())` (`app/src/main/java/com/example/ai/AiTranslationService.kt:79`, `GenerativeBackend`), which is the Gemini Developer API backend, not Vertex AI. Firebase AI Logic's use of that backend is governed by the Google Cloud Platform Terms of Service and the Generative AI Services terms, and the Gemini API abuse-monitoring policy says Google retains prompts, any context sent with them, and the outputs "for fifty-five (55) days" for policy enforcement, and does not use them to train models other than those used for policy enforcement. That text is the evidence and it is quoted in `evidence-notes.md`; it was read on 10 Dec 2026 at `https://aistudio.google.com/docs/usage-policies`, the page the old `ai.google.dev` URL now resolves to. The Messages row stays **Ephemeral: No**, because the text leaves the device and is declared as collected. The privacy policy says Google keeps it for a limited period for abuse and policy enforcement, without a number, so the page does not promise a figure that belongs to one provider's policy.
3. **How long are Firestore and Cloud Storage backups kept?** The 14-day figure in the policy and the deletion page comes from our own Postgres dump script. Firestore's backup and point-in-time-recovery settings are a project setting that is not in the repository.
4. **Is the IP address used to infer location?** Our own code does not: the address is used for rate limiting and written to the request log (`backend/src/hardening.js:27`, `deploy/Caddyfile:18`). The analytics SDK does: Google Analytics for Firebase derives coarse location data from the masked IP address (`https://support.google.com/analytics/answer/11582702`, read 19 Dec 2026), which is why Approximate location is declared in section 2 while usage analytics is on. A precise position is not available to the app at all.
5. **Is the Firebase sign-in record erased on deletion?** **Yes, and the code does it now.** Deleting an account deletes the Firebase Authentication user as well as the profile, the content and the database row, so nothing that can sign in survives. The route calls `deleteAuthUserForDeletedAccount` (`backend/src/routes/account.js:39`), which deletes the record through `accounts:delete` (`backend/src/accountAuthDeletion.js:33`, `backend/src/firebaseAdminBridge.js:706`), which also frees the address and the phone number for a new account. A failure falls back to disabling the record and revoking its sessions rather than failing the request (`backend/src/accountAuthDeletion.js:45-47`, `disableAndRevoke`). Nothing in this answer is ahead of the code any more.
6. **Does the user's custom avatar leave the device?** It does not: the picked image stays in the app's local database (`app/src/main/java/com/example/data/repository/AyerRepositoryAuthSession.kt:674-712`, `userDao` writes it to Room, and the Firestore call beside it carries only name, bio and country). The only profile photo that leaves the device is the Google account photo URL.

## 6. Do not declare

Precise location (no location permission in `app/src/main/AndroidManifest.xml:5-16` and no geolocation code; the SDK is still commented out at `app/build.gradle.kts:364`). The coarse location Google derives from a masked IP address is not this: it is declared in section 2, and only while usage analytics is on. Contacts (we never read the address book; the one phone number or email an agency manager types to invite a person is declared in section 2), SMS or MMS, calendar, health and fitness, files and documents, web browsing history, installed apps, advertising ID, ID documents or selfies, and bank details: the app and its backend do not collect or store them, whatever the state of the withdrawals switch.

## 7. The rest of App content

- **Target audience**: 18 and over. Do not opt into child-directed or mixed audiences.
- **Ads**: none.
- **User-generated content**: yes. Report and block exist in the app (`backend/src/routes/moderation.js:61` and `backend/src/routes/blocks.js:16`), moderators act on reports (`backend/src/routes/adminRoutes.js:660`), and live streams are checked automatically (`backend/src/routes/moderationSamples.js:13`). The listing needs a moderation contact: `[[SUPPORT EMAIL]]`.
- **Financial features**: coins bought through Google Play and an optional subscription, both off unless switched on. No withdrawals, no loans, no crypto.
- **Gambling**: none. Coins buy features and gifts; nothing in the app is decided by chance.
- **Permissions and foreground services**: see `PLAY_CONSOLE_FACTS.md` and `content-rating-and-declarations.md`.

## 8. Self-declared gender, once the field ships

Status: **prepared, not live.** The profile control that lets a person declare a gender is behind `GENDER_FIELD_ENABLED` (`featureFlags.genderFieldEnabled`, default off, read in `resolveFeatureFlags` in `backend/src/server.js` and served on `/api/config/flags`). While the flag is off the app is unchanged: no control, and the match request carries the same `userGender` it carries today. The entry in the console is the owner's, not a code change.

- **What would be collected**: an optional self-declared gender, chosen by the person from a fixed set. It is never inferred, and leaving it unset stays a valid state.
- **Where it lives**: the person's own user document, and it is sent with a match request so the other side's filter can apply. It is not shown on the profile to other users as a public field.
- **Why**: the gender filter can only narrow a match when the other side has declared a value. With nobody declared, the filter is skipped and its surcharge is refunded (`GENDER_FILTER_UNAVAILABLE`). Declaring is what makes the filter do the thing it is sold as.
- **Console form**: this row becomes a Data safety entry (App activity or Personal info, optional, user-provided, not shared with third parties, deletable with the account) only when the flag is turned on. Entering it is the owner's step.
- **Honest limit**: the field is written by the client to the person's own document; the server has no write route for it and does not validate the value. The rules layer allows it as it allows any field outside the restricted list. If the value ever needs to be constrained server-side, that is a separate change.
