// The requeue route's race fix rests on two things the in-memory fakes cannot show: the real bridge
// sends the version it read to Firestore, and it reports Firestore's refusal as a conflict instead of
// an outage. These run the real setDocument and getDocument against a stubbed fetch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FirebaseAdminBridge } from '../src/firebaseAdminBridge.js';

function bridgeWith(fetchImpl) {
  const bridge = new FirebaseAdminBridge({ env: {}, fetchImpl });
  bridge.getProjectId = () => 'proj';
  bridge.getAccessTokenForScope = async () => 'tok';
  return bridge;
}

test('getDocument returns the document updateTime', async () => {
  const bridge = bridgeWith(async () => new Response(JSON.stringify({ fields: {}, updateTime: '2026-12-10T10:00:00.123456Z' }), { status: 200 }));
  const doc = await bridge.getDocument({ path: 'content_purge_queue/x' });
  assert.equal(doc.updateTime, '2026-12-10T10:00:00.123456Z');
});

test('setDocument with a precondition sends currentDocument.updateTime and maps a refusal to conflict', async () => {
  const urls = [];
  const bridge = bridgeWith(async (url) => {
    urls.push(String(url));
    return new Response(JSON.stringify({ error: { status: 'FAILED_PRECONDITION' } }), { status: 400 });
  });
  const result = await bridge.setDocument({
    path: 'content_purge_queue/x', fields: { status: 'PENDING' }, precondition: { updateTime: '2026-12-10T10:00:00.123456Z' }
  });
  assert.equal(result.conflict, true);
  assert.equal(result.ok, false);
  assert.match(urls[0], /currentDocument\.updateTime=2026-12-10T10%3A00%3A00\.123456Z/);
});

test('without a precondition a 400 is still an error, never a conflict', async () => {
  const bridge = bridgeWith(async () => new Response('FAILED_PRECONDITION', { status: 400 }));
  await assert.rejects(() => bridge.setDocument({ path: 'content_purge_queue/x', fields: { status: 'PENDING' } }), /Firestore write failed/);
});

test('with a precondition, any other failure is still an error', async () => {
  const bridge = bridgeWith(async () => new Response('boom', { status: 500 }));
  await assert.rejects(() => bridge.setDocument({
    path: 'content_purge_queue/x', fields: { status: 'PENDING' }, precondition: { updateTime: 't' }
  }), /Firestore write failed/);
});

test('setDocument returns the updateTime the write produced', async () => {
  const bridge = bridgeWith(async () => new Response(JSON.stringify({ updateTime: '2026-12-10T10:05:00.000001Z' }), { status: 200 }));
  const result = await bridge.setDocument({ path: 'content_purge_queue/x', fields: { status: 'PENDING' } });
  assert.equal(result.updateTime, '2026-12-10T10:05:00.000001Z');
});
