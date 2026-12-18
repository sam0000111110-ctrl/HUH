import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createCallServer } from '../src/server.js';
import { signHs256Jwt } from '../src/livekitJwt.js';
import { CALL_TYPES, CALL_STATUS } from '../src/callEngine.js';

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

// The refusals above prove nothing gets in without a secret; they say nothing about a correctly
// signed event getting through. If the secret lookup ever broke - a renamed env var, a different
// header name - every one of those tests stays green while every real LiveKit event is refused and
// rooms are never closed. This is the assertion that catches a silently dead webhook.
test('a correctly signed room_finished reaches the route and ends the live call', async () => {
  const env = {
    LIVEKIT_URL: 'wss://test.livekit.local',
    LIVEKIT_API_KEY: 'lk_test_key',
    LIVEKIT_API_SECRET: 'lk_secret_super_strong_test'
  };
  const { server, callEngine } = createCallServer({ env });
  const srv = await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
  try {
    const closedRooms = [];
    callEngine.roomCloser = async (roomName) => { closedRooms.push(roomName); return { ok: true }; };
    const call = callEngine.initiateCall({
      callerId: 'wh_caller', callerName: 'caller',
      calleeId: 'wh_callee', calleeName: 'callee',
      callType: CALL_TYPES.AUDIO
    }).call;
    assert.equal(callEngine.calls.get(call.callId).status, CALL_STATUS.DIALING, 'the call is live before the webhook');

    const body = JSON.stringify({ event: 'room_finished', room: { name: call.roomName } });
    const sha256 = crypto.createHash('sha256').update(body, 'utf8').digest('base64');
    const jwt = signHs256Jwt({ iss: env.LIVEKIT_API_KEY, sha256, exp: Math.floor(Date.now() / 1000) + 60 }, env.LIVEKIT_API_SECRET);
    const res = await fetch(`${srv.baseUrl}/api/webhooks/livekit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
      body
    });
    assert.equal(res.status, 200, `a correctly signed event is accepted (got ${res.status})`);
    const after = callEngine.calls.get(call.callId);
    assert.equal(after.finalized, true, 'the webhook ended the call');
    assert.ok(after.endedAt, 'the call has an end time');
    assert.ok(closedRooms.includes(call.roomName), `the room was closed, not only the record (${closedRooms.join(', ')})`);
    assert.ok(
      [CALL_STATUS.ENDED, CALL_STATUS.MISSED, CALL_STATUS.CANCELLED, CALL_STATUS.FAILED].includes(after.status),
      `a terminal status, not ${after.status}`
    );
  } finally {
    await srv.close();
  }
});
