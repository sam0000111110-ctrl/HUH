# Account deletion: what the code does today

Audit of the shipped code at `25b8221` (2026-12-06). This is the internal document: every claim below names the file and line it came from. The page meant for publishing is `web/delete-account.html`; the Play Console answers are in `docs/data-safety.md`; the policy text is `docs/privacy-policy.md`.

Where the code does **not** do something the public pages say it does, that is written as a gap in section 5. Nothing here is aspirational.

## 1. Where the user starts

| Step | What the user sees | Code |
|---|---|---|
| 1 | Profile tab, account card, a red text button "حذف الحساب وجميع البيانات نهائياً" (`up_delete_account`), testTag `btn_delete_account_action` | `UserProfileSettingsCards.kt:571` |
| 2 | Confirmation dialog: title `up_delete_confirm_title` ("تأكيد حذف الحساب نهائياً"), body `up_delete_confirm_body` ("سيتم حذف ملفك الشخصي ورسائلك وصلاحية الدخول نهائياً ولا يمكن التراجع عن هذا الإجراء. هل تريد المتابعة؟"), confirm `up_delete_yes` ("نعم، احذف نهائياً") | `UserProfileSettingsCards.kt:639` |
| 3 | Confirm calls `onDeleteAccount()` → `viewModel.deleteAccountPermanently()` | `UserProfileScreen.kt:781` |

There is no Settings screen in the flow: the button lives on the Profile tab. The confirmation dialog is the only confirmation step, and it is dismissible with no side effect.

## 2. What the app does, in order

`AyerViewModel.deleteAccountPermanently` (`AyerViewModel.kt:1500`) calls `AyerRepository.deleteAccountPermanently` (`AyerRepository.kt:1613`), which runs these steps in this order:

| # | Step | Code | If it fails |
|---|---|---|---|
| 1 | `DELETE api/account` with the bearer token | `BackendPlatformApi.kt:937` | any non-2xx stops the flow: nothing else is deleted and the user sees `err_account_delete_failed`. If `platformApi` or the bearer is null the call is **skipped** and the flow continues (gap G1). |
| 2 | Firestore cleanup for `users/{uid}` | `FirestoreChatService.kt:1132` | the returned `Result` is never checked (gap G2) |
| 2a | deletes the subcollections `private_settings`, `blocks`, `friends`, `badges`, `activity` | same | per-document failures are swallowed |
| 2b | deletes `age_verifications/{uid}` and then the `users/{uid}` document | same | a throw returns `err_auth_delete_user_data`, which step 2 ignores |
| 3 | `FirebaseAuth.currentUser.delete()` | `AyerRepository.kt:1626` | `RecentLoginRequired` → failure with "تتطلب سياسة الأمان إعادة تسجيل الدخول قبل حذف حساب المصادقة نهائياً." (gap G3); any other exception → failure |
| 4 | clear the local session: stop Firestore observers, empty the Room user/transaction/notification tables, reset engagement state | `AyerRepository.kt:587` | n/a |

On success the ViewModel logs the user out and shows `vm_account_deleted` (`AyerViewModel.kt:1503`).

The order matters: steps 1 and 2 both run **before** step 3, so a failure at step 3 leaves the account deleted in two places and alive in the third (gap G3).

## 3. What the server does

`DELETE /api/account` at `backend/src/server.js:1097` runs four things:

1. `terminateAllUserRealtimeSessions` drops the user's live streams and calls.
2. `activeLedger.deleteUserAccount` (`ledgerStore.js:5600` for Postgres, `:2734` for the in-memory store) is a **soft** delete: sets `deleted_at`, rewrites `display_name` to `حساب محذوف`, blanks `email`, `dob`, `bio`, `photo_url`; deletes the `age_verifications` row and the `user_blocks` rows in both directions; writes one `ACCOUNT_DELETED` row to `audit_logs`. The `users` row itself stays.
3. `adminBridge.disableAndRevokeUser` (`firebaseAdminBridge.js:382`) disables the Firebase Auth user and revokes refresh tokens. Failure is swallowed.
4. `cleanupPaidMediaForDeletedUser` (`paidMediaRetention.js`): for every `protected` document whose `senderId` is the uid, deletes the Storage objects under `paid_media/` (the original plus every staged tier) and then the document. Copies already delivered to buyers under `delivered_paid/` stay, by design. Failure is swallowed.

## 4. Deleted, kept, not deleted

