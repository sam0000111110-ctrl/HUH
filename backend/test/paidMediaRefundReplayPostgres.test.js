// The Postgres twin of the replay-amount test in paidMediaRefundReplay.test.js. The amount a replay
// reports is read from the ledger row that carries the dedupe key (`_existingMediaRefundTx`), and a
// deleted-buyer takedown writes that key with a zero credit, so the buyer must be told nothing came
// back instead of the purchase price. This is the path production runs; the memory store cannot
// vouch for it.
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

const PRICE = 200;
const MESSAGE = 'replay_media_message';

/** Exported so the same scenario can run against any pool that speaks the pg interface. */
export async function replayScenario(pool) {
  const store = new PostgresLedgerStore({
    pool,
    env: { NODE_ENV: 'test', BANK_ENCRYPTION_KEY: 'k'.repeat(32), FIRST_PURCHASE_BONUS_PERCENT: '0', RANK_GIFT_DISCOUNT_ENABLED: 'false' }
  });
  const adult = async (uid) => {
    await store.ensureUser({ uid, displayName: uid });
    await store.submitAgeVerification({ uid, displayName: uid, dob: '1990-01-01', acceptedTermsAt: Date.now(), acceptedPrivacyAt: Date.now() });
    await store.reviewAgeVerification({ reviewerUid: 'replay_admin', targetUid: uid, decision: 'APPROVED' });
  };
  await adult('replay_seller');
  await adult('replay_buyer_ok');
  await adult('replay_buyer_gone');
  for (const uid of ['replay_buyer_ok', 'replay_buyer_gone']) {
    await store.creditPlayPurchase({
      uid, packageId: 'com.ayer.pkg', productId: 'coins_pack', coinsCredited: 1000,
      priceUsd: 1, purchaseToken: `tok_${uid}`, orderId: `ord_${uid}`, purchaseState: 1, acknowledged: true
    });
    await store.sendGiftAtomic({
      senderUid: uid, recipientUid: 'replay_seller', giftId: `media_${MESSAGE}`, giftName: 'x', coinsCost: PRICE,
      idempotencyKey: `unlock_${MESSAGE}_${uid}`, allowMediaUnlock: true
    });
  }

  // A buyer who was refunded: the replay reports what the ledger row says went back.
  const first = await store.requestPaidMediaRefund({ buyerUid: 'replay_buyer_ok', messageId: MESSAGE, sellerUid: 'replay_seller', deliveryFailed: true });
  assert.equal(first.status, 'REFUNDED');
  const again = await store.requestPaidMediaRefund({ buyerUid: 'replay_buyer_ok', messageId: MESSAGE, sellerUid: 'replay_seller', deliveryFailed: true });
  assert.equal(again.status, 'ALREADY_REFUNDED');
  assert.equal(again.refundedCoins, PRICE, 'a real credit is reported at its ledger amount');

  // A buyer whose account was deleted before the takedown: the key is written with no credit.
  // The buyer is made deleted with a direct UPDATE of users.deleted_at, not through the account
  // deletion route: this models the state the takedown's production check reads (`buyer.deletedAt`),
  // not the route that writes it, so it proves nothing about how deletion sets that column.
  await pool.query('UPDATE users SET deleted_at = $1 WHERE uid = $2', [Date.now(), 'replay_buyer_gone']);
  await store.refundTakenDownPaidMedia({ messageId: MESSAGE, sellerUid: 'replay_seller' });
  // The key carries the cumulative target: what this purchase should have refunded once the row is
  // written. For this buyer that is the whole price, and the row credits nothing because they are gone.
  const key = `media_refund_${MESSAGE}_replay_buyer_gone_${PRICE}`;
  const row = await pool.query('SELECT delta FROM ledger_entries WHERE idempotency_key = $1 AND uid = $2', [key, 'replay_buyer_gone']);
  assert.equal(row.rowCount, 1, 'the takedown wrote the dedupe key for the deleted buyer');
  assert.equal(Number(row.rows[0].delta), 0, 'and it carries no credit');

  const replay = await store.requestPaidMediaRefund({ buyerUid: 'replay_buyer_gone', messageId: MESSAGE, sellerUid: 'replay_seller', deliveryFailed: true });
  assert.equal(replay.status, 'ALREADY_REFUNDED');
  assert.equal(replay.refundedCoins, 0, 'nothing went back to this buyer, so none is claimed');
}

test('a replayed refund reports the ledger amount on Postgres, zero for a takedown that credited nobody', { skip, timeout: 180_000 }, async () => {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  const name = `huh_replay_${process.pid}_${Date.now().toString(36)}`;
  const freshUrl = new URL(URL_DB);
  freshUrl.pathname = `/${name}`;
  let pool = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    pool = new pg.Pool({ connectionString: freshUrl.toString(), max: 4 });
    await runMigrations(pool);
    await replayScenario(pool);
  } finally {
    const closer = new pg.Client({ connectionString: URL_DB });
    await closer.connect().catch(() => {});
    await closePoolAndDropDatabase({ admin: closer, pool, name });
    await closer.end().catch(() => {});
  }
});

