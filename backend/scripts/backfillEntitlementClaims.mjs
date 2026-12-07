/**
 * Writes vipActive and broadcastLevel onto every account's token claims.
 *
 * The claims were introduced after accounts already existed, so until this runs a member's token
 * carries neither and the stream-chat rule falls back to "absence is allowed": no badge, and no
 * way to post a VIP sticker either. This walks the ledger and writes both values for everyone.
 *
 * Safe to run more than once. It writes the values the ledger holds, so a second run writes the
 * same thing. `--dry-run` reports what it would write without touching Identity Toolkit.
 *
 *   node scripts/backfillEntitlementClaims.mjs --dry-run
 *   node scripts/backfillEntitlementClaims.mjs
 */
import { createLedgerStore } from '../src/ledgerStore.js';
import { FirebaseAdminBridge } from '../src/firebaseAdminBridge.js';

const PAGE = 500;

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const store = await createLedgerStore(process.env);
  const bridge = new FirebaseAdminBridge({ env: process.env });
  const summary = { mode: store.mode, dryRun, seen: 0, vip: 0, levelled: 0, written: 0, skipped: 0, failed: 0, failures: [] };

  for (let offset = 0; ; offset += PAGE) {
    const page = await store.listEntitlementSnapshot({ limit: PAGE, offset });
    if (!page.length) break;
    for (const row of page) {
      summary.seen += 1;
      if (row.vipActive) summary.vip += 1;
      if (row.broadcastLevel > 0) summary.levelled += 1;
      if (dryRun) continue;
      const result = await bridge
        .syncUserClaims({ uid: row.uid, vipActive: row.vipActive, broadcastLevel: row.broadcastLevel })
        .catch((err) => ({ ok: false, error: String(err?.message || err) }));
      if (result && result.skipped) {
        summary.skipped += 1;
        if (summary.failures.length < 20) summary.failures.push({ uid: row.uid, reason: result.reason || 'skipped' });
      } else if (!result || result.ok === false) {
        summary.failed += 1;
        if (summary.failures.length < 20) summary.failures.push({ uid: row.uid, reason: result?.error || 'failed' });
      } else {
        summary.written += 1;
      }
    }
    if (page.length < PAGE) break;
  }

  console.log(JSON.stringify(summary, null, 2));
  if (store.pool && typeof store.pool.end === 'function') await store.pool.end();
  if (summary.failed > 0 || summary.skipped > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error('[backfillEntitlementClaims] Failed:', err.message);
  process.exit(1);
});
