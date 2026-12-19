# HUH Privacy Policy

Status: **draft for the owner's review. Not published, not legal advice.** Every `[[PLACEHOLDER]]` is a business fact only the operator can supply, listed in `owner-facts-needed.md`. The evidence for each statement below is in `evidence-notes.md`, kept out of this file so this file can be published as it stands once the placeholders are filled.

Written by Instinct on Sam's instruction on 19 December 2026, from the shipped code, the Android manifest, and the providers' own published descriptions of what their software collects. It is a good-faith technical disclosure, not legal advice: a lawyer in the operator's jurisdiction should read it before it is published.

Last updated: `[[DATE]]`
Operator: `[[LEGAL ENTITY NAME]]`, `[[REGISTERED ADDRESS]]`
Privacy contact: `[[PRIVACY EMAIL]]`
Website: `[[DOMAIN]]`
Applies to: the HUH Android app (application id `com.aistudio.ayer.live`) and the website that hosts this policy.

## 1. What HUH is

HUH is an app for adults, 18 and over: live streams, one-to-one chat, voice and video calls, matching, gifts, and a coin balance you buy through Google Play.

## 2. In short

- We hold what an account, a chat, a call, a stream and a purchase need, and nothing beyond it.
- We never ask for your precise location, your contacts, an ID document or a selfie, and we hold no card number and no bank details.
- Google processes the app's sign-in, storage, crash reports, and usage analytics when it is switched on (section 10).
- Other people see your public profile and what you send them. Our administrators can see the records they need to run the app and review reports, and section 6 says exactly what each role can see.
- You can delete your account in the app, and section 12 says exactly what is deleted and what is kept.

## 3. The data we hold

