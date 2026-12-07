// Two wallet-ledger correctness bugs found in the end-to-end read of ledgerStore.js.
//
// H18: the in-memory store read the gift sender's name off a wrapper object that does not
// exist, so every public gift in the feed carried an empty sender name.
// H19: refundMatchCapture asked platform revenue for a negative adjustment, and both
// _creditPlatformRevenueSync and _creditPlatformRevenueTx dropped anything <= 0, so the
// reversal never happened: the user got the coins back and the platform kept the revenue.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, PLATFORM_TREASURY_UID } from '../src/ledgerStore.js';
import { reconcileLedgerSnapshot } from '../src/reconcileLedger.js';

const ENV = {
  RANK_GIFT_DISCOUNT_ENABLED: 'false',
  FIRST_PURCHASE_BONUS_PERCENT: '0'
};

function makeStore() {
  const now = { value: 1_760_000_000_000 };
  const ledger = new MemoryLedgerStore({ nowProvider: () => now.value, env: ENV });
  return { ledger, now };
}

async function fundAdultUser(ledger, uid, coins, displayName) {
  ledger._ensureUserSync({ uid, displayName });
  const user = ledger.users.get(uid);
  user.ageVerified = true;
  user.ageVerificationStatus = 'APPROVED';
  if (coins > 0) {
    // Fund through the ledger, not by writing the balance: the reconciliation replay has to
    // see where the coins came from.
    await ledger.creditPlayPurchase({
      uid,
      displayName,
      packageId: 'com.aistudio.ayer.live',
      productId: 'coin_pack_100',
      coinsCredited: coins,
      purchaseToken: `tok_${uid}`,
      orderId: `order_${uid}`
    });
  }
  return { user, wallet: ledger.wallets.get(uid) };
}

test('a public gift in the feed carries the real sender and recipient names', async () => {
  const { ledger } = makeStore();
  await fundAdultUser(ledger, 'sender_1', 500, 'سام');
  await fundAdultUser(ledger, 'receiver_1', 0, 'نور');

  await ledger.sendGiftAtomic({
    senderUid: 'sender_1',
    recipientUid: 'receiver_1',
    giftId: 'gift_rose',
    idempotencyKey: 'gift_name_1'
  });

  const feed = await ledger.listGiftFeed({ limit: 5 });
  assert.equal(feed.length, 1);
  assert.equal(feed[0].senderName, 'سام');
  assert.equal(feed[0].recipientName, 'نور');
});

test('refunding a captured match takes the coins back out of platform revenue', async () => {
  const { ledger } = makeStore();
  await fundAdultUser(ledger, 'user_1', 100, 'مستخدم');

  const { hold } = await ledger.holdCoins({
    uid: 'user_1',
    amount: 10,
    purpose: 'MATCH_HOLD',
    idempotencyKey: 'hold_refund_1'
  });
  await ledger.captureHold({
    holdId: hold.holdId,
    captureAmount: 10,
    entryType: 'MATCH_SPEND',
    idempotencyKey: 'cap_refund_1'
  });
  assert.equal(ledger.wallets.get(PLATFORM_TREASURY_UID).platformRevenueCoins, 10);

  await ledger.refundMatchCapture({ uid: 'user_1', amount: 10, matchId: 'match_1' });

  assert.equal(ledger.wallets.get('user_1').pointsBalance, 100);
  assert.equal(
    ledger.wallets.get(PLATFORM_TREASURY_UID).platformRevenueCoins,
    0,
    'platform revenue must come back down when the capture is refunded'
  );

  const report = reconcileLedgerSnapshot(await ledger.exportReconciliationSnapshot());
  assert.equal(report.ok, true, report.discrepancies.join('; '));
});
