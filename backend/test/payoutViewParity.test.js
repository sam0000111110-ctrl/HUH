// Two stores answer the same payout endpoint, and a field that only one of them returns is a
// difference nobody notices until a parity test is written against it - then it looks like a bug in
// whichever store the test happened to hit first. These pin the four keys the views disagreed on.
//
// reviewerNote is the one the app actually reads (BackendPlatformApi.kt:445, AgenciesScreen.kt:1216),
// and the memory store is authoritative for it: the route was written against that view, and a
// rename would otherwise reach the host's card as a silent null with nothing failing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { MemoryLedgerStore, PostgresLedgerStore } from '../src/ledgerStore.js';

process.env.PAYOUT_SETTLEMENT_HOLD_HOURS = '0';
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';

const BANK = { bankAccountHolder: 'holder', bankName: 'bank', ibanOrAccount: 'SA4420000001234567891234' };

// The review is refused while the 24h security hold is running, so the clock has to move: a frozen
// now makes the hold permanent and every review in these tests fails for the wrong reason.
const DAY_MS = 24 * 60 * 60 * 1000;

async function memoryWithHost({ uid = 'host_1', displayName = 'Huda', now = { value: 1_750_000_000_000 } } = {}) {
  const store = new MemoryLedgerStore({
    nowProvider: () => now.value,
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32), PAYOUT_SETTLEMENT_HOLD_HOURS: '0', FIRST_PURCHASE_BONUS_PERCENT: '0' }
  });
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: 'fan_1', isHost: false });
  await store.submitAgeVerification({ uid: 'fan_1', displayName: 'fan', email: 'f@e.com', dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: 'fan_1', decision: 'APPROVED' });
  await store.creditPlayPurchase({ uid: 'fan_1', packageId: 'pkg_big', productId: 'ayer_coins_100', coinsCredited: 50000, priceUsd: 200, purchaseToken: 'pt_parity' });
  await store.adminSetUserRolesAndCommission({ reviewerUid: 'admin_a', reviewerAdminRole: 'SUPER_ADMIN', targetUid: uid, isHost: true, hostCommissionPercent: 60 });
  await store.submitAgeVerification({ uid, displayName, email: `${uid}@e.com`, dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1 });
  await store.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
  for (let i = 0; i < 12; i += 1) {
    await store.sendGiftAtomic({ senderUid: 'fan_1', recipientUid: uid, giftId: 'gift_rocket', idempotencyKey: `gift_${uid}_${i}` });
  }
  return { store, now };
}

function pgMapper() {
  const store = Object.create(PostgresLedgerStore.prototype);
  store.now = () => 1_750_000_000_000;
  store.payoutHoldMs = 0;
  return store;
}

const pgRow = (extra = {}) => ({
  id: 'payout_1',
  uid: 'host_1',
  display_name: 'Huda',
  amount_coins: 500,
  usd_equivalent_cents: 200,
  payout_method: 'BANK_TRANSFER',
  bank_account_holder: 'holder',
  bank_name: 'bank',
  iban_or_account: 'SA4420000001234567891234',
  status: 'PENDING_REVIEW',
  earliest_review_at: new Date(1_750_000_000_000),
  created_at: new Date(1_750_000_000_000),
  ...extra
});

test('reviewerNote survives create and review on the memory store, the store the route was written against', async () => {
  const { store, now } = await memoryWithHost();
  const created = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, ...BANK });
  assert.equal(created.request.reviewerNote, null, 'nothing is written before a reviewer acts');

  now.value += DAY_MS;
  const reviewed = await store.reviewPayoutRequest({
    reviewerUid: 'admin_a', requestId: created.request.id, decision: 'APPROVED', note: 'حولنا على نفس الحساب'
  });
  assert.equal(reviewed.request.reviewerNote, 'حولنا على نفس الحساب', 'the note is on the review response');

  const listed = await store.listPayoutRequests({ uid: 'admin_a', isAdmin: true, status: 'APPROVED' });
  const row = listed.find((r) => r.id === created.request.id);
  assert.ok(row, 'the request is in the admin list');
  assert.equal(row.reviewerNote, 'حولنا على نفس الحساب', 'and the list carries the same note');
});

