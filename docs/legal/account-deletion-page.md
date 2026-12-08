# Account deletion page (DRAFT, content for the public URL Google Play requires)

> **Draft, not published.** This is the text for the public page. Host it at a stable `https://[[DOMAIN]]/delete-account` URL and put that URL in Play Console under App content, Data safety, "Delete account URL". The page must name the app and the developer exactly as the store listing does. Strip the `[evidence]` notes. An older draft with the same purpose is `web/delete-account.html`. This file replaces its wording: it fixes the in-app path steps and adds the sign-in step and the two blocked cases.

---

## Delete your HUH account

App: **HUH**. Developer: `[[LEGAL ENTITY NAME]]`.

### Delete it in the app (fastest)
1. Open HUH and sign in.
2. Open the **Profile** tab.
3. Tap **Delete account** (the red button, "حذف الحساب وجميع البيانات نهائياً").
4. Read the confirmation and tap **Yes, delete permanently**.
5. Sign in with Google again when asked. This proves it is you and makes sure the deletion can finish.

[evidence: `UserProfileSettingsCards.kt:571` and `:639`, `UserProfileScreen.kt:781`, `AccountDeletionReauth.kt`]

Deleting cannot be undone. Any coins left in your balance are lost. `[[OWNER DECISION: confirm]]`

### Delete it without the app
Email `[[PRIVACY EMAIL]]` from the email address linked to your Google sign-in. Use the subject "Delete my HUH account" and include your display name. We reply to confirm and finish within `[[N, e.g. 30]]` days. [evidence: `docs/account-deletion.md` section 7. There must be a real inbox and a person who answers it before this goes live.]

### What we delete
- Your profile, sign-in, date of birth and age declaration, blocks, friends list and notification token.
- The messages you sent, and the chat images and voice notes they point at. In a one-to-one chat the other person's copy of those messages goes too.
- Streams you hosted, calls you started, reports you filed, and paid images you unlocked.
- Paid images and videos you were selling that nobody bought.

[evidence: `DELETE /api/account` in `server.js:1353`, `contentRetention.js`, `paidMediaRetention.js`, `docs/account-deletion.md` section 4]

### What we keep, and for how long
| Kept | Why | For how long | Evidence |
|---|---|---|---|
| Purchase, gift and coin ledger records | Accounting and tax law | 5 years after your last transaction | `retentionPurge.js` `moneyRetentionYears` |
| Call records (who, when, how long) | Abuse reports and billing questions | 12 months after the call | `callRecordMonths` |
| Record of a finished stream | Abuse reports | 12 months after it ends. Your totals for level and rank stay as totals | `streamRecordMonths` |
| Moderation results from stream checks | Safety | 180 days, longer while a report about them is open | `moderationEvidenceDays` |
| A stream chat that is under an open report | It is evidence | Until the report is closed | `contentRetention.js`, `content_purge_queue` |
| Paid images another person already bought | It is their purchase | Stays with the buyer | `paidMediaRetention.js` |
| A record that a device failed the 18+ check | So the same device cannot try again | `[[OWNER: no period is set in the code. Decide and add one]]` | `underage_device_locks` |
| Database backups | Recovery | Up to 14 days | `[[CONFIRM in the cloud project, not in the repo]]` |

Other users who matched with you see an account named "deleted account". We do not use kept records for anything else.

> **Read this before publishing:** these periods are what `backend/src/retentionPurge.js:46-56` defines, and that job ships switched off (`enabled: false`, `dryRun: true`). Until it is enabled in the deployment, the periods describe what the code defines, not what the running service does. Either enable the purge or publish the page with this sentence kept in.


### If the deletion fails
You see an error in the app. Try again, or email `[[PRIVACY EMAIL]]`.

[Privacy Policy](`[[PRIVACY POLICY URL]]`) | Contact: `[[PRIVACY EMAIL]]`
