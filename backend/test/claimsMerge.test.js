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

test('an entitlement write sets vipActive and broadcastLevel', async () => {
  const { bridge, writes } = bridgeWith({ ageVerified: true });
  await bridge.syncUserClaims({ uid: 'u1', vipActive: true, broadcastLevel: 4 });
  const claims = decode(writes[0]);
  assert.equal(claims.vipActive, true);
  assert.equal(claims.broadcastLevel, 4);
  assert.equal(claims.ageVerified, true, 'an entitlement write must not drop ageVerified');
});

test('a lapse writes vipActive false rather than leaving the last true behind', async () => {
  const { bridge, writes } = bridgeWith({ vipActive: true, broadcastLevel: 3 });
  await bridge.syncUserClaims({ uid: 'u1', vipActive: false, broadcastLevel: 3 });
  const claims = decode(writes[0]);
  assert.equal(claims.vipActive, false);
  assert.equal(claims.broadcastLevel, 3);
});

test('a write that does not carry entitlements leaves them alone', async () => {
  const { bridge, writes } = bridgeWith({ vipActive: true, broadcastLevel: 2 });
  await bridge.syncUserClaims({ uid: 'u1', status: 'ACTIVE' });
  const claims = decode(writes[0]);
  assert.equal(claims.vipActive, true);
  assert.equal(claims.broadcastLevel, 2);
});

test('a revocation writes broadcastLevel 0 and clears the old rank', async () => {
  const { bridge, writes } = bridgeWith({ vipActive: true, broadcastLevel: 5 });
  await bridge.syncUserClaims({ uid: 'u1', broadcastLevel: 0 });
  const claims = decode(writes[0]);
  assert.equal(claims.broadcastLevel, 0);
  assert.equal(claims.vipActive, true, 'a level write must not touch the subscription claim');
});

test('an account with no record is unreadable, not claimless, so nothing is written', async () => {
  const writes = [];
  const bridge = new FirebaseAdminBridge({
    customTransport: async (action, payload) => {
      if (action === 'accounts:lookup') return { configured: true, ok: true, data: { users: [] } };
      if (action === 'accounts:update') {
        writes.push(payload);
        return { configured: true, ok: true, data: {} };
      }
      return { configured: true, ok: true };
    }
  });
  const res = await bridge.syncUserClaims({ uid: 'gone', status: 'BANNED' });
  assert.equal(res.skipped, true);
  assert.equal(writes.length, 0, 'a missing user record must not be read as "no claims"');
});

test('two writes for one account run one after the other and both survive', async () => {
  const claims = { ageVerified: true };
  const writes = [];
  const bridge = new FirebaseAdminBridge({
    customTransport: async (action, payload) => {
      if (action === 'accounts:lookup') {
        // A slow read: without serialisation the second write reads the pre-first-write claims.
        await new Promise((r) => setTimeout(r, 10));
        return { configured: true, ok: true, data: { users: [{ localId: payload.localId, customAttributes: JSON.stringify({ ...claims }) }] } };
      }
      if (action === 'accounts:update') {
        const next = JSON.parse(payload.customAttributes);
        Object.assign(claims, next);
        writes.push(next);
        return { configured: true, ok: true, data: {} };
      }
      return { configured: true, ok: true };
    }
  });
  await Promise.all([
    bridge.syncUserClaims({ uid: 'u1', status: 'BANNED' }),
    bridge.syncUserClaims({ uid: 'u1', ageVerified: true })
  ]);
  const last = writes[writes.length - 1];
  assert.equal(last.status, 'BANNED', 'the ban must survive a concurrent write');
  assert.equal(last.ageVerified, true);
});
