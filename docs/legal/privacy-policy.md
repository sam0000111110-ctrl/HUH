# HUH Privacy Policy

Status: **draft for the owner's review. Not published, not legal advice.** Every `[[PLACEHOLDER]]` is a business fact only the operator can supply, listed in `owner-facts-needed.md`. The evidence for each statement below is in `evidence-notes.md`, kept out of this file so this file can be published as it stands once the placeholders are filled.

Last updated: `[[DATE]]`
Operator: `[[LEGAL ENTITY NAME]]`, `[[REGISTERED ADDRESS]]`
Privacy contact: `[[PRIVACY EMAIL]]`
Website: `[[DOMAIN]]`

## 1. What HUH is

HUH is an app for adults, 18 and over: live streams, one-to-one chat, voice and video calls, matching, gifts, and a coin balance you buy through Google Play.

## 2. What we collect

| What | Where it comes from | Why we have it |
|---|---|---|
| Name, email address, profile photo, account id | Your Google account, through Firebase Authentication | Create and secure your account, show your profile |
| Date of birth, country | You, when you confirm you are 18 and in your profile | Apply the 18+ rule, show your profile, matching choices |
| Phone number (optional) | You, in your profile | Your account record, and so our administrators can identify you in the admin screens. It is not shown on your public profile |
| The phone number or email address of a person you invite to your agency | You, when you invite them from the agency screens. The person may not use HUH, and this is the only thing we hold about them | Address the invitation to them and match it to the account they sign up with. We send no SMS and no email: if they already have a HUH account with that verified contact, the invitation reaches them as a notification in the app, and if they sign up with that contact and verify it, the invitation waits for them on the agency screen. It is erased 30 days after the invitation is decided (section 7) |
| Bio and profile settings: who can see your profile, who can message you | You | Your profile and your privacy choices |
| Your 18+ declaration: the date of birth you entered and when you accepted these documents | You | Show that you confirmed your age and accepted the terms and this policy |
| Private messages, images, voice notes and paid media you send | You | Deliver them to the person you sent them to, or sell them |
| Live stream content: the stream listing, the chat in your stream, gifts sent in it | You and your viewers | Run the stream and its chat |
| One frame of your camera every 45 seconds while you are live | Your device, while you broadcast | Check the stream against our rules. The app shows you this sentence before you go live. The first time you go live it asks you to agree and keeps your answer for your account, so it does not ask a second time; without that agreement, frames are not sent |
| Call records: who called whom, when, how long, how it ended, what it cost | Our server and the app | Show your call history, charge calls correctly, answer abuse reports |
| Call and stream audio and video | Carried live between the people in the call or stream | Make the call or stream work. We do not record calls or streams |
| Coin balance, purchases, gifts, spends, refunds, earnings inside the app | Google Play and our server | Run the balance, keep accounting records |
| Reports and blocks you make, and reports other people make about you | You and other users | Safety and moderation |
| Message text you ask us to translate | You, when you tap translate on a message, and the messages in a match chat while automatic translation is on. Automatic translation is on by default in match chats and can be switched off in the app | Show you the translation |
| Push token and notification content | Your device and Google's notification service | Deliver call and message alerts. A message alert carries a short preview of the message |
| A hashed device identifier and an app-integrity token | Your device | Limit the free daily reward to one per device, and block automated abuse |
| Crash reports and diagnostics | Release builds only | Find and fix crashes |
| Network address (IP) | Your connection to our servers | Rate limiting, security, and server access logs |

We do **not** collect or use your precise or approximate location, and we do not work out where you are from your IP address. We do not collect your contacts, SMS, calendar, health data, files, browsing history or installed apps. We never read your address book: an agency invitation is one phone number or email address a manager types by hand, and it is the only contact detail we hold about a person who is not a user. We do not collect an ID document or a selfie. We do not use an advertising identifier, and the app has no advertising or analytics software other than crash reporting.

We do not hold your card details: purchases go through Google Play, and a card number never reaches us. The app and its backend do not collect or store bank details for payouts: no account number, no account holder's name and no bank name. A withdrawal request in the app records the amount, the route you asked for, when you asked, the decision taken on it and, once it is paid, the payment reference. Where the money is sent is arranged with our team outside the app. Withdrawals are switched off in the current version of the app, and while they are off we accept no withdrawal request.

## 3. How we use it

- Run the app: accounts, profiles, matching, chat, streams, calls, gifts, notifications.
- Keep money correct: balances, purchases, gifts, call charges, refunds, fraud checks.
- Keep people safe: the 18+ check, reports, blocks, moderation of streams and chats, suspension.
- Fix the app: crash reports.
- Keep the records the law requires, such as accounting records.

We do not sell your data. We do not use it for advertising.

## 4. Who can see it

| Who | What they see |
|---|---|
| Other users | Your public profile: name, profile photo, bio, country, badges and level, your rank, gifts you received publicly, and whether you are live. Your stream chat messages. Messages and media you send them |
| The person you are chatting with | The messages, images and voice notes you send them |
| The agency that invited you | The phone number or email address its manager typed, until it is erased (section 7) |
| Our staff, by role | Moderation staff see reports, the 18+ declarations and moderation results. Finance staff see purchase, gift and payout records. Super administrators see account records including the phone number you entered. Access is limited by role, and administrator changes are written to an audit log |
| Our service providers | See section 5 |

