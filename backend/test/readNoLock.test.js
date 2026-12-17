// A GET that takes a write lock is a read that can fail because someone else is charging money.
// GET /api/wallet/summary called `_ensureUserTx`, which upserts the user row and takes
// `SELECT ... FOR UPDATE` on the user and wallet rows, so it queued behind a gift charge and gave up
// after the 2 s lock timeout with 55P03 - a 500 the user saw, for a read.
//
// With MONEY_READ_NO_LOCK on, a read route uses `_readUserTx`: two plain SELECTs, no INSERT, no FOR
// UPDATE, and a refusal instead of a create when the account is missing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PostgresLedgerStore } from '../src/ledger/postgresLedgerStore.js';

const store = (env) => new PostgresLedgerStore({ pool: {}, env });

function client({ user = true, wallet = true } = {}) {
  const queries = [];
  return {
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
}

test('the flag is off unless it is set', () => {
  assert.equal(store({})._readNoLockEnabled(), false);
  assert.equal(store({ MONEY_READ_NO_LOCK: 'false' })._readNoLockEnabled(), false);
  assert.equal(store({ MONEY_READ_NO_LOCK: 'true' })._readNoLockEnabled(), true);
  assert.equal(store({ MONEY_READ_NO_LOCK: '1' })._readNoLockEnabled(), true);
});

test('the read path issues no locking statement and writes nothing', async () => {
  const c = client();
  const out = await store({ MONEY_READ_NO_LOCK: 'true' })._readUserTx(c, { uid: 'u1' });
  assert.equal(out.wallet.pointsBalance, 10);
  assert.equal(c.queries.length, 2);
  for (const q of c.queries) {
    assert.ok(!/FOR UPDATE/i.test(q), `no lock in: ${q}`);
    assert.ok(!/^INSERT/i.test(q), `no write in: ${q}`);
    assert.ok(!/ON CONFLICT/i.test(q), `no upsert in: ${q}`);
  }
  assert.match(c.queries[0], /^SELECT \* FROM users WHERE uid = \$1$/);
  assert.match(c.queries[1], /^SELECT \* FROM wallet_accounts WHERE uid = \$1$/);
});

test('a missing account is refused, not created', async () => {
  const c = client({ user: false });
  await assert.rejects(
    () => store({ MONEY_READ_NO_LOCK: 'true' })._readUserTx(c, { uid: 'ghost' }),
    (e) => e.code === 'ACCOUNT_NOT_FOUND' && e.statusCode === 409
  );
  assert.ok(!c.queries.some((q) => /^INSERT/i.test(q)));
});

test('a user row with no wallet is its own refusal, not a created wallet', async () => {
  const c = client({ wallet: false });
  await assert.rejects(
    () => store({ MONEY_READ_NO_LOCK: 'true' })._readUserTx(c, { uid: 'u1' }),
    (e) => e.code === 'WALLET_NOT_FOUND' && e.statusCode === 409
  );
  assert.ok(!c.queries.some((q) => /^INSERT/i.test(q)));
});

test('the two GET routes that took a lock now take the read path when the flag is on', () => {
  const text = readFileSync(new URL('../src/ledger/postgresLedgerStore.js', import.meta.url), 'utf8');
  const summary = text.slice(text.indexOf('async getWalletSummary('), text.indexOf('\n  async ', text.indexOf('async getWalletSummary(')));
  assert.ok(summary.includes('this._readNoLockEnabled() ? this._readUserTx(c, { uid }) : this._ensureUserTx(c, { uid })'),
    'the wallet summary picks the read path under the flag');
  const badges = text.slice(text.indexOf('async getMyBadgeStatus('), text.indexOf('\n  async ', text.indexOf('async getMyBadgeStatus(')));
  assert.ok(badges.includes('if (this._readNoLockEnabled()) await this._readUserTx(c, { uid });'),
    'and so does the badge status');
});

test('flag off, both routes still take the locking ensure they took before', () => {
  const text = readFileSync(new URL('../src/ledger/postgresLedgerStore.js', import.meta.url), 'utf8');
  const summary = text.slice(text.indexOf('async getWalletSummary('), text.indexOf('\n  async ', text.indexOf('async getWalletSummary(')));
  assert.ok(summary.includes(': this._ensureUserTx(c, { uid })'), 'the old call is still the else branch');
});
