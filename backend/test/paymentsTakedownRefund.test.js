import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore, PLATFORM_TREASURY_UID, giftIdBelongsToMedia } from '../src/ledgerStore.js';
import { createCallServer } from '../src/server.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

const DAY = 86_400_000;

async function approve(store, uid) {
  await store.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
}

async function setup() {
  const clock = { now: 1_750_000_000_000 };
  const store = new MemoryLedgerStore({
    nowProvider: () => clock.now,
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), FIRST_PURCHASE_BONUS_PERCENT: '0', RANK_GIFT_DISCOUNT_ENABLED: 'false', PAYOUT_SETTLEMENT_HOLD_HOURS: '0' }
  });
  for (const uid of ['seller', 'buyerA', 'buyerB']) await approve(store, uid);
  let n = 0;
  const fund = (uid, coins) => store.creditPlayPurchase({ uid, packageId: 'pkg_x', productId: 'ayer_coins_100', coinsCredited: coins, priceUsd: 1, purchaseToken: `pt_${uid}_${n++}` });
  const unlock = (buyer, msg, price, stage = null) => store.sendGiftAtomic({
    senderUid: buyer, recipientUid: 'seller', giftId: stage ? `media_${msg}_s${stage}` : `media_${msg}`, giftName: 'x', coinsCost: price,
    idempotencyKey: `unlock_${msg}_${buyer}${stage ? `_s${stage}` : ''}`, allowMediaUnlock: true
  });
  const w = async (uid) => (await store.ensureUser({ uid })).wallet;
  return { store, clock, fund, unlock, w };
}

const absorbedTotal = (store) => store.ledger.filter((e) => e.uid === PLATFORM_TREASURY_UID && e.bucket === 'PLATFORM_ABSORBED_REFUNDS').reduce((a, e) => a + e.delta, 0);

test('giftId matching is exact: msg_1 does not match msg_10', () => {
  assert.equal(giftIdBelongsToMedia('media_msg_1', 'msg_1'), true);
  assert.equal(giftIdBelongsToMedia('media_msg_1_s2', 'msg_1'), true);
  assert.equal(giftIdBelongsToMedia('media_msg_10', 'msg_1'), false);
  assert.equal(giftIdBelongsToMedia('media_msg_10_s1', 'msg_1'), false);
  assert.equal(giftIdBelongsToMedia('gift_rocket', 'msg_1'), false);
});

test('seller pays first: buyer made whole, seller earnings clawed back, platform pays nothing', async () => {
  const { store, fund, unlock, w } = await setup();
  await fund('buyerA', 500);
  await unlock('buyerA', 'm1', 100);
  assert.equal((await w('seller')).hostEarningsCoins, 100);
  const r = await store.refundTakenDownPaidMedia({ messageId: 'm1', sellerUid: 'seller' });
  assert.deepEqual(r.refunds, [{ buyerUid: 'buyerA', sellerUid: 'seller', refundedCoins: 100, recoveredFromSeller: 100, absorbedByPlatform: 0 }]);
  assert.equal((await w('buyerA')).pointsBalance, 500);
  assert.equal((await w('seller')).hostEarningsCoins, 0);
  assert.equal(absorbedTotal(store), 0);
});

test('seller already withdrew: platform covers the shortfall, seller never goes negative', async () => {
  const { store, fund, unlock, w } = await setup();
  await fund('buyerA', 2000);
  await unlock('buyerA', 'm1', 100);
  await unlock('buyerA', 'other', 900); // 1000 earned in total
  // Seller keeps only 30: the rest was already reserved for a payout.
  const sw = store.wallets.get('seller');
  sw.hostEarningsCoins = 30;
  // Paid purchases funded it, so the 30 that is left is withdrawable.
  sw.hostEarningsWithdrawableCoins = 30;
  const r = await store.refundTakenDownPaidMedia({ messageId: 'm1', sellerUid: 'seller' });
  assert.equal(r.refunds[0].recoveredFromSeller, 30);
  assert.equal(r.refunds[0].absorbedByPlatform, 70);
  assert.equal((await w('seller')).hostEarningsCoins, 0);
  assert.equal(absorbedTotal(store), 70);
  assert.equal((await w('buyerA')).pointsBalance, 2000 - 1000 + 100);
});

test('staged unlock payments are all refunded; other buyers and other images are untouched', async () => {
  const { store, fund, unlock, w } = await setup();
  await fund('buyerA', 1000); await fund('buyerB', 1000);
  await unlock('buyerA', 'm1', 40, 1);
  await unlock('buyerA', 'm1', 30, 2);
  await unlock('buyerB', 'm10', 200); // similar id, different image
  const r = await store.refundTakenDownPaidMedia({ messageId: 'm1', sellerUid: 'seller' });
  assert.equal(r.refunds.length, 1);
  assert.equal(r.refunds[0].refundedCoins, 70);
  assert.equal((await w('buyerA')).pointsBalance, 1000);
  assert.equal((await w('buyerB')).pointsBalance, 800);
});

