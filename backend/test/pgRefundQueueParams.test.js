// H20: the Postgres twin of the admin buyer-refund queue pasted the limit into the SQL text and
// still bound it as a parameter. Postgres refuses that outright ("bind message supplies 2
// parameters, but prepared statement requires 1"), so GET /api/admin/paid-media/refunds answered
// 500 in production while the in-memory store's tests passed.
//
// The shim below enforces the one rule the real server enforces and the WP-3 harness does not:
// the number of $n placeholders in a statement must equal the number of parameters bound to it.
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

const REQUEST_ROW = {
  id: 'refund_1',
  message_id: 'msg_1',
  buyer_uid: 'buyer_1',
  seller_uid: 'seller_1',
  coins: 100,
  paid_at: '2026-12-01T10:00:00.000Z',
  status: 'PENDING',
  created_at: '2026-12-01T10:05:00.000Z',
  decided_at: null,
  reviewer_uid: null,
  note: ''
};

test('the admin refund queue binds every parameter it sends, with and without a status filter', async () => {
  const { store, seen } = makeStore((text) => (text.includes('FROM media_refund_requests') ? [REQUEST_ROW] : []));

  const pending = await store.listPaidMediaRefundRequests('PENDING', { limit: 100 });
  assert.equal(pending.rows.length, 1);
  assert.equal(pending.rows[0].buyerUid, 'buyer_1');
  assert.equal(pending.rows[0].coins, 100);

  const all = await store.listPaidMediaRefundRequests(null, { limit: 5 });
  assert.equal(all.rows.length, 1);

  const queueQueries = seen.filter((q) => q.sql.includes('FROM media_refund_requests'));
  assert.equal(queueQueries.length, 2);
  assert.match(queueQueries[0].sql, /LIMIT \$2/);
  assert.deepEqual(queueQueries[0].params, ['PENDING', 100]);
  assert.match(queueQueries[1].sql, /LIMIT \$1/);
  assert.deepEqual(queueQueries[1].params, [5]);
});

test('the limit is clamped instead of pasted, so an oversized or junk limit cannot reach SQL text', async () => {
  const { store, seen } = makeStore(() => []);
  await store.listPaidMediaRefundRequests('APPROVED', { limit: 5000 });
  await store.listPaidMediaRefundRequests('APPROVED', { limit: 'abc' });
  const queueQueries = seen.filter((q) => q.sql.includes('FROM media_refund_requests'));
  assert.equal(queueQueries[0].params[1], 200);
  assert.equal(Number.isInteger(queueQueries[1].params[1]), true);
  assert.doesNotMatch(queueQueries[0].sql, /5000/);
});

test('a decided refund comes back in the same shape the queue uses', async () => {
  const { store } = makeStore((text) => {
    if (text.includes('SELECT * FROM media_refund_requests WHERE id = $1')) return [{ ...REQUEST_ROW }];
    if (text.startsWith('UPDATE media_refund_requests SET status')) {
      return [{ ...REQUEST_ROW, status: 'REJECTED', reviewer_uid: 'admin_1', decided_at: '2026-12-01T11:00:00.000Z', note: 'delivered' }];
    }
    return [];
  });

  const out = await store.decidePaidMediaRefund({ requestId: 'refund_1', reviewerUid: 'admin_1', approve: false, note: 'delivered' });
  assert.equal(out.request.status, 'REJECTED');
  assert.equal(out.request.buyerUid, 'buyer_1');
  assert.equal(out.request.messageId, 'msg_1');
  assert.equal(out.request.reviewerUid, 'admin_1');
  assert.equal(out.request.note, 'delivered');
});
