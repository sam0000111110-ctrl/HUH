import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';

// A LiveKit webhook that arrives with no secret configured used to be accepted wherever NODE_ENV was
// not exactly 'production'. That route ends broadcasts and evicts viewers on request, so a staging
// box with the secret unset let anyone do both with a plain POST. The RTDN route above it was
// tightened for the same shape, with a comment saying a NODE_ENV string comparison is not a guard.
function startTestServer({ env }) {
  const { server } = createCallServer({ env });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

test('the webhook refuses an unsigned POST when no secret is configured, in any environment', async () => {
  const env = {
    LIVEKIT_URL: 'wss://test.livekit.local',
    LIVEKIT_API_KEY: 'lk_test_key',
    NODE_ENV: 'staging'
  };
  const srv = await startTestServer({ env });
  try {
    const res = await fetch(`${srv.baseUrl}/api/webhooks/livekit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'room_finished', room: { name: 'huh_live_abc' } })
    });
    console.log('WEBHOOK STATUS WITH NO SECRET:', res.status);
    assert.equal(res.status, 503, 'no secret means no way to tell a LiveKit event from anyone else');
    const body = await res.json().catch(() => ({}));
    assert.equal(body.error, 'WEBHOOK_NOT_CONFIGURED');
  } finally {
    await srv.close();
  }
});
