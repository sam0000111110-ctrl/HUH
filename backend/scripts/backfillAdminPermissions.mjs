// Fills `users.admin_permissions` from the role preset for every admin that has no list yet.
//
// Run once after 047 ships, and again whenever a new admin row appears from outside the panel. Safe
// to run twice: it only writes rows whose list is NULL, so the second run updates nothing.
//
// It prints what it did per role and, separately, the admins it could not resolve - a role with no
// preset. Those are the rows a rule reading the array would see as empty, so they are named rather
// than skipped.
//
//   DATABASE_URL=... node scripts/backfillAdminPermissions.mjs [--dry-run]
import { createLedgerStore } from '../src/ledgerStore.js';

const dryRun = process.argv.includes('--dry-run');

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is required: this backfills the Postgres users table, not a memory store.');
  process.exitCode = 1;
} else {
  const store = await createLedgerStore(process.env);
  try {
    const result = dryRun ? { byRole: {}, updated: 0, unresolved: [], dryRun: true } : await store.backfillAdminPermissions();
    console.log(JSON.stringify({ ok: true, dryRun, ...result }, null, 2));
    if (result.unresolved && result.unresolved.length > 0) {
      // The sentence matters as much as the code: a run that stops with a number and no instruction
      // is a run that gets skipped. These rows would be read by a rule as "holds nothing".
      console.error(
        `\n${result.unresolved.length} admin row(s) still have no list because their role has no preset: ` +
          result.unresolved.map((row) => `${row.uid} (${row.adminRole})`).join(', ') +
          '. Fix the role string or grant that admin a list through the panel, then run this again - it is safe to re-run.'
      );
      process.exitCode = 2;
    }
  } finally {
    await store.close?.();
  }
}