### Deleted today
- the Firebase Auth account, when step 3 succeeds
- `users/{uid}` and its five subcollections, including the push token at `users/{uid}/private_settings/notifications.fcmToken`
- `age_verifications/{uid}` in Firestore and the `age_verifications` row in Postgres
- the identifying fields of the `users` row (the row itself stays, soft-deleted)
- `user_blocks` rows, both directions
- live realtime sessions
- unpaid-for paid media: Storage objects under `paid_media/` and their `protected` documents
- the device's local database

### Kept on purpose
- money: `ledger_entries`, `wallet_accounts`, `iap_transactions`, `payout_requests`, `subscriptions`, `subscription_grants`, `gift_events`
- call and stream records: `call_sessions`, `call_completions`, `broadcast_sessions`, `broadcaster_stats`, `daily_activity_counters`
- safety: `moderation_reports`, `moderation_samples`, `underage_device_locks`, `audit_logs`
- paid media a buyer already bought (their purchase, not the deleted user's inventory)

No retention period for any of these is defined in the code, and nothing purges soft-deleted users (gap G5).

### Not deleted today
- Firestore top-level collections the app writes: `messages`, `private_chats`, `streams`, `calls`, `reports`, `matches`, `unlocks`
- Storage: chat images and voice notes under `private_chats/`; only `paid_media/` is cleaned
- other users' `friends` documents that point at the uid
- the buyer's copy of paid media (intended, but not disclosed in the app)

## 5. Gaps, in the order they matter for release

**G1. the server call can be skipped silently.** `AyerRepository.kt:1616` only calls the server when both `platformApi` and the bearer are non-null. With no backend configured, or a session that lost its token, the app deletes the Firestore data and the Auth account and reports success while the server-side account (ledger, wallet, blocks, moderation records) is untouched. *Fix: fail the flow when the server call cannot be made, or queue it.*

**G2. Firestore failures are ignored.** `AyerRepository.kt:1624` discards the `Result`. A user can be told the account is deleted while `users/{uid}` is still there. *Fix: check the result and fail before deleting the Auth account.*

**G3. a recent-login failure leaves the account half-deleted.** Steps 1 and 2 have already run; only the Auth account survives, disabled and with tokens revoked. There is no re-authentication flow anywhere in the app, so the user cannot finish it themselves; the message tells them to sign in again, but signing in is now impossible for a disabled user. *Fix: re-authenticate before starting, or move the Auth deletion first.*

**G4. messages, chat media and stream content survive deletion.** The confirmation dialog and both public pages say messages are deleted. Nothing deletes `messages`, `private_chats`, `streams`, `calls`, `reports`, `matches`, `unlocks`, or the `private_chats/` Storage objects. This is the gap Play's account-deletion policy is most likely to catch. *Fix options: delete by uid across those collections at deletion time, or declare the retention in Data safety and on the deletion page. The two paths, their cost and their wording are laid out side by side in `docs/account-deletion-retention.md`.*

**G5. no retention period, no purge job.** Money, safety and audit records are kept forever; `deleted_at` is written and never acted on. *Fix: a stated retention period per table plus a scheduled purge.*

**G6. the public pages describe a different flow.** `web/delete-account.html` says "Go to Settings" (the button is on Profile) and lists "profile, messages, media and device tokens" as deleted, which overstates G4. `docs/privacy-policy.md` repeats it in "How long we keep it". *Fix: align both with sections 2 to 4 of this file.*

**G7. the web path is not usable yet.** `web/delete-account.html` still carries PLACEHOLDER values for the contact address and both retention periods, and there is no inbox or process behind it.

**G8. buyer copies of paid media are kept, and nothing tells the user.** Intended, but it has to be stated on the deletion page and in Data safety.

## 6. What Play needs, mapped

| Requirement | State |
|---|---|
| In-app deletion path | present (section 1) |
| Web deletion path | page exists, contact and retention are placeholders (G7) |
| Deletion covers the data types declared in Data safety | **not yet**: messages, chat media and stream content survive (G4) |
| Retention of what is kept is stated | **not yet** (G5, G8) |
| Answers sheet kept in sync with the build | `docs/data-safety.md`, one row to update once G4 is decided |

## 7. Not determined from the code
- the retention period for money and safety records: an accounting/legal decision, not a code default
- the Firebase backup window for Firestore and Storage, set in the Google Cloud project, not in this repo
- the contact address and the operator's legal name for the published pages