test('idempotent: running the refund twice pays once', async () => {
  const { store, fund, unlock, w } = await setup();
  await fund('buyerA', 500);
  await unlock('buyerA', 'm1', 100);
  await store.refundTakenDownPaidMedia({ messageId: 'm1', sellerUid: 'seller' });
  const again = await store.refundTakenDownPaidMedia({ messageId: 'm1', sellerUid: 'seller' });
  assert.equal(again.refunds.length, 0);
  assert.equal(again.skipped[0].reason, 'ALREADY_REFUNDED');
  assert.equal((await w('buyerA')).pointsBalance, 500);
});

// The cap belongs to the buyer's own refunds. A takedown is not the buyer's move, so it is exempt:
// see paidMediaTakedownCap.test.js for that side. This is the cap itself, on the path that has one.
test('the monthly cap holds for buyer-initiated refunds', async () => {
  const { store, clock, fund, unlock, w } = await setup();
  await fund('buyerA', 1000);
  await unlock('buyerA', 'm1', 100);
  await unlock('buyerA', 'm2', 100);
  const first = await store.requestPaidMediaRefund({ buyerUid: 'buyerA', messageId: 'm1', deliveryFailed: true });
  assert.equal(first.status, 'REFUNDED');
  assert.equal((await w('buyerA')).pointsBalance, 1000 - 200 + 100);
  clock.now += 10 * DAY;
  const second = await store.requestPaidMediaRefund({ buyerUid: 'buyerA', messageId: 'm2', deliveryFailed: true });
  assert.equal(second.status, 'REFUSED');
  assert.equal(second.reason, 'MONTHLY_LIMIT');
  assert.equal((await w('buyerA')).pointsBalance, 1000 - 200 + 100, 'a refused refund moves nothing');
});

test('a wrong seller uid refunds nothing', async () => {
  const { store, fund, unlock } = await setup();
  await fund('buyerA', 500);
  await unlock('buyerA', 'm1', 100);
  const r = await store.refundTakenDownPaidMedia({ messageId: 'm1', sellerUid: 'someone_else' });
  assert.equal(r.refunds.length, 0);
});

test('admin refund route: off by default (503), on for finance, never for a moderator', async () => {
  const run = async (env) => {
    const { server, getLedger } = createCallServer({
      env: { LIVEKIT_URL: 'wss://t.local', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's-12345678901234567890', ADMIN_ROLE_MAP: 'mod_admin:MODERATION_ADMIN,fin_admin:FINANCE_ADMIN', ...env },
      tokenVerifier: async (t) => ({
        'u:mod_admin': { uid: 'mod_admin', name: 'M', email: 'm@huh.app', isAdmin: false },
        'u:fin_admin': { uid: 'fin_admin', name: 'F', email: 'f@huh.app', isAdmin: false },
        'u:user': { uid: 'user', name: 'U', email: 'u@huh.app', isAdmin: false }
      }[t] || null)
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    seedLedgerAdminRolesSync(await getLedger(), { mod_admin: 'MODERATION_ADMIN', fin_admin: 'FINANCE_ADMIN' });
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = (tok) => fetch(`${base}/api/admin/paid-media/refund-buyers`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: JSON.stringify({ messageId: 'm1' }) });
    try { return { mod: await post('u:mod_admin'), fin: await post('u:fin_admin'), user: await post('u:user'), getLedger }; } finally { await new Promise((r) => server.close(r)); }
  };
  // The sweep moves money, so it answers finance only. A moderator is refused before the flag is
  // even read: the permission is not theirs to hold, switched on or off.
  const off = await run({});
  assert.equal(off.fin.status, 503);
  assert.equal(off.mod.status, 403);
  const on = await run({ PAID_MEDIA_TAKEDOWN_REFUND_ENABLED: 'true' });
  assert.equal(on.fin.status, 200);
  assert.deepEqual((await on.fin.json()).refunds, []);
  assert.equal(on.mod.status, 403);
  assert.ok([401, 403].includes(on.user.status));
});

test('ledger conservation still holds after refunds, including platform-absorbed ones', async () => {
  const { reconcileLedgerSnapshot } = await import('../src/reconcileLedger.js');
  const { store, fund, unlock, w } = await setup();
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'seller', isHost: true, hostCommissionPercent: 50 });
  await fund('buyerA', 2000); await fund('buyerB', 2000);
  await unlock('buyerA', 'm1', 300);
  await unlock('buyerB', 'm2', 500); // seller now has 800
  await store.createPayoutRequest({ uid: 'seller', amountCoins: 600, bankAccountHolder: 'S', bankName: 'B', ibanOrAccount: 'EG380019000500000000263180002' });
  assert.equal((await w('seller')).hostEarningsCoins, 200);
  const r = await store.refundTakenDownPaidMedia({ messageId: 'm1', sellerUid: 'seller' });
  // The clawback reaches the reserved payout as well: 200 was still in the earnings bucket and the
  // remaining 100 comes out of the 600 the seller had asked for, so the platform absorbs nothing.
  assert.equal(r.refunds[0].recoveredFromSeller, 300);
  assert.equal(r.refunds[0].absorbedByPlatform, 0);
  assert.equal(r.refunds[0].recoveredFromReservation, 100);
  const recon = reconcileLedgerSnapshot(await store.exportReconciliationSnapshot());
  assert.equal(recon.ok, true, JSON.stringify(recon.discrepancies));
});
