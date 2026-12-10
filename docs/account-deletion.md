# Account deletion: what the code does today

Audit of the shipped code at `25b8221` (2026-12-06), updated for the content-deletion work merged after it. Gaps G1 to G4 and G6 are closed in the code; what is left is listed in section 5. This is the internal document: every claim below names the file and line it came from. The page meant for publishing is `docs/legal/account-deletion-page.md`; the Play Console answers are in `docs/legal/data-safety-answer-sheet.md`; the policy text is `docs/legal/privacy-policy.md`.

Where the code does **not** do something the public pages say it does, that is written as a gap in section 5. Nothing here is aspirational.

## 1. Where the user starts

| Step | What the user sees | Code |
|---|---|---|
| 1 | Profile tab, account card, a red text button "حذف الحساب وجميع البيانات نهائياً" (`up_delete_account`), testTag `btn_delete_account_action` | `UserProfileSettingsCards.kt:543-553` |
| 2 | Confirmation dialog: title `up_delete_confirm_title` ("تأكيد حذف الحساب نهائياً"), body `up_delete_confirm_body` ("سيتم حذف ملفك الشخصي ورسائلك وصلاحية الدخول نهائياً ولا يمكن التراجع عن هذا الإجراء. هل تريد المتابعة؟"), confirm `up_delete_yes` ("نعم، احذف نهائياً") | `UserProfileSettingsCards.kt:612-635` |
| 3 | Confirm calls `onDeleteAccount()` → `viewModel.deleteAccountPermanently()` | `UserProfileScreen.kt:822-823` |

There is no Settings screen in the flow: the button lives on the Profile tab. The confirmation dialog is the only confirmation step, and it is dismissible with no side effect.

## 2. What the app does, in order

`AyerViewModel.deleteAccountPermanently` (`AyerViewModel.kt:2245`) re-authenticates first (`:2245-2249`, `AccountDeletionReauth`) and then calls `AyerRepository.deleteAccountPermanently` (`AyerRepository.kt:2480`), which runs these steps in this order:

| # | Step | Code | If it fails |
|---|---|---|---|
| 1 | `DELETE api/account` with the bearer token | `BackendPlatformApi.kt:1264` | any non-2xx stops the flow: nothing else is deleted and the user sees `err_account_delete_failed`. If `platformApi` is null or the bearer is blank the flow fails here, before anything is deleted (`AyerRepository.kt:2481-2486`); the call cannot be skipped. |
| 2 | `FirebaseAuth.currentUser.delete()` | `AyerRepository.kt:2499` | `RecentLoginRequired` → failure with "تتطلب سياسة الأمان إعادة تسجيل الدخول قبل حذف حساب المصادقة نهائياً." (gap G3); any other exception → failure |
| 3 | clear the local session: stop Firestore observers, empty the Room user/transaction/notification tables, reset engagement state | `AyerRepository.kt:1010` | n/a |

On success the ViewModel logs the user out and shows `vm_account_deleted` (`AyerViewModel.kt:2259`).

The order matters: step 1 runs **before** step 2, so a failure at step 2 leaves the server-side account deleted and the Auth account alive (gap G3). The Firestore documents are not part of this table any more: the server deletes them inside step 1, under `DELETE /api/account` (section 3).

## 3. What the server does

`DELETE /api/account` at `backend/src/server.js:1952` runs these in order:

