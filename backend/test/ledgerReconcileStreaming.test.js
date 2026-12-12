// P5-05: the ledger reconcile read every wallet and every ledger row into process memory, in one
// statement, under a 5 s statement timeout - and it is the only path that detects ledger drift.
//
// Two things had to change:
//   * the verifier can be fed a batch at a time (createLedgerReconciler), so the caller can page or
//     stream and keep only the running totals and one map entry per account;
//   * a pass that does not finish is reported as incomplete. Before, a timeout or a lost connection
//     was caught by the caller and logged, while the drift metric stayed flat: from outside, "no
//     drift" and "the check never finished" looked identical.
//
// The equality tests here are the guard on the first half: the accumulator and the batch function
// must produce the same report, on the same data, including the drift cases.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  reconcileLedgerSnapshot,
  createLedgerReconciler,
  reconcileLedgerFrom
} from '../src/reconcileLedger.js';
import { PostgresLedgerStore } from '../src/ledgerStore.js';

/** A wallet whose every bucket agrees with the entries below. */
const wallet = (uid, over = {}) => ({
  uid,
  pointsBalance: 1000,
  debtCoins: 0,
  heldCoins: 0,
  hostEarningsCoins: 0,
  subAgentsEarningsCoins: 0,
  reservedPayoutCoins: 0,
  platformRevenueCoins: 0,
  totalAccumulatedPoints: 1000,
  totalPointsSpent: 0,
  freeCoinsRemaining: 0,
  hostEarningsWithdrawableCoins: 0,
  subAgentsEarningsWithdrawableCoins: 0,
  ...over
});

const purchase = (uid, amount) => ({
  entryUuid: `e_${uid}_${amount}`,
  uid,
  entryType: 'PURCHASE',
  bucket: 'POINTS',
  delta: amount,
  balanceAfter: amount,
  metadata: null
});

const snapshot = {
  wallets: [wallet('u1', { pointsBalance: 500 }), wallet('u2', { pointsBalance: 300 })],
  ledgerEntries: [purchase('u1', 500), purchase('u2', 300)],
  holds: [],
  payoutRequests: []
};

test('the accumulator and the batch verifier agree, on a clean ledger', () => {
  const batch = reconcileLedgerSnapshot(snapshot);
  const reconciler = createLedgerReconciler();
  reconciler.addHolds(snapshot.holds);
  reconciler.addPayoutRequests(snapshot.payoutRequests);
  reconciler.addLedgerEntries(snapshot.ledgerEntries);
  reconciler.addWallets(snapshot.wallets);
  assert.deepEqual(reconciler.report(), batch);
  assert.equal(batch.ok, true);
});

test('the accumulator and the batch verifier agree, on a drifted ledger', () => {
  const drifted = {
    ...snapshot,
    wallets: [wallet('u1', { pointsBalance: 400 }), wallet('u2', { pointsBalance: 300 })]
  };
  const batch = reconcileLedgerSnapshot(drifted);
  const reconciler = createLedgerReconciler();
  reconciler.addLedgerEntries(drifted.ledgerEntries);
  reconciler.addWallets(drifted.wallets);
  const report = reconciler.report();
  assert.deepEqual(report, batch);
  assert.equal(report.ok, false);
  assert.match(report.discrepancies.join(' '), /pointsBalance=400 != ledgerPointsReplay=500/);
});

test('feeding the same rows in batches of one gives the same verdict as one array', () => {
  const big = {
    wallets: Array.from({ length: 12 }, (_, i) => wallet(`u${i}`, { pointsBalance: 100 })),
    ledgerEntries: Array.from({ length: 12 }, (_, i) => purchase(`u${i}`, 100)),
    holds: [],
    payoutRequests: []
  };
  const batch = reconcileLedgerSnapshot(big);
  const reconciler = createLedgerReconciler();
  for (let i = 0; i < big.ledgerEntries.length; i += 1) reconciler.addLedgerEntries([big.ledgerEntries[i]]);
  for (let i = 0; i < big.wallets.length; i += 1) reconciler.addWallets([big.wallets[i]]);
  const paged = reconciler.report();
  assert.deepEqual(paged, batch);
  assert.equal(paged.totals.walletsCount, 12, 'the counts are the sum of the batches, not the last one');
});

/** A pool that serves a cursor the way pg does: DECLARE, FETCH pages, CLOSE. */
function cursorPool(tables, { failOnFetch = null } = {}) {
  const issued = [];
  const state = {};
  const client = {
    query: async (sql) => {
      const flat = String(sql).replace(/\s+/g, ' ').trim();
      issued.push(flat);
      if (/^BEGIN/i.test(flat) || /^COMMIT$/i.test(flat) || /^ROLLBACK$/i.test(flat)) return { rows: [], rowCount: 0 };
      const declare = /^DECLARE (\w+) NO SCROLL CURSOR FOR (SELECT .*)$/i.exec(flat);
      if (declare) {
        const cursor = declare[1];
        const sqlText = declare[2];
        const kind = sqlText.includes('wallet_accounts') ? 'wallets'
          : sqlText.includes('ledger_entries') ? 'ledgerEntries'
            : sqlText.includes('ledger_holds') ? 'holds' : 'payoutRequests';
        state[cursor] = { rows: [...(tables[kind] || [])], offset: 0 };
        return { rows: [], rowCount: 0 };
      }
      const fetch = /^FETCH FORWARD (\d+) FROM (\w+)$/i.exec(flat);
      if (fetch) {
        if (failOnFetch) {
          const err = new Error('canceling statement due to statement timeout');
          err.code = '57014';
          throw err;
        }
        const size = Number(fetch[1]);
        const cursor = state[fetch[2]];
        const page = cursor.rows.slice(cursor.offset, cursor.offset + size);
        cursor.offset += page.length;
        return { rows: page, rowCount: page.length };
      }
      const close = /^CLOSE (\w+)$/i.exec(flat);
      if (close) return { rows: [], rowCount: 0 };
      return { rows: [], rowCount: 0 };
    },
    release: () => { released += 1; }
  };
  let released = 0;
  return {
    issued,
    released: () => released,
    connect: async () => client,
    query: client.query
  };
}

