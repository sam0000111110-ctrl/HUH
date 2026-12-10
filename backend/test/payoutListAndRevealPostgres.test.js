// What the payout list and the IBAN reveal still lacked against a real database, stated exactly.
//
// payoutDestinationConfirmed.test.js:393 already runs the user-shape list on a real store, inside
// its Postgres-gated test at :324, and asserts destinationVerified both ways. So the
// payout_destinations join and that field were not untested, and this file does not claim they were.
//
// What no test reached is the rest of the list: the admin shape, the status filter in SQL, the
// keyset cursor, the created_at tie with its id tie-break, and the users join behind accountDeleted.
// And revealPayoutIban has a production caller (server.js:3454) but no test call site at all, so its
// transaction, its audit row and its 404 were carried by nothing in CI.
//
// The list is where the two three-state fields are born: accountDeleted and destinationVerified are
// only non-null for a query that joined users and payout_destinations, and the mapper documents null
// as "not looked up". A list JOIN that lost either join would make every admin row read null and
// nothing would fail, which is why two of the mutations below delete a join.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { PostgresLedgerStore } from '../src/ledgerStore.js';
import { maskAccountNumber } from '../src/cryptoFields.js';
import { runMigrations } from '../src/migrator.js';
import { closePoolAndDropDatabase } from './helpers/pgTeardown.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

const BANK_A = { bankAccountHolder: 'holder', bankName: 'bank', ibanOrAccount: 'SA4420000001234567891234' };
// A confirmed destination that is not the one a request names: the list has to say so.
const BANK_B = { bankAccountHolder: 'elsewhere', bankName: 'otherbank', ibanOrAccount: 'SA4499999999999999999999' };

// One migrated database per test, the way every other Postgres test in this suite does it.
async function withDatabase(fn) {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  const name = `huh_payout_list_${process.pid}_${Date.now().toString(36)}`;
  const freshUrl = new URL(URL_DB);
  freshUrl.pathname = `/${name}`;
  let pool = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({ connectionString: freshUrl.toString(), max: 4 });
    await runMigrations(pool);
    const store = new PostgresLedgerStore({
      pool,
      env: {
        NODE_ENV: 'test',
        BANK_ENCRYPTION_KEY: 'k'.repeat(32),
        PAYOUT_SETTLEMENT_HOLD_HOURS: '0',
        FIRST_PURCHASE_BONUS_PERCENT: '0'
      }
    });
    await fn({ store, pool });
  } finally {
    await closePoolAndDropDatabase({ admin, pool, name }).catch((err) => { throw err; });
    await admin.end().catch(() => {});
  }
}

// A host with withdrawable coins: the balance comes from gifts, which is how the other payout tests
// fund one, so the reserve the create statement moves is real money in the ledger.
async function seedHost(store, { fan, host, tag }) {
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: fan, isHost: false });
  await store.submitAgeVerification({ uid: fan, displayName: fan, email: `${fan}@e.com`, dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: fan, decision: 'APPROVED' });
  await store.creditPlayPurchase({
    uid: fan, packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 50000, priceUsd: 200, purchaseToken: `pt_${tag}`
  });
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: host, isHost: true, hostCommissionPercent: 60 });
  await store.submitAgeVerification({ uid: host, displayName: host, email: `${host}@e.com`, dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: host, decision: 'APPROVED' });
  for (let i = 0; i < 12; i += 1) {
    await store.sendGiftAtomic({ senderUid: fan, recipientUid: host, giftId: 'gift_rocket', idempotencyKey: `${tag}_gift_${i}` });
  }
}

