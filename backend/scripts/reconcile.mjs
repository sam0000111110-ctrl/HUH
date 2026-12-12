import { createLedgerStore } from '../src/ledgerStore.js';
import { reconcileLedgerFrom } from '../src/reconcileLedger.js';

// The ledger conservation check, as a cron-able command.
//
// It streams the ledger in batches instead of reading every wallet and ledger row into memory, and
// it tells the difference between three outcomes, which the old version could not:
//
//   exit 0  the pass finished and found no drift
//   exit 1  the pass finished and found drift (the report names it)
//   exit 2  the pass did not finish - a statement timeout, a lost connection, an unreadable table.
//           This is NOT a clean ledger: a check that did not run proves nothing, and a scheduler that
//           treats it as success is how drift goes unnoticed for weeks.
async function main() {
  const store = await createLedgerStore(process.env);
  try {
    const report = await reconcileLedgerFrom(store, {
      batchSize: Number(process.env.LEDGER_RECONCILE_BATCH_SIZE || 500)
    });
    console.log(JSON.stringify({ mode: store.mode, ...report }, null, 2));
    if (!report.complete) {
      console.error(`[reconcile] INCOMPLETE: ${report.error || 'unknown reason'}`);
      process.exitCode = 2;
    } else if (!report.ok) {
      process.exitCode = 1;
    }
  } finally {
    if (store.pool && typeof store.pool.end === 'function') {
      await store.pool.end();
    }
  }
}

main().catch((err) => {
  console.error('[reconcile] Failed:', err.message);
  process.exit(2);
});