One row per kind of data the app actually holds. "Where it lives" names the system that stores it: **Firebase Authentication** (Google's sign-in service), **Firestore** (Google's document database), **Cloud Storage** (Google's file storage), **our database** (PostgreSQL on our own server), **Google Play** (Google's payment system), or **Google Analytics** (Google's analytics service).

| Data | What exactly we hold | Where it lives | Why we have it | Who can see it | How long we keep it | Required or optional |
|---|---|---|---|---|---|---|
| Sign-in identity | A random account id, the Google account's email address, display name and profile photo link, and which sign-in method was used. No password: the app has no password of its own | Firebase Authentication, and the account row in our database | Create your account and keep it secure | You; our administrators; Google as our processor | While your account exists; the sign-in record is deleted when you delete your account (section 12) | Required |
| Email address | The address on your Google account, in the private part of your profile | Firestore, in a document only you and our administrators can read; also the account row in our database | Identify your account, contact you about it, and answer a deletion request made from that address | You; our administrators; Google as our processor | While your account exists; removed when you delete your account | Required |
| Phone number | A phone number you type into your profile | Our database, on the account row | Your account record, and so administrators can identify you when you write to us. It is not shown on your public profile | You; administrators | While your account exists; cleared when you delete your account | Optional |
| Date of birth and the 18+ declaration | The date of birth you entered, the age it gives, whether it passed the 18+ check, the decision on it, and when you accepted the terms and this policy | Our database, in your account row and in your age-verification record | Apply the 18+ rule, and show that you confirmed your age and accepted these documents | You; our administrators; Google as our processor for the copy in your profile | While your account exists; the declaration is deleted when you delete your account | Required |
| Profile | The display name, profile photo link, bio, country, language, badges, level, and your privacy settings (who can see your profile, who can message you, whether your online status shows, whether your country and city are hidden in matching) | Firestore and our database | Your profile, matching, and your privacy choices | Other users see the public part: name, photo, bio, country, badges and level, your rank, gifts you received publicly, and whether you are live. Your email, date of birth and phone number are not in the public part | While your account exists; the profile is emptied when you delete your account | Name required; the rest optional |
| Gender | A gender you choose from a fixed list, if the field is switched on. It is switched off in the current version, so nothing is written | Firestore and our database | Narrow matching by gender when both sides have declared one | You; used in a match request so the other side's filter can apply. It is not a public profile field | While your account exists | Optional, and off in this version |
| Private messages and chat media | The text of your one-to-one chats, the images and voice notes you send, the time of each message, and who it was sent to. Also the text of chats inside a match | Firestore, and Cloud Storage for the images and voice notes | Deliver your messages and keep your chat history for you | The two people in the chat; our administrators can read a chat when a report is reviewed (section 6) | While your account exists. The messages you sent and the media they point at are deleted when you delete your account, except a chat held under an open report until the report closes | Optional |
| Paid media | Photos or videos a person offers for coins, who bought which one, and what was paid. This feature is switched off in the current version | Cloud Storage for the files; Firestore for the unlocks; our database for the inventory and the ledger | Sell and deliver paid content, and refund it when it is not delivered | The seller; the buyer, after the payment clears; our finance administrators for the records | A copy a buyer paid for is kept as their purchase; unsold paid media is deleted with the seller's account | Optional, and off in this version |
| Calls | Who called whom, the call type, when it started, how long it was connected, how it ended, and what it cost | Our database, in the call records | Show your call history, charge calls correctly, and answer abuse reports | You (your own history); administrators for billing and abuse; Google and LiveKit as processors while the call runs | 12 months after the call | Required for calls |
| Live streams and stream chat | The stream listing (title, category, who is hosting), the chat in the stream, viewer counts, and the totals used for level and rank | Firestore for the stream and its chat; our database for the stream record and the totals | Run the stream, its chat, and the totals behind your level and rank | Viewers see the listing and the chat; administrators can read a stream chat when a report is reviewed | The record of a finished stream: 12 months. Your totals for level and rank stay as totals | Required to broadcast |
| Camera frames checked while you are live | One frame of your own camera every 45 seconds while you broadcast, and the result of the check on it. The image itself is not kept by us | Our server holds the frame only while it is checked; the result is stored in our database | Check the stream against our rules. The app shows you this before you go live and keeps your answer, so it does not ask twice; without that agreement no frame is sent | Moderation administrators see the results. The frame goes to the one content-check provider configured on our server, or stays on our server when none is configured | The result: 180 days, and longer while a report that depends on it is open | Required to broadcast |
| Gifts, badges, ranks and leaderboards | Gifts you sent and received (which gift, in which stream, whether it shows publicly), your badge and level, your rank, and the leaderboard snapshots | Our database and Firestore | Run gifts, ranks and the leaderboards | Gifts you received publicly are visible on your profile; the leaderboard is public; finance administrators see the records | The gift and money records follow the money window in section 9; totals stay as totals | Optional |
| Coin balance and ledger | Your balance, and one ledger row for every change to it: what changed it, the amount, the balance after, and a reference | Our database | Run the balance, keep the books, and investigate disputes and fraud | You see your balance; finance administrators see the records | 5 years after your last transaction | Required to use coins |
| Purchases | The Google Play purchase token, the order id, the product and package, the coins credited, the amount and currency Play reported, and when it was verified | Our database; Google Play holds the payment record itself | Credit what you paid for, keep accounting records, and stop a purchase being credited twice | You; finance administrators; Google as the payment processor | 5 years after your last transaction | Optional |
| Payouts | A request to withdraw earnings: the amount, the route, when you asked, the decision, who decided, and the payment reference once it is paid. No bank account number and no account holder's name are collected or stored. Withdrawals are switched off in the current version, so no request is accepted | Our database | Pay what a person earned, and keep the record of the decision | You (your own requests); finance and super administrators | 1 year after the payout is paid, rejected or cancelled | Optional, and off in this version |
| Agency and agent records | If the agency program is on: which agency you belong to, your role in it, the commission rate, and the phone number or email address a manager typed to invite someone. The program is switched off in the current version | Our database | Run the agency program and pay commission | The agency owner sees its members and the invitation it sent; administrators see the records | An invitation's contact is erased 30 days after the invitation is decided; a hash of it stays 5 years, with the money records | Optional, and off in this version |
| Reports, blocks and moderation decisions | The reports you file and the reports other people file about you (what was reported, why, any details typed, and the decision), your blocks, bans, appeals, and the device checks behind a ban | Firestore for reports and blocks; our database for decisions, bans and appeals | Safety and moderation, and the record of a decision so a later report makes sense | Moderation administrators; super administrators | Reports you filed are deleted with your account; the record of a decision about you stays, pointing at the emptied account row (section 12) | Required for reports and blocks |
| Device identifiers | A hashed device identifier used for the daily free-coin limit and the under-18 device lock, and the app-integrity token that shows a request comes from the real app | Our database for the hash; the integrity token is checked and not stored | One daily reward per device, block automated abuse, and refuse requests from modified apps | Administrators see the hash and a ban record; the token is checked on the server and discarded | The device hash stays while the account or the ban exists | Required |
| Push token and notification content | The device's notification token, and a short preview of a message in a message alert | Firestore, in your private notification settings | Deliver call and message alerts | You; our server when it sends; Google as the notification service | The token is removed when you delete your account or sign out on that device | Optional (you can refuse notifications in Android settings) |
| Translation input and output | The text of a message you ask us to translate, the messages in a match chat while automatic translation is on, and the translation itself | The text is sent to Google Gemini through Firebase AI Logic. A translation is shown on the device that asked for it and is not stored on our servers; in a match chat the sender's own translation is saved with the message | Show you the translation, and in a match chat show the saved one to both people in the chat | The two people in the chat; Google as our processor, under its own terms, which keep the text it receives for a limited period for abuse and policy enforcement | A translation on the device is gone when the app closes; a translation saved with a match-chat message is deleted with that message; Google keeps what it received for its own limited period | Optional |
| Crash reports | The crash trace, the app version, the device model and operating system, a random installation identifier, and your account id so two reports from one account can be joined. Never your email, name or the content of a message | Firebase Crashlytics, in release builds only | Find and fix crashes | Our engineers; Google as our processor | 90 days at Google, then deleted | Optional |
| Usage analytics events | A small, fixed set of events about how the app is used (section 10), a random identifier Google assigns to the installation, and the country or city Google derives from a masked IP address. Never a name, phone number, email, message, photo, video or text you wrote | Google Analytics for Firebase | See which parts of the app work and which do not | Our team, in aggregate reports; Google as our processor | Up to 14 months (section 9) | Optional; off by default and switchable |
| IP address and server logs | The network address your device connects from, in our access log, and used in memory for rate limiting | Our server and its log | Rate limiting, security, and diagnosing faults | Our engineers; administrators for security investigations | As long as the server's log file is kept, which is a setting on the server rather than a period in the app | Required to connect |
| Administrator audit log | Which administrator did what, to which record, and when, for the actions that touch money, accounts and moderation | Our database, append-only | Accountability for administrator actions | Super administrators; our engineers | Kept as the record of what was done; not deleted with a user's account | Not your data as a user; recorded when an administrator acts |
| Backups | A nightly copy of our database | Our server's backup directory, and off the machine if the operator has set that up | Recover from a fault | Our engineers | Up to 14 days | Not applicable |

Where a type is part required and part optional, the row says which part: the app cannot work without an account, but it works without a phone number, a bio, a gender, a paid purchase or a stream.

## 4. How we get it

- **From you**: what you type in the app, the photos and voice notes you send, the streams you start, and the reports and blocks you file.
- **From your Google account**: your name, email address and profile photo, when you sign in.
- **From your device**: the push token, the app-integrity token, the hashed device identifier, crash reports, and usage events when analytics is on.
- **From other people**: reports about you, gifts sent to you, and messages sent to you.
- **From our own servers**: call records, stream records, the ledger, and the results of moderation checks.

We do not buy data about you from anyone, and we do not receive data about you from advertising networks, data brokers or social networks other than the Google account you sign in with.

## 5. Why we use it, and the basis for each use

| What we do | The data it uses | Why it is allowed |
|---|---|---|
| Create and secure your account, and keep you signed in | Sign-in identity, email address, device and integrity checks | To perform our contract with you |
| Run the app: profile, matching, chat, calls, streams, gifts, notifications | Profile, messages, calls, streams, gifts, push token | To perform our contract with you |
| Take and record payment, and credit what you bought | Purchases, coin balance and ledger | To perform our contract with you |
| Pay earnings, where withdrawals are switched on | Payouts, ledger | To perform our contract with you, and to keep accounting records the law requires |
| Keep the app and its users safe: the 18+ rule, reports, blocks, moderation, bans | Date of birth, reports, moderation results, device identifiers | Our legitimate interest in a safe service for adults, and legal obligations about child safety |
| Stop fraud, abuse and automated misuse | Device identifiers, IP address, ledger, call records | Our legitimate interest in protecting the service and its users |
| Fix crashes and faults | Crash reports, server logs | Our legitimate interest in a working app |
| Understand which parts of the app work, when analytics is switched on | Usage events, approximate location, installation identifier | Our legitimate interest in improving the app. You can switch it off (section 10), and where the law requires your consent, that switch is how you give or refuse it |
| Answer a legal request, or a dispute about money | Whatever the request or dispute is about | To comply with the law, or to establish or defend a legal claim |
| Keep accounting and tax records | Purchases, payouts, ledger | To comply with the law |

We do not sell your data. We do not use it for advertising, and the app contains no advertising software. We do not use your data to make automated decisions about you that have a legal effect, other than the automatic checks named in this policy: the 18+ check on the date of birth you enter, the content checks on stream frames, and the automatic ban that follows ten different people reporting one account within seven days, when those reports were not dismissed. Each of those can be appealed or corrected as section 11 describes.

## 6. Who can see it inside HUH

| Who | What they see |
|---|---|
| You | Your profile, your chats, your call and stream history, your balance, your purchase and payout records |
| The person you are chatting or calling with | The messages, images, voice notes and media you send them, and the fact that you called |
| Viewers of your stream | The stream listing, the stream chat, and the gifts sent publicly in it |
| The agency that invited you, if the agency program is on | The phone number or email address its manager typed, until it is erased (section 9) |
| Moderation administrators | Reports and their details, the 18+ declarations, moderation results, bans and appeals. They can also read private chats and stream chats, because the security rules grant every administrator role read access; that access is used when a report is reviewed |
| Finance administrators | Purchases, gift and payout records, the ledger, and the reconciliation between them |
| Super administrators | Account records, including the phone number and email address you entered, and the administrator audit log |
| Our engineers | What the servers and databases hold, when they are working on them. Administrative actions in the app are written to the audit log |

We do not show your email address, your date of birth or your phone number to other users.

## 7. Who processes it for us

These companies handle data on our instructions. They do not decide what to do with it.

| Provider | What it handles |
|---|---|
| Google Firebase: Authentication, Firestore, Cloud Storage, Cloud Messaging, Crashlytics, App Check, AI Logic | Sign-in, profiles, chat messages and media, notifications, crash reports, abuse prevention, translation |
| Google Analytics for Firebase | Usage events, an app-installation identifier, and a country or city Google derives from a masked IP address |
| Google Gemini, through Firebase AI Logic | Message text you ask us to translate |
| Google Play | Purchases and subscriptions |
| LiveKit | Audio and video of calls and streams while they are running. Nothing is recorded |
| Our content-check provider: `[[MODERATION PROVIDER NAME]]` | The camera frames from live streams, and the result of the check on them. The frames go to the one provider we configure on our server, which is one of Google Cloud Vision, Sightengine or OpenAI. While no provider is configured, no frame leaves our own server |
| Our hosting provider: `[[HOSTING PROVIDER AND REGION]]` | Our database and API |

Some of these providers operate outside your country, and some store data outside it. Where the law requires it, the transfer is covered by the provider's own transfer terms. `[[OWNER: add the transfer wording your jurisdiction requires]]`

## 8. Where it is stored and how it is protected

Account, chat and media data are in Google Cloud (Firestore and Cloud Storage). Money, call, moderation and account records are in our own database on `[[HOSTING PROVIDER AND REGION]]`.

What the app and the servers actually do:

- Everything travels over HTTPS, and release builds of the app refuse unencrypted connections.
- The app blocks screenshots and screen recording on calls, private chats, the wallet and the agency screens.
- The rules on our databases let the two people in a chat read that chat, and nobody else except the administrator access described in section 6; paid media is withheld until the payment has cleared, and a buyer receives a copy rather than access to the seller's file.
- The app attaches an app-integrity token to its requests, so the server can tell the real app from a modified one. How strictly the server enforces it is a deployment setting.
- The app has no password of its own: sign-in is through Google, so there is no password for us to store or lose.
- Administrative access is by role, each administrator's permissions are recorded individually, and the actions that touch money, accounts and moderation are written to an audit log.
- Money movements are idempotent, so a repeated request cannot charge or credit twice.
- A ban ends every session on the account, and deleting your account deletes the sign-in record and ends the sessions that were open.
- The database is reachable only from the backend on the same server, on the server's internal network, and is not exposed to the internet. The server holds the Admin SDK key as a mounted file rather than in the code.
- The app does not back itself up to the cloud.

## 9. How long we keep it

| Record | Kept for | Where the number comes from |
|---|---|---|
| Purchase, gift and coin ledger records | 5 years after your last transaction | the retention settings in our server code |
| Call records | 12 months after the call | the same settings |
| The record of a finished stream | 12 months after it ends; your totals for level and rank stay as totals | the same settings |
| The result of a moderation check on a frame | 180 days, and longer while a report that depends on it is open. We keep the result, not the image | the same settings |
| Your database record after you delete your account | 30 days, if nothing else needs it | the same settings |
| The record of a payout | 1 year after it is paid, rejected or cancelled | the same settings |
| The phone number or email address on an agency invitation | 30 days after the invitation is accepted, declined, cancelled or expires, and at once if either account is deleted. An invitation nobody answers expires 14 days after it is sent, and the 30 days run from then. The invitation record stays, with a hash of the contact instead of the contact, and that hash is deleted 5 years after the contact was, the same period as our money records | the same settings |
| The emptied account record that our reports, moderation records and payout rows point at | No fixed period. It holds no name, photo, contact details or date of birth | it is kept so those records still resolve |
| Usage events, while analytics is on | Up to 14 months, then Google deletes the event data. The totals in our reports do not identify a device and stay | Google's own retention setting for the property, which allows 2 months or 14 months |
| Crash reports | 90 days at Google | Google's published retention for Crashlytics |
| A message translation | Not stored: it is shown on the device that asked for it and is gone when the app closes. A translation saved with a match-chat message goes when that message does. Google keeps the text it receives for a limited period for abuse and policy enforcement | the device, the message document for a match chat, and Google's terms for the translation service |
| IP address in the access log | As long as the server's log file is kept | a setting on the server, not a period in the app |
| Database backups | Up to 14 days | our backup script |

Your messages, media and profile stay while your account exists.

`[[OWNER: confirm the retention job is switched on in production before publishing this section. It ships switched off, and until it is on, these periods are what the software is built to do rather than what it does.]]`

`[[OWNER: set the analytics data retention for this project's Google Analytics property (in the Google Analytics admin: Admin, Data settings, Data retention). Google's default for a new property is 2 months and the longest a standard property allows is 14 months, so "up to 14 months" is true at either setting; choose 14 months if you want the longer history.]]`

## 10. Usage analytics

The app has one kind of analytics: a small, fixed set of events about how it is used. It is off unless we have switched it on for the version you are using, and while it is off none of this is collected or sent.

When it is on, the app sends these events to Google Analytics for Firebase: that the app was opened, that a sign-up finished, that a match started, that a call started and ended (how it ended, why, and roughly how long it lasted), that a live stream started and ended, that a gift was sent (roughly what it was worth), that a coin pack was started and that one was bought, and that paid content was bought. Google's own software adds session and lifecycle events, and its own purchase events for the packs you buy through Google Play.

We use them to see which parts of the app work and which do not, so we can fix them. We do not use them for advertising, and we do not sell them.

They carry no name, no phone number, no email address, no message, no photo, no video, no stream title and no text you have written. They are tied to a random identifier Google assigns to the installation, not to your account, and we never attach your account id to an event. Google derives a coarse location from a masked IP address: a country or a city, never a precise position, and we read it in aggregate reports, never as a location for a named person. When the events are on, our own server also writes a line when a Google Play purchase is confirmed and when a payout is reviewed; those lines carry a product id or an amount band, and no account identifier.

You can turn it off in your profile, under **Privacy and security settings**, with the switch **Share usage data to help improve the app**. Turning it off stops it from that moment and the app remembers the choice. It does not delete what was already sent, and it does not stop crash reports, which are separate (section 7).

## 11. Your rights and choices

| Right | How to use it in HUH |
|---|---|
| See what we hold about you | Your profile, chats, call and stream history, balance and purchases are in the app. For a copy of anything else, write to `[[PRIVACY EMAIL]]` from the address on your Google account |
| Correct it | Edit your name, photo, bio, country and phone number in your profile. A date of birth can be corrected, up to five times in a day, and correcting it does not carry a penalty |
| Delete it | **Profile**, then **Account preferences**, then **Delete account and all data permanently**. Section 12 says what that deletes and what it keeps |
| Take a copy with you | Write to `[[PRIVACY EMAIL]]` and we will prepare it for you |
| Object to a use, or ask us to restrict it | Write to `[[PRIVACY EMAIL]]`. Two uses you can stop yourself, without asking: usage analytics (section 10), and automatic translation in match chats |
| Withdraw a consent | Turn off usage analytics, or turn off automatic translation. Everything else in this app is not based on consent |
| Complain | Write to `[[PRIVACY EMAIL]]` first. `[[OWNER: add the authority your jurisdiction gives people to complain to, and its contact details]]` |

In the app you can also, without writing to us: hide your profile, choose who may message you, hide your online status, hide your country and city in matching, block and report people, and switch automatic translation off.

`[[OWNER: add the specific rights your jurisdiction gives people, for example access, correction, portability, objection, and the authority they can complain to.]]`

## 12. Deleting your account

In the app: **Profile**, then **Account preferences**, then **Delete account and all data permanently**, then confirm, then sign in with Google once more so we know it is you. The app calls our server, which closes the account and deletes your content.

Deleted: your sign-in record, your 18+ declaration, your blocks, your friends list on both sides, your notification token, the messages you sent and the chat media they point at, streams you hosted, calls you started, reports you filed, the agency invitations you sent or received and the phone number or email address on them, unlocks you bought, and paid media you were selling that nobody bought. Your profile is emptied: the name, photo, bio, country, phone number, email address and date of birth are removed, and what is left is an account that shows as deleted and holds only its status, its role and the decisions taken about it, so that reports and records which point at it still make sense.

Kept: purchase, gift and ledger records (5 years), call records (12 months), the record of a finished stream (12 months), moderation results (180 days), the record of a payout (1 year), paid media somebody already bought (it is their purchase), a stream chat or chat under an open report until the report closes, and backups for up to 14 days.

Your sign-in record is deleted, and any session still open stops working. We cannot contact you on that address again.

If you cannot use the app, write to `[[PRIVACY EMAIL]]` from the address on your Google account and we will do it for you.

## 13. Children

HUH is for adults. We ask for your date of birth and refuse anyone under 18. We do not ask for an ID document. A date of birth someone types is a declaration, not proof, so we also depend on reports, blocks and bans. If we learn that an account belongs to a child, we close it, and the device it was used on is locked out of creating another.

## 14. Cookies, software in the app, and permissions

**Cookies.** The app has no browser component and sets no cookies. The pages that host this policy are static HTML with no analytics or advertising tags, and set no cookies of their own.

**Software in the app that receives data.** Google Firebase (Authentication, Firestore, Cloud Storage, Cloud Messaging, Crashlytics, App Check, AI Logic), Google Analytics for Firebase when it is switched on, Google Play Billing, and LiveKit for calls and streams. The app contains no advertising software.

**Permissions the app asks Android for, and why:**

| Permission | Why |
|---|---|
| Camera and microphone | Calls, voice notes, and broadcasting a stream |
| Notifications | Message and call alerts |
| Full-screen intent | Show an incoming call on the lock screen |
| Run a foreground service | Keep a call or a broadcast alive while the app is in the background |
| Network access and state | Talk to our servers, and tell you when the connection is gone |
| Change audio settings | Route a call's sound to the right output |
| Keep the device awake | Keep a call or a broadcast running while the screen is off |
| Vibrate | A call or message alert |

The app does not ask for your location, your contacts, your SMS, your calendar, your files, your installed apps or your advertising identifier. There is no advertising identifier permission in the app at all: the one Google's software would add is removed.

## 15. Changes to this policy

If we change this policy in a way that matters, we tell you in the app before the change applies.

## 16. Contact

`[[PRIVACY EMAIL]]`, `[[REGISTERED ADDRESS]]`

This policy is written in English. The app's own screens are translated into the languages the app supports; if this policy is published in another language, the English version is the one that governs.
