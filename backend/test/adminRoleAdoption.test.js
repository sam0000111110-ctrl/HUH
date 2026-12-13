// The one place a login can still grant authority: adopting the role a deployment's configuration
// names for an account. Three things are pinned here - a deployment that names nobody has no admin
// however the token is claimed, the adoption is written down so the first admin is visible after the
// fact, and it happens once, so a role taken away is not handed back by the next login.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const BASE_ENV = {
  LIVEKIT_URL: 'wss://livekit.test.invalid',
  LIVEKIT_API_KEY: 'lk_key',
  LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
  ANDROID_PACKAGE_NAME: 'com.aistudio.ayer.live'
};

async function boot(env, claimRole = null, firebaseAdminBridge = null) {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_750_000_000_000 });
  const tokenVerifier = async (token) => {
    if (!token.startsWith('u:')) return null;
    const uid = token.slice(2);
    return claimRole ? { uid, name: uid, adminRole: claimRole } : { uid, name: uid };
  };
  const { server } = createCallServer({ env, ledger, tokenVerifier, firebaseAdminBridge });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const sync = async (uid) => {
    const res = await fetch(`${baseUrl}/api/auth/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer u:${uid}` },
      body: JSON.stringify({ displayName: uid })
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  const close = () => new Promise((resolve) => server.close(resolve));
  return { ledger, sync, close };
}

const adoptions = (ledger, uid) =>
  ledger.auditLogs.filter((e) => e.action === 'ADMIN_ROLE_ADOPTED_FROM_CONFIGURATION' && e.targetId === uid);

test('a deployment that names no admin has none, whatever the token claims', async () => {
  const { ledger, sync, close } = await boot({ ...BASE_ENV }, 'SUPER_ADMIN');
  try {
    const res = await sync('who_admin');
    assert.equal(res.status, 200);
    assert.equal(res.json.user.adminRole, 'NONE', 'an unset map must not leave a default admin');
    assert.equal(res.json.user.isAdmin, false);
    assert.equal(adoptions(ledger, 'who_admin').length, 0);
  } finally {
    await close();
  }
});

test('adoption writes the ledger role and an audit row naming the account and the map', async () => {
  const { ledger, sync, close } = await boot({ ...BASE_ENV, ADMIN_ROLE_MAP: 'who_admin:MODERATION_ADMIN' });
  try {
    const res = await sync('who_admin');
    assert.equal(res.json.user.adminRole, 'MODERATION_ADMIN');
    const rows = adoptions(ledger, 'who_admin');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].actorUid, 'system_role_bootstrap');
    assert.equal(rows[0].details.role, 'MODERATION_ADMIN');
    assert.equal(rows[0].details.source, 'ADMIN_ROLE_MAP');
  } finally {
    await close();
  }
});

test('configuration adoption changes the ledger without writing Firebase claims or staff authority', async () => {
  const claimWrites = [];
  const documentWrites = [];
  const firebaseAdminBridge = {
    syncUserClaims: async (args) => {
      claimWrites.push(args);
      return { ok: true };
    },
    setDocument: async (args) => {
      documentWrites.push(args);
      return { ok: true };
    }
  };
  const env = { ...BASE_ENV, ADMIN_ROLE_MAP: 'who_admin:MODERATION_ADMIN' };
  const { ledger, sync, close } = await boot(env, null, firebaseAdminBridge);
  try {
    const res = await sync('who_admin');
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.user.adminRole, 'MODERATION_ADMIN');
    assert.equal(ledger.users.get('who_admin').adminRole, 'MODERATION_ADMIN');
    assert.equal(adoptions(ledger, 'who_admin').length, 1);
    assert.deepEqual(claimWrites, [], 'login does not grant a Firebase staff claim');
    assert.deepEqual(
      documentWrites.filter(({ path }) => path.startsWith('staff_authority/')),
      [],
      'login does not stamp authority without writing a matching claim'
    );
  } finally {
    await close();
  }
});

test('adoption happens once: a second login does not re-adopt, and a role removed later stays removed', async () => {
  const { ledger, sync, close } = await boot({ ...BASE_ENV, ADMIN_ROLE_MAP: 'who_admin:SUPER_ADMIN' });
  try {
    await sync('who_admin');
    assert.equal(adoptions(ledger, 'who_admin').length, 1);

    await sync('who_admin');
    assert.equal(adoptions(ledger, 'who_admin').length, 1, 'a second login must not adopt again');

    // An operator takes the role away; the map must not hand it back on the next login.
    const user = ledger.users.get('who_admin');
    user.adminRole = 'NONE';
    user.isAdmin = false;
    const res = await sync('who_admin');
    assert.equal(res.json.user.adminRole, 'NONE', 'a removed role is not restored by the configuration');
    assert.equal(adoptions(ledger, 'who_admin').length, 1);
  } finally {
    await close();
  }
});
