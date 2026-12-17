// The treasury total stops being a wallet column the charge maintains, so the conservation check has
// to stop folding that column in as fact. With the flag on, the ledger sum is what the money actually
// moved and the materialised total is compared against it; a disagreement is drift, reported, not
// silently absorbed. Off, the pass is the pass it always was, which is why the flag-off case here pins
// the old verdict rather than only the new one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLedgerReconciler, reconcileLedgerSnapshot } from '../src/reconcileLedger.js';

const TREASURY = '__platform__';

// A purchase mints 5 coins to u1; the gift moves them to the treasury as platform revenue. The wallet
// column is deliberately left at zero, which is exactly the state the flagged charge leaves behind
// between rebuilds: the row is not maintained by the charge any more.
const ledgerEntries = [
  { entryType: 'PURCHASE', uid: 'u1', bucket: 'POINTS', delta: 5, metadata: {} },
  { entryType: 'GIFT_SENT', uid: 'u1', bucket: 'POINTS', delta: -5, metadata: {} },
  { entryType: 'PLATFORM_REVENUE', uid: TREASURY, bucket: 'PLATFORM_REVENUE', delta: 5, metadata: {} }
];
const wallets = [
  {
    uid: 'u1',
    pointsBalance: 0,
    debtCoins: 0,
    heldCoins: 0,
    hostEarningsCoins: 0,
    subAgentsEarningsCoins: 0,
    reservedPayoutCoins: 0,
    hostEarningsWithdrawableCoins: 0,
    subAgentsEarningsWithdrawableCoins: 0,
    freeCoinsRemaining: 0,
    platformRevenueCoins: 0
  }
];

test('flag off: the wallet column is the platform revenue, and a stale one reads as drift', () => {
  const report = reconcileLedgerSnapshot({ wallets, ledgerEntries });
  assert.equal(report.totals.totalPlatformRevenue, 0);
  assert.equal(report.ok, false, 'the old check trusts the column, so a stale column is a mismatch');
  assert.match(report.discrepancies.join('\n'), /Global conservation mismatch/);
});

test('flag on: the ledger sum is the platform revenue, and the same rows now balance', () => {
  const report = reconcileLedgerSnapshot({ wallets, ledgerEntries, platformRevenueFromLedger: true });
  assert.equal(report.totals.ledgerPlatformRevenue, 5);
  assert.equal(report.totals.platformRevenueForSupply, 5);
  assert.equal(report.totals.totalPlatformRevenue, 0, 'the column is still reported, so it can be compared');
  assert.equal(report.ok, true, report.discrepancies.join('\n'));
});

test('flag on: a materialised total that disagrees with the ledger is reported, not folded in', () => {
  const report = reconcileLedgerSnapshot({
    wallets,
    ledgerEntries,
    platformRevenueFromLedger: true,
    materialisedPlatformRevenue: 3
  });
  assert.equal(report.ok, false);
  assert.match(
    report.discrepancies.join('\n'),
    /Platform revenue materialised total=3 != ledger sum=5/,
    'the drift is named with both numbers'
  );
  assert.equal(report.totals.platformRevenueForSupply, 5, 'conservation still uses the ledger');
});

test('flag on: a materialised total that agrees adds nothing', () => {
  const report = reconcileLedgerSnapshot({
    wallets,
    ledgerEntries,
    platformRevenueFromLedger: true,
    materialisedPlatformRevenue: 5
  });
  assert.equal(report.ok, true, report.discrepancies.join('\n'));
});

test('the streaming path carries the same option as the snapshot path', () => {
  const streamed = createLedgerReconciler({ platformRevenueFromLedger: true, materialisedPlatformRevenue: 5 });
  streamed.addHolds([]);
  streamed.addPayoutRequests([]);
  streamed.addLedgerEntries(ledgerEntries);
  streamed.addWallets(wallets);
  const report = streamed.report();
  assert.equal(report.ok, true, report.discrepancies.join('\n'));
  assert.equal(report.totals.ledgerPlatformRevenue, 5);
});