test('the Postgres mapper returns reviewerNote from the column the review writes', () => {
  const store = pgMapper();
  assert.equal(store._mapPayoutRequest(pgRow({ reviewer_note: 'note from the reviewer' })).reviewerNote, 'note from the reviewer');
  assert.equal(store._mapPayoutRequest(pgRow()).reviewerNote, null, 'a row with no note answers null, not a missing key');
});

test('approvedByUid is in both views, because the column is recorded either way', async () => {
  const { store, now } = await memoryWithHost();
  const created = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, ...BANK });
  now.value += DAY_MS;
  const reviewed = await store.reviewPayoutRequest({ reviewerUid: 'admin_a', requestId: created.request.id, decision: 'APPROVED' });
  assert.equal(reviewed.request.approvedByUid, 'admin_a', 'the memory view says who approved');

  const pg = pgMapper();
  assert.equal(pg._mapPayoutRequest(pgRow({ approved_by: 'admin_a' })).approvedByUid, 'admin_a', 'and so does the Postgres mapper');
  assert.equal(pg._mapPayoutRequest(pgRow()).approvedByUid, null, 'a row approved before the column existed answers null');
});

test('freeCoinsHeld is in both shapes, so a parity test cannot find a one-store field', async () => {
  const { store } = await memoryWithHost();
  const created = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, ...BANK });
  assert.equal(created.request.freeCoinsHeld, 0, 'a payout reservation never takes from the free pool');
  assert.equal(pgMapper()._mapPayoutRequest(pgRow()).freeCoinsHeld, 0, 'and the Postgres column defaults to 0');
});

test('displayName is the account name at read time, not the one the row was written with', async () => {
  const { store } = await memoryWithHost({ displayName: 'Huda' });
  const created = await store.createPayoutRequest({ uid: 'host_1', amountCoins: 500, ...BANK });
  assert.equal(created.request.displayName, 'Huda');

  await store.ensureUser({ uid: 'host_1', displayName: 'Huda Corrected' });
  const listed = await store.listPayoutRequests({ uid: 'host_1', isAdmin: false });
  const row = listed.find((r) => r.id === created.request.id);
  assert.equal(row.displayName, 'Huda Corrected',
    'a corrected name reaches the payout screen; a snapshot would still say Huda');

  const pg = pgMapper();
  assert.equal(pg._mapPayoutRequest(pgRow({ display_name: 'Huda Corrected' })).displayName, 'Huda Corrected');
  assert.equal(pg._mapPayoutRequest(pgRow({ display_name: undefined })).displayName, '',
    'a query that did not join users answers empty, never undefined');
});

test('every Postgres read that maps a payout row carries display_name, and the joins are LEFT', () => {
  const src = fs.readFileSync(new URL('../src/ledger/postgresLedgerStore.js', import.meta.url), 'utf8');
  // The three SELECT * reads plus the resend replay: each now carries the name, or the response for
  // create, review, cancel and a resend would answer an empty displayName on Postgres only.
  assert.equal(src.includes("`SELECT p.*, u.display_name FROM payout_requests p LEFT JOIN users u ON u.uid = p.uid WHERE p.id = $1 FOR UPDATE OF p`"), true, 'review');
  assert.equal(src.includes("`SELECT p.*, u.display_name FROM payout_requests p LEFT JOIN users u ON u.uid = p.uid WHERE p.id = $1 AND p.uid = $2 FOR UPDATE OF p`"), true, 'cancel');
  assert.equal(src.includes('RETURNING *, (SELECT display_name FROM users WHERE users.uid = payout_requests.uid) AS display_name'), true, 'create');
  assert.equal(src.includes('SELECT *, (SELECT display_name FROM users WHERE users.uid = payout_requests.uid) AS display_name FROM payout_requests WHERE uid = $1 AND client_request_key = $2 LIMIT 1'), true, 'resend replay');
  // LEFT, not INNER: a deleted account's payout must not disappear from the operator's list.
  assert.equal(src.includes('FROM payout_requests p INNER JOIN users'), false, 'no inner join on a payout read');
});
