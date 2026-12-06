// Removes `email` and `dob` from the readable `users/{uid}` profile, for accounts that still carry
// them. Dry run unless --apply is passed.
//
//   node backend/scripts/scrubIdentity.mjs                 # look, change nothing
//   node backend/scripts/scrubIdentity.mjs --limit 20      # look at the first 20 offenders
//   node backend/scripts/scrubIdentity.mjs --apply         # remove the fields
//
// Run it against the real project before release (docs/RELEASE_GAP_ANALYSIS.md item 3). It reads
// only the two fields and writes only those two fields; the identity subdocument and
// age_verifications are not touched.
import { FirebaseAdminBridge } from '../src/firebaseAdminBridge.js';
import { runIdentityScrub } from '../src/identityScrub.js';

const apply = process.argv.includes('--apply');
const limitArg = process.argv.indexOf('--limit');
const limit = limitArg >= 0 ? Number.parseInt(process.argv[limitArg + 1], 10) : null;

async function main() {
  const adminBridge = new FirebaseAdminBridge({ env: process.env });
  const result = await runIdentityScrub({
    adminBridge,
    apply,
    limit: Number.isFinite(limit) && limit > 0 ? limit : null
  });
  console.log(JSON.stringify({ mode: apply ? 'APPLY' : 'DRY_RUN', ...result }, null, 2));
  if (!result.ok) process.exitCode = 1;
}

main().catch((err) => {
  console.error('[scrubIdentity] Failed:', err.message);
  process.exit(1);
});
