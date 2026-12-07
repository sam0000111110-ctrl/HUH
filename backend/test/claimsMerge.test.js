import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FirebaseAdminBridge } from '../src/firebaseAdminBridge.js';

function bridgeWith(existingClaims, options = {}) {
  const writes = [];
  const bridge = new FirebaseAdminBridge({
    customTransport: async (action, payload) => {
      if (action === 'accounts:lookup') {
        if (options.lookupFails) throw new Error('lookup down');
        return {
          configured: true,
          ok: true,
          data: {
            users: [
              {
                localId: payload.localId,
                customAttributes: existingClaims === null ? undefined : JSON.stringify(existingClaims)
              }
            ]
          }
        };
      }
      if (action === 'accounts:update') {
        writes.push(payload);
        return { configured: true, ok: true, data: {} };
      }
      return { configured: true, ok: true };
    }
  });
  return { bridge, writes };
}

const decode = (payload) => JSON.parse(payload.customAttributes);

test('a status write keeps the claims it did not mention', async () => {
  const { bridge, writes } = bridgeWith({ ageVerified: true, adminRole: 'SUPER_ADMIN', admin: true, role: 'admin' });
  const res = await bridge.syncUserClaims({ uid: 'u1', status: 'BANNED' });
  assert.equal(res.ok, true);
  assert.equal(writes.length, 1);
  const claims = decode(writes[0]);
  assert.equal(claims.banned, true);
  assert.equal(claims.status, 'BANNED');
  assert.equal(claims.ageVerified, true, 'a status write must not drop ageVerified');
  assert.equal(claims.adminRole, 'SUPER_ADMIN', 'a status write must not drop adminRole');
  assert.equal(claims.role, 'admin');
});

test('an age write keeps an admin role', async () => {
  const { bridge, writes } = bridgeWith({ adminRole: 'MODERATOR', admin: true, role: 'admin' });
  await bridge.syncUserClaims({ uid: 'u1', ageVerified: true });
  const claims = decode(writes[0]);
  assert.equal(claims.ageVerified, true);
  assert.equal(claims.adminRole, 'MODERATOR');
});

test('a role write keeps age verification and status', async () => {
  const { bridge, writes } = bridgeWith({ ageVerified: true, banned: false, status: 'ACTIVE' });
  await bridge.syncUserClaims({ uid: 'u1', adminRole: 'MODERATOR' });
  const claims = decode(writes[0]);
  assert.equal(claims.adminRole, 'MODERATOR');
  assert.equal(claims.admin, true);
  assert.equal(claims.role, 'admin');
  assert.equal(claims.ageVerified, true);
  assert.equal(claims.status, 'ACTIVE');
});

test('an account with no claims yet gets only what the caller set', async () => {
  const { bridge, writes } = bridgeWith(null);
  await bridge.syncUserClaims({ uid: 'u1', ageVerified: true });
  assert.deepEqual(decode(writes[0]), { ageVerified: true });
});

test('when the current claims cannot be read nothing is written', async () => {
  const { bridge, writes } = bridgeWith({ ageVerified: true }, { lookupFails: true });
  const res = await bridge.syncUserClaims({ uid: 'u1', status: 'BANNED' });
  assert.equal(res.skipped, true);
  assert.equal(writes.length, 0, 'a blind write would wipe the claims nobody asked to change');
});
