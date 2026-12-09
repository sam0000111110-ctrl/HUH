// A deleted account could walk back into the app: `deleteUserAccount` sets `deleted_at`, but the
// Postgres row mapper never copied it onto the user object, so `assertAccountActive` - which the
// account gate calls on every authenticated route, /api/auth/sync included - saw a live account and
// answered 200 with an ordinary summary. The first money call then threw ACCOUNT_DELETED, which the
// app has no case for, so the person got one generic failure with the account still signed in.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { PostgresLedgerStore } from '../src/ledgerStore.js';

const USER = 'uidDeleted1';

// Checked while chasing this: the Postgres mapper does carry deleted_at (it is at the end of
// _mapUser, past the range that made it look absent), and the column is a BIGINT that pg hands back
// as a string, so Number() is the right read. This pins that, so a future edit cannot quietly drop
// it and hand every deleted account a live-looking summary again.
test('the Postgres row mapper carries deleted_at as a millisecond number', () => {
  const store = new PostgresLedgerStore({ pool: { query: async () => ({ rowCount: 0, rows: [] }) }, env: { NODE_ENV: 'test' } });
  const deleted = store._mapUser({ uid: USER, status: 'ACTIVE', deleted_at: '1796799600000' });
  assert.equal(deleted.deletedAt, 1796799600000, 'a deleted row maps to a deleted user');
  const active = store._mapUser({ uid: USER, status: 'ACTIVE', deleted_at: null });
  assert.equal(active.deletedAt, null, 'a live row maps to null, not to a timestamp');
});

function fakeBridge() {
  const store = new Map();
  return {
    getProjectId: () => 'huh-test',
    getAccessTokenForScope: async () => 'scoped_tok',
    getDocument: async ({ path }) => {
      const clean = String(path).replace(/^\/+/, '');
      const fields = store.get(clean);
      return fields ? { configured: true, exists: true, fields } : { configured: true, exists: false, fields: {} };
    },
    setDocument: async ({ path, fields = {} }) => {
      store.set(String(path).replace(/^\/+/, ''), fields);
      return { configured: true, ok: true };
    },
    deleteDocument: async ({ path }) => {
      store.delete(String(path).replace(/^\/+/, ''));
      return { configured: true, ok: true };
    },
    queryCollectionGroupPaths: async () => ({ configured: true, paths: [] }),
    disableAndRevokeUser: async () => ({ ok: true }),
    deleteUser: async () => ({ configured: true, ok: true, deleted: true })
  };
}

async function startServer() {
  const env = { LIVEKIT_URL: 'wss://test.livekit.local', LIVEKIT_API_KEY: 'lk_test_key', LIVEKIT_API_SECRET: 'lk-test' };
  const { server, realtimeEngine } = createCallServer({
    env,
    tokenVerifier: async (token) => (token === 'deleted_tok' ? { uid: USER, name: 'D', email: 'd@huh.app', isAdmin: false } : null),
    firebaseAdminBridge: fakeBridge(),
    fetchImpl: async () => ({ ok: true, status: 204 })
  });
  realtimeEngine.roomCloser = async () => ({ ok: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const call = async (method, path) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { Authorization: 'Bearer deleted_tok' } });
    return { status: res.status, json: await res.json() };
  };
  return { call, close: () => new Promise((resolve) => server.close(resolve)) };
}

test('a deleted account is refused at sync with ACCOUNT_DELETED, and a live one still syncs', async () => {
  const { call, close } = await startServer();
  try {
    const first = await call('POST', '/api/auth/sync');
    assert.equal(first.status, 200, 'a live account syncs as before');
    assert.ok(first.json.user?.uid === USER);

    const deleted = await call('DELETE', '/api/account');
    assert.equal(deleted.status, 200);

    const after = await call('POST', '/api/auth/sync');
    assert.equal(after.status, 403, 'sync refuses a deleted account');
    assert.equal(after.json.error, 'ACCOUNT_DELETED', JSON.stringify(after.json));
  } finally {
    await close();
  }
});
