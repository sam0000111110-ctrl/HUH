# Account deletion: what to do about messages, chat media and stream records

**Decided: A.** Sam chose hard deletion on 2026-12-06. The implementation is in progress; the rest of this page keeps the reasoning and the constraints the implementation has to meet, and section "What A has to get right" replaces the old side-by-side.


One decision, answered with **A** or **B**. Everything else in the deletion flow is either fixed or tracked in `docs/account-deletion.md`; this is the only part that needs a policy call.

## Where it stands

Today the app deletes the account, the profile document, the private identity document and the device's local copy, and the server soft-deletes its user row and disables sign-in. It does **not** touch what the user wrote or recorded: Firestore `messages` and `private_chats/{chatId}/messages`, Storage objects under `private_chats/{chatId}/{uid}/`, and the `streams`, `calls`, `reports`, `matches` and `unlocks` documents. The in-app confirmation, the web deletion page and the privacy policy all currently say messages are deleted. They are not.

## Path A: delete them at deletion time

**Scope**

| What | Where | How it would go |
|---|---|---|
| Private chat messages | `private_chats/{chatId}/messages/{id}` with `senderId` | collection-group query on `senderId == uid`, delete each document |
| Random-chat messages | `messages/{id}` with `senderId` | the same query on the collection |
| Chat media (images, voice notes, video) | Storage `private_chats/{chatId}/{uid}/{messageId}.ext` | parse the object path from each message document's media URL, delete the object |
| Stream records | `streams/{id}` where `hostUid == uid` | query by host, delete |
| Call records | `calls/{id}` where the user is a participant | query by participant, delete |
| Reports and unlocks | `reports`, `unlocks` written by the user | query by author, delete |

The mechanism already exists: the backend's Firebase admin bridge has `queryCollectionGroupPaths` (used today by the paid-media cleanup) and `deleteDocument`, so this is one server-side pass at the end of `DELETE /api/account`, not a new client loop. It needs a Firestore index on `senderId` for the collection group, and the deletion must not fail the account deletion when one document cannot be removed.

**What it does to the other person.** In a 1:1 chat the messages disappear from their thread as well; the conversation keeps only their own side. Anything already screenshotted, downloaded or shown in a notification stays. This is the main reason to prefer A only if the promise "deleted means deleted" is worth more than the other person's history.

**Aggregates.** Rank, badge levels and the daily counters are counts, not content. A can leave them as they are (a deleted account keeps its lifetime totals, attached to a uid that no longer exists) or recompute them. Leaving them is simpler and defensible: they identify nobody.

**The evidence problem.** Deleting a user's messages destroys moderation evidence. A user who harassed someone and then deleted their account would take the evidence with them, while the report against them is still open. Mitigation: skip messages that are referenced by an open moderation report or a report under review, and delete those on the normal retention clock instead.

**Effort.** About a day and a half: the server pass, the index, unit tests for the query shapes, and one manual run against a test project. Irreversible, so it needs a dry-run mode that logs what it would delete.

**Risk.** If the pass is wrong, it deletes the wrong user's content and there is no undo.

## Path B: keep them and say so

**Scope.** Nothing is deleted. Four places change their words, and one small code change makes the words honest.

**The wording, if you pick B**

- Privacy policy: "When you delete your account we delete your profile, your sign-in account, your blocks, your friends list and your device token. Messages, chat images, voice notes and stream records you sent are kept, because they are part of a conversation another person still has. Your display name on them is replaced with 'deleted account'. We keep them for [PERIOD] and then delete them."
- Delete-account page: the same list, in the same order as the app does it, with the same period.
- Data safety, "data deletion" answer: "Deleted: profile, account, blocks, friends, token. Retained: messages and stream records, for [PERIOD], because another user's conversation depends on them."
- The in-app confirmation string `up_delete_confirm_body` currently promises "ملفك الشخصي ورسائلك" are deleted. It would have to lose the messages.

