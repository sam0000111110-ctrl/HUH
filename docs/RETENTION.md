# Retention enforcement

The job that makes the retention periods on the published pages true. Code: `backend/src/retentionPurge.js`, migration `012_retention_purge.sql`, tests `backend/test/retentionPurge.test.js`.

## What it purges

| Record | Window | Where the number lives |
|---|---|---|
| Money records (`ledger_entries`, `iap_transactions`) | 5 years after the account's last transaction | `RETENTION_DEFAULTS.moneyRetentionYears` in `retentionPurge.js`, overridable with `RETENTION_MONEY_YEARS` |
| Soft-deleted `users` row, its `wallet_accounts` row and its settled `ledger_holds` | 30 days after the deletion, and only once nothing of the account is left inside the money window | `RETENTION_DEFAULTS.softDeletedUserGraceDays`, overridable with `RETENTION_SOFT_DELETED_GRACE_DAYS` |

Five years covers the card chargeback window and the audit cover an accounting review asks for. The number is set in exactly one place: change it there, and nowhere else.

## Dry run is the default

`RETENTION_PURGE_DRY_RUN` defaults to **true**, and `RETENTION_PURGE_ENABLED` defaults to **off**. A dry-run pass issues no `DELETE` and does not even open a transaction: it counts what it would remove, records the counts with hashed ids (never the uid), and writes one `RETENTION_PURGE_DRY_RUN` row to `audit_logs`. Read a pass before anything irreversible happens:

```sql
SELECT details FROM audit_logs
 WHERE action IN ('RETENTION_PURGE_DRY_RUN','RETENTION_PURGE_RUN')
 ORDER BY id DESC LIMIT 20;
```

`details` carries `examined`, `purged` (what would be / was), `kept`, `failed`, `dryRun`, both cutoffs, and a sample of `wouldDelete` rows with `id` hashed.

To turn it on: `RETENTION_PURGE_ENABLED=true`, leave `RETENTION_PURGE_DRY_RUN=true` for the first passes, read them, then set `RETENTION_PURGE_DRY_RUN=false`. `RETENTION_PURGE_INTERVAL_MS` defaults to 24 hours (floor 1 hour); the first pass runs 60 seconds after boot.

## Safety rules

- **Never delete a record an open obligation references.** An account with an `ACTIVE` hold, a `PENDING_REVIEW` or `APPROVED` payout, or a `PENDING_REVIEW` moderation report naming it is kept.
- **An unanswerable check is not a passed check.** If any safety query fails, the account is kept and the next pass retries it.
- **Bounded, oldest-first batches.** `RETENTION_BATCH_SIZE` (default 200, max 1000) rows per pass, ordered by `deleted_at`, so a long backfill never locks a table. A pass that fails part way leaves the rest for the next one, and each account's work is one transaction: it either commits completely or not at all.
- **Every deletion is recorded before the rows go.** Each account writes one `retention_purge_deletions` row per table with the row count and the cutoff, so what was removed survives after the rows are gone.

## The append-only exception

`ledger_entries` is append-only: migration 003 raises on any `UPDATE` or `DELETE`. Migration 012 keeps that and adds one narrow exception: a `DELETE` is allowed only inside a transaction that ran `SET LOCAL huh.retention_purge = 'on'`, which the purge sets and which dies with that transaction. `UPDATE` stays forbidden for everyone. `backend/src/retentionPurge.js` is the only writer of that flag.

## What it does not cover

- Call, stream and moderation records: no retention period has been decided for them, so nothing purges them.
- Anything still inside a window, by definition, and anything held by an open obligation.
- The in-memory ledger: the job returns `skipped: 'no-postgres-ledger'`, because there is nothing durable to purge.
