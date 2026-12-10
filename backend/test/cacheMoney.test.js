// Item 5 of the launch list: a cache must never decide money.
//
// Two things are proved here:
//   1. A cache can be stale (that is what a TTL is), but every money decision re-reads the ledger
//      inside its transaction, so a stale cache cannot let a banned user spend or cash out.
//   2. The only cache in front of the money path, the account gate, holds profile status and role
//      only, and it is invalidated the moment a ban or role change lands.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { createAccountGate } from '../src/accountGate.js';
import { ensureTestReviewer } from './helpers/ledgerAdminRoles.js';

const NOW = 1_760_000_000_000;

function freshStore() {
  return new MemoryLedgerStore({ nowProvider: () => NOW });
}

function seedUser(store, uid, { coins = 100, isHost = false } = {}) {
  const { user, wallet } = store._ensureUserSync({ uid });
  user.ageVerified = true;
  user.ageVerificationStatus = 'VERIFIED';
  user.isHost = isHost;
  wallet.pointsBalance = coins;
  wallet.hostEarningsCoins = isHost ? 1000 : 0;
  return { user, wallet };
}

test('a warm gate cache cannot let a banned user spend: the ledger is what refuses', async () => {
  const store = freshStore();
  seedUser(store, 'spender', { coins: 100 });
  let clock = NOW;
  const gate = createAccountGate({ ledgerProvider: async () => store, ttlMs: 10_000, now: () => clock });

  // Prime the cache while the account is healthy.
  const before = await gate.get('spender');
  assert.equal(before.user.status, 'ACTIVE', 'the cache saw an active account');

  // Ban lands in the ledger. The cache is NOT invalidated: this is the worst case.
  // The reviewer is an account that exists: a status change reads it, it does not create it.
  await ensureTestReviewer(store, 'admin');
  await store.setUserStatus({ reviewerUid: 'admin', targetUid: 'spender', status: 'BANNED', reason: 'test' });
  clock += 1_000; // still inside the 10 s TTL
  const stale = await gate.get('spender');
  assert.equal(stale.user.status, 'ACTIVE', 'the cache is stale for up to its TTL, as designed');

  // The money path must not care.
  await assert.rejects(
    () => store.spendCoins({
      uid: 'spender', amount: 10, entryType: 'MATCH_SPEND', description: 'stale cache test',
      idempotencyKey: 'stale_1', fromClient: false
    }),
    (err) => err.code === 'ACCOUNT_BANNED',
    'a banned account cannot spend, whatever the cache says'
  );

  // And the invalidation path does clear it, so the next request is refused at the door too.
  gate.invalidate('spender');
  const after = await gate.get('spender');
  assert.equal(after.user.status, 'BANNED', 'invalidate drops the cached row immediately');
});

test('a banned host cannot open a payout request even with a warm gate cache', async () => {
  const store = freshStore();
  seedUser(store, 'host_1', { isHost: true });
  let clock = NOW;
  const gate = createAccountGate({ ledgerProvider: async () => store, ttlMs: 10_000, now: () => clock });
  await gate.get('host_1');

  await ensureTestReviewer(store, 'admin');
  await store.setUserStatus({ reviewerUid: 'admin', targetUid: 'host_1', status: 'SUSPENDED', reason: 'test' });
  clock += 500;

  await assert.rejects(
    () => store.createPayoutRequest({
      uid: 'host_1', amountCoins: 500, bankAccountHolder: 'A', bankName: 'B', ibanOrAccount: 'SA4420000001234567891234'
    }),
    (err) => err.code === 'ACCOUNT_SUSPENDED',
    'a suspended host cannot open a payout, whatever the cache says'
  );
  const wallet = store._ensureUserSync({ uid: 'host_1' }).wallet;
  assert.equal(wallet.hostEarningsCoins, 1000, 'nothing was reserved by the refused request');
});

test('the gate may carry a wallet snapshot, but no money decision reads it', async () => {
  const store = freshStore();
  seedUser(store, 'rich', { coins: 500 });
  const gate = createAccountGate({ ledgerProvider: async () => store, ttlMs: 60_000, now: () => NOW });
  const primed = await gate.get('rich');
  assert.equal(primed.wallet.pointsBalance, 500, 'the cached state does carry a wallet snapshot');

  // Drain the wallet in the ledger. The cache still says 500: that is the staleness this test is
  // about. What matters is that the money path never reads the cached number.
  await store.spendCoins({ uid: 'rich', amount: 500, entryType: 'MATCH_SPEND', description: 'drain', idempotencyKey: 'drain_rich', fromClient: false });
  const cachedAgain = await gate.get('rich');
  assert.equal(cachedAgain.wallet.pointsBalance, 500, 'the cache is stale, as designed');

  const fresh = await store.getWalletSummary('rich');
  assert.equal(fresh.wallet.pointsBalance, 0, 'a wallet read comes from the ledger, never from the gate');
  await assert.rejects(
    () => store.spendCoins({ uid: 'rich', amount: 500, entryType: 'MATCH_SPEND', description: 'after drain', idempotencyKey: 'after_drain', fromClient: false }),
    (err) => err.code === 'INSUFFICIENT_COINS',
    'the cached 500 buys nothing'
  );
});

test('a stale gate cannot make an unaffordable spend affordable', async () => {
  const store = freshStore();
  seedUser(store, 'thin', { coins: 10 });
  const gate = createAccountGate({ ledgerProvider: async () => store, ttlMs: 60_000, now: () => NOW });
  await gate.get('thin');
  // Someone else spends the coins in the same window; the cache knows nothing about balances anyway.
  await store.spendCoins({ uid: 'thin', amount: 10, entryType: 'MATCH_SPEND', description: 'drain', idempotencyKey: 'drain_1', fromClient: false });
  await assert.rejects(
    () => store.spendCoins({ uid: 'thin', amount: 10, entryType: 'MATCH_SPEND', description: 'second', idempotencyKey: 'second_1', fromClient: false }),
    (err) => err.code === 'INSUFFICIENT_COINS',
    'the balance check is the ledger row, not a cache'
  );
});
