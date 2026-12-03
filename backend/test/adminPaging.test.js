import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ADMIN_PAGE_DEFAULT,
  ADMIN_PAGE_MAX,
  decodeAdminCursor,
  encodeAdminCursor,
  nextAdminCursor,
  pageInMemory,
  parseAdminPage
} from '../src/adminPaging.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const rows = (n) =>
  Array.from({ length: n }, (_, i) => ({ id: `id_${String(i).padStart(3, '0')}`, ts: 1_000 + i }));

test('a cursor survives the round trip', () => {
  const cursor = encodeAdminCursor({ ts: 1_700_000_000_123, id: 'report_42' });
  assert.deepEqual(decodeAdminCursor(cursor), { ts: 1_700_000_000_123, id: 'report_42' });
});

test('a broken cursor is ignored rather than throwing', () => {
  assert.equal(decodeAdminCursor(''), null);
  assert.equal(decodeAdminCursor('not-base64-at-all'), null);
  assert.equal(decodeAdminCursor(Buffer.from('noseparator', 'utf8').toString('base64url')), null);
  assert.equal(encodeAdminCursor({ ts: 'x', id: 'y' }), null);
});

test('page parameters are bounded', () => {
  const empty = new URLSearchParams('');
  assert.deepEqual(parseAdminPage(empty), { limit: ADMIN_PAGE_DEFAULT, cursor: null });

  const big = new URLSearchParams('limit=1000');
  assert.equal(parseAdminPage(big).limit, ADMIN_PAGE_MAX);

  const negative = new URLSearchParams('limit=-5');
  assert.equal(parseAdminPage(negative).limit, ADMIN_PAGE_DEFAULT);

  const withCursor = new URLSearchParams(`limit=2&cursor=${encodeAdminCursor({ ts: 5, id: 'a' })}`);
  assert.deepEqual(parseAdminPage(withCursor), { limit: 2, cursor: { ts: 5, id: 'a' } });
});

test('a page is newest first and the cursor continues where it stopped', () => {
  const all = rows(5).reverse(); // already newest first
  const tsOf = (r) => r.ts;
  const idOf = (r) => r.id;

  const first = pageInMemory(all, { limit: 2, cursor: null, tsOf, idOf });
  assert.deepEqual(first.map((r) => r.id), ['id_004', 'id_003']);

  const cursor = decodeAdminCursor(nextAdminCursor(first, { limit: 2, tsOf, idOf }));
  assert.deepEqual(cursor, { ts: 1_003, id: 'id_003' });

  const second = pageInMemory(all, { limit: 2, cursor, tsOf, idOf });
  assert.deepEqual(second.map((r) => r.id), ['id_002', 'id_001']);

  const thirdCursor = decodeAdminCursor(nextAdminCursor(second, { limit: 2, tsOf, idOf }));
  const third = pageInMemory(all, { limit: 2, cursor: thirdCursor, tsOf, idOf });
  assert.deepEqual(third.map((r) => r.id), ['id_000']);
  assert.equal(nextAdminCursor(third, { limit: 2, tsOf, idOf }), null);
});

test('rows sharing a timestamp are ordered and paged by id', () => {
  const same = [
    { id: 'c', ts: 10 },
    { id: 'b', ts: 10 },
    { id: 'a', ts: 10 }
  ];
  const tsOf = (r) => r.ts;
  const idOf = (r) => r.id;
  const first = pageInMemory(same, { limit: 2, cursor: null, tsOf, idOf });
  assert.deepEqual(first.map((r) => r.id), ['c', 'b']);
  const cursor = decodeAdminCursor(nextAdminCursor(first, { limit: 2, tsOf, idOf }));
  assert.deepEqual(pageInMemory(same, { limit: 2, cursor, tsOf, idOf }).map((r) => r.id), ['a']);
});

test('an admin queue can be walked past the old 200-row cap', async () => {
  const store = new MemoryLedgerStore({});
  await store.init();
  for (let i = 0; i < 12; i += 1) {
    await store.createModerationReport({
      reportType: 'USER_PROFILE',
      targetUserId: `user_${i}`,
      reporterUid: 'reporter',
      reason: `reason ${i}`
    });
  }
  const seen = new Set();
  let cursor = null;
  for (let guard = 0; guard < 20; guard += 1) {
    const page = await store.listModerationReports('PENDING_REVIEW', { limit: 5, cursor });
    if (page.length === 0) break;
    for (const row of page) {
      assert.equal(seen.has(row.id), false, 'a row appeared twice');
      seen.add(row.id);
    }
    const next = nextAdminCursor(page, { limit: 5, tsOf: (r) => r.createdAtMs, idOf: (r) => r.id });
    if (!next) break;
    cursor = decodeAdminCursor(next);
  }
  assert.equal(seen.size, 12);
});