<<<<<<< HEAD
1. `activeLedger.getAccountDeletionMoneySummary` (`:1956`) reads what the account still holds while it exists, so the person is told in their own numbers what goes with the account. A read: it never blocks the deletion.
2. `terminateAllUserRealtimeSessions` (`:1957`) drops the user's live streams and calls.
3. `activeLedger.deleteUserAccount` (`ledgerStore.js:10639` for Postgres, `:5125` for the in-memory store) is a **soft** delete: sets `deleted_at`, rewrites `display_name` to `حساب محذوف`, blanks `email`, `dob`, `bio`, `photo_url`; deletes the `age_verifications` row and the `user_blocks` rows in both directions; writes one `ACCOUNT_DELETED` row to `audit_logs`. The `users` row itself stays.
4. `accountGate.invalidate` (`:1966`) drops the gate's cached user object for this uid, so the deleted account stops passing `assertAccountActive` on every route before its entry would have expired. `clear()` would empty every other user's entry too, which is the stampede that cache exists to prevent.
5. `deleteAuthUserForDeletedAccount` (`:1972`, defined at `accountAuthDeletion.js:33`) deletes the Firebase Auth record rather than disabling it: a disabled record keeps the address and the phone number, so signing up again would collide with an account the person left. `disableAndRevokeUser` (`firebaseAdminBridge.js:666`, reached through `accountAuthDeletion.js:17-24`) is the fallback when the delete is unavailable or fails, and a failure here never fails the request.
=======
1. `activeLedger.getAccountDeletionMoneySummary` (`backend/src/server.js:1988`) reads what the account still holds while it exists, so the person is told in their own numbers what goes with the account. A read: it never blocks the deletion.
2. `terminateAllUserRealtimeSessions` (`backend/src/server.js:1989`) drops the user's live streams and calls.
3. `activeLedger.deleteUserAccount` (`ledgerStore.js:10524` for Postgres, `:5053` for the in-memory store) is a **soft** delete: sets `deleted_at`, rewrites `display_name` to `حساب محذوف`, blanks `email`, `dob`, `bio`, `photo_url`; deletes the `age_verifications` row and the `user_blocks` rows in both directions; writes one `ACCOUNT_DELETED` row to `audit_logs`. The `users` row itself stays.
4. `accountGate.invalidate` (`backend/src/server.js:1998`) drops the gate's cached user object for this uid, so the deleted account stops passing `assertAccountActive` on every route before its entry would have expired. `clear()` would empty every other user's entry too, which is the stampede that cache exists to prevent.
5. `deleteAuthUserForDeletedAccount` (`backend/src/server.js:2004`, defined at `accountAuthDeletion.js:33`) deletes the Firebase Auth record rather than disabling it: a disabled record keeps the address and the phone number, so signing up again would collide with an account the person left. `disableAndRevokeUser` (`firebaseAdminBridge.js:666`, reached through `accountAuthDeletion.js:17-24`) is the fallback when the delete is unavailable or fails, and a failure here never fails the request.
>>>>>>> 46390c7c (docs(check): fail a continuation on what it can prove, report what it cannot)
6. `cleanupPaidMediaForDeletedUser` (`paidMediaRetention.js`): for every `protected` document whose `senderId` is the uid, deletes the Storage objects under `paid_media/` (the original plus every staged tier) and then the document. Copies already delivered to buyers under `delivered_paid/` stay, by design. Failure is swallowed.
7. `deleteFriendsForDeletedUser` (`backend/src/server.js:2012`) deletes both copies of a friendship, because one of them lives in the other person's account and the rules refuse client writes now.
8. `deleteAccountScopedDocuments` (`backend/src/server.js:2016`) deletes the identity subcollections the client sweep used to cover - `private_settings`, `blocks`, `friends`, `badges`, `activity` - and the `age_verifications/{uid}` document, all from the admin bridge because the account's own writes are refused by then.
9. `anonymizeProfileForDeletedUser` (`backend/src/server.js:2020`) keeps the `users/{uid}` document as the referent every report, moderation record and payout row points at: what names or shows a human goes, what records the account's status, role and the decisions taken about it stays.
10. `markAccessRevoked(uid, 'DELETED')` (`backend/src/server.js:2020-2024`, defined at `:396`) writes the revocation mark on the surviving profile document, so a token the account still holds is refused by the rules on its next snapshot rather than only when it expires.
11. `cleanupContentForDeletedUser` (`contentRetention.js`), what the user wrote:
   - a collection-group query on `messages` where `senderId` is the uid, which covers both `private_chats/{chatId}/messages/{id}` and the top-level `messages/{id}`. For each document: the Storage objects its `mediaUri` and `voiceFilePath` point at are deleted when the path starts with `private_chats/`, then the message document.
   - the exception: a message whose `streamId` still has a `reports` document in `PENDING_REVIEW` is kept and counted in `keptForOpenReport`. Nothing in the data model points at a single message, so the whole chat of that stream stays until the report closes.
   - then the user's own `streams` (`hostUid`), `calls` (`callerUid`), `reports` (`reporterId`) and `unlocks` (`uid`) documents.
   - every step is counted, nothing throws, and the counts come back in the response as `contentCleanup` and are written to `audit_logs` as one `ACCOUNT_CONTENT_CLEANUP` row (`ledgerStore.recordAccountDeletionCleanup`). The whole cleanup is idempotent, so a retry after a partial run finishes it.

### 3a. What the cleanup leaves behind, and how it is finished

The deletion never guesses. Where it has to keep something, it writes a row to the Firestore collection `content_purge_queue` first, and `contentPurge.js` drains that queue:

