// POST /api/calls/:id/end used to copy body.finalStatus straight onto the call.
//
// So a participant could file any string it liked as the outcome of a call, and that string is what
// the call log, the telemetry and any later report read. The route now refuses anything outside the
// five statuses a participant may declare, before the ring retry is stopped, and the engine refuses
// them too so a second caller cannot get around the route.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AuthoritativeCallEngine, CALL_TYPES, CALL_STATUS, CLIENT_END_STATUSES } from '../src/callEngine.js';

function makeEngine() {
  return new AuthoritativeCallEngine({
    livekitUrl: 'wss://test.livekit.local',
    apiKey: 'lk_key',
    apiSecret: 'lk_secret_super_strong_test',
    roomCloser: async () => ({ ok: true }),
    nowProvider: () => 1_780_000_000_000
  });
}

function started(engine, n = 1) {
  return engine.initiateCall({
    callerId: `caller_${n}`, callerName: 'caller',
    calleeId: `callee_${n}`, calleeName: 'callee',
    callType: CALL_TYPES.AUDIO
  }).call;
}

test('a participant cannot file an invented status as the outcome of a call', async () => {
  const engine = makeEngine();
  const call = started(engine);

  await assert.rejects(
    () => engine.endCall({ callId: call.callId, actorId: 'caller_1', finalStatus: 'COMPLETED_HAPPILY' }),
    (e) => e.code === 'INVALID_FINAL_STATUS' && e.statusCode === 400
  );

  const after = engine.calls.get(call.callId);
  assert.equal(after.finalized, false, 'the call is still live');
  assert.equal(after.status, CALL_STATUS.DIALING, 'nothing was written to the call');
  assert.equal(after.endedAt, null);
});

test('a participant cannot file a non-terminal status either', async () => {
  const engine = makeEngine();
  const call = started(engine);
  await engine.acceptCall({ callId: call.callId, calleeId: 'callee_1' });

  for (const status of [CALL_STATUS.ACTIVE, CALL_STATUS.DIALING, CALL_STATUS.RECONNECTING, CALL_STATUS.BLOCKED_BUDGET]) {
    await assert.rejects(
      () => engine.endCall({ callId: call.callId, actorId: 'caller_1', finalStatus: status }),
      (e) => e.code === 'INVALID_FINAL_STATUS',
      `${status} is not a status a participant may declare`
    );
  }
  assert.equal(engine.calls.get(call.callId).finalized, false);
});

test('every status a participant may declare is still accepted', async () => {
  const allowed = [CALL_STATUS.ENDED, CALL_STATUS.CANCELLED, CALL_STATUS.MISSED, CALL_STATUS.REJECTED, CALL_STATUS.FAILED];
  assert.deepEqual([...CLIENT_END_STATUSES].sort(), [...allowed].sort());
  for (const status of allowed) {
    const engine = makeEngine();
    const call = started(engine);
    await engine.acceptCall({ callId: call.callId, calleeId: 'callee_1' });
    const result = await engine.endCall({ callId: call.callId, actorId: 'caller_1', finalStatus: status });
    assert.equal(result.call.status, status);
    assert.equal(result.call.finalized, true);
  }
});

test('a server-side end keeps its own vocabulary', async () => {
  const engine = makeEngine();
  const call = started(engine);
  await engine.acceptCall({ callId: call.callId, calleeId: 'callee_1' });
  const result = await engine.endCall({
    callId: call.callId, actorId: 'system', finalStatus: CALL_STATUS.BLOCKED_BUDGET, systemOverride: true
  });
  assert.equal(result.call.status, CALL_STATUS.BLOCKED_BUDGET);
});

test('the route answers 400 and leaves the call live', async () => {
  const { createCallServer } = await import('../src/server.js');
  const { MemoryLedgerStore } = await import('../src/ledgerStore.js');
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000 });
  for (const uid of ['caller_1', 'callee_1']) {
    const { user } = ledger._ensureUserSync({ uid });
    user.ageVerified = true;
    user.ageVerificationStatus = 'VERIFIED';
    ledger._ensureUserSync({ uid }).wallet.pointsBalance = 1_000;
  }
  const tokenVerifier = async (token) => (token.startsWith('u:') ? { uid: token.slice(2), name: token.slice(2), email: '', isAdmin: false } : null);
  const srv = createCallServer({
    env: {
      NODE_ENV: 'test',
      LIVEKIT_URL: 'wss://livekit.test.invalid',
      LIVEKIT_API_KEY: 'lk_key',
      LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
      FIRST_PURCHASE_BONUS_PERCENT: '0',
      RANK_GIFT_DISCOUNT_ENABLED: 'false'
    },
    ledger,
    tokenVerifier
  });
  const server = srv.server;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const engine = srv.callEngine;
    const startedCall = engine.initiateCall({
      callerId: 'caller_1', callerName: 'caller', calleeId: 'callee_1', calleeName: 'callee', callType: CALL_TYPES.AUDIO
    }).call;
    await engine.acceptCall({ callId: startedCall.callId, calleeId: 'callee_1' });

    const refused = await fetch(`${baseUrl}/api/calls/${startedCall.callId}/end`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer u:caller_1' },
      body: JSON.stringify({ finalStatus: 'COMPLETED_HAPPILY' })
    }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => ({})) }));
    assert.equal(refused.status, 400);
    assert.equal(refused.json.error, 'INVALID_FINAL_STATUS');
    assert.equal(engine.calls.get(startedCall.callId).finalized, false, 'the call was not ended by a bad status');

    const accepted = await fetch(`${baseUrl}/api/calls/${startedCall.callId}/end`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer u:caller_1' },
      body: JSON.stringify({ finalStatus: CALL_STATUS.ENDED })
    }).then((r) => r.status);
    assert.equal(accepted, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
