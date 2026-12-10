// The Postgres twin of the still-owed figure in paidMediaTakedownCap.test.js.
//
// The figure an admin reads before deciding to pay again is computed in the Postgres store's own
// refundTakenDownPaidMedia, after its own SQL, so the memory half cannot vouch for it: the two
// stores are separate implementations of the same rule, and a mutation in one leaves the other
// green. This is the path production runs.
//
// Runs only when AUDIT_PG_URL or DATABASE_URL is set, like the other database-backed tests.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { PostgresLedgerStore } from '../src/ledgerStore.js';
import { runMigrations } from '../src/migrator.js';
import { closePoolAndDropDatabase } from './helpers/pgTeardown.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

const PRICE = 100;
const REFUNDED_MESSAGE = 'owed_media_refunded';

/**
 * Exported so the same scenario can run against any pool that speaks the pg interface.
 *
 * Two answers in one run, because they have to be right together: a sweep that pays, and the same
 * sweep again (skipped as already refunded, and owed nothing). The third answer - a purchase whose
 * row names no seller, which is still owed - cannot be produced here: the ledger is append-only.
 */
export async function owedScenario(pool) {
  const store = new PostgresLedgerStore({
    pool,
    env: { NODE_ENV: 'test', BANK_ENCRYPTION_KEY: 'k'.repeat(32), FIRST_PURCHASE_BONUS_PERCENT: '0', RANK_GIFT_DISCOUNT_ENABLED: 'false' }
  });
  const adult = async (uid) => {
    await store.ensureUser({ uid, displayName: uid });
    await store.submitAgeVerification({ uid, displayName: uid, dob: '1990-01-01', acceptedTermsAt: Date.now(), acceptedPrivacyAt: Date.now() });
    await store.reviewAgeVerification({ reviewerUid: 'owed_admin', targetUid: uid, decision: 'APPROVED' });
  };
  await adult('owed_seller');
  await adult('owed_buyer');
  await store.creditPlayPurchase({
    uid: 'owed_buyer', packageId: 'com.ayer.pkg', productId: 'coins_pack', coinsCredited: 500,
    priceUsd: 1, purchaseToken: 'tok_owed', orderId: 'ord_owed', purchaseState: 1, acknowledged: true
  });
  const unlock = (messageId) => store.sendGiftAtomic({
    senderUid: 'owed_buyer', recipientUid: 'owed_seller', giftId: `media_${messageId}`, giftName: 'x',
    coinsCost: PRICE, idempotencyKey: `unlock_${messageId}_owed_buyer`, allowMediaUnlock: true
  });
  const balance = async () => (await store.ensureUser({ uid: 'owed_buyer' })).wallet.pointsBalance;

  // 1. The sweep pays the buyer back, once.
  await unlock(REFUNDED_MESSAGE);
  const first = await store.refundTakenDownPaidMedia({ messageId: REFUNDED_MESSAGE, sellerUid: 'owed_seller' });
  assert.equal(first.refunds.length, 1, JSON.stringify(first));
  assert.equal(first.skipped.length, 0, JSON.stringify(first));
  assert.equal(first.owedCoins, 0, 'a sweep that paid everybody owes nobody');
  const paidBack = await balance();

  // 2. The same sweep again: the purchase is skipped as already refunded, and the figure must not
  //    call it money the platform still owes. Restore `const owed = skipped;` in the Postgres store
  //    and this assertion is the one that fails: owedCoins comes back 100 after the buyer was paid.
  const again = await store.refundTakenDownPaidMedia({ messageId: REFUNDED_MESSAGE, sellerUid: 'owed_seller' });
  assert.equal(again.refunds.length, 0, JSON.stringify(again));
  assert.equal(again.skipped.length, 1, JSON.stringify(again));
  assert.equal(again.skipped[0].reason, 'ALREADY_REFUNDED');
  assert.equal(again.owed.length, 0, 'a buyer already paid back is not owed anything');
  assert.equal(again.owedCoins, 0, 'and the figure says so');
  assert.equal(await balance(), paidBack, 'nothing is paid twice');

  // 3. The opposite direction - a purchase nothing could pay, which the platform still owes - is
  //    not here, and the reason is the store's own rule: `ledger_entries` is append-only in
  //    Postgres, and an UPDATE is refused by the database (55000, "ledger_entries is append-only:
  //    UPDATE is forbidden"). The seller-less row that the memory test corrupts cannot be produced
  //    against this store, so that direction stays a memory-store pin. What this file has to carry
  //    is the direction the fix is about, because the two stores are separate implementations of it.
}

test('the still-owed figure excludes refunds already paid, on Postgres', { skip, timeout: 180_000 }, async () => {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  const name = `huh_owed_${process.pid}_${Date.now().toString(36)}`;
  const freshUrl = new URL(URL_DB);
  freshUrl.pathname = `/${name}`;
  let pool = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    pool = new pg.Pool({ connectionString: freshUrl.toString(), max: 4 });
    await runMigrations(pool);
    await owedScenario(pool);
  } finally {
    const closer = new pg.Client({ connectionString: URL_DB });
    await closer.connect().catch(() => {});
    await closePoolAndDropDatabase({ admin: closer, pool, name });
    await closer.end().catch(() => {});
  }
});