/** The raw rows the four tables return, as pg would hand them over. */
const tableRows = {
  wallets: [
    { uid: 'u1', points_balance: 500, debt_coins: 0, held_coins: 0, host_earnings_coins: 0,
      sub_agents_earnings_coins: 0, reserved_payout_coins: 0, platform_revenue_coins: 0,
      total_accumulated_points: 500, total_points_spent: 0, free_coins_remaining: 0,
      host_earnings_withdrawable_coins: 0, sub_agents_earnings_withdrawable_coins: 0 },
    { uid: 'u2', points_balance: 300, debt_coins: 0, held_coins: 0, host_earnings_coins: 0,
      sub_agents_earnings_coins: 0, reserved_payout_coins: 0, platform_revenue_coins: 0,
      total_accumulated_points: 300, total_points_spent: 0, free_coins_remaining: 0,
      host_earnings_withdrawable_coins: 0, sub_agents_earnings_withdrawable_coins: 0 }
  ],
  ledgerEntries: [
    { id: 1, entry_uuid: 'e1', uid: 'u1', entry_type: 'PURCHASE', bucket: 'POINTS', delta: '500', balance_after: '500', metadata: null },
    { id: 2, entry_uuid: 'e2', uid: 'u2', entry_type: 'PURCHASE', bucket: 'POINTS', delta: '300', balance_after: '300', metadata: null }
  ],
  holds: [],
  payoutRequests: []
};

function store(pool) {
  return new PostgresLedgerStore({ pool, env: { NODE_ENV: 'test', BANK_ENCRYPTION_KEY: 'k'.repeat(32) } });
}

test('the store streams the snapshot in pages, inside one read-only snapshot', async () => {
  const pool = cursorPool(tableRows);
  const ledger = store(pool);
  const seen = [];
  const result = await ledger.streamReconciliationSnapshot({
    batchSize: 1,
    onBatch: (kind, rows) => seen.push({ kind, count: rows.length })
  });
  assert.equal(result.ok, true);
  assert.equal(result.rows, 4, 'both wallets and both ledger rows were read');
  assert.deepEqual(seen, [
    { kind: 'ledgerEntries', count: 1 },
    { kind: 'ledgerEntries', count: 1 },
    { kind: 'wallets', count: 1 },
    { kind: 'wallets', count: 1 }
  ], 'one page at a time, and the ledger before the wallets that replay it');
  assert.ok(
    pool.issued.some((s) => /^BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY$/.test(s)),
    'every page is the same instant, so a movement mid-pass cannot read as drift'
  );
  assert.equal(pool.issued.filter((s) => /^FETCH FORWARD 1 FROM/.test(s)).length >= 4, true);
  assert.equal(pool.issued.filter((s) => /^COMMIT$/.test(s)).length, 1);
  assert.equal(pool.released(), 1, 'the connection goes back to the pool');
});

test('feeding a wallet before the ledger throws instead of inventing drift', () => {
  const reconciler = createLedgerReconciler();
  assert.throws(
    () => reconciler.addWallets(snapshot.wallets),
    /addLedgerEntries must be fed before addWallets/
  );
  // An empty ledger is legitimate: nothing to replay, so wallets are fine.
  const empty = createLedgerReconciler();
  empty.addLedgerEntries([]);
  assert.doesNotThrow(() => empty.addWallets([]));
});

test('the streamed pass reaches the same verdict as the batch one', async () => {
  const pool = cursorPool(tableRows);
  const streamed = await reconcileLedgerFrom(store(pool), { batchSize: 1 });
  assert.equal(streamed.complete, true);
  assert.equal(streamed.streamed, true);
  assert.equal(streamed.ok, true);
  assert.equal(streamed.totals.walletsCount, 2);
  assert.equal(streamed.totals.ledgerEntriesCount, 2);
  assert.equal(streamed.totals.totalPointsBalance, 800);
});

test('a statement timeout is an incomplete pass, not a clean ledger', async () => {
  const pool = cursorPool(tableRows, { failOnFetch: true });
  const report = await reconcileLedgerFrom(store(pool), { batchSize: 1 });
  assert.equal(report.complete, false, 'the caller must not read this as a pass');
  assert.equal(report.ok, false);
  assert.match(report.error, /statement timeout/);
  assert.deepEqual(report.discrepancies, [], 'and it must not invent drift either');
  assert.equal(pool.issued.filter((s) => /^ROLLBACK$/.test(s)).length, 1, 'the transaction is rolled back');
});

test('a store with no streaming support still reconciles, and still reports completeness', async () => {
  const memoryLike = {
    exportReconciliationSnapshot: async () => snapshot
  };
  const report = await reconcileLedgerFrom(memoryLike);
  assert.equal(report.complete, true);
  assert.equal(report.streamed, false);
  assert.equal(report.ok, true);

  const broken = {
    exportReconciliationSnapshot: async () => { throw new Error('connection terminated'); }
  };
  const failed = await reconcileLedgerFrom(broken);
  assert.equal(failed.complete, false);
  assert.match(failed.error, /connection terminated/);
});