test('the list returns the caller their own rows, newest first, with the two three-state fields resolved', { skip, timeout: 180_000 }, async () => {
  await withDatabase(async ({ store, pool }) => {
    await seedHost(store, { fan: 'fan_1', host: 'host_1', tag: 'a' });
    await seedHost(store, { fan: 'fan_2', host: 'host_2', tag: 'b' });

    // One open request per account is a rule, so the first is cancelled before the second is made.
    // Both rows stay in the list, which is the point: two rows for one host, tied on created_at.
    const first = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, ...BANK_A });
    await store.cancelPayoutRequest({ uid: 'host_1', requestId: first.request.id });
    const second = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, ...BANK_A });
    const otherAccount = await store.createPayoutRequest({ uid: 'host_2', amountCoins: 500, ...BANK_A });

    // Two rows share one created_at on purpose: created_at then id is the order the list promises,
    // and a tie is the only case where the id half of it is doing any work.
    const tieMs = Date.now() - 60_000;
    await pool.query(`UPDATE payout_requests SET created_at = $1 WHERE id = ANY($2::text[])`, [new Date(tieMs).toISOString(), [first.request.id, second.request.id]]);

    // host_1's confirmed destination is the one its requests name, so the join finds a match.
    await store.setConfirmedPayoutDestination({ actorUid: 'admin_a', uid: 'host_1', ...BANK_A, reason: 'first confirmation' });
    // host_2's is somewhere else, so its row must say the money would not go where the request says.
    await store.setConfirmedPayoutDestination({ actorUid: 'admin_a', uid: 'host_2', ...BANK_B, reason: 'moved' });
    // host_2's account is deleted after the request: the users join is what carries that fact.
    await pool.query(`UPDATE users SET deleted_at = $1 WHERE uid = 'host_2'`, [Date.now()]);

    // The id is a text uuid, so the tie-break is string order, not creation order: the expected
    // sequence is computed from the ids rather than assumed from the order the rows were written.
    const tied = [first.request.id, second.request.id].sort().reverse();
    const mine = await store.listPayoutRequests({ uid: 'host_1' });
    assert.deepEqual(mine.map((r) => r.id), tied, 'the greater id wins the tie, and no other account row is in the answer');
    assert.ok(mine.every((r) => r.uid === 'host_1'), 'a user list never carries another account row');
    assert.equal(mine[0].accountDeleted, false, 'a joined, live requester reads false, not null');
    assert.equal(mine[0].destinationVerified, true, 'the confirmed destination matches what the request names');

    const queue = await store.listPayoutRequests({ uid: 'admin_1', isAdmin: true });
    assert.equal(queue.length, 3, 'the admin queue carries every account');
    const deletedRequester = queue.find((r) => r.uid === 'host_2');
    assert.equal(deletedRequester.accountDeleted, true, 'the users join is the only thing that can say this');
    assert.equal(deletedRequester.destinationVerified, false, 'and the destination join says the money would go elsewhere');
    assert.equal(queue.filter((r) => r.uid === 'host_1').length, 2);

    // A row a query did not join users for would read null here. The list joins, so it never does.
    assert.ok(queue.every((r) => r.accountDeleted !== null), 'no row in the admin queue is "not looked up"');
    assert.ok(queue.every((r) => r.destinationVerified !== null), 'and none of them is missing the destination join');
  });
});

