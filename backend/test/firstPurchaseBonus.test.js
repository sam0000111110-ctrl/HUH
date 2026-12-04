import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FIRST_PURCHASE_BONUS_MAX_COINS,
  FIRST_PURCHASE_BONUS_PERCENT,
  MemoryLedgerStore
} from '../src/ledgerStore.js';

function buy(ledger, { uid, token, coins, packageId = 'pkg_100', productId = 'ayer_coins_100' }) {
  return ledger.creditPlayPurchase({
    uid,
    packageId,
    productId,
    coinsCredited: coins,
    priceUsd: 0.99,
    purchaseToken: token,
    orderId: `GPA.${token}`
  });
}

test('the first pack an account buys carries a bonus; later packs do not', async () => {
  const ledger = new MemoryLedgerStore({ env: { FIRST_PURCHASE_BONUS_PERCENT: '20' } });
  await ledger.init();

  const first = await buy(ledger, { uid: 'u:first', token: 'pt_first_1', coins: 110 });
  assert.equal(FIRST_PURCHASE_BONUS_PERCENT, 20);
  assert.equal(first.creditedCoins, 110);
  assert.equal(first.firstPurchaseBonusCoins, 22);
  assert.equal(first.wallet.pointsBalance, 132);

  const second = await buy(ledger, { uid: 'u:first', token: 'pt_first_2', coins: 110 });
  assert.equal(second.firstPurchaseBonusCoins, 0);
  assert.equal(second.wallet.pointsBalance, 242);

  const summary = await ledger.getWalletSummary('u:first');
  const bonusEntries = summary.transactions.filter((e) => e.entryType === 'FIRST_PURCHASE_BONUS');
  assert.equal(bonusEntries.length, 1);
  assert.equal(bonusEntries[0].delta, 22);
});

test('replaying the first token never pays the bonus twice', async () => {
  const ledger = new MemoryLedgerStore({ env: { FIRST_PURCHASE_BONUS_PERCENT: '20' } });
  await ledger.init();

  await buy(ledger, { uid: 'u:replay', token: 'pt_replay_1', coins: 110 });
  const replay = await buy(ledger, { uid: 'u:replay', token: 'pt_replay_1', coins: 110 });
  assert.equal(replay.duplicate, true);
  const summary = await ledger.getWalletSummary('u:replay');
  assert.equal(summary.wallet.pointsBalance, 132);
});

test('the bonus is capped and another account starts fresh', async () => {
  const ledger = new MemoryLedgerStore({ env: { FIRST_PURCHASE_BONUS_PERCENT: '20' } });
  await ledger.init();

  const big = await buy(ledger, {
    uid: 'u:whale',
    token: 'pt_whale_1',
    coins: 9300,
    packageId: 'pkg_7500',
    productId: 'ayer_coins_9300'
  });
  assert.equal(big.firstPurchaseBonusCoins, FIRST_PURCHASE_BONUS_MAX_COINS);
  assert.equal(big.wallet.pointsBalance, 9300 + FIRST_PURCHASE_BONUS_MAX_COINS);

  const other = await buy(ledger, { uid: 'u:other', token: 'pt_other_1', coins: 110 });
  assert.equal(other.firstPurchaseBonusCoins, 22);
});

test('FIRST_PURCHASE_BONUS_PERCENT=0 switches the bonus off', async () => {
  const ledger = new MemoryLedgerStore({ env: { FIRST_PURCHASE_BONUS_PERCENT: '0' } });
  await ledger.init();

  const first = await buy(ledger, { uid: 'u:off', token: 'pt_off_1', coins: 110 });
  assert.equal(first.firstPurchaseBonusCoins, 0);
  assert.equal(first.wallet.pointsBalance, 110);
  const summary = await ledger.getWalletSummary('u:off');
  assert.equal(summary.transactions.filter((e) => e.entryType === 'FIRST_PURCHASE_BONUS').length, 0);
});
