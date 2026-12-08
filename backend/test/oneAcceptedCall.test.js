// One accepted call per participant. A person is in one room, so a second accept cannot make two
// rooms real - before this it only made two callers pay for one: the callee accepted both, and both
// meters ran on a room only one of them was in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const MIN = 60000;

function setup(env = {}) {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000 });
  const srv = createCallServer({
    env: {
      NODE_ENV: 'test',
      LIVEKIT_URL: 'wss://livekit.test.invalid',
      LIVEKIT_API_KEY: 'lk_key',
      LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
      CALL_MINUTE_COINS: '10',
      ...env
    },
    ledger
  });
  const eng = srv.callEngine;
  const mk = (uid) => {
    const ensured = ledger._ensureUserSync({ uid });
    ensured.user.ageVerified = true;
    ensured.user.ageVerificationStatus = 'VERIFIED';
    ensured.wallet.pointsBalance = 100000;
  };
  return { ledger, srv, eng, mk, bal: (uid) => ledger._ensureUserSync({ uid }).wallet.pointsBalance };
}

function dial(eng, caller, callee) {
  const started = eng.initiateCall({ callerId: caller, callerName: caller, calleeId: callee, calleeName: callee, callType: 'AUDIO' });
  return started.call.callId;
}

test('a callee in an accepted call cannot accept a second one, and the second caller is not charged', async () => {
  const { srv, eng, mk, bal } = setup();
  ['caller_a', 'caller_b', 'callee_one'].forEach(mk);
  const first = dial(eng, 'caller_a', 'callee_one');
  eng.acceptCall({ callId: first, calleeId: 'callee_one' });
  const second = dial(eng, 'caller_b', 'callee_one');

  let code = null;
  try {
    eng.acceptCall({ callId: second, calleeId: 'callee_one' });
  } catch (e) {
    code = e.code;
  }
  assert.equal(code, 'CALL_ALREADY_IN_PROGRESS');
  assert.equal(eng.calls.get(first).status, 'ACTIVE', 'the call the callee is actually in is untouched');
  assert.equal(eng.calls.get(second).status, 'DIALING', 'the losing call keeps ringing until its ring timeout');

  const beforeB = bal('caller_b');
  const charged = await srv.billActiveCallMinutes({});
  assert.equal(charged.charged, 0, 'a call nobody accepted bills nothing');
  assert.equal(bal('caller_b'), beforeB);
});

test('once the call ends the same callee can accept the next one', async () => {
  const { eng, mk } = setup();
  ['caller_c', 'callee_two'].forEach(mk);
  const first = dial(eng, 'caller_c', 'callee_two');
  eng.acceptCall({ callId: first, calleeId: 'callee_two' });
  await eng.endCall({ callId: first, actorId: 'caller_c', finalStatus: 'ENDED' });

  const second = dial(eng, 'caller_c', 'callee_two');
  const accepted = eng.acceptCall({ callId: second, calleeId: 'callee_two' });
  assert.equal(accepted.call.status, 'ACTIVE');
});

test('a caller already in a call cannot accept another one as its callee', () => {
  const { eng, mk } = setup();
  ['busy_caller', 'someone', 'other'].forEach(mk);
  const first = dial(eng, 'busy_caller', 'someone');
  eng.acceptCall({ callId: first, calleeId: 'someone' });
  const second = dial(eng, 'other', 'busy_caller');

  let code = null;
  try {
    eng.acceptCall({ callId: second, calleeId: 'busy_caller' });
  } catch (e) {
    code = e.code;
  }
  assert.equal(code, 'CALL_ALREADY_IN_PROGRESS');
});

test('the route answers 409 and the caller keeps their own call', async () => {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000 });
  const srv = createCallServer({
    env: {
      NODE_ENV: 'test',
      LIVEKIT_URL: 'wss://livekit.test.invalid',
      LIVEKIT_API_KEY: 'lk_key',
      LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
      CALL_MINUTE_COINS: '10'
    },
    ledger,
    tokenVerifier: async (token) => {
      const uid = token.startsWith('u:') ? token.slice(2) : null;
      return uid ? { uid, name: uid, email: `${uid}@example.com` } : null;
    }
  });
  const eng = srv.callEngine;
  for (const uid of ['route_caller_a', 'route_caller_b', 'route_callee']) {
    const ensured = ledger._ensureUserSync({ uid });
    ensured.user.ageVerified = true;
    ensured.user.ageVerificationStatus = 'VERIFIED';
    ensured.wallet.pointsBalance = 100000;
  }
  const first = dial(eng, 'route_caller_a', 'route_callee');
  eng.acceptCall({ callId: first, calleeId: 'route_callee' });
  const second = dial(eng, 'route_caller_b', 'route_callee');

  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${srv.server.address().port}`;
  try {
    const res = await fetch(`${base}/api/calls/${second}/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer u:route_callee' },
      body: '{}'
    });
    const body = await res.json();
    assert.equal(res.status, 409);
    assert.equal(body.error, 'CALL_ALREADY_IN_PROGRESS');
  } finally {
    await new Promise((r) => srv.server.close(r));
  }
});
