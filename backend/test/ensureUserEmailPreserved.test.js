// The account gate and the money routes ensure the account row exists before they read it, and they
// call the store with a uid and nothing else. That call used to wipe the stored email: the ON
// CONFLICT CASE had no empty guard on `email`, so '' <> 'a@b.com' was true and the row landed with
// email = '' while email_verified stayed true. The phone case right below it always had the guard.
//
// This needs a real database to mean anything, so it runs only when AUDIT_PG_URL or DATABASE_URL is
// set, like the other database-backed tests, and the postgres-money job is where it actually runs.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { PostgresLedgerStore } from '../src/ledgerStore.js';
import { runMigrations } from '../src/migrator.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

test('a gate read that passes no email keeps the stored one, verified', { skip, timeout: 120_000 }, async () => {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  const name = `huh_email_${process.pid}_${Date.now().toString(36)}`;
  const freshUrl = new URL(URL_DB);
  freshUrl.pathname = `/${name}`;
  let pool = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({ connectionString: freshUrl.toString(), max: 4 });
    await runMigrations(pool);
    // DIAGNOSTIC (temporary): record every statement that touches users, with its parameters, and
    // the row at each step, so the CI log shows what the database actually ran instead of what the
    // source reads like.
    const logged = [];
    const loggedPool = {
      query: async (text, params) => {
        const res = await pool.query(text, params);
        if (/\busers\b/i.test(String(text))) logged.push({ sql: String(text).replace(/\s+/g, ' ').slice(0, 600), params });
        return res;
      },
      end: () => pool.end()
    };
    const store = new PostgresLedgerStore({ pool: loggedPool, env: { NODE_ENV: 'test' } });

    await store.ensureUser({ uid: 'email_user', displayName: 'E', email: 'kept@example.com', emailVerified: true });
    const before = await pool.query('SELECT email, email_verified FROM users WHERE uid = $1', ['email_user']);
    assert.equal(before.rows[0].email, 'kept@example.com');
    assert.equal(before.rows[0].email_verified, true);

    // The path every admin and money route takes: ensure the row, then read the gate state. Neither
    // supplies an email.
    await store.getUserGateState('email_user');
    const afterGate = await pool.query('SELECT email, email_verified FROM users WHERE uid = $1', ['email_user']);
    if (afterGate.rows[0].email !== 'kept@example.com') {
      console.log('DIAG row after gate:', JSON.stringify(afterGate.rows[0]));
      for (const entry of logged) console.log('DIAG sql:', entry.sql, 'params:', JSON.stringify(entry.params));
    }
    assert.equal(afterGate.rows[0].email, 'kept@example.com', 'the gate read must not erase the address');
    assert.equal(afterGate.rows[0].email_verified, true, 'and must not leave a verified flag on an empty value');

    // A phone-only ensure must not erase it either, and a real new address still replaces it.
    await store.ensureUser({ uid: 'email_user', displayName: 'E', phoneNumber: '+201000000000', phoneVerified: true });
    const afterPhone = await pool.query('SELECT email, phone_number FROM users WHERE uid = $1', ['email_user']);
    assert.equal(afterPhone.rows[0].email, 'kept@example.com');
    assert.equal(afterPhone.rows[0].phone_number, '+201000000000');

    await store.ensureUser({ uid: 'email_user', displayName: 'E', email: 'second@example.com' });
    const replaced = await pool.query('SELECT email, email_verified FROM users WHERE uid = $1', ['email_user']);
    assert.equal(replaced.rows[0].email, 'second@example.com', 'a different address still replaces the stored one');
    assert.equal(replaced.rows[0].email_verified, false, 'and the verified flag follows the new value');
  } finally {
    if (pool) await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  }
});
