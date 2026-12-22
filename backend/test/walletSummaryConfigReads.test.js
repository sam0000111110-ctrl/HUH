// The wallet summary is the app's most-opened read: it runs on the account screen, after every
// charge, and on app open. It used to read the one-row economy_config table twice inside the same
// transaction - once for the earnings availability it returns, and once more for the coin-transfer
// rate it returns beside it. Both numbers come from that row, so the second read was a round trip
// that could not produce a different answer from the first.
//
// This pins the count rather than the shape of the code: one read per summary, whatever the two
// consumers do with it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pgSkipReason, pgTestUrl } from './helpers/pgTestConfig.js';

test('a wallet summary reads the economy config once', { skip: pgSkipReason(), timeout: 150_000 }, async () => {
  const pg = (await import('pg')).default;
  const { PostgresLedgerStore } = await import('../src/ledgerStore.js');
  const { runMigrations } = await import('../src/migrator.js');
  const base = pgTestUrl();
  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  const name = `huh_walletcfg_${process.pid}_${Date.now().toString(36)}`;
  const url = new URL(base);
  url.pathname = `/${name}`;
  let pool = null;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    pool = new pg.Pool({ connectionString: url.toString(), max: 4 });
    await runMigrations(pool);

    // Count the statements the store actually issues, on both the pool and the clients it checks
    // out, because a transaction talks to the client.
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

    const ledger = new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test' } });
    const summary = await ledger.getWalletSummary('cfg_user_1', 5);
    assert.ok(summary.wallet, 'the summary still answers');
    assert.ok(summary.earningsAvailability, 'the earnings availability is still there');

    const configReads = statements.filter((s) => /FROM economy_config/i.test(s)).length;
    assert.equal(
      configReads,
      1,
      `a wallet summary must read economy_config once, not ${configReads} times: ${statements.filter((s) => /economy_config/i.test(s)).join(' | ')}`
    );
  } finally {
    if (pool) await pool.end().catch(() => {});
    const closer = new pg.Client({ connectionString: base });
    await closer.connect().catch(() => {});
    await closer.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch((err) => { console.error(err.message); });
    await closer.end().catch(() => {});
    await admin.end().catch(() => {});
  }
});
