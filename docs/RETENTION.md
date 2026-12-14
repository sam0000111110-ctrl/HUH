# Retention enforcement

The job that makes the retention periods on the published pages true. Code: `backend/src/retentionPurge.js`, migrations `012_retention_purge.sql` and `013_record_retention_windows.sql`, tests `backend/test/retentionPurge.test.js`.

## What it purges

| Record | Window | Where the number lives |
|---|---|---|
| Money records (`ledger_entries`, `iap_transactions`) | 5 years after the account's last transaction | `RETENTION_DEFAULTS.moneyRetentionYears` in `retentionPurge.js`, overridable with `RETENTION_MONEY_YEARS` |
| Soft-deleted `users` row, its `wallet_accounts` row and its settled `ledger_holds` | 30 days after the deletion, and only once nothing of the account is left inside the money window | `RETENTION_DEFAULTS.softDeletedUserGraceDays`, overridable with `RETENTION_SOFT_DELETED_GRACE_DAYS` |
| Call records (`call_completions`, `call_sessions`) | 12 months after the call | `RETENTION_DEFAULTS.callRecordMonths`, overridable with `RETENTION_CALL_RECORD_MONTHS` |
| Raw stream rows (`broadcast_sessions`) | 12 months after the stream ended | `RETENTION_DEFAULTS.streamRecordMonths`, overridable with `RETENTION_STREAM_RECORD_MONTHS` |
| Moderation evidence (`moderation_samples`) | 180 days after capture, and longer while a report that references it is open | `RETENTION_DEFAULTS.moderationEvidenceDays`, overridable with `RETENTION_MODERATION_EVIDENCE_DAYS` |
| Payout records (`payout_requests`) | 1 year after the request was decided (paid, rejected or cancelled). A request still in review or approved is an open obligation and is never deleted by the window | `RETENTION_DEFAULTS.payoutRecordMonths`, overridable with `RETENTION_PAYOUT_RECORD_MONTHS` |
| The phone number or email address on an agency invitation (`agency_invites`) | 30 days after the invitation was accepted, declined, cancelled or expired. An invitation nobody answers expires 14 days after it was sent, and the window runs from then. The row stays; what is erased is the contact, which is replaced by a SHA-256 digest of it | `RETENTION_DEFAULTS.agencyInviteContactDays`, overridable with `RETENTION_AGENCY_INVITE_CONTACT_DAYS` |
| The digest that replaced an invitation's contact (`agency_invites.invitee_contact_hash`) | 5 years after the contact was erased, which is the money window. Then the digest is set to NULL. The row itself stays, with its state, its rate and its dates | not a number of its own: `RETENTION_DEFAULTS.moneyRetentionYears` in `retentionPurge.js`, overridable with `RETENTION_MONEY_YEARS` |

The payout window is the owner's answer for how long a payout record is kept, and the published retention table states the same year. It counts from the decision, not from the request: a request filed in January and paid in March is kept until the following March. Migration 050 kept those rows for ever because the period was an open question; it is not one any more.

The agency-invite window is not a row deletion: the contact on an invitation is somebody else's personal data and is erased, while the row keeps its state, its rate and a digest of the contact so a dispute about who an offer went to can still be answered.

An undecided invitation is expired first, because expiry is a decision the row records and the window runs from it; a standing offer keeps the contact it is the only way to act on. Deleting either account erases the contacts on that account's invitations immediately, inside the deletion transaction, whatever the clock says.

The digest has a period too, and it is the money window rather than a second number. A digest of a phone number is still data about a person, and a phone number's space is small enough to walk, but the one thing the digest is still for is a dispute about the commission an offer led to, and that is a money question this file already answers. So it is kept for `moneyRetentionYears` (5 years) counted from `contact_cleared_at`, and then set to NULL on the same pass. Moving `RETENTION_MONEY_YEARS` moves this with it, in one place. Nothing else on the row changes: the offer, its state, its rate and its dates are the record, and they stay.

