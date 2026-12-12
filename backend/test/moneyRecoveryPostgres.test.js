import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { PostgresLedgerStore } from '../src/ledgerStore.js';
import { reconcileLedgerSnapshot } from '../src/reconcileLedger.js';
import { runMigrations } from '../src/migrator.js';

const dbUrl = process.env.AUDIT_PG_URL || process.env.DATABASE_URL;

test('Postgres rolls back failed match settlements and stores paid-media recovery with the debit', { skip: !dbUrl }, async () => {
  const name = `huh_recovery_${process.pid}`;
  const admin = new pg.Client({ connectionString: dbUrl });
  const url = new URL(dbUrl);
  url.pathname = `/${name}`;
  await admin.connect();
  let pool;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({ connectionString: url.href });
    await runMigrations(pool);
    const store = new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test', FIRST_PURCHASE_BONUS_PERCENT: '0' } });
    for (const uid of ['caller', 'partner', 'seller']) {
      await store.creditPlayPurchase({ uid, productId: 'coins', packageId: 'pack', coinsCredited: 100,
        priceUsd: 1, purchaseToken: `buy_${uid}` });
      await store.submitAgeVerification({ uid, displayName: uid, dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
      await store.reviewAgeVerification({ reviewerUid: 'admin', targetUid: uid, decision: 'APPROVED' });
    }
    const captures = [];
    for (const uid of ['partner', 'caller']) {
      const { hold } = await store.holdCoins({ uid, amount: 4, idempotencyKey: `reserve_${uid}` });
      captures.push({ holdId: hold.holdId, captureAmount: 4, idempotencyKey: `match_m1_${uid}` });
    }
    const refunds = [{ uid: 'caller', amount: 2, matchId: 'm1', reason: 'GENDER_FILTER_UNAVAILABLE' }];
    // Make the database itself fail after at least the partner's debit has been written.
    await pool.query(`CREATE FUNCTION fail_money_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.uid = 'caller' AND NEW.entry_type = TG_ARGV[0] THEN RAISE EXCEPTION 'synthetic ledger write outage'; END IF;
      RETURN NEW; END $$`);
    for (const type of ['MATCH_SPEND', 'MATCH_REFUND']) {
      await pool.query(`CREATE TRIGGER fail_money BEFORE INSERT ON ledger_entries FOR EACH ROW EXECUTE FUNCTION fail_money_write('${type}')`);
      await assert.rejects(store.settleMatchHolds({ captures, refunds }), /synthetic ledger write outage/);
      const snapshot = await store.exportReconciliationSnapshot();
      assert.equal(snapshot.ledgerEntries.some((row) => ['MATCH_SPEND', 'MATCH_REFUND'].includes(row.entryType)), false);
      assert.equal(snapshot.holds.every((hold) => hold.status === 'ACTIVE'), true);
      assert.equal(reconcileLedgerSnapshot(snapshot).ok, true);
      await pool.query('DROP TRIGGER fail_money ON ledger_entries');
    }
    const settled = await store.settleMatchHolds({ captures, refunds });
    assert.equal(settled.filterRefunds[0].wallet.pointsBalance, 98);
    const replay = await store.settleMatchHolds({ captures, refunds });
    assert.equal(replay.callerCapture.duplicate, true);
    assert.equal(replay.filterRefunds[0].duplicate, true);

    const args = { senderUid: 'caller', recipientUid: 'seller', giftId: 'media_pic_s2', coinsCost: 25,
      idempotencyKey: 'unlock_pic_caller_s2', allowMediaUnlock: true,
      mediaRecovery: { chatId: 'caller_seller', messageId: 'pic', stage: 2 } };
    await store.sendGiftAtomic(args);
    await store.sendGiftAtomic(args);
    const recoveryScope = { buyerUid: 'caller', chatId: 'caller_seller', messageId: 'pic' };
    assert.deepEqual(await store.paidMediaRecoveryCharges(recoveryScope), [{ stage: 2, coins: 25 }]);
    assert.deepEqual(await store.paidMediaRecoveryCharges({ ...recoveryScope, chatId: 'caller_other' }), []);
    assert.equal(reconcileLedgerSnapshot(await store.exportReconciliationSnapshot()).ok, true);
  } finally {
    if (pool) await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${name}`);
    await admin.end();
  }
});
