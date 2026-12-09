import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryAppCopyStore, copyVersion, normalizeLang, validateCopyEntry } from '../src/appCopyStore.js';

import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';
function startServer({ copyStore = new MemoryAppCopyStore() } = {}) {
  const env = {
    LIVEKIT_URL: 'wss://test.livekit.local',
    LIVEKIT_API_KEY: 'lk_test_key',
    LIVEKIT_API_SECRET: 'lk-test'
  };
  const tokens = {
    admin_tok: { uid: 'uidAdmin', name: 'Admin', isAdmin: true, adminRole: 'SUPER_ADMIN' },
    user_tok: { uid: 'uidUser', name: 'User', isAdmin: false }
  };
  const ledger = new MemoryLedgerStore({});
  seedLedgerAdminRolesSync(ledger, { uidAdmin: 'SUPER_ADMIN' });
  const { server, getLedger } = createCallServer({
    env,
    ledger,
    tokenVerifier: async (token) => tokens[token] || null,
    firebaseAdminBridge: { getDocument: async () => ({ exists: false, fields: {} }), setDocument: async () => ({ ok: true }) },
    appCopyStore: copyStore
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', async () => {
      // The gate reads the admin role from the ledger; a token claim is only a mirror of it.
      seedLedgerAdminRolesSync(await getLedger(), { uidAdmin: 'SUPER_ADMIN' });
      resolve({
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        store: copyStore,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

async function call(baseUrl, method, path, { token, body, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null };
}

test('the copy read is public and empty until an override exists', async () => {
  const s = await startServer();
  try {
    const res = await call(s.baseUrl, 'GET', '/api/config/copy?lang=ar');
    assert.equal(res.status, 200);
    assert.equal(res.json.lang, 'ar');
    assert.deepEqual(res.json.copy, {});
    // The client keeps the table and sends If-None-Match, so the ETag is the contract.
    assert.ok(res.headers.get('etag'));
  } finally {
    await s.close();
  }
});

test('an admin write shows up in the read for that language only', async () => {
  const s = await startServer();
  try {
    const write = await call(s.baseUrl, 'PUT', '/api/admin/copy', {
      token: 'admin_tok',
      body: { key: 'home.announcement', lang: 'en', text: 'Welcome back' }
    });
    assert.equal(write.status, 200);
    assert.equal(write.json.updated, 1);

    const en = await call(s.baseUrl, 'GET', '/api/config/copy?lang=en');
    assert.equal(en.json.copy['home.announcement'], 'Welcome back');

    const ar = await call(s.baseUrl, 'GET', '/api/config/copy?lang=ar');
    assert.deepEqual(ar.json.copy, {});
  } finally {
    await s.close();
  }
});

test('a non-admin cannot write copy', async () => {
  const s = await startServer();
  try {
    const res = await call(s.baseUrl, 'PUT', '/api/admin/copy', {
      token: 'user_tok',
      body: { key: 'home.announcement', lang: 'en', text: 'nope' }
    });
    assert.ok(res.status === 403 || res.status === 401, `expected a refusal, got ${res.status}`);
  } finally {
    await s.close();
  }
});

test('a batch with one bad key writes nothing', async () => {
  const s = await startServer();
  try {
    const res = await call(s.baseUrl, 'PUT', '/api/admin/copy', {
      token: 'admin_tok',
      body: {
        entries: [
          { key: 'home.announcement', lang: 'en', text: 'ok' },
          { key: 'Not A Key', lang: 'en', text: 'bad' }
        ]
      }
    });
    assert.equal(res.status, 400);
    assert.equal(await s.store.list('en').then((c) => Object.keys(c).length), 0);
  } finally {
    await s.close();
  }
});

test('the same table answers 304 when the client already has it', async () => {
  const s = await startServer();
  try {
    await call(s.baseUrl, 'PUT', '/api/admin/copy', {
      token: 'admin_tok',
      body: { key: 'home.announcement', lang: 'en', text: 'Hello' }
    });
    const first = await call(s.baseUrl, 'GET', '/api/config/copy?lang=en');
    const etag = first.headers.get('etag');
    assert.ok(etag);
    const second = await call(s.baseUrl, 'GET', '/api/config/copy?lang=en', { headers: { 'If-None-Match': etag } });
    assert.equal(second.status, 304);
  } finally {
    await s.close();
  }
});

test('an unsupported language is refused instead of stored', async () => {
  assert.throws(() => normalizeLang('xx'), /UNSUPPORTED_LANG|اللغة/);
  assert.throws(() => validateCopyEntry({ key: 'home.announcement', lang: 'xx', text: 'x' }));
});

test('an empty text is refused', async () => {
  assert.throws(() => validateCopyEntry({ key: 'home.announcement', lang: 'ar', text: '   ' }), /النص مطلوب/);
});

test('a delete removes only that language', async () => {
  const s = await startServer();
  try {
    await call(s.baseUrl, 'PUT', '/api/admin/copy', {
      token: 'admin_tok',
      body: { entries: [
        { key: 'home.announcement', lang: 'en', text: 'Hi' },
        { key: 'home.announcement', lang: 'ar', text: 'أهلاً' }
      ] }
    });
    const del = await call(s.baseUrl, 'POST', '/api/admin/copy/delete', {
      token: 'admin_tok',
      body: { key: 'home.announcement', lang: 'en' }
    });
    assert.equal(del.status, 200);
    assert.deepEqual(await s.store.list('en'), {});
    assert.equal((await s.store.list('ar'))['home.announcement'], 'أهلاً');
  } finally {
    await s.close();
  }
});

test('the version changes when the text changes', async () => {
  const a = copyVersion({ 'home.announcement': 'one' });
  const b = copyVersion({ 'home.announcement': 'two' });
  assert.notEqual(a, b);
  assert.equal(copyVersion({}), 'v0-e3b0c44298fc1c14');
});