The call window covers an abuse investigation and a billing dispute long after the fact without keeping a permanent call history. The stream window removes the raw row of a finished stream; the aggregates ranks are computed from (`broadcaster_stats`: total hours, total views) are **never** deleted, and neither are the spend totals in `ledger_entries`, which follow the money window. A sample is kept while a `PENDING_REVIEW` report names its stream or its user, and is removed on a later pass once that report closes.

Five years covers the card chargeback window and the audit cover an accounting review asks for. The number is set in exactly one place: change it there, and nowhere else.

## Dry run is the default

`RETENTION_PURGE_DRY_RUN` defaults to **true**, and `RETENTION_PURGE_ENABLED` defaults to **off**. A dry-run pass issues no `DELETE` and does not even open a transaction: it counts what it would remove, records the counts with hashed ids (never the uid), and writes one `RETENTION_PURGE_DRY_RUN` row to `audit_logs`. Read a pass before anything irreversible happens:

```sql
SELECT details FROM audit_logs
 WHERE action IN ('RETENTION_PURGE_DRY_RUN','RETENTION_PURGE_RUN')
 ORDER BY id DESC LIMIT 20;
```

`details` carries `examined`, `purged` (what would be / was), `kept`, `failed`, `dryRun`, both cutoffs, a sample of `wouldDelete` rows with `id` hashed, and `inviteContacts` / `inviteContactHashes` - the two agency-invite windows, which run outside `records` because neither of them deletes a row.

To turn it on: `RETENTION_PURGE_ENABLED=true`, leave `RETENTION_PURGE_DRY_RUN=true` for the first passes, read them, then set `RETENTION_PURGE_DRY_RUN=false`. `RETENTION_PURGE_INTERVAL_MS` defaults to 24 hours (floor 1 hour); the first pass runs 60 seconds after boot.

## Safety rules

- **Never delete a record an open obligation references.** An account with an `ACTIVE` hold, a `PENDING_REVIEW` or `APPROVED` payout, or a `PENDING_REVIEW` moderation report naming it is kept.
- **An unanswerable check is not a passed check.** If any safety query fails, the account is kept and the next pass retries it.
- **An unreadable report set keeps the evidence.** The moderation window reads the open-report set before it deletes anything. If that read fails, nothing in that window is deleted and the next pass tries again: an unreadable report set is not an empty one. The `NOT EXISTS` guard repeats the rule inside the `DELETE`, so a report opened between the read and the delete still keeps its evidence.
- **One table failing does not stop the pass.** Each window is its own transaction and its own result entry in `details.records`. A window that fails leaves its rows in place, marks `ok: false`, and the rest of the pass still runs.
- **Bounded, oldest-first batches.** `RETENTION_BATCH_SIZE` (default 200, max 1000) rows per pass, ordered by `deleted_at`, so a long backfill never locks a table. A pass that fails part way leaves the rest for the next one, and each account's work is one transaction: it either commits completely or not at all.
- **Every deletion is recorded before the rows go.** Each account writes one `retention_purge_deletions` row per table with the row count and the cutoff, so what was removed survives after the rows are gone. A record-window batch writes the same kind of row with `uid` NULL and `window_name` set (`callCompletions`, `callSessions`, `broadcastSessions`, `moderationEvidence`), so a reader can tell which window removed what without parsing the table name.

## The append-only exception

`ledger_entries` is append-only: migration 003 raises on any `UPDATE` or `DELETE`. Migration 012 keeps that and adds one narrow exception: a `DELETE` is allowed only inside a transaction that ran `SET LOCAL huh.retention_purge = 'on'`, which the purge sets and which dies with that transaction. `UPDATE` stays forbidden for everyone. `backend/src/retentionPurge.js` is the only writer of that flag.

## What it does not cover

- `moderation_reports` themselves, `call_alerts`, `moderation_daily_usage` and `daily_activity_counters`: these are records of a decision or an aggregate, not the raw record or the evidence, and no period is set for them here.
- Media objects in Storage: their lifetime follows the message or stream that carries them (`contentPurge.js`), not this job.
- Anything still inside a window, by definition, and anything held by an open obligation.
- The in-memory ledger: the job returns `skipped: 'no-postgres-ledger'`, because there is nothing durable to purge.
