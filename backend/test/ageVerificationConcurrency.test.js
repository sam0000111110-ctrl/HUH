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
import { MemoryLedgerStore, PostgresLedgerStore } from '../src/ledgerStore.js';
import { loadMigrations, runMigrations } from '../src/migrator.js';
import { closePoolAndDropDatabase } from './helpers/pgTeardown.js';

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
    await closePoolAndDropDatabase({ admin, pool, name }).catch((err) => { throw err; });
    await admin.end().catch(() => {});
  }
});

// The memory store is the other half of the same rule. It pre-checks inside its lock, then awaits the
// provider, then writes in a second lock pass, so two submissions that both pass the pre-check both
// write and the second replaces the first, silently. The database keeps one pending row; so must this.
test('the memory store keeps one pending submission when two arrive at the same instant', async () => {
  let arrivals = 0;
  let release;
  const bothArrived = new Promise((resolve) => { release = resolve; });
  const timer = setTimeout(() => release(), 5000);
  const provider = {
    async verify() {
      arrivals += 1;
      if (arrivals >= 2) release();
      await bothArrived;
      return { status: 'PENDING_REVIEW', provider: 'test_idv' };
    }
  };
  const store = new MemoryLedgerStore({ env: { NODE_ENV: 'test' }, ageVerificationProvider: provider });
  try {
    const results = await Promise.allSettled([submit(store, 'race_mem'), submit(store, 'race_mem')]);
    const accepted = results.filter((r) => r.status === 'fulfilled');
    const refused = results.filter((r) => r.status === 'rejected');
    assert.equal(accepted.length, 1, 'exactly one submission is accepted');
    assert.equal(refused.length, 1, 'the other is refused, not written over the first');
    assert.equal(refused[0].reason.code, 'AGE_VERIFICATION_PENDING');
    assert.equal(store.ageVerifications.get('race_mem').status, 'PENDING_REVIEW', 'one pending row, and it is the accepted one');
  } finally {
    clearTimeout(timer);
  }
});
