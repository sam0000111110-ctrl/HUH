// The cap lives in the meter. It used to live only in the 15-second sweeper that ends a call, so the
// charge and the cap were computed in two places and disagreed whenever the sweep was late: the probe
// billed 300 minutes on a call whose cap was 30, and the call log then said 1800s for a call that had
// billed 60 minutes - the same gap that made the monthly budget understate what was spent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const MIN = 60000;

function setup() {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000 });
  const srv = createCallServer({
    env: {
      NODE_ENV: 'test',
      LIVEKIT_URL: 'wss://livekit.test.invalid',
      LIVEKIT_API_KEY: 'lk_key',
      LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
      CALL_MINUTE_COINS: '10'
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

function start(eng, caller, callee) {
  const started = eng.initiateCall({ callerId: caller, callerName: caller, calleeId: callee, calleeName: callee, callType: 'AUDIO' });
  eng.acceptCall({ callId: started.call.callId, calleeId: callee });
  return eng.calls.get(started.call.callId);
}

test('the meter itself stops charging at the duration cap, with no sweep involved', async () => {
  const { srv, eng, mk, bal } = setup();
  mk('caller_over'); mk('callee_over');
  const call = start(eng, 'caller_over', 'callee_over');
  call.acceptedAt = eng.now() - 300 * MIN; // five hours on a 30-minute cap

  const before = bal('caller_over');
  const result = await srv.billActiveCallMinutes({ callId: call.callId });
  assert.equal(result.charged, 30, 'thirty minutes is the cap, not the five hours on the clock');
  assert.equal(before - bal('caller_over'), 300);
});

test('the cap the meter enforces is the configured one', async () => {
  const { srv, eng, mk } = setup();
  mk('caller_sixty'); mk('callee_sixty');
  eng.updateConfig({ maxCallDurationMinutes: 60 });
  const call = start(eng, 'caller_sixty', 'callee_sixty');
  call.acceptedAt = eng.now() - 90 * MIN;
  const result = await srv.billActiveCallMinutes({ callId: call.callId });
  assert.equal(result.charged, 60);
});

test('the call log carries the billed minutes next to the clamped duration', async () => {
  const { eng, mk } = setup();
  mk('caller_log'); mk('callee_log');
  const call = start(eng, 'caller_log', 'callee_log');
  call.acceptedAt = eng.now() - 300 * MIN;
  const charges = eng.tickBilling({ callId: call.callId });
  assert.equal(charges.length, 30, 'thirty charges, not three hundred');
  for (const charge of charges) eng.confirmBilled(charge.callId, charge.minuteIndex);
  assert.equal(eng.tickBilling({ callId: call.callId }).length, 0, 'nothing more comes due at the cap');
  await eng.endCall({ callId: call.callId, actorId: 'caller_log', finalStatus: 'ENDED' });

  const log = eng.callLogs.find((entry) => entry.callId === call.callId);
  assert.ok(log, 'the call log exists');
  assert.equal(log.connectedDurationSeconds, 1800, 'the duration is clamped to the cap');
  assert.equal(log.billedMinutes, 30, 'and the log says how many minutes were actually charged');
});
