import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FirebaseAdminBridge } from '../src/firebaseAdminBridge.js';
import { createCallServer } from '../src/server.js';

// JavaScript keeps only the last duplicate definition at runtime. A behavior-only test cannot
// catch a shadowed copy, so check the source as well as the surviving API.
test('the factory exposes one getLedger binding and it resolves the injected store', async () => {
  const source = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  const ledger = { mode: 'fixture' };
  assert.equal(await createCallServer({ env: {}, ledger }).getLedger(), ledger);
  assert.equal([...source.matchAll(/^ {4}getLedger\s*(?:,|:)/gm)].length, 1);
});

test('the bridge has one deleteDocument method with path validation and idempotent DELETE', async () => {
  const source = readFileSync(new URL('../src/firebaseAdminBridge.js', import.meta.url), 'utf8');
  const calls = [];
  const bridge = new FirebaseAdminBridge({
    env: { FIREBASE_PROJECT_ID: 'fixture' },
    fetchImpl: async (url, { method }) => {
      calls.push({ url, method });
      return new Response(null, { status: calls.length === 1 ? 204 : 404 });
    }
  });
  bridge.getAccessTokenForScope = async () => 'test';
  await assert.rejects(bridge.deleteDocument({ path: '/' }), /document path is required/);
  assert.deepEqual(await bridge.deleteDocument({ path: '/users/sample' }), { configured: true, ok: true, existed: true });
  assert.deepEqual(await bridge.deleteDocument({ path: 'users/sample' }), { configured: true, ok: true, existed: false });
  const url = 'https://firestore.googleapis.com/v1/projects/fixture/databases/(default)/documents/users/sample';
  assert.deepEqual(calls, [{ url, method: 'DELETE' }, { url, method: 'DELETE' }]);
  assert.equal([...source.matchAll(/^ {2}async deleteDocument\(/gm)].length, 1);
});
