// The Postgres twin of the recovery read's store tests. The memory store answers from an array;
// production answers from `ledger_entries`, and a query that returns another buyer's row is a
// privacy defect the array cannot have. Runs only when AUDIT_PG_URL or DATABASE_URL is set, like
// the other database-backed tests, and the CI job that sets it fails if this file skips.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { PostgresLedgerStore } from '../src/ledgerStore.js';
import { runMigrations } from '../src/migrator.js';
import { closePoolAndDropDatabase } from './helpers/pgTeardown.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

export async function recoveryReadScenario(pool) {
  const store = new PostgresLedgerStore({
    pool,
    env: { NODE_ENV: 'test', BANK_ENCRYPTION_KEY: 'k'.repeat(32), FIRST_PURCHASE_BONUS_PERCENT: '0', RANK_GIFT_DISCOUNT_ENABLED: 'false' }
  });
  const adult = async (uid) => {
    await store.ensureUser({ uid, displayName: uid });
    await store.submitAgeVerification({ uid, displayName: uid, dob: '1990-01-01', acceptedTermsAt: Date.now(), acceptedPrivacyAt: Date.now() });
    await store.reviewAgeVerification({ reviewerUid: 'recovery_admin', targetUid: uid, decision: 'APPROVED' });
  };
  await adult('recovery_seller');
  await adult('recovery_buyer_a');
  await adult('recovery_buyer_b');
  for (const uid of ['recovery_buyer_a', 'recovery_buyer_b']) {
    await store.creditPlayPurchase({
      uid, packageId: 'com.ayer.pkg', productId: 'coins_pack', coinsCredited: 1000,
      priceUsd: 1, purchaseToken: `tok_${uid}`, orderId: `ord_${uid}`, purchaseState: 1, acknowledged: true
    });
  }
  const unlock = (buyer, message, price) => store.sendGiftAtomic({
    senderUid: buyer, recipientUid: 'recovery_seller', giftId: `media_${message}`, giftName: 'x', coinsCost: price,
    idempotencyKey: `unlock_${message}_${buyer}`, allowMediaUnlock: true,
    mediaRecovery: { chatId: `${buyer}_recovery_seller`, messageId: message, stage: 0 }
  });
  await unlock('recovery_buyer_a', 'msg_one', 40);
  await unlock('recovery_buyer_a', 'msg_two', 70);
  await unlock('recovery_buyer_b', 'msg_nine', 30);
  // Not a paid-media charge: no recovery provenance, so it is not a purchase anyone can refund.
  await store.sendGiftAtomic({ senderUid: 'recovery_buyer_a', recipientUid: 'recovery_seller', giftId: 'gift_rose', idempotencyKey: 'gift_plain_1' });

  const a = await store.paidMediaChargedPurchases({ buyerUid: 'recovery_buyer_a' });
  assert.deepEqual(a.map((p) => p.messageId), ['msg_two', 'msg_one'], 'newest first, and the plain gift is not a purchase');
  assert.deepEqual(a[0].charges, [{ stage: 0, coins: 70 }], 'the coins come back as a number, not the driver\'s int8 string');
  assert.equal(a[0].refunded, false);

  const b = await store.paidMediaChargedPurchases({ buyerUid: 'recovery_buyer_b' });
  assert.deepEqual(b.map((p) => p.messageId), ['msg_nine'], 'the uid filter is the whole of the scoping');
  assert.ok(!a.some((p) => p.messageId === 'msg_nine'), 'and A\'s answer never carries B\'s purchase');

  const capped = await store.paidMediaChargedPurchases({ buyerUid: 'recovery_buyer_a', limit: 1 });
  assert.deepEqual(capped.map((p) => p.messageId), ['msg_two'], 'the cap keeps the newest purchase');

  const refund = await store.requestPaidMediaRefund({
    buyerUid: 'recovery_buyer_a', messageId: 'msg_one', sellerUid: 'recovery_seller', deliveryFailed: true
  });
  assert.equal(refund.status, 'REFUNDED');
  const after = await store.paidMediaChargedPurchases({ buyerUid: 'recovery_buyer_a' });
  const refunded = after.find((p) => p.messageId === 'msg_one');
  assert.equal(refunded.refunded, true, 'a purchase whose money went back is marked, so the read can skip it');
  assert.equal(after.find((p) => p.messageId === 'msg_two').refunded, false, 'and the other purchase is untouched');
}

test('the recovery read lists a buyer\'s own media purchases on Postgres', { skip, timeout: 180_000 }, async () => {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  const name = `huh_recovery_${process.pid}_${Date.now().toString(36)}`;
  const freshUrl = new URL(URL_DB);
  freshUrl.pathname = `/${name}`;
  let pool = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    pool = new pg.Pool({ connectionString: freshUrl.toString(), max: 4 });
    await runMigrations(pool);
    await recoveryReadScenario(pool);
  } finally {
    const closer = new pg.Client({ connectionString: URL_DB });
    await closer.connect().catch(() => {});
    await closePoolAndDropDatabase({ admin: closer, pool, name });
    await closer.end().catch(() => {});
  }
});