| Row | Written when | Finished when |
|---|---|---|
| `OPEN_REPORT` | a chat's stream still has a report in `PENDING_REVIEW`, so the chat is evidence | the report is no longer `PENDING_REVIEW`: its media objects and messages are deleted, then the row |
| `MESSAGE_MEDIA` | a Storage object under `private_chats/` would not delete, so the message that references it is kept | the objects delete, then the message, then the row |
| `ACCOUNT_CONTENT_RETRY` | the report state could not be read, so the whole cleanup stopped without deleting anything | the report state reads cleanly and the cleanup runs to the end |

- Each row carries `attempts` and `lastAttemptAt`, and a row is removed only after the work it names is done, so a crash leaves the work queued rather than lost.
- **Fail safe:** an unreadable report set is never treated as an empty one. If `reports` cannot be read, the cleanup deletes nothing that might be under review and queues the account for a retry; the purge pass also stops rather than letting rows through.
- **The user's own open reports** are kept, not deleted: deleting one would silently cancel a review and release the chat it protects. The reporter is detached from it instead (`reporterId` becomes `deleted_account`, `reporterName` is blanked, `reporterDeletedAt` is stamped) and the count is recorded. Resolved reports the user filed are deleted as before.
- The queue is drained by a timer in the server process: `CONTENT_PURGE_ENABLED` (default on), `CONTENT_PURGE_INTERVAL_MS` (default 10 minutes, floor 60 seconds), one pass 45 seconds after boot so a restart finishes what the last run left, and `runContentPurgeNow()` on the server object for a manual pass. Each pass that examined anything writes one row to `content_purge_log`.
- Tests: `backend/test/contentRetention.test.js` covers the unreadable-report stop, the media-object retry, the open report filed by the deleting account, the purge leaving a chat alone while its report is open, the purge deleting it once the report closes, the purge stopping when reports are unreadable, and the queued account cleanup finishing later.

## 4. Deleted, kept, not deleted

### Deleted today
- the Firebase Auth account, when step 3 succeeds
- `users/{uid}` and its five subcollections, including the push token at `users/{uid}/private_settings/notifications.fcmToken`
- `age_verifications/{uid}` in Firestore and the `age_verifications` row in Postgres
- the identifying fields of the `users` row (the row itself stays, soft-deleted)
- `user_blocks` rows, both directions
- live realtime sessions
- unpaid-for paid media: Storage objects under `paid_media/` and their `protected` documents
- every `messages` document whose `senderId` is the uid, in `private_chats/{chatId}/messages` and in the top-level `messages`
- the chat images and voice notes under `private_chats/` those messages point at
- `streams` documents the uid hosted, `calls` documents it started, `reports` it filed, `unlocks` it owns
- the device's local database

