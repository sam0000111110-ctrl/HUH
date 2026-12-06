import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';

// The route wiring, not the ledger: does `/api/paid-media/refund` exist, refuse when paid media is
// off, and reach the ledger when it is on. The refund arithmetic itself is covered by
// paidMediaRefund.test.js against the store directly.
async function withServer(env, fn) {
  const { server, getLedger } = createCallServer({
    env: {
      LIVEKIT_URL: 'wss://t.local',
      LIVEKIT_API_KEY: 'k',
      LIVEKIT_API_SECRET: 's-12345678901234567890',
      ...env
    },
    tokenVerifier: async (t) => ({
      'u:buyerA': { uid: 'buyerA', name: 'B', email: 'b@huh.app', isAdmin: false }
    }[t] || null)
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body) => fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer u:buyerA' },
    body: JSON.stringify(body)
  });
  try {
    return await fn({ post, getLedger });
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('with paid media off the refund route refuses instead of pretending', async () => {
  const res = await withServer({}, async ({ post }) => post('/api/paid-media/refund', { chatId: 'c1', messageId: 'm1' }));
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.error, 'FEATURE_DISABLED');
});

test('with paid media on, a request for something never bought is refused with the buyer-facing sentence', async () => {
  const res = await withServer({ PAID_MEDIA_ENABLED: 'true' }, async ({ post }) => post('/api/paid-media/refund', { chatId: 'c1', messageId: 'm1' }));
  assert.equal(res.status, 409);
  const body = await res.json();
  assert.equal(body.status, 'REFUSED');
  assert.equal(body.reason, 'NOTHING_TO_REFUND');
  assert.ok(body.message.length > 0);
});

test('a malformed request is a 400, not a refund attempt', async () => {
  const res = await withServer({ PAID_MEDIA_ENABLED: 'true' }, async ({ post }) => post('/api/paid-media/refund', { chatId: '', messageId: 'm1' }));
  assert.equal(res.status, 400);
});
