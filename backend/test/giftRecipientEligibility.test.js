// H137: a gift is money leaving the sender and landing on the recipient, so the recipient has to be
// able to hold it. The existence check that stops a gift to a ghost account only asked for
// `deleted_at IS NULL`, so a BANNED or SUSPENDED account kept collecting host earnings, and a block
// between two users - stored by blockUser - was never consulted on the money path at all.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLedgerStore, MemoryLedgerStore, COINS_PER_USD } from '../src/ledgerStore.js';
import { ensureTestReviewer } from './helpers/ledgerAdminRoles.js';

const URL = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL ? false : 'no Postgres configured (set AUDIT_PG_URL)';
const env = {
  ...process.env,
  DATABASE_URL: URL,
  FIRST_PURCHASE_BONUS_PERCENT: '0',
  RANK_GIFT_DISCOUNT_ENABLED: 'false',
  PAYOUT_SETTLEMENT_HOLD_HOURS: '0'
};
let seq = 0;
const uid = (p) => `${p}_${process.pid}_${Date.now().toString(36)}_${++seq}`;

async function adult(store, u) {
  await store.ensureUser({ uid: u, displayName: u });
  await store.submitAgeVerification({ uid: u, displayName: u, dob: '1990-01-01', acceptedTermsAt: Date.now(), acceptedPrivacyAt: Date.now() });
  await store.reviewAgeVerification({ reviewerUid: 'audit_admin', targetUid: u, decision: 'APPROVED' });
  return u;
}

async function fundedSender(store, coins = 1000) {
  const sender = await adult(store, uid('gs'));
  await store.creditPlayPurchase({
    uid: sender, packageId: 'com.ayer.pkg', productId: 'coins_pack', coinsCredited: coins,
    priceUsd: coins / COINS_PER_USD, purchaseToken: `tok_${sender}`, orderId: `ord_${sender}`,
    purchaseState: 1, acknowledged: true
  });
  return sender;
}

async function earningsOf(store, u) {
  const { wallet } = await store.getWalletSummary(u);
  return Number(wallet.hostEarningsCoins || 0) + Number(wallet.subAgentsEarningsCoins || 0);
}

async function balanceOf(store, u) {
  const { wallet } = await store.getWalletSummary(u);
  return Number(wallet.pointsBalance || 0);
}

for (const [label, makeStore] of [
  ['memory store', () => new MemoryLedgerStore({ env })],
  ['postgres store', () => createLedgerStore(env)]
]) {
  const gated = label === 'postgres store' ? { skip } : {};

  test(`${label}: a banned recipient is refused and nobody is charged`, gated, async () => {
    const store = await makeStore();
    const sender = await fundedSender(store);
    const host = await adult(store, uid('gb'));
    await ensureTestReviewer(store, 'audit_admin');
    await store.setUserStatus({ reviewerUid: 'audit_admin', targetUid: host, status: 'BANNED', reason: 'policy' });
    const before = await balanceOf(store, sender);

    await assert.rejects(
      () => store.sendGiftAtomic({ senderUid: sender, recipientUid: host, giftId: 'gift_diamond', coinsCost: 100, idempotencyKey: `ban_${host}` }),
      (err) => err.code === 'RECIPIENT_NOT_ACTIVE',
      'a banned account must not receive a gift'
    );
    assert.equal(await balanceOf(store, sender), before, 'a refused gift must not take the sender\'s coins');
    assert.equal(await earningsOf(store, host), 0, 'a banned account must not accrue earnings');
  });

  test(`${label}: a suspended recipient is refused`, gated, async () => {
    const store = await makeStore();
    const sender = await fundedSender(store);
    const host = await adult(store, uid('gs2'));
    await ensureTestReviewer(store, 'audit_admin');
    await store.setUserStatus({ reviewerUid: 'audit_admin', targetUid: host, status: 'SUSPENDED', reason: 'review' });

    await assert.rejects(
      () => store.sendGiftAtomic({ senderUid: sender, recipientUid: host, giftId: 'gift_diamond', coinsCost: 100, idempotencyKey: `susp_${host}` }),
      (err) => err.code === 'RECIPIENT_NOT_ACTIVE'
    );
    assert.equal(await earningsOf(store, host), 0);
  });

  test(`${label}: a block in either direction refuses the gift`, gated, async () => {
    const store = await makeStore();
    const sender = await fundedSender(store);
    const host = await adult(store, uid('gk'));
    await store.blockUser({ blockerUid: host, blockedUid: sender });
    const before = await balanceOf(store, sender);

    await assert.rejects(
      () => store.sendGiftAtomic({ senderUid: sender, recipientUid: host, giftId: 'gift_diamond', coinsCost: 100, idempotencyKey: `blk_${host}` }),
      (err) => err.code === 'GIFT_BLOCKED',
      'the recipient blocked the sender'
    );
    assert.equal(await balanceOf(store, sender), before);
    assert.equal(await earningsOf(store, host), 0);

    await store.unblockUser({ blockerUid: host, blockedUid: sender });
    await store.blockUser({ blockerUid: sender, blockedUid: host });
    await assert.rejects(
      () => store.sendGiftAtomic({ senderUid: sender, recipientUid: host, giftId: 'gift_diamond', coinsCost: 100, idempotencyKey: `blk2_${host}` }),
      (err) => err.code === 'GIFT_BLOCKED',
      'the sender blocked the recipient'
    );
  });

  test(`${label}: an ordinary gift still lands`, gated, async () => {
    const store = await makeStore();
    const sender = await fundedSender(store);
    const host = await adult(store, uid('gn'));
    const res = await store.sendGiftAtomic({ senderUid: sender, recipientUid: host, giftId: 'gift_diamond', coinsCost: 100, idempotencyKey: `ok_${host}` });
    assert.equal(res.coinsCost, 100);
    assert.ok((await earningsOf(store, host)) > 0, 'the host is paid');
  });
}