test('the admin queue filters by status and pages by the cursor without repeating or skipping a tied row', { skip, timeout: 180_000 }, async () => {
  await withDatabase(async ({ store, pool }) => {
    await seedHost(store, { fan: 'fan_1', host: 'host_1', tag: 'a' });
    await seedHost(store, { fan: 'fan_2', host: 'host_2', tag: 'b' });

    const older = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, ...BANK_A });
    await store.cancelPayoutRequest({ uid: 'host_1', requestId: older.request.id });
    const newer = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, ...BANK_A });
    const newest = await store.createPayoutRequest({ uid: 'host_2', amountCoins: 500, ...BANK_A });

    // The two host_1 rows tie on created_at and are older than host_2's, so the tie sits at the end
    // of the order and the cursor has to cross it exactly once.
    const tieMs = Date.now() - 60_000;
    await pool.query(`UPDATE payout_requests SET created_at = $1 WHERE id = ANY($2::text[])`, [new Date(tieMs).toISOString(), [older.request.id, newer.request.id]]);

    // One approved row, so the status filter has something to include and something to leave out.
    await pool.query(`UPDATE payout_requests SET earliest_review_at = NOW() - INTERVAL '1 hour' WHERE id = $1`, [newer.request.id]);
    await store.reviewPayoutRequest({ reviewerUid: 'admin_1', requestId: newer.request.id, decision: 'APPROVED' });

    const approved = await store.listPayoutRequests({ uid: 'admin_1', isAdmin: true, status: 'APPROVED' });
    assert.deepEqual(approved.map((r) => r.id), [newer.request.id], 'the status filter narrows the queue to the approved row');

    // The bug the source comment records: filtering after the page silently drops the older row.
    // The newest row in the queue is PENDING, so a limit of 1 that filters in SQL still reaches the
    // older approved row, and a filter applied to the mapped page returns an empty list instead.
    const approvedPage = await store.listPayoutRequests({ uid: 'admin_1', isAdmin: true, status: 'APPROVED', limit: 1 });
    assert.deepEqual(
      approvedPage.map((r) => r.id),
      [newer.request.id],
      'a limit of 1 with the status filter still reaches the older approved row, which a filter applied after the page cannot'
    );

    // The id is a text uuid, so "the tie is broken by id" means by string order, not by creation
    // order. The expected sequence is computed from the ids rather than assumed from the writes.
    const tied = [older.request.id, newer.request.id].sort().reverse();
    const page1 = await store.listPayoutRequests({ uid: 'admin_1', isAdmin: true, limit: 1 });
    assert.deepEqual(page1.map((r) => r.id), [newest.request.id], 'the newest row opens the queue');
    const page2 = await store.listPayoutRequests({
      uid: 'admin_1', isAdmin: true, limit: 1, cursor: { ts: page1[0].createdAtMs, id: page1[0].id }
    });
    assert.deepEqual(page2.map((r) => r.id), [tied[0]], 'then the greater id of the tied pair');
    const page3 = await store.listPayoutRequests({
      uid: 'admin_1', isAdmin: true, limit: 1, cursor: { ts: page2[0].createdAtMs, id: page2[0].id }
    });
    assert.deepEqual(page3.map((r) => r.id), [tied[1]], 'then the lesser id, which a cursor comparing only created_at would repeat');
    const seen = [...page1, ...page2, ...page3].map((r) => r.id);
    assert.equal(new Set(seen).size, 3, 'three pages, three distinct rows');
  });
});

test('the reveal returns the full number, masks it in the view, and records only the last four', { skip, timeout: 180_000 }, async () => {
  await withDatabase(async ({ store, pool }) => {
    await seedHost(store, { fan: 'fan_1', host: 'host_1', tag: 'a' });
    const created = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, ...BANK_A });

    const revealed = await store.revealPayoutIban({ reviewerUid: 'admin_1', requestId: created.request.id });
    assert.equal(revealed.iban, BANK_A.ibanOrAccount, 'the operator gets the number they re-authenticated for');
    assert.equal(revealed.ibanMasked, maskAccountNumber(BANK_A.ibanOrAccount), 'and the same answer carries the mask');
    assert.equal(revealed.uid, 'host_1');
    assert.ok(revealed.revealedAtMs > 0);

    const trail = await pool.query(
      `SELECT actor_uid, details FROM audit_logs WHERE action = 'PAYOUT_IBAN_REVEALED' AND target_id = $1`,
      [String(created.request.id)]
    );
    assert.equal(trail.rowCount, 1, 'one reveal, one audit row');
    assert.equal(trail.rows[0].actor_uid, 'admin_1', 'attributed to the person who looked');
    assert.equal(trail.rows[0].details.last4, BANK_A.ibanOrAccount.slice(-4));
    assert.equal(
      JSON.stringify(trail.rows[0].details).includes(BANK_A.ibanOrAccount),
      false,
      'the trail never holds the number itself'
    );

    await assert.rejects(
      () => store.revealPayoutIban({ reviewerUid: 'admin_1', requestId: 'payout_does_not_exist' }),
      (err) => err.code === 'PAYOUT_NOT_FOUND' && err.statusCode === 404
    );
  });
});
