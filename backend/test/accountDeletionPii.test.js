// Account deletion must take the phone number with it.
//
// The phone number is the identifier a person is known by on this platform (badge lists, admin
// search, the ban record). A deleted account that kept it would leave a person identifiable after
// they asked to be removed, and would keep them in every admin list keyed by phone.
//
// What must survive: the money record. Wallet, ledger entries and payouts are keyed by uid and stay.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const NOW = 1_760_000_000_000;

function seeded() {
  const store = new MemoryLedgerStore({ nowProvider: () => NOW });
  const { user, wallet } = store._ensureUserSync({ uid: 'gone', displayName: 'Sam', email: 'sam@example.com', phoneNumber: '+201211780776' });
  user.ageVerified = true;
  user.ageVerificationStatus = 'VERIFIED';
  user.dob = '1990-01-01';
  user.bio = 'hello';
  user.photoUrl = 'https://example.com/p.jpg';
  user.gender = 'male';
  user.country = 'EG';
  user.countryCode = 'EG';
  wallet.pointsBalance = 250;
  return { store, user, wallet };
}

test('deleting an account clears the phone number and the rest of the profile', async () => {
  const { store } = seeded();
  await store.deleteUserAccount({ uid: 'gone' });
  const after = store._ensureUserSync({ uid: 'gone' }).user;

  assert.equal(after.phoneNumber, '', 'the phone number is gone');
  assert.equal(after.email, '', 'the email is gone');
  assert.equal(after.dob, null, 'the date of birth is gone');
  assert.equal(after.bio, '', 'the bio is gone');
  assert.equal(after.photoUrl, null, 'the photo is gone');
  assert.equal(after.gender, '', 'gender is gone');
  assert.equal(after.country, '', 'country is gone');
  assert.equal(after.displayName, 'حساب محذوف', 'the display name is replaced');
  assert.ok(after.deletedAt, 'the account is marked deleted');
});

test('a deleted account no longer appears in the phone-keyed admin lists', async () => {
  const { store } = seeded();
  const before = await store.listBadgeUsers({ phoneOnly: true });
  assert.ok(before.some((u) => u.uid === 'gone'), 'the account is listed while it exists');

  await store.deleteUserAccount({ uid: 'gone' });
  const after = await store.listBadgeUsers({ phoneOnly: true });
  assert.ok(!after.some((u) => u.uid === 'gone'), 'a deleted account is not listed by phone any more');
  assert.ok(!JSON.stringify(after).includes('201211780776'), 'the phone number appears nowhere in the list');
});

test('the money record survives the deletion', async () => {
  const { store } = seeded();
  await store.creditPlayPurchase({
    uid: 'gone', packageId: 'com.ayer.pkg', productId: 'coins_pack', coinsCredited: 100,
    priceUsd: 1, purchaseToken: 'tok_gone', orderId: 'ord_gone', purchaseState: 1, acknowledged: true
  }).catch(() => {});
  const before = (await store.getWalletSummary('gone')).wallet.pointsBalance;
  await store.deleteUserAccount({ uid: 'gone' });
  const after = (await store.getWalletSummary('gone')).wallet;
  assert.equal(after.pointsBalance, before, 'the wallet balance is untouched: it is the financial record');
});

// The production path is Postgres. Same assertions, through the real SQL.
import { createLedgerStore } from '../src/ledgerStore.js';

const PG_URL = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const pgSkip = PG_URL ? false : 'no Postgres configured (set AUDIT_PG_URL)';

test('Postgres: deleting an account clears the phone number and keeps the wallet', { skip: pgSkip }, async () => {
  process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
  const store = await createLedgerStore({ ...process.env, DATABASE_URL: PG_URL, NODE_ENV: 'test' });
  const uid = `gone_${process.pid}_${Date.now().toString(36)}`;
  await store.ensureUser({ uid, displayName: 'Sam', phoneNumber: '+201211780776' });
  const row = await store.pool.query(`SELECT phone_number, display_name FROM users WHERE uid = $1`, [uid]);
  assert.equal(row.rows[0].phone_number, '+201211780776', 'the phone number is stored before deletion');

  await store.deleteUserAccount({ uid });
  const after = await store.pool.query(
    `SELECT phone_number, email, display_name, deleted_at, dob FROM users WHERE uid = $1`, [uid]
  );
  assert.equal(after.rows[0].phone_number, '', 'the phone number is cleared in Postgres');
  assert.equal(after.rows[0].display_name, 'حساب محذوف');
  assert.ok(after.rows[0].deleted_at, 'deleted_at is set');
  assert.equal(after.rows[0].dob, null);

  const wallet = await store.pool.query(`SELECT points_balance FROM wallet_accounts WHERE uid = $1`, [uid]);
  assert.ok(wallet.rowCount === 1, 'the wallet row stays: it is the financial record');
  const audit = await store.pool.query(`SELECT COUNT(*)::int AS n FROM audit_logs WHERE action='ACCOUNT_DELETED' AND target_id = $1`, [uid]);
  assert.equal(audit.rows[0].n, 1, 'one ACCOUNT_DELETED audit row');

});