### Kept on purpose
- money: `ledger_entries`, `wallet_accounts`, `iap_transactions`, `payout_requests`, `subscriptions`, `subscription_grants`, `gift_events`
- call and stream records: `call_sessions`, `call_completions`, `broadcast_sessions`, `broadcaster_stats`, `daily_activity_counters`
- safety: `moderation_reports`, `moderation_samples`, `underage_device_locks`, `audit_logs`
- paid media a buyer already bought (their purchase, not the deleted user's inventory)
- a stream chat whose stream still has a report in `PENDING_REVIEW`, until that report closes (G9 tracks the purge)

Retention, decided 2026-12-06: money records are kept 5 years after the last transaction. A database backup can hold deleted rows for up to 14 days; there is no separate backup of the chat, profile or media stores. Nothing purges soft-deleted users or expired money records yet (G5).

### Not deleted today, and why
- `matches` documents that name the uid. A match is one document shared by two people, and deleting it would remove the other person's match from their list too. The other person sees the account as deleted (`users` row rewritten to `حساب محذوف`), which is the behaviour people expect from a dating app. Decided 2026-12-06; reversible by adding `matches` to `OWNED_COLLECTIONS` in `contentRetention.js`.
- other users' `friends` documents that point at the uid. Those documents belong to the other user's account; the profile they point at is already blank.
- the buyer's copy of paid media. It is the buyer's purchase, and it is now stated on the deletion page and in Data safety.

## 5. Gaps, in the order they matter for release

The entries marked **Closed** below are kept as the record of what was wrong and what closed it, because each one changed the flow's shape; the ones without that word are open.

**Resolved.** G1 (server call skipped silently), G2 (Firestore result ignored), G3 (recent-login failure left a half-deleted account) were closed by the deletion hardening; the flow now fails instead of skipping, the document cleanup moved to the server, and it re-authenticates before anything irreversible runs (`AccountDeletionReauth`). G4 (messages, chat media and stream content survived deletion) is closed by `contentRetention.js`; G6 (public pages described a different flow) is closed by this change:

**G1. the server call can be skipped silently.** Closed. `deleteAccountPermanently` (`AyerRepository.kt:2480`) cannot reach the Auth delete without a server call: `:2481-2482` returns `Result.failure(err_account_delete_unavailable)` when `platformApi` is null, `:2483-2486` returns `Result.failure(err_account_delete_reauth)` when the bearer is blank, and `:2487-2495` turns any non-2xx into a failure. All three happen before the Auth delete at `:2499` and before `clearLocalSessionData()` at `:2508`, so there is no path that reports success with the server-side account untouched. The gap was real when the flow deleted Firestore data locally first; that step is gone (section 2).

**G2. Firestore failures are ignored.** Closed, and the sentence it used to carry has no referent: the app's flow makes no Firestore write whose result could be ignored. `deleteAccountPermanently` (`AyerRepository.kt:2480-2510`) is the server call, the Auth delete at `:2499` and `clearLocalSessionData()` at `:2508`. The document cleanup runs on the server inside `DELETE /api/account` (`backend/src/server.js:1984-2028`): `cleanupPaidMediaForDeletedUser` (`:2008`), `deleteFriendsForDeletedUser` (`:2012`), `deleteAccountScopedDocuments` (`:2016`, the subcollections and the age-verification document), `anonymizeProfileForDeletedUser` (`:2020`) and `cleanupContentForDeletedUser` (`:2028`), each `.catch(() => null)` so cleanup never fails the deletion. What a reader should check there is the server's error path, not a client-side `Result`.

**G3. a recent-login failure leaves the account half-deleted.** Closed. The re-authentication runs **before** anything irreversible: `AyerViewModel.kt:2245-2249` re-authenticates through `AccountDeletionReauth` and returns with `err_account_delete_reauth` if that fails, so the server call and the Auth delete are never reached with a stale login. A late `FirebaseAuthRecentLoginRequiredException` inside `AyerRepository.deleteAccountPermanently` is mapped to the same failure at `app/src/main/java/com/example/data/repository/AyerRepository.kt:2500-2501` instead of being swallowed. What remains is the order, not a gap: step 1 runs before step 2, so a failure at step 2 leaves the server-side account deleted and the Auth record alive, and `app/src/main/java/com/example/data/repository/AyerRepository.kt:2502-2503` treats `FirebaseAuthInvalidUserException` as the goal state, which is what a retry after a partial run sees, so re-running the flow finishes it.

**G4. messages, chat media and stream content survive deletion.** Closed by `contentRetention.js`, which the server runs inside `DELETE /api/account` (`backend/src/server.js:2028`): `cleanupContentForDeletedUser` deletes every `messages` document whose `senderId` is the uid across both `private_chats/{chatId}/messages` and the top-level `messages`, the `private_chats/` Storage objects those messages point at, and the user's own `streams`, `calls`, `reports` and `unlocks` documents (section 3, step 11). It keeps two things on purpose and queues them instead of guessing: a stream chat whose stream still has a report in `PENDING_REVIEW`, and a message whose media object would not delete. The gap was real when the client deleted nothing server-side; the decision record for the retention that remains is `docs/account-deletion-retention.md`, and what is still open is the purge, G9.

**G5. no purge job.** The retention periods are now decided (money 5 years after the last transaction; a stream chat under an open report until the report closes), but nothing enforces them: `deleted_at` is written and never acted on, and no job deletes expired money records. The published pages state the policy; the enforcement is the remaining work. *Fix: a scheduled purge keyed on `deleted_at` and on the last transaction date, plus a test that it does not touch a row an open report needs.*

**G6. the public pages describe a different flow.** `docs/legal/account-deletion-page.md` says "Go to Settings" (the button is on Profile) and lists "profile, messages, media and device tokens" as deleted, which overstates G4. `docs/legal/privacy-policy.md` repeats it in "How long we keep it". *Fix: align both with sections 2 to 4 of this file.*

**G7. the web path is not usable yet.** The retention periods are filled in; the contact address is still a PLACEHOLDER (the operator's own fields are the open item in `docs/PRODUCTION_CHECKLIST.md`), and there is no inbox or process behind it.

**G8. buyer copies of paid media are kept.** Intended, and now stated on the deletion page and in Data safety.

**G9. the purge queue is drained by a timer in the server process, and a row can park for a human.** The queue is drained inside the server process (`backend/src/server.js:4797`, `CONTENT_PURGE_INTERVAL_MS` with a 60-second floor, one pass calling `runContentPurgeNow` at `:4800`), so queued work waits while the process is down and resumes on the next pass. A row that keeps failing is retried `MAX_ACCOUNT_RETRY_ATTEMPTS` times and then marked `NEEDS_HUMAN` with its attempt count and last error instead of being retried for ever or dropped (`backend/src/contentPurge.js:136-145`, `markNeedsHuman` at `:277`). One `console.warn` names the parked rows at the moment they are parked (`:243-248`); nothing reads them again, and H241 carries that.

## 5a. Publication gates

Two different things gate the published copy, and they are not the same switch:

1. **Identity placeholders.** Operator legal name, address and contact email are still placeholders (`docs/PRODUCTION_CHECKLIST.md`). Filling them in says nothing about retention.
2. **Retention enforcement.** The deletion of an account's content is built and enforced by the code above. Every retention period the public pages state is now carried out by one job: `retentionPurge.js` (migrations `012_retention_purge.sql` and `013_record_retention_windows.sql`, `docs/RETENTION.md`). It deletes money records past 5 years after the last transaction, a soft-deleted `users` row once its grace period has passed and nothing of it is left inside the money window, call records 12 months after the call, the raw row of a finished stream 12 months after it ended (the rank aggregates in `broadcaster_stats` are kept), and moderation evidence 180 days after capture, extended while a report that references it is open. It never deletes an account with an open hold, payout or report, never deletes evidence an open report references, and an unanswerable check keeps the record instead of deleting it.

   One thing is still open: the job ships **off, and dry-run when on**. Until it is switched on and a dry-run pass has been read, every retention sentence on the public pages describes what the code does when switched on, not what is running today. The order is:

   1. `RETENTION_PURGE_ENABLED=true`, leaving `RETENTION_PURGE_DRY_RUN` at its default `true`. The job starts and only counts and logs.
   2. Read at least one `RETENTION_PURGE_DRY_RUN` row in `audit_logs`. `details` carries the account cutoffs and `details.records`, one entry per record table with `wouldDelete` and hashed ids.
   3. `RETENTION_PURGE_DRY_RUN=false`. From that pass on the periods are carried out.

   **Which published sentences depend on those two flags.** Until step 3, these are commitments, not descriptions:

   - Privacy policy and the web privacy page: "Purchase, gift and ledger records are kept for 5 years after your last transaction" (the 5-year expiry itself; the deletion of the account is not gated).
   - Privacy policy and the web privacy page: "Call records ... are kept for 12 months after the call, then deleted."
   - Privacy policy and the web privacy page: "The record of a finished stream ... is kept for 12 months, then deleted."
   - Privacy policy and the web privacy page: "Moderation evidence ... is kept for 180 days, and longer while a report that depends on it is still open."
   - The account deletion page's line about purchase, gift and ledger records being kept for 5 years.

   Sentences that do **not** depend on those flags: the deletion list itself (content deletion runs today, on every request), the stream-chat-under-review line, and the 14-day backup line (a Google Cloud project setting, not this job).

So "initial cleanup landed" (the deletion now deletes what it says) and "retention policy enforced" (every period on the page is carried out by a job) are different states. Today the first is true. The second is true in code for money records, account rows, call records, stream records and moderation evidence, and becomes true in production the moment the purge flag is flipped after a dry-run review. Nothing on the retention side is left undecided.

## 6. What Play needs, mapped

| Requirement | State |
|---|---|
| In-app deletion path | present (section 1) |
| Web deletion path | page exists, contact and retention are placeholders (G7) |
| Deletion covers the data types declared in Data safety | yes: section 3 steps 1 to 5 |
| Retention of what is kept is stated | stated on both pages; not yet enforced (G5) |
| Answers sheet kept in sync with the build | `docs/legal/data-safety-answer-sheet.md`, updated with this change |

## 7. Not determined from the code
- ~~the retention period for safety and abuse records~~ decided: call records 12 months after the call, raw stream rows 12 months after the stream, moderation evidence 180 days and longer while a report is open. Records of a decision (`moderation_reports`, `call_alerts`) are kept with no period; see `docs/RETENTION.md`.
- the backup window as a project setting: the published pages state a 14-day database backup with no separate backup of the chat, profile or media stores. That setting lives in the Google Cloud project, not in this repo, and is worth confirming there before publishing.
- the contact address and the operator's legal name for the published pages (the open item in `docs/PRODUCTION_CHECKLIST.md`).
