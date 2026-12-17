// A gift was rewriting the users row 3-4 times per charge: `_ensureUserTx` is an upsert whose conflict
// branch sets `updated_at = NOW()`, so a call that only wanted to read took a row lock and wrote. At 50
// concurrent that one statement cost 160 ms per execution against 4 ms at 10, and it was 628 ms of a
// 640 ms gift.
//
// With MONEY_ACCOUNT_READONLY on, a charge reads the rows it touches, locks them in the same order, and
// refuses instead of creating. Off, nothing about the old path changes. These tests pin both halves and
// the refusal codes, without a database: a fake client records the SQL the store would send.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PostgresLedgerStore } from '../src/ledger/postgresLedgerStore.js';

function fakeClient({ user = true, wallet = true } = {}) {
  const queries = [];
  const client = {
    queries,
    async query(sql, params) {
      queries.push(String(sql).replace(/\s+/g, ' ').trim());
      if (/FROM users WHERE uid/.test(sql)) {
        return { rowCount: user ? 1 : 0, rows: user ? [{ uid: params[0], display_name: 'U', is_admin: false, admin_role: 'NONE' }] : [] };
      }
      if (/FROM wallet_accounts WHERE uid/.test(sql)) {
        return { rowCount: wallet ? 1 : 0, rows: wallet ? [{ uid: params[0], points_balance: 10, platform_revenue_coins: 0 }] : [] };
      }
      return { rowCount: 0, rows: [] };
    }
  };
  return client;
}

const store = (env) => new PostgresLedgerStore({ pool: {}, env });

test('the flag is off unless it is set', () => {
  assert.equal(store({})._moneyReadOnlyEnsure(), false);
  assert.equal(store({ MONEY_ACCOUNT_READONLY: 'false' })._moneyReadOnlyEnsure(), false);
  assert.equal(store({ MONEY_ACCOUNT_READONLY: 'true' })._moneyReadOnlyEnsure(), true);
  assert.equal(store({ MONEY_ACCOUNT_READONLY: '1' })._moneyReadOnlyEnsure(), true);
});

test('flag off: a money ensure is still the old upsert, writes and all', async () => {
  const c = fakeClient();
  const s = store({});
  const out = await s._moneyEnsure(c, { uid: 'u1' });
  assert.ok(out.wallet);
  assert.equal(c.queries.length, 4, 'the four statements of _ensureUserTx');
  assert.match(c.queries[0], /^INSERT INTO users/);
  assert.match(c.queries[1], /^INSERT INTO wallet_accounts/);
  assert.ok(!c.queries[0].includes('WHERE users.display_name IS DISTINCT FROM'), 'no no-op guard on the old path');
});

test('flag on: a money ensure reads and locks, and writes nothing', async () => {
  const c = fakeClient();
  const s = store({ MONEY_ACCOUNT_READONLY: 'true' });
  const out = await s._moneyEnsure(c, { uid: 'u1' });
  assert.equal(out.wallet.pointsBalance, 10);
  assert.equal(c.queries.length, 2, 'one read for the user, one for the wallet');
  assert.match(c.queries[0], /^SELECT \* FROM users WHERE uid = \$1 FOR UPDATE$/);
  assert.match(c.queries[1], /^SELECT \* FROM wallet_accounts WHERE uid = \$1 FOR UPDATE$/);
  assert.ok(!c.queries.some((q) => /^INSERT/.test(q)), 'nothing is created inside a charge');
});

test('flag on: the same uid twice in one transaction costs one read, not two', async () => {
  const c = fakeClient();
  const s = store({ MONEY_ACCOUNT_READONLY: 'true' });
  await s._moneyEnsure(c, { uid: 'u1' });
  await s._moneyEnsure(c, { uid: 'u1' });
  await s._moneyEnsure(c, { uid: 'u1' });
  assert.equal(c.queries.length, 2, 'memoised on the client, which is one transaction');
  await s._moneyEnsure(c, { uid: 'u2' });
  assert.equal(c.queries.length, 4, 'a different uid is its own read');
});

