// P5-08: the pool is 20 connections against a 1,000-concurrent target, and read paths opened
// transactions for no reason.
//
// Two halves:
//   * the pool size is an environment value, not a number baked in for one server, and the sizing
//     guidance lives in docs/POSTGRES_POOL.md next to the code that reads it;
//   * a read that needs no transaction does not open one. BEGIN/COMMIT around a single SELECT keeps
//     the connection checked out for the whole round trip and holds a transaction id, which is the
//     difference between a small pool serving the read traffic and queueing it.
//
// These tests run against a fake pool: no database is needed to see whether BEGIN was issued.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { buildPoolConfig } from '../src/pgResilience.js';
import { PostgresLedgerStore } from '../src/ledgerStore.js';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

/** A pool that records every statement and answers the handful of reads under test. */
function fakePool({ rows = {} } = {}) {
  const issued = [];
  let released = 0;
  const answer = (sql) => {
    if (sql.includes('FROM rank_tiers')) {
      return { rows: [{ tier: 1, name_ar: 'برونزي', name_en: 'Bronze', min_score: 0 }] };
    }
    if (sql.includes('FROM economy_config')) {
      return { rows: [{ id: 1, host_commission_percent: 50 }] };
    }
    if (sql.includes('FROM subscriptions')) {
      return { rows: [] };
    }
    for (const [needle, result] of Object.entries(rows)) {
      if (sql.includes(needle)) return result;
    }
    return { rows: [], rowCount: 0 };
  };
  const client = {
    query: async (sql, params) => {
      issued.push({ sql: String(sql), params });
      return answer(String(sql));
    },
    release: () => { released += 1; }
  };
  return {
    issued,
    released: () => released,
    connect: async () => client,
    query: async (sql, params) => {
      issued.push({ sql: String(sql), params });
      return answer(String(sql));
    }
  };
}

function store(pool) {
  return new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test', BANK_ENCRYPTION_KEY: 'k'.repeat(32) } });
}

test('a read path opens no transaction and returns its connection', async () => {
  const pool = fakePool();
  const ledger = store(pool);
  const tiers = await ledger.getRankTiers();
  const config = await ledger.getEconomyConfig();
  const subscription = await ledger.getSubscription('u1');

  assert.equal(tiers[0].tier, 1);
  assert.ok(config);
  assert.equal(subscription.active, false);
  const control = pool.issued.filter((s) => /^(BEGIN|COMMIT|ROLLBACK)$/i.test(s.sql.trim()));
  assert.deepEqual(control, [], 'a read must not open a transaction');
  assert.equal(pool.released(), 3, 'each read returns its connection to the pool');
});

test('the write path still opens a transaction', async () => {
  const pool = fakePool();
  const ledger = store(pool);
  // The comparison that makes the test above meaningful: the same helper is used, and it does issue
  // BEGIN when the caller asked for one.
  await ledger._withTx(async (c) => c.query('SELECT 1'));
  const statements = pool.issued.map((s) => s.sql.trim());
  assert.deepEqual(statements, ['BEGIN', 'SELECT 1', 'COMMIT']);
});

test('PG_POOL_MAX is the pool size, with a floor and no silently broken value', () => {
  assert.equal(buildPoolConfig({}).max, 20, 'the documented default');
  assert.equal(buildPoolConfig({ PG_POOL_MAX: '50' }).max, 50);
  assert.equal(buildPoolConfig({ PG_POOL_MAX: '0' }).max, 1, 'never a pool of zero connections');
  assert.equal(buildPoolConfig({ PG_POOL_MAX: 'not-a-number' }).max, 20, 'a typo keeps the default');
  assert.equal(buildPoolConfig({ PG_POOL_MAX: '50.4' }).max, 50, 'rounded, because a pool size is a count');
  assert.equal(buildPoolConfig({ PG_CONNECT_TIMEOUT_MS: '2500' }).connectionTimeoutMillis, 2500);
  assert.equal(buildPoolConfig({ PG_STATEMENT_TIMEOUT_MS: '0' }).options, '-c lock_timeout=2000 -c idle_in_transaction_session_timeout=10000');
});

test('the sizing guidance is written down, and names the variable the code reads', () => {
  const doc = readFileSync(join(repoRoot, 'docs', 'POSTGRES_POOL.md'), 'utf8');
  for (const name of ['PG_POOL_MAX', 'PG_CONNECT_TIMEOUT_MS', 'PG_STATEMENT_TIMEOUT_MS']) {
    assert.ok(doc.includes(name), `docs/POSTGRES_POOL.md documents ${name}`);
  }
  assert.match(doc, /max_connections/, 'it says what the server-side ceiling is');
});