**The code change B needs.** Messages store the sender's display name at send time, so a deleted account would keep appearing under its old name. B is only honest with a pass that rewrites `senderName` to "حساب محذوف" on the user's messages. That is the same collection-group query as A, updating instead of deleting: a few hours, not a day.

**The period.** Pick one: 30 or 90 days after deletion (needs a purge job, half a day), "while the other person's account exists" (no job, but unbounded), or indefinitely (no job, weakest answer). Google's account-deletion policy accepts retention that is disclosed and justified; "forever" is the version most likely to draw a review question.

**Effort.** Two hours of documents plus half a day for the display-name rewrite, plus half a day if you promise a purge period.

**Risk.** The app keeps promising in the dialog and on two pages until every one of those places is changed, and any one missed is a policy mismatch between the listing and the app.

## Side by side

| | A: delete | B: keep and declare |
|---|---|---|
| User expectation from today's dialog | matches | has to change in four places |
| Other person's thread | loses the other half | unchanged |
| Moderation evidence | destroyed unless excepted | kept |
| Effort | ~1.5 days | ~1 day, mostly words |
| Irreversible risk | yes | no |
| Play deletion answer | cleanest | needs a stated period and a reason |
| Firestore cost on deletion | one query pass per user | none |

## What I would pick

**A, with one exception**: keep any message that an open report or a moderation sample refers to, on the normal retention clock, and delete the rest. That keeps the promise the app already makes, gives Play the cleanest answer, and does not hand an abuser a way to erase the evidence against them.

## Not decided here

- the retention period for money records (accounting decision, `docs/legal/privacy-policy.md`)
- whether a deleted account keeps its lifetime rank totals (harmless either way; A's simple version keeps them)
- the operator's legal name, contact address and the backup window (still placeholders in `docs/legal/account-deletion-page.md`)

## What A has to get right

Constraints from the decision, plus what the data model actually allows.

**Scope, as built.** At deletion, by uid: the user's own message documents in `private_chats/{chatId}/messages` and in the top-level `messages`, the Storage objects their `mediaUri` and `voiceFilePath` point at under `private_chats/`, and the `streams`, `calls`, `reports` and `unlocks` documents that belong to them. Paid media is already handled by the existing cleanup, which keeps copies a buyer paid for. Every step stays idempotent and runs after the hardened server soft delete, so a retry finishes rather than duplicating, and a failure is reported instead of being swallowed.

**The open-report exception, as far as the data allows.** Firestore reports (`reports/{id}`) carry `reportType`, `streamId`, `reporterId`, `status`, and no message id; the backend's `moderation_reports` and `moderation_samples` carry a stream id and a target uid, also no message id. So "a message an open report refers to" can only mean the stream chat of a stream that has an open report. That is what the implementation keeps: message documents whose `streamId` belongs to a stream with a report still in `PENDING_REVIEW`, with the reason recorded in the audit log. A 1:1 message cannot be excepted today because nothing points at it; making that possible means writing a message reference into future reports, which is a separate change.

**The other person's view of a 1:1 thread.** Deleting the sender's message documents removes those messages from both sides: the other participant keeps their own messages and loses the other half of the conversation, including any media the deleted user sent them. There is no tombstone and no "deleted account" placeholder, because a tombstone would keep a row per message alive and the point of A is that the content is gone. The empty thread then looks like a thread where the other person said nothing; the chat document itself stays until the other person deletes it or the chat is removed.

**Aggregates.** Rank, badge levels, `broadcaster_stats`, `daily_activity_counters` and the ledger keep the deleted user's lifetime totals. They are counts, not content, and they identify nobody once the profile row is blanked and the uid no longer resolves. Recomputing them would rewrite other people's rank positions after the fact, which is worse than leaving a frozen count behind. This is a decision, not an oversight: state it in the policy.

**Money and backups, as decided.** Money records: 5 years after the last transaction. Backups: the 14-day database dump is the only configured backup, and there is no separate backup of the chat, profile or media stores, so a deletion is undone by a restore only within that window and only for the database.
