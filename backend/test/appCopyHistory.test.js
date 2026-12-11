// The copy overrides table is one call away from a legal link or a payment sentence, so three
// things have to hold: a batch lands whole or not at all, the table can say who changed what, and
// the version a client caches by cannot be shared by two different tables. This file covers those,
// plus the read path's promise that an unknown language degrades to the bundled strings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';
import {
  MemoryAppCopyStore,
  PostgresAppCopyStore,
  copyVersion,
  validateCopyEntry
} from '../src/appCopyStore.js';

const ENV = {
  LIVEKIT_URL: 'wss://test.livekit.local',
  LIVEKIT_API_KEY: 'lk_test_key',
  LIVEKIT_API_SECRET: 'lk-test',
  // The admin role comes from the ledger, which adopts the deployment's configured role map on the
  // first authenticated request. A claim on the token is a mirror of that, not the source of it.
  ADMIN_ROLE_MAP: 'uidAdmin:SUPER_ADMIN,uidMod:MODERATION_ADMIN'
};

function startServer({ copyStore = new MemoryAppCopyStore() } = {}) {
  const tokens = {
    admin_tok: { uid: 'uidAdmin', name: 'Admin', isAdmin: false },
    mod_tok: { uid: 'uidMod', name: 'Mod', isAdmin: false },
    user_tok: { uid: 'uidUser', name: 'User', isAdmin: false }
  };
  const { server, getLedger } = createCallServer({
    env: ENV,
    tokenVerifier: async (token) => tokens[token] || null,
    firebaseAdminBridge: {
      getDocument: async () => ({ exists: false, fields: {} }),
      setDocument: async () => ({ ok: true })
    },
    appCopyStore: copyStore
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', async () => {
      // The gate reads the admin role from the ledger; a token claim is only a mirror of it.
      seedLedgerAdminRolesSync(await getLedger(), { uidAdmin: 'SUPER_ADMIN', uidMod: 'MODERATION_ADMIN' });
      resolve({
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        store: copyStore,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

async function call(baseUrl, method, path, { token, body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

/**
 * A store that applies single writes and fails the batch, standing in for the database going away
 * mid-write. On the old route this is exactly the half-updated table the comment promised not to
 * leave behind; on the new one the route never gets a row in.
 */
class HalfWritingStore extends MemoryAppCopyStore {
  constructor() {
    super();
    this.singleWrites = 0;
    this.batchCalls = 0;
  }

  async upsert({ key, lang, text, updatedBy = null }) {
    this.singleWrites += 1;
    const entry = validateCopyEntry({ key, lang, text });
    this.rows.set(`${entry.lang}:${entry.key}`, { ...entry, updatedBy, updatedAt: new Date().toISOString() });
    if (this.singleWrites === 2) throw new Error('store failure');
    return { ...entry, updatedBy };
  }

  async upsertBatch() {
    this.batchCalls += 1;
    throw new Error('store failure');
  }
}

function fakePool() {
  const state = { rows: new Map(), history: [], log: [], snapshot: null, failOnKey: null, rolledBack: false, commits: 0 };
  const query = async (sql, params = []) => {
    const q = String(sql).trim();
    state.log.push(q.split('\n')[0].trim());
    if (/^BEGIN/i.test(q)) {
      state.snapshot = new Map(state.rows);
      return { rowCount: 0, rows: [] };
    }
    if (/^COMMIT/i.test(q)) {
      state.snapshot = null;
      state.commits += 1;
      return { rowCount: 0, rows: [] };
    }
    if (/^ROLLBACK/i.test(q)) {
      if (state.snapshot) state.rows = state.snapshot;
      state.snapshot = null;
      state.rolledBack = true;
      return { rowCount: 0, rows: [] };
    }
    if (q.startsWith('SELECT text FROM app_copy_overrides')) {
      const row = state.rows.get(`${params[1]}:${params[0]}`);
      return { rowCount: row ? 1 : 0, rows: row ? [{ text: row }] : [] };
    }
    if (q.startsWith('INSERT INTO app_copy_overrides')) {
      if (state.failOnKey && params[0] === state.failOnKey) throw new Error('store failure');
      state.rows.set(`${params[1]}:${params[0]}`, params[2]);
      return { rowCount: 1, rows: [] };
    }
    if (q.startsWith('INSERT INTO app_copy_history')) {
      state.history.push({ key: params[0], lang: params[1], action: /'UPSERT'/.test(q) ? 'UPSERT' : 'DELETE', old: params[2], next: params[3], actor: params[4] });
      return { rowCount: 1, rows: [] };
    }
    if (q.startsWith('DELETE FROM app_copy_overrides')) {
      const had = state.rows.delete(`${params[1]}:${params[0]}`);
      return { rowCount: had ? 1 : 0, rows: [] };
    }
    if (q.startsWith('SELECT copy_key, text FROM app_copy_overrides')) {
      const rows = [];
      for (const [k, text] of state.rows) {
        const [lang, copyKey] = k.split(':');
        if (lang === params[0]) rows.push({ copy_key: copyKey, text });
      }
      return { rowCount: rows.length, rows };
    }
    if (q.startsWith('SELECT copy_key, lang, action')) {
      const rows = state.history.map((h, i) => ({
        copy_key: h.key,
        lang: h.lang,
        action: h.action,
        old_text: h.old,
        new_text: h.next,
        actor_uid: h.actor,
        changed_at: new Date(Date.UTC(2026, 4, 10, 9, 0, i)).toISOString()
      }));
      return { rowCount: rows.length, rows: rows.reverse() };
    }
    if (/pg_advisory_xact_lock/.test(q)) return { rowCount: 1, rows: [{}] }; // the admin guards' lock: a single-connection fake has nothing to serialize against
    throw new Error(`unhandled SQL in the app-copy fake pool: ${q}`);
  };
  const pool = { query, connect: async () => ({ query, release() {} }) };
  return { pool, state };
}

test('a store failure in a batch leaves the table unchanged, and the route asks the store once', async () => {
  const store = new HalfWritingStore();
  const s = await startServer({ copyStore: store });
  try {
    const res = await call(s.baseUrl, 'PUT', '/api/admin/copy', {
      token: 'admin_tok',
      body: {
        entries: [
          { key: 'legal.terms_url', lang: 'ar', text: 'https://example.test/terms' },
          { key: 'pay.sentence', lang: 'ar', text: 'الدفع آمن' }
        ]
      }
    });
    assert.equal(res.status, 500);
    assert.equal(store.batchCalls, 1, 'the batch is one store call, not one per entry');
    assert.equal(store.singleWrites, 0, 'the route never writes entries one at a time');
    assert.deepEqual(await store.list('ar'), {}, 'nothing was written by the failed batch');
  } finally {
    await s.close();
  }
});

test('the memory store builds the next table and swaps it in', async () => {
  const store = new MemoryAppCopyStore();
  await store.upsertBatch({ entries: [{ key: 'legal.terms_url', lang: 'ar', text: 'https://a.test' }], updatedBy: 'admin_1' });
  // A text whose String() throws part way through the batch: the second entry fails while the
  // store is building, and the first one must not be visible.
  const exploding = { key: 'pay.sentence', lang: 'ar', get text() { throw new Error('boom'); } };
  await assert.rejects(() =>
    store.upsertBatch({
      entries: [{ key: 'home.announcement', lang: 'ar', text: 'جديد' }, exploding],
      updatedBy: 'admin_1'
    })
  );
  assert.deepEqual(await store.list('ar'), { 'legal.terms_url': 'https://a.test' });
});

test('the Postgres store writes a batch in one transaction and rolls it back whole', async () => {
  const { pool, state } = fakePool();
  const store = new PostgresAppCopyStore({ getPool: async () => pool });
  await store.upsertBatch({ entries: [{ key: 'legal.terms_url', lang: 'ar', text: 'https://a.test' }], updatedBy: 'admin_1' });
  assert.equal(state.commits, 1, 'the first batch commits once');
  assert.equal(state.log.filter((l) => l === 'BEGIN').length, 1, 'one BEGIN per batch');

  state.failOnKey = 'pay.sentence';
  await assert.rejects(() =>
    store.upsertBatch({
      entries: [
        { key: 'home.announcement', lang: 'ar', text: 'جديد' },
        { key: 'pay.sentence', lang: 'ar', text: 'الدفع آمن' }
      ],
      updatedBy: 'admin_1'
    })
  );
  assert.equal(state.rolledBack, true, 'the failed batch rolls back');
  assert.equal(state.commits, 1, 'the failed batch never commits');
  assert.deepEqual(await store.list('ar'), { 'legal.terms_url': 'https://a.test' }, 'the first entry of the batch is gone');
});

test('a write and a delete each leave a history row, readable behind the audit permission', async () => {
  const store = new MemoryAppCopyStore();
  const s = await startServer({ copyStore: store });
  try {
    const written = await call(s.baseUrl, 'PUT', '/api/admin/copy', {
      token: 'admin_tok',
      body: { entries: [{ key: 'legal.terms_url', lang: 'ar', text: 'https://example.test/terms' }] }
    });
    assert.equal(written.status, 200);
    await call(s.baseUrl, 'PUT', '/api/admin/copy', {
      token: 'admin_tok',
      body: { entries: [{ key: 'legal.terms_url', lang: 'ar', text: 'https://example.test/terms-v2' }] }
    });
    await call(s.baseUrl, 'POST', '/api/admin/copy/delete', {
      token: 'admin_tok',
      body: { key: 'legal.terms_url', lang: 'ar' }
    });

    const history = await call(s.baseUrl, 'GET', '/api/admin/copy/history?key=legal.terms_url', { token: 'admin_tok' });
    assert.equal(history.status, 200);
    const rows = history.json.history;
    assert.equal(rows.length, 3);
    assert.deepEqual(rows.map((r) => r.action), ['DELETE', 'UPSERT', 'UPSERT']);
    assert.equal(rows[0].oldText, 'https://example.test/terms-v2');
    assert.equal(rows[0].newText, null);
    assert.equal(rows[1].oldText, 'https://example.test/terms');
    assert.equal(rows[1].newText, 'https://example.test/terms-v2');
    assert.equal(rows[1].actorUid, 'uidAdmin');
    assert.equal(rows[2].oldText, null, 'the first write had nothing before it');

    // Reading who changed a legal link is an audit question, so it needs the audit permission.
    const denied = await call(s.baseUrl, 'GET', '/api/admin/copy/history', { token: 'mod_tok' });
    assert.equal(denied.status, 403);
  } finally {
    await s.close();
  }
});

test('an unknown language degrades to the bundled strings on read', async () => {
  const s = await startServer();
  try {
    const res = await call(s.baseUrl, 'GET', '/api/config/copy?lang=xx');
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.copy, {}, 'the app falls back to the strings it ships');
    assert.equal(res.json.lang, 'xx');
    // Writing one is still refused: a row the app never asks for would be copy nobody sees.
    const write = await call(s.baseUrl, 'PUT', '/api/admin/copy', {
      token: 'admin_tok',
      body: { entries: [{ key: 'legal.terms_url', lang: 'xx', text: 'nope' }] }
    });
    assert.equal(write.status, 400);
    assert.equal(write.json.error, 'UNSUPPORTED_LANG');
  } finally {
    await s.close();
  }
});

test('two different tables cannot share a version', () => {
  // These two collide under the old 31-based 32-bit hash (both were "v1-10cdsg2").
  const a = copyVersion({ 'legal.terms_url': '8pg8q120' });
  const b = copyVersion({ 'legal.terms_url': 'klyon4fp' });
  assert.notEqual(a, b);
  assert.equal(copyVersion({}), 'v0-e3b0c44298fc1c14');
  assert.equal(copyVersion({ b: '2', a: '1' }), copyVersion({ a: '1', b: '2' }), 'key order does not matter');
});
