/**
 * Writes each account's status onto its `users/{uid}` document.
 *
 * The app reads `status` from that document, and until the server started writing it nothing did:
 * every document fell back to the client's own default, so a suspended account's device could not
 * tell "never suspended" from "the server did not say". The server now writes it on the status
 * path; this covers the accounts that were suspended or banned before it did.
 *
 * It writes the LEDGER's status per account, never a blanket ACTIVE. An account suspended before
 * the field existed has no field on its document and SUSPENDED in the ledger, and writing ACTIVE
 * there would put back exactly the lie the field exists to remove.
 *
 * Safe to run more than once: it reads each document first, writes only where the value differs,
 * and writes the same value a second time.
 *
 * One disagreement it cannot fix, and leaves alone: a document that says DELETED for an account the
 * ledger has not deleted. Un-deleting is not a backfill's call - the ledger row is the authority and
 * a document that says DELETED may be the only record that a deletion was started - so those rows
 * are skipped and counted as `keptDeletedOnlyOnDocument`. That count is exactly that case, not a
 * count of deleted accounts, which land in `alreadyCurrent` once their document says DELETED.
 *
 *   node scripts/backfillUserStatus.mjs            # dry run, the default: counts only
 *   node scripts/backfillUserStatus.mjs --write    # writes
 *
 * Needs the same environment the server uses: GOOGLE_APPLICATION_CREDENTIALS (a service account
 * with Firestore write) and the database URL, so both halves are read from one source of truth.
 */
import { createLedgerStore } from '../src/ledgerStore.js';
import { FirebaseAdminBridge } from '../src/firebaseAdminBridge.js';

const PAGE = 500;

/**
 * Walks the ledger and reports, then writes. Exported so a test can drive it with a fake bridge
 * instead of a project.
 */
export async function runBackfillUserStatus({ store, bridge, dryRun = true, pageSize = PAGE, log = () => {} }) {
  const summary = {
    mode: store.mode || 'unknown',
    dryRun,
    seen: 0,
    alreadyCurrent: 0,
    missing: 0,
    stale: 0,
    keptDeletedOnlyOnDocument: 0,
    written: 0,
    failed: 0,
    byStatus: {},
    failures: []
  };
  for (let offset = 0; ; offset += pageSize) {
    const page = await store.listUserStatuses({ limit: pageSize, offset });
    if (!page.length) break;
    for (const row of page) {
      // A deleted account's ledger row still holds its old status: the column accepts ACTIVE,
      // SUSPENDED and BANNED, and deletion only sets deleted_at. The document is the one place
      // DELETED exists, so the deletion is what this writes for those rows.
      const status = row.deletedAt ? 'DELETED' : (String(row.status || '').toUpperCase() || 'ACTIVE');
      summary.seen += 1;
      summary.byStatus[status] = (summary.byStatus[status] || 0) + 1;
      let existing;
      try {
        const doc = await bridge.getDocument({ path: `users/${row.uid}` });
        existing = doc && doc.exists ? String(doc.fields?.status || '').trim().toUpperCase() : '';
      } catch (err) {
        summary.failed += 1;
        if (summary.failures.length < 20) summary.failures.push({ uid: row.uid, reason: String(err?.message || err) });
        continue;
      }
      if (existing === status) {
        summary.alreadyCurrent += 1;
        continue;
      }
      // Never lower a DELETED. The ledger row is the authority for a status, but it is not the
      // authority for un-deleting: a document saying DELETED while the ledger has not deleted the
      // account is a disagreement this script must leave standing, because the alternative is
      // turning a deleted account back into an active-looking shell. Counted, so a run says it saw
      // one instead of looking like it found nothing.
      if (existing === 'DELETED') {
        summary.keptDeletedOnlyOnDocument += 1;
        continue;
      }
      if (existing) summary.stale += 1;
      else summary.missing += 1;
      if (dryRun) continue;
      const result = await bridge
        .setDocument({ path: `users/${row.uid}`, fields: { status }, merge: true })
        .catch((err) => ({ ok: false, error: String(err?.message || err) }));
      if (!result || result.ok === false) {
        summary.failed += 1;
        if (summary.failures.length < 20) summary.failures.push({ uid: row.uid, reason: result?.error || 'failed' });
      } else {
        summary.written += 1;
      }
    }
    if (page.length < pageSize) break;
  }
  log(JSON.stringify(summary, null, 2));
  return summary;
}

async function main() {
  const dryRun = !process.argv.includes('--write');
  const store = await createLedgerStore(process.env);
  const bridge = new FirebaseAdminBridge({ env: process.env });
  const summary = await runBackfillUserStatus({ store, bridge, dryRun, log: console.log });
  if (store.pool && typeof store.pool.end === 'function') await store.pool.end();
  if (summary.failed > 0) process.exitCode = 1;
}

if (process.argv[1] && process.argv[1].endsWith('backfillUserStatus.mjs')) {
  main().catch((err) => {
    console.error('[backfillUserStatus] Failed:', err.message);
    process.exit(1);
  });
}
