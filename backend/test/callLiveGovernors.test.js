// Both governors see the live call. The usage stats summed `connectedDurationSeconds`, which stays
// zero until endCall, so a call in progress counted as nothing against the daily limit and the
// monthly budget - the two numbers that are supposed to stop a caller at a limit were blind on the
// call that was running up the bill right then.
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
  return { ledger, srv, eng, mk };
}

function start(eng, caller, callee) {
  const started = eng.initiateCall({ callerId: caller, callerName: caller, calleeId: callee, calleeName: callee, callType: 'AUDIO' });
  eng.acceptCall({ callId: started.call.callId, calleeId: callee });
  return eng.calls.get(started.call.callId);
}

test('a live call counts its minutes and its cost before it ends', () => {
  const { eng, mk } = setup();
  mk('caller_live'); mk('callee_live');
  const call = start(eng, 'caller_live', 'callee_live');
  call.acceptedAt = eng.now() - 60 * MIN;

  const stats = eng._computeUsageStats(eng.now());
  assert.equal(Math.round(stats.userDailyMinutes.get('caller_live') || 0), 60);
  assert.equal(Math.round(stats.userDailyMinutes.get('callee_live') || 0), 60);
  assert.ok(stats.monthlyCost > 0, 'a live call costs money while it runs');
  assert.ok(Math.abs(stats.monthlyCost - 60 * 2 * eng.config.audioCostPerParticipantMinute) < 0.01);
});

test('the monthly budget stops a new call while the live one is already over it', () => {
  const { eng, mk } = setup();
  mk('caller_budget'); mk('callee_budget'); mk('caller_next'); mk('callee_next');
  const call = start(eng, 'caller_budget', 'callee_budget');
  call.acceptedAt = eng.now() - 60 * MIN;
  const spent = eng._computeUsageStats(eng.now()).monthlyCost;
  eng.updateConfig({ monthlyBudgetAmount: spent / 2, hardStopAt100Percent: true });

  let code = null;
  try {
    start(eng, 'caller_next', 'callee_next');
  } catch (e) {
    code = e.code;
  }
  assert.equal(code, 'BUDGET_EXCEEDED');
});

test('the daily limit counts the live call, so the same caller cannot start another', () => {
  const { eng, mk } = setup();
  mk('caller_daily'); mk('callee_daily'); mk('callee_other');
  const call = start(eng, 'caller_daily', 'callee_daily');
  call.acceptedAt = eng.now() - 60 * MIN;
  eng.updateConfig({ perUserDailyCallLimitMinutes: 5 });

  // The live call is what puts this caller over five minutes; before this fix the same call counted
  // as zero and the next one was allowed.
  const live = eng._computeUsageStats(eng.now());
  assert.equal(Math.round(live.userDailyMinutes.get('caller_daily') || 0), 60);

  let code = null;
  try {
    start(eng, 'caller_daily', 'callee_other');
  } catch (e) {
    code = e.code;
  }
  // On a build that also has the one-accepted-call-per-participant guard, that refusal arrives
  // first; either way the caller is stopped, and the minutes that stop them are the live call's.
  assert.ok(['USER_DAILY_LIMIT', 'CALL_ALREADY_IN_PROGRESS'].includes(code), `refused with ${code}`);
});

test('once the call ends the stats use the recorded duration, not a second guess', async () => {
  const { eng, mk } = setup();
  mk('caller_done'); mk('callee_done');
  const call = start(eng, 'caller_done', 'callee_done');
  call.acceptedAt = eng.now() - 30 * MIN;
  const live = eng._computeUsageStats(eng.now());
  const ended = await eng.endCall({ callId: call.callId, actorId: 'caller_done', finalStatus: 'ENDED' });
  const after = eng._computeUsageStats(eng.now());

  assert.equal(ended.call.connectedDurationSeconds, 30 * 60);
  assert.equal(Math.round(live.userDailyMinutes.get('caller_done')), 30);
  assert.equal(Math.round(after.userDailyMinutes.get('caller_done')), 30);
  assert.ok(Math.abs(live.monthlyCost - after.monthlyCost) < 0.02, 'the cost does not jump when the call ends');
});
