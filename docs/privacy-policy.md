# Privacy policy (draft for review)

Last updated: [TO FILL: date]

[TO FILL: the legal name of the company or person that operates Ayer, and a contact address for privacy requests. Until these are filled this document cannot be published.]

This policy describes what the Ayer app ("the app") collects, why, who it is shared with, and how to get it deleted. It was written against the app's code, not from a template: every row below names where the data comes from.

## Who we are
Ayer is a live-streaming and 1-on-1 chat app for adults (18+). The app is operated by [TO FILL: operator].

## What we collect

| Data | Where it comes from | Why |
|---|---|---|
| Name, email, profile photo, user id | Google sign-in (Firebase Authentication) | Create and secure your account, show your profile |
| Date of birth, gender, country | You, in the profile and age check | Enforce the 18+ rule, matching preferences |
| Profile details: bio, photos, interests, levels, badges | You | Your profile, matching, the app's features |
| Private messages, images and voice notes you send | You, in chats | Deliver them to the person you sent them to |
| Public stream chat messages and gifts | You, in live streams | Show the chat to viewers, deliver gifts |
| A frame of your own camera while you are live (one every 45 seconds) | The app, while you stream | Check the stream against the rules and end it if it breaks them |
| Call metadata: who called whom, start time, duration, status | The app's call server | Show call history, bill call minutes correctly |
| Call audio and video | LiveKit, during a call | Carry the call. The app does not record or store call media |
| Coin balance, purchases, gifts, ledger entries | Google Play Billing and the app's server | Run the coin economy, keep accounting records, handle refunds |
| Reports and blocks you file | You | Safety and moderation |
| Crash reports and diagnostics (release builds only) | Firebase Crashlytics | Find and fix crashes |
| Device push token | Firebase Cloud Messaging | Deliver call and message notifications |
| Text you ask to translate | You, when you tap translate | Produce the translation |

We do not collect your precise or approximate location, your contacts, your SMS, your calendar, your health data, your files, or your browsing history. The app declares no location, contacts, SMS or storage permission.

## How we use it
- To run the app: accounts, profiles, matching, chats, streams, gifts, calls, notifications.
- To keep money correct: coin balances, purchases, gifts, call billing and refunds.
- To keep people safe: age gating, reports, blocks, moderation of streams and chats.
- To fix the app: crash reports from release builds.

We do not use your data for advertising, we do not sell it, and the app contains no advertising SDK.

## Who it is shared with
| Recipient | What | Why |
|---|---|---|
| Google Firebase (Authentication, Firestore, Cloud Messaging, Crashlytics, AI Logic) | Account, profile, messages, images, push token, crash data, text you translate | Hosting, storage, notifications, crash reports, translation |
| LiveKit | Call audio and video, and the room metadata needed to connect | Carry calls |
| Google Play | Purchase and subscription data | Process payments |
| The moderation provider we configure (Google Cloud Vision, Sightengine or OpenAI; none if the built-in local check is used) | The live-stream frames above and the verdict | Detect a stream that breaks the rules |

These providers process data on our behalf. Text you choose to translate is sent to Google's Gemini model through Firebase AI Logic to produce the translation.

## Where data lives and how it is protected
Data is stored in Google Cloud (Firestore) and in the app's own database on a server. All traffic uses HTTPS/TLS; cleartext traffic is disabled in the app. Access to a chat is limited to its two participants by server-enforced rules. Paid images are withheld from the buyer until the payment is settled.

## How long we keep it
Account data and content are kept while your account exists. When you delete your account, in the app or on the account deletion page:

- Your profile and account data are deleted: display name, email, date of birth, bio, photo, age-verification record, blocks, friend list and push token.
- The chat messages you sent are deleted, together with the chat images and voice notes those messages point at. In a one-to-one chat both people read the same messages, so a message you sent also disappears from the other person's chat.
- The streams you hosted, the calls you started, the reports you filed and the paid images you unlocked are deleted.
- A stream chat that is still under review is kept until that report is closed, because it is the evidence the review needs. The deletion log records that it was kept and why.
- Paid images a buyer has already bought stay with that buyer: they are the buyer's purchase, not your inventory.
- Purchase, gift and ledger records are kept for 5 years after your last transaction, because accounting and tax rules require it. They are not used for anything else.
- Call records (who called whom, when, how long the call lasted and how it ended) are kept for 12 months after the call, then deleted. Abuse reports and billing questions are answered inside that period.
- The record of a finished stream (when it ran, how many people joined) is kept for 12 months, then deleted. The totals your level and rank are based on (total broadcast hours and total views) are kept, without the individual stream record.
- Moderation evidence (frames the moderation check captured) is kept for 180 days, and longer while a report that depends on it is still open.
- A database backup taken in the 14 days before you delete your account can still contain your deleted rows until that backup expires. Chat, profile and media stores are not backed up separately.

## Your choices
- You can edit your profile, hide your online status, change who may message you, and block or report people in the app.
- You can delete your account in the app (Profile → Delete account) or on the web page.

## Children
The app is for adults. Accounts that fail the age check are locked.

## Changes
If this policy changes materially we will show it in the app before it takes effect.

## Contact
[TO FILL: privacy contact email]
