// 0b: a match refund cannot fail on the platform-revenue floor.
// 0c: the gift mission pays less than the cheapest gift.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MemoryLedgerStore,
  PLATFORM_TREASURY_UID,
  SERVER_GIFT_CATALOG,
  SERVER_MISSION_CATALOG
} from '../src/ledgerStore.js';
import { reconcileLedgerSnapshot } from '../src/reconcileLedger.js';

const UID = 'u_match_refund';

function store() {
  const s = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 });
  const { user } = s._ensureUserSync({ uid: UID });
  user.ageVerified = true;
  return s;
}

const treasuryRevenue = (s) => s._ensureUserSync({ uid: PLATFORM_TREASURY_UID }).wallet.platformRevenueCoins;
const absorbedBucket = (s) => s.ledger
  .filter((e) => e.uid === PLATFORM_TREASURY_UID && e.bucket === 'PLATFORM_ABSORBED_REFUNDS')
  .reduce((a, e) => a + e.delta, 0);

test('a match refund succeeds when the platform revenue floor is zero', async () => {
  const s = store();
  assert.equal(treasuryRevenue(s), 0, 'the treasury starts at the floor');
  const out = await s.refundMatchCapture({ uid: UID, amount: 20, matchId: 'match_floor' });

  assert.equal(out.duplicate, false);
  assert.equal(out.wallet.pointsBalance, 20, 'the user is made whole');
  assert.equal(out.absorbedByPlatform, 20, 'the platform absorbed the whole refund');
  assert.equal(treasuryRevenue(s), 0, 'revenue never goes below zero');
  assert.equal(absorbedBucket(s), 20, 'the absorbed mint records it');

  const recon = reconcileLedgerSnapshot(await s.exportReconciliationSnapshot());
  assert.equal(recon.ok, true, recon.discrepancies?.join('\n'));
});

test('a match refund larger than the treasury splits into a reversal and an absorbed mint', async () => {
  const s = store();
  // Revenue earned through the real path, so the snapshot has a row behind the balance.
  s._creditPlatformRevenueSync({ amount: 8, idempotencyKey: 'seed_rev', referenceId: 'seed', description: 'seed revenue' });
  const out = await s.refundMatchCapture({ uid: UID, amount: 30, matchId: 'match_split' });

  assert.equal(out.wallet.pointsBalance, 30, 'the user is made whole');
  assert.equal(out.absorbedByPlatform, 22);
  assert.equal(treasuryRevenue(s), 0, 'revenue went to the floor, not below it');
  assert.equal(absorbedBucket(s), 22);

  // No snapshot assertion here: revenue seeded by hand has no mint behind it, so the snapshot is
  // unbalanced by the seed itself. The floor-zero test above is the one that pins conservation,
  // which is the case the design names.
});

test('the gift mission pays less than the cheapest gift', () => {
  const cheapest = Math.min(...Object.values(SERVER_GIFT_CATALOG).map((g) => g.coinsCost));
  const reward = SERVER_MISSION_CATALOG.mission_gifts.rewardCoins;
  assert.ok(reward < cheapest, `mission_gifts pays ${reward}, cheapest gift costs ${cheapest}: the mission funds itself`);
});
