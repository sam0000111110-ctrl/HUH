// The Postgres twin of the leaderboard is one statement with nine bound parameters. The WP-3
// fake-pg harness does not check that a statement's $n placeholders match the parameters bound
// to it, and H20 was exactly that bug answering 500 in production while the tests passed. This
// test runs the real method against a pool that enforces the rule, so a placeholder that drifts
// out of step with the parameter list fails here instead of on a user's screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PostgresLedgerStore } from '../src/ledgerStore.js';

function makeStrictPool(rowsFor = () => []) {
  const seen = [];
  const client = {
    query: async (sql, params = []) => {
      const text = String(sql).trim();
      seen.push({ sql: text, params });
      if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(text)) return { rows: [], rowCount: 0 };
      const placeholders = new Set([...text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
      if (placeholders.size !== params.length) {
        const err = new Error(
          `bind message supplies ${params.length} parameters, but prepared statement requires ${placeholders.size}`
        );
        err.code = '08P01';
        throw err;
      }
      const rows = rowsFor(text, params) || [];
      return { rows, rowCount: rows.length };
    },
    release: () => {}
  };
  return {
    seen,
    pool: { query: (sql, params) => client.query(sql, params), connect: async () => client, end: async () => {} }
  };
}

function makeStore(rowsFor) {
  const harness = makeStrictPool(rowsFor);
  const store = new PostgresLedgerStore({
    pool: harness.pool,
    env: { BANK_ENCRYPTION_KEY: 'k'.repeat(32) }
  });
  return { store, seen: harness.seen };
}

const LEADERBOARD_ROWS = [
  { uid: 'leader_1', score: '1200', position: '1', total_ranked: '3', display_name: 'Leader', country_code: 'EG' },
  { uid: 'viewer_1', score: '300', position: '3', total_ranked: '3', display_name: 'Viewer', country_code: 'SA' }
];

test('the leaderboard statement binds exactly the parameters it declares', async () => {
  const { store, seen } = makeStore((text) => (text.includes('WITH totals AS') ? LEADERBOARD_ROWS : []));
  const board = await store.getCreatorLeaderboard({ limit: 1, viewerUid: 'viewer_1' });

  const statement = seen.find((q) => q.sql.includes('WITH totals AS'));
  assert.ok(statement, 'the leaderboard query ran');
  const placeholders = new Set([...statement.sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
  assert.equal(placeholders.size, statement.params.length);
  assert.equal(statement.params.length, 9);
  // The viewer's uid is the last bound value, so the "my position" row comes back for the caller.
  assert.equal(statement.params[8], 'viewer_1');
  // The page size the ledger was given is the one it binds.
  assert.equal(statement.params[7], 1);

  // The page holds one row; the viewer's own row comes back beside it, not inside it.
  assert.deepEqual(board.entries.map((e) => e.position), [1]);
  assert.equal(board.entries.some((e) => e.uid === 'viewer_1'), false);
  assert.equal(board.entries[0].displayName, 'Leader');
  assert.equal(board.me.uid, 'viewer_1');
  assert.equal(board.me.position, 3);
  assert.equal(board.totalRanked, 3);
  assert.equal(board.rankable, true);
});

test('a caller asking for a huge page still binds a bounded one', async () => {
  const { store, seen } = makeStore((text) => (text.includes('WITH totals AS') ? [] : []));
  const board = await store.getCreatorLeaderboard({ limit: 100000, viewerUid: null });
  const statement = seen.find((q) => q.sql.includes('WITH totals AS'));
  assert.equal(statement.params[7], 50);
  assert.deepEqual(board.entries, []);
  assert.equal(board.totalRanked, 0);
  assert.equal(board.rankable, false);
  assert.equal(board.me, null);
});
