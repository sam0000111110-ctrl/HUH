# The ledger reconcile: what it proves, and what an incomplete pass means

`backend/src/reconcileLedger.js` verifies that the money in the ledger adds up:

1. every wallet bucket is non-negative;
2. the active holds of an account sum to its `heldCoins`;
3. its pending and approved payouts sum to its `reservedPayoutCoins`;
4. its `pointsBalance` equals the replay of its own `POINTS` ledger rows;
5. its free pool and its withdrawable earnings equal their own replays; and
6. the whole supply balances: everything held in wallets plus everything paid out equals what was
   minted minus what was clawed back.

It is the only control that detects drift. Everything else trusts the ledger.

## How it runs

- **Hourly, from cron** (`deploy/crontab.example`): `node scripts/reconcile.mjs`, output to
  `/var/log/huh-reconcile.log`. The exit code is the result: `0` clean, `1` drift found, `2` the pass
  did not finish.
- **Daily, inside the backend** (`LEDGER_RECONCILE_ENABLED`, default on): metrics
  `ledger_reconciliation_drift_total` and `ledger_reconciliation_incomplete_total`, and an error log
  line either way.
- **On demand**, `GET /api/admin/ledger/reconcile` (needs `AUDIT_LOGS_READ`). It answers `200` with
  the report, or `503 LEDGER_RECONCILE_INCOMPLETE` when the pass could not finish.

## Streamed, in batches

The pass used to read every wallet, every ledger row, every hold and every payout into one array, in
one statement, under the 5 s statement timeout (`PG_STATEMENT_TIMEOUT_MS`). At the size this platform
is aimed at that is an out-of-memory risk on the one check that matters, and a statement that long
would be cancelled before it finished.

It now reads the same four tables through server-side cursors, `LEDGER_RECONCILE_BATCH_SIZE` rows at
a time (default 500), inside a `READ ONLY REPEATABLE READ` transaction:

- every page is the same instant, so a gift that lands mid-pass cannot be read as drift;
- memory is one batch, not the whole ledger;
- each `FETCH` is its own statement, so the statement timeout still applies per batch.

Order matters inside the pass: the ledger rows are streamed before the wallets, because the wallet
check compares each balance against the replay of the ledger. `createLedgerReconciler` throws if a
wallet is fed first, rather than reporting drift that is not there.

The pass holds one connection for its duration. That is deliberate: one long-lived reader for an
hourly job is cheaper for the pool than the same work in a single query that cannot be paged. See
`docs/POSTGRES_POOL.md`.

## An incomplete pass is not a clean ledger

`reconcileLedgerFrom` always returns `complete`. When it is `false`, the report also carries `error`
and empty `discrepancies`: the check did not finish, so it proves nothing. Before this, a statement
timeout or a lost connection was caught and logged while the drift metric stayed flat, and a dashboard
showing "no drift" could not tell the two apart.

Treat `complete: false` as a failure to investigate, not as a pass.