## 5. Who processes it for us

| Provider | What it handles |
|---|---|
| Google Firebase: Authentication, Firestore, Cloud Storage, Cloud Messaging, Crashlytics, App Check | Sign-in, profiles, chat messages and media, notifications, crash reports, abuse prevention |
| Google Gemini through Firebase AI Logic | Message text you ask us to translate |
| LiveKit | Audio and video of calls and streams while they are running |
| Google Play | Purchases and subscriptions |
| Our content-check provider: `[[MODERATION PROVIDER NAME]]` | The camera frames from live streams, and the result of the check on them. The frames go to the one provider we configure on our server, which is one of Google Cloud Vision, Sightengine or OpenAI. While no provider is configured, no frame leaves our own server |
| Our hosting provider: `[[HOSTING PROVIDER AND REGION]]` | Our database and API |

These providers process data on our instructions. Some of them operate outside your country; `[[OWNER: add the transfer wording your jurisdiction requires]]`.

## 6. Where it is stored and how it is protected

Account, chat and media data are in Google Cloud (Firestore and Cloud Storage). Money, call, moderation and account records are in our own database on `[[HOSTING PROVIDER AND REGION]]`. Everything travels over HTTPS, and release builds of the app refuse unencrypted connections. The app blocks screenshots and screen recording on calls, private chats, the wallet and the agency screens. Paid media is withheld until the payment has cleared. The app does not back itself up to the cloud.

## 7. How long we keep it

| Record | Kept for |
|---|---|
| Purchase, gift and coin ledger records | 5 years after your last transaction |
| Call records | 12 months after the call |
| The record of a finished stream | 12 months after it ends. Your totals for level and rank stay as totals |
| The result of a moderation check on a frame | 180 days, and longer while a report that depends on it is open. We keep the result, not the image |
| Your database record after you delete your account | 30 days, if nothing else needs it |
| The record of a payout: amount, route, the decision, and the payment reference | 1 year after the payout is paid, rejected or cancelled |
| The phone number or email address on an agency invitation | 30 days after the invitation is accepted, declined, cancelled or expires, and at once if either account is deleted. An invitation nobody answers expires 14 days after it is sent, and the 30 days run from then. The invitation record stays, with a hash of the contact instead of the contact, and that hash is deleted 5 years after the contact was, the same period as our money records |
| The emptied account record that our reports, moderation records and payout rows point at | No fixed period. It holds no name, photo, contact details or date of birth |
| Database backups | Up to 14 days |

Your messages, media and profile stay while your account exists. Translation is performed by Google: the text of a message you translate is processed by Google under its own terms, which keep it for a limited period for abuse and policy enforcement.

`[[OWNER: confirm the retention job is switched on in production before publishing this section. It ships switched off, and until it is on, these periods are what the software is built to do rather than what it does.]]`

## 8. Deleting your account

In the app: **Profile**, then **Account preferences**, then **Delete account and all data permanently**, then confirm, then sign in with Google once more so we know it is you. The app calls our server, which closes the account and deletes your content.

Deleted: your sign-in record, your 18+ declaration, your blocks, your friends list on both sides, your notification token, the messages you sent and the chat media they point at, streams you hosted, calls you started, reports you filed, the agency invitations you sent or received and the phone number or email address on them, unlocks you bought, and paid media you were selling that nobody bought. Your profile is emptied: the name, photo, bio, country, phone number, email address and date of birth are removed, and what is left is an account that shows as deleted and holds only its status, its role and the decisions taken about it, so that reports and records which point at it still make sense.

Kept: purchase, gift and ledger records (5 years), call records (12 months), the record of a finished stream (12 months), moderation results (180 days), the record of a payout (1 year), paid media somebody already bought (it is their purchase), a stream chat under an open report until the report closes, and backups for up to 14 days.

Your sign-in record is deleted, and any session still open stops working. We cannot contact you on that address again.

If you cannot use the app, write to `[[PRIVACY EMAIL]]` from the address on your Google account and we will do it for you.

## 9. Your choices

You can see and edit your profile, hide your profile, choose who may message you, switch automatic translation off, block and report people, and delete your account, all in the app. For anything else about your data, write to `[[PRIVACY EMAIL]]`.

`[[OWNER: add the specific rights your jurisdiction gives people, for example access, correction, portability, objection, and the authority they can complain to.]]`

## 10. Children

HUH is for adults. We ask for your date of birth and refuse anyone under 18. We do not ask for an ID document. A date of birth someone types is a declaration, not proof, so we also depend on reports, blocks and bans. If we learn that an account belongs to a child, we close it.

## 11. Changes

If we change this policy in a way that matters, we tell you in the app before the change applies.

## 12. Contact

`[[PRIVACY EMAIL]]`, `[[REGISTERED ADDRESS]]`
