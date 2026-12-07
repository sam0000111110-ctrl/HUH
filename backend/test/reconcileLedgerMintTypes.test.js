// The conservation check has to count every way coins enter or leave a wallet, not only the
// ones that existed when it was written. A subscription grant, the first-purchase bonus and a
// subscription clawback all move a balance, and leaving any of them out makes the verifier
// report a global mismatch on a ledger that is in fact correct.
import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcileLedgerSnapshot } from '../src/reconcileLedger.js';

function wallet(uid, overrides = {}) {
  return {
    uid,
    pointsBalance: 0,
    debtCoins: 0,
    heldCoins: 0,
    hostEarningsCoins: 0,
    subAgentsEarningsCoins: 0,
    reservedPayoutCoins: 0,
    platformRevenueCoins: 0,
    totalAccumulatedPoints: 0,
    totalPointsSpent: 0,
    ...overrides
  };
}

function entry(uid, entryType, bucket, delta) {
  return { uid, entryType, bucket, delta };
}

test('a first-purchase bonus counts as minted coins', () => {
  const snapshot = {
    wallets: [wallet('u1', { pointsBalance: 600, totalAccumulatedPoints: 600 })],
    ledgerEntries: [
      entry('u1', 'PURCHASE', 'POINTS', 500),
      entry('u1', 'FIRST_PURCHASE_BONUS', 'POINTS', 100)
    ],
    holds: [],
    payoutRequests: []
  };
  const result = reconcileLedgerSnapshot(snapshot);
  assert.equal(result.totals.totalMintedCoins, 600);
  assert.deepEqual(result.discrepancies, []);
  assert.equal(result.ok, true);
});

test('a subscription grant counts as minted and its clawback as destroyed', () => {
  const snapshot = {
    wallets: [wallet('u1', { pointsBalance: 600, totalAccumulatedPoints: 1000 })],
    ledgerEntries: [
      entry('u1', 'PURCHASE', 'POINTS', 500),
      entry('u1', 'SUBSCRIPTION_GRANT', 'POINTS', 500),
      entry('u1', 'SUBSCRIPTION_CLAWBACK', 'POINTS', -400)
    ],
    holds: [],
    payoutRequests: []
  };
  const result = reconcileLedgerSnapshot(snapshot);
  assert.equal(result.totals.totalMintedCoins, 1000);
  assert.equal(result.totals.totalClawbackDeducted, 400);
  assert.deepEqual(result.discrepancies, []);
  assert.equal(result.ok, true);
});

test('a real mismatch is still reported', () => {
  const snapshot = {
    wallets: [wallet('u1', { pointsBalance: 700, totalAccumulatedPoints: 600 })],
    ledgerEntries: [
      entry('u1', 'PURCHASE', 'POINTS', 500),
      entry('u1', 'FIRST_PURCHASE_BONUS', 'POINTS', 100)
    ],
    holds: [],
    payoutRequests: []
  };
  const result = reconcileLedgerSnapshot(snapshot);
  assert.equal(result.ok, false);
  assert.ok(result.discrepancies.some((d) => d.includes('Global conservation mismatch')));
});