test('flag on: an account that does not exist is refused, not created, with its own code', async () => {
  const c = fakeClient({ user: false });
  const s = store({ MONEY_ACCOUNT_READONLY: 'true' });
  await assert.rejects(
    () => s._moneyEnsure(c, { uid: 'ghost' }),
    (e) => e.code === 'ACCOUNT_NOT_FOUND' && e.statusCode === 409,
    'a distinct code, so a refusal is not a validation failure in the logs or the counter'
  );
  assert.ok(!c.queries.some((q) => /^INSERT/.test(q)), 'and it wrote nothing on the way out');
});

test('flag on: a user row with no wallet row is its own refusal', async () => {
  const c = fakeClient({ wallet: false });
  const s = store({ MONEY_ACCOUNT_READONLY: 'true' });
  await assert.rejects(
    () => s._moneyEnsure(c, { uid: 'u1' }),
    (e) => e.code === 'WALLET_NOT_FOUND' && e.statusCode === 409
  );
});

test('flag on: an empty uid is still a 400, before any query', async () => {
  const c = fakeClient();
  const s = store({ MONEY_ACCOUNT_READONLY: 'true' });
  await assert.rejects(() => s._moneyEnsure(c, { uid: '  ' }), (e) => e.code === 'INVALID_UID' && e.statusCode === 400);
  assert.equal(c.queries.length, 0);
});

test('flag on: the upsert stops rewriting a row whose values did not change', async () => {
  const c = fakeClient();
  const s = store({ MONEY_ACCOUNT_READONLY: 'true' });
  await s._ensureUserTx(c, { uid: 'u1' });
  assert.match(c.queries[0], /WHERE users\.display_name IS DISTINCT FROM EXCLUDED\.display_name/);
  assert.match(c.queries[0], /users\.phone_verified IS DISTINCT FROM EXCLUDED\.phone_verified/);
});

test('flag off: the gift and the boost use the read path, and the treasury with them', () => {
  const source = readFileSync(new URL('../src/ledger/postgresLedgerStore.js', import.meta.url), 'utf8');
  const gift = source.slice(source.indexOf('async sendGiftAtomic('), source.indexOf('\n  async ', source.indexOf('async sendGiftAtomic(')));
  assert.ok(!gift.includes('this._ensureUserTx('), 'no write-path ensure left inside the gift transaction');
  assert.ok(gift.includes('this._moneyEnsure(c, { uid: senderUid })'));
  assert.ok(gift.includes('this._moneyEnsure(c, { uid: recipientUid })'));
  const spend = source.slice(source.indexOf('async spendCoins('), source.indexOf('\n  async ', source.indexOf('async spendCoins(')));
  assert.ok(!spend.includes('this._ensureUserTx('), 'nor inside the spend transaction');
  const credit = source.slice(source.indexOf('async _creditPlatformRevenueTx('), source.indexOf('async _creditPlatformRevenueTx(') + 1600);
  const flagOff = credit.slice(credit.indexOf("if (flag === 'true' || flag === '1') {"));
  assert.ok(flagOff.includes('this._moneyEnsure(client, { uid: PLATFORM_TREASURY_UID })'), 'the shared treasury row is read, not rewritten');
});

test('flag on: the charge neither reads nor rewrites the treasury row', () => {
  const source = readFileSync(new URL('../src/ledger/postgresLedgerStore.js', import.meta.url), 'utf8');
  const credit = source.slice(source.indexOf('async _creditPlatformRevenueTx('), source.indexOf('async _creditPlatformRevenueTx(') + 1600);
  const flagged = credit.slice(credit.indexOf("if (flag === 'true' || flag === '1') {"), credit.indexOf('// The treasury is a single row every charge touches'));
  assert.ok(!flagged.includes('_moneyEnsure'), 'no account ensure, so no treasury row read');
  assert.ok(!flagged.includes('wallet_accounts'), 'and no wallet row read or rewritten');
  assert.ok(flagged.includes('ledger_entries'), 'the ledger row is the whole record of the move');
});