const TOPUP_MESSAGE = 'topup_media_message';
const TOPUP_PRICE = 50;

/**
 * A buyer refunded for one stage and then hit by a takedown of the same image: the sweep must pay
 * the rest, once. This is the Postgres path production runs.
 */
export async function topUpScenario(pool) {
  const store = new PostgresLedgerStore({
    pool,
    env: { NODE_ENV: 'test', BANK_ENCRYPTION_KEY: 'k'.repeat(32), FIRST_PURCHASE_BONUS_PERCENT: '0', RANK_GIFT_DISCOUNT_ENABLED: 'false' }
  });
  const adult = async (uid) => {
    await store.ensureUser({ uid, displayName: uid });
    await store.submitAgeVerification({ uid, displayName: uid, dob: '1990-01-01', acceptedTermsAt: Date.now(), acceptedPrivacyAt: Date.now() });
    await store.reviewAgeVerification({ reviewerUid: 'topup_admin', targetUid: uid, decision: 'APPROVED' });
  };
  await adult('topup_seller');
  await adult('topup_buyer');
  await store.creditPlayPurchase({
    uid: 'topup_buyer', packageId: 'com.ayer.pkg', productId: 'coins_pack', coinsCredited: 1000,
    priceUsd: 1, purchaseToken: 'tok_topup', orderId: 'ord_topup', purchaseState: 1, acknowledged: true
  });
  // Two stages were charged, 25 each: the buyer's outlay on this image is 50.
  for (const stage of [1, 2]) {
    await store.sendGiftAtomic({
      senderUid: 'topup_buyer', recipientUid: 'topup_seller', giftId: `media_${TOPUP_MESSAGE}`, giftName: 'x',
      coinsCost: 25, idempotencyKey: `unlock_${TOPUP_MESSAGE}_${stage}`, allowMediaUnlock: true
    });
  }
  const balance = async () => Number((await pool.query('SELECT points_balance FROM wallet_accounts WHERE uid = $1', ['topup_buyer'])).rows[0].points_balance);
  assert.equal(await balance(), 950, 'two stages were charged');

  // Stage 2 never arrived: the buyer asks, and gets that stage's coins back.
  const first = await store.requestPaidMediaRefund({
    buyerUid: 'topup_buyer', messageId: TOPUP_MESSAGE, sellerUid: 'topup_seller', deliveryFailed: true, undeliveredCoins: 25
  });
  assert.equal(first.status, 'REFUNDED');
  assert.equal(first.refund.refundedCoins, 25);
  assert.equal(await balance(), 975);

  // The image is taken down. A buyer with one stage back is still owed the rest, so the sweep
  // queues the purchase's target and the decision pays the difference.
  const queued = await store.queueTakedownRefundRequests({ messageId: TOPUP_MESSAGE, sellerUid: 'topup_seller' });
  assert.equal(queued.createdCount, 1, 'a partly refunded buyer is not skipped');
  const decided = await store.decidePaidMediaRefund({ requestId: queued.created[0].id, reviewerUid: 'topup_admin', approve: true });
  assert.equal(decided.request.status, 'APPROVED');
  assert.equal(decided.refund.refundedCoins, 25, 'the difference is what moves');
  assert.equal(await balance(), 1000, 'the whole outlay is back, once');

  // Nothing left to owe, and a replay reports the whole purchase rather than the last instalment.
  const again = await store.queueTakedownRefundRequests({ messageId: TOPUP_MESSAGE, sellerUid: 'topup_seller' });
  assert.equal(again.createdCount, 0);
  const replay = await store.requestPaidMediaRefund({
    buyerUid: 'topup_buyer', messageId: TOPUP_MESSAGE, sellerUid: 'topup_seller', deliveryFailed: true, undeliveredCoins: 25
  });
  assert.equal(replay.status, 'ALREADY_REFUNDED');
  assert.equal(replay.refundedCoins, TOPUP_PRICE, 'every refund entry is summed, not just the last');
  assert.equal(await balance(), 1000);
}

test('a takedown after a partial refund tops the buyer up on Postgres, and a replay sums both entries', { skip, timeout: 180_000 }, async () => {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  const name = `huh_topup_${process.pid}_${Date.now().toString(36)}`;
  const freshUrl = new URL(URL_DB);
  freshUrl.pathname = `/${name}`;
  let pool = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    pool = new pg.Pool({ connectionString: freshUrl.toString(), max: 4 });
    await runMigrations(pool);
    await topUpScenario(pool);
  } finally {
    const closer = new pg.Client({ connectionString: URL_DB });
    await closer.connect().catch(() => {});
    await closePoolAndDropDatabase({ admin: closer, pool, name });
    await closer.end().catch(() => {});
  }
});
