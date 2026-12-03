# Backups and restore

The ledger is the only data HUH cannot regenerate: every coin balance, gift, purchase,
payout and call charge is an append-only row in PostgreSQL. Firestore holds the readable
chat and profile documents; the wallet is the ledger. Losing the database means losing
money the app already told users they had.

## What runs

| What | When | Where |
|---|---|---|
| Logical dump (`pg_dump --clean --if-exists`, gzipped) | 03:15 UTC daily | `/var/backups/huh/huh-<UTC stamp>.sql.gz` |
| Off-box copy of the newest dump | same run, when `HUH_BACKUP_OFFBOX_CMD` is set | your object storage |
| Ledger reconcile (`node scripts/reconcile.mjs`) | hourly at :05 | `/var/log/huh-reconcile.log` |
| Restore drill (restores the newest dump into a throwaway database and counts rows) | Monday 04:00 UTC | `/var/log/huh-backup.log` |

`deploy/backup.sh` takes the dump through `docker compose exec` into the database
container, so the host does not need a PostgreSQL client installed. `deploy/crontab.example`
holds the three crontab lines.

Retention is `HUH_BACKUP_KEEP_DAYS` (default 14). Fourteen daily dumps cover the two
failures that actually happen: a bad deploy noticed the next morning, and a wrong
migration noticed a few days later.

## The one thing the owner must provide

**Off-box storage.** A dump on the same disk as the database is lost with the disk.
Set `HUH_BACKUP_OFFBOX_CMD` to a command that receives the dump path as its first
argument, for example:

```
HUH_BACKUP_OFFBOX_CMD='rclone copy --bwlimit 8M'
# or
HUH_BACKUP_OFFBOX_CMD='aws s3 cp --storage-class STANDARD_IA s3://huh-backups/'
# or a second machine
HUH_BACKUP_OFFBOX_CMD='scp -q -o StrictHostKeyChecking=accept-new backups@other-host:/srv/huh/'
```

Until that is set, `backup.sh` writes the dump and prints a warning that it exists on
one machine only. That warning in `/var/log/huh-backup.log` is the signal.

Firestore backups and point-in-time recovery are a separate, billing-side switch in the
Firebase console (`docs/PRODUCTION_READINESS.md`, section A).

## Restore into production

1. Stop writes so the restore is not fighting live traffic:
   `docker compose -f deploy/docker-compose.prod.yml stop backend`
2. Pick the dump: `./deploy/backup.sh --list`
3. Restore over the live database (the dump carries `--clean --if-exists`, so it drops
   and recreates the tables it contains):

   ```
   gunzip -c /var/backups/huh/huh-20261203T031500Z.sql.gz \
     | docker compose -f deploy/docker-compose.prod.yml exec -T db psql -U huh -d huh -v ON_ERROR_STOP=1
   ```
4. Run the migrations in case the dump predates one: `docker compose ... run --rm migrate`
5. Start the backend and check both probes:
   `curl -fsS https://<domain>/live && curl -fsS https://<domain>/ready`
6. Reconcile and read the log: it compares the ledger against the balance snapshot and
   reports a mismatch instead of guessing.

## Practise it

A backup that was never restored is a rumour. Once a month, restore the newest dump into
a throwaway database on a machine that is not production:

```
./deploy/backup.sh --drill "$(ls -1t /var/backups/huh/huh-*.sql.gz | head -1)"
```

The drill creates `huh_restore_drill_<pid>`, restores into it, prints the row count,
and drops it. If the row count is 0, the dump is empty and the run failed loudly.

## What is not covered

- **Firestore documents** (chats, profiles, private settings). Those need the Firebase
  console backup or PITR, which needs billing enabled. The ledger alone does not rebuild
  a chat.
- **Firebase Auth accounts.** Deleting an account in Auth is permanent; the app's account
  deletion flow is documented in `docs/account-deletion.md`.
- **Object storage media** (private-chat images and voice notes in Firebase Storage).
