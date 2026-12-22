// A completed match and a completed call both record activity for each side. That path used to
// start with the full account setup - an upsert of the user row, an insert of the wallet row, and
// two SELECT ... FOR UPDATE - to increment a counter that the account's own foreign key already
// guarantees a home for. Seven statements, two of them locks on the account, for one counter.
//
// This pins what the path costs an existing account: no locks, and a statement count that does not
// grow back. The creating path is still exercised, for the uid that has never been seen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pgSkipReason, pgTestUrl } from './helpers/pgTestConfig.js';

async function withMigratedDatabase(fn) {
  const pg = (await import('pg')).default;
  const { runMigrations } = await import('../src/migrator.js');
  const base = pgTestUrl();
  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  const name = `huh_activity_${process.pid}_${Date.now().toString(36)}`;
  const url = new URL(base);
  url.pathname = `/${name}`;
  let pool = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({ connectionString: url.toString(), max: 4 });
    await runMigrations(pool);
    await fn({ pool, pg });
  } finally {
    if (pool) await pool.end().catch(() => {});
    const closer = new pg.Client({ connectionString: base });
    await closer.connect().catch(() => {});
    await closer.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch((err) => { console.error(err.message); });
    await closer.end().catch(() => {});
    await admin.end().catch(() => {});
  }
}

function countStatements(pool) {
  const statements = [];
  const count = (sql) => statements.push(String(typeof sql === 'string' ? sql : sql?.text || '').replace(/\s+/g, ' '));
  const origQuery = pool.query.bind(pool);
  pool.query = (...args) => {
    count(args[0]);
    return origQuery(...args);
  };
  const origConnect = pool.connect.bind(pool);
  pool.connect = (...args) => {
    if (typeof args[args.length - 1] === 'function') return origConnect(...args);
    return origConnect(...args).then((client) => {
      const origClientQuery = client.query.bind(client);
      client.query = (...inner) => {
        count(inner[0]);
        return origClientQuery(...inner);
      };
      return client;
    });
  };
  return statements;
}

test('recording activity for an existing account takes no row locks', { skip: pgSkipReason(), timeout: 150_000 }, async () => {
  await withMigratedDatabase(async ({ pool }) => {
    const { PostgresLedgerStore } = await import('../src/ledgerStore.js');
    const ledger = new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test' } });

    // The first sighting creates the account, which is the path that legitimately writes one.
    const first = await ledger.recordServerActivity({ uid: 'activity_user', activityType: 'MATCH_COMPLETED', count: 1 });
    assert.equal(first.countToday, 1);

    const statements = countStatements(pool);
    const second = await ledger.recordServerActivity({ uid: 'activity_user', activityType: 'MATCH_COMPLETED', count: 1 });
    assert.equal(second.countToday, 2, 'the counter still adds up');

    const locks = statements.filter((s) => /FOR UPDATE/i.test(s));
    assert.deepEqual(locks, [], `an activity counter must not lock the account: ${locks.join(' | ')}`);
    const writes = statements.filter((s) => /^\s*(INSERT|UPDATE|DELETE)/i.test(s));
    assert.equal(writes.length, 1, `exactly one write for one counter, not ${writes.length}: ${writes.join(' | ')}`);
    assert.ok(
      statements.length <= 4,
      `an existing account's activity record must stay at four statements (BEGIN, the existence check, the upsert, COMMIT), got ${statements.length}: ${statements.join(' | ')}`
    );
  });
});

test('recording activity for a uid never seen still creates the account', { skip: pgSkipReason(), timeout: 150_000 }, async () => {
  await withMigratedDatabase(async ({ pool }) => {
    const { PostgresLedgerStore } = await import('../src/ledgerStore.js');
    const ledger = new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test' } });
    const res = await ledger.recordServerActivity({ uid: 'brand_new_user', activityType: 'CALL_COMPLETED', count: 3 });
    assert.equal(res.countToday, 3);
    const user = await pool.query('SELECT uid FROM users WHERE uid = $1', ['brand_new_user']);
    assert.equal(user.rowCount, 1, 'the account row exists');
    const wallet = await pool.query('SELECT uid FROM wallet_accounts WHERE uid = $1', ['brand_new_user']);
    assert.equal(wallet.rowCount, 1, 'and so does its wallet');
  });
});
