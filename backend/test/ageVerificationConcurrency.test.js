// Two submissions for the same account at the same instant. The Postgres path is read-then-write -
// look for a pending row, then write one - so without a lock both reads see nothing and the second
// write overwrites the first, silently: the account ends up with one row whose submitted_at is the
// later submission and nothing in the response says a submission was replaced.
//
// This needs a real database to mean anything (a fake pool cannot block), so it runs only when
// AUDIT_PG_URL or DATABASE_URL is set, like the other database-backed tests, and the postgres-money
// job is where it actually executes.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { PostgresLedgerStore } from '../src/ledgerStore.js';
import { loadMigrations, runMigrations } from '../src/migrator.js';

const URL_DB = process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
const skip = URL_DB ? false : 'no Postgres configured (set AUDIT_PG_URL)';

const submit = (store, uid) => store.submitAgeVerification({
  uid,
  displayName: uid,
  email: `${uid}@example.com`,
  dob: '1995-05-12',
  acceptedTermsAt: 1000,
  acceptedPrivacyAt: 1000
});

test('two submissions at the same instant leave one pending row', { skip, timeout: 120_000 }, async () => {
  const admin = new pg.Client({ connectionString: URL_DB });
  await admin.connect();
  const name = `huh_age_${process.pid}_${Date.now().toString(36)}`;
  const freshUrl = new URL(URL_DB);
  freshUrl.pathname = `/${name}`;
  let pool = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({ connectionString: freshUrl.toString(), max: 8 });
    await runMigrations(pool);
    assert.ok(loadMigrations().length > 0);
    const store = new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test' } });

    const results = await Promise.allSettled([submit(store, 'race_1'), submit(store, 'race_1')]);
    const accepted = results.filter((r) => r.status === 'fulfilled');
    const refused = results.filter((r) => r.status === 'rejected');
    assert.equal(accepted.length, 1, 'exactly one submission is accepted');
    assert.equal(refused.length, 1, 'the other is refused, not silently written over the first');
    assert.equal(refused[0].reason.code, 'AGE_VERIFICATION_PENDING');

    const rows = await pool.query(
      `SELECT status, count(*)::int AS n FROM age_verifications WHERE uid = $1 GROUP BY status`,
      ['race_1']
    );
    assert.deepEqual(rows.rows, [{ status: 'PENDING_REVIEW', n: 1 }], 'one pending row, not two and not a replaced one');
  } finally {
    if (pool) await pool.end().catch(() => {});
    await admin.query(`DROP DATABASE IF EXISTS ${name}`).catch(() => {});
    await admin.end().catch(() => {});
  }
});
