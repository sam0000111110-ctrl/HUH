// One side of a call going quiet while the other is still there.
//
// A dead device never sends a leave signal, so nothing on the client can end the call and the
// server has to. The heartbeat already arrives per call; these tests pin the per-participant
// decision, the end reason, and the fact that billing stops at the silence mark rather than at
// the sweep that noticed it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const SILENCE_MS = 120_000;

function boot({ flagOn = true, coinsPerMinute = 10 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'huh-silence-'));
  const ledger = new MemoryLedgerStore({ nowProvider: () => Date.now() });
  for (const uid of ['caller_1', 'callee_1']) {
    const { user } = ledger._ensureUserSync({ uid });
    user.ageVerified = true;
    user.ageVerificationStatus = 'VERIFIED';
    ledger._ensureUserSync({ uid }).wallet.pointsBalance = 1_000;
  }
  const env = {
    NODE_ENV: 'test',
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    FIRST_PURCHASE_BONUS_PERCENT: '0',
    RANK_GIFT_DISCOUNT_ENABLED: 'false',
    PAYOUT_SETTLEMENT_HOLD_HOURS: '0',
    DATA_FILE: path.join(dir, 'calls.json')
  };
  if (flagOn) env.CALL_RELIABILITY_STATE_MACHINE = 'true';
  const srv = createCallServer({ env, ledger });
  if (coinsPerMinute > 0) srv.callEngine.coinsPerMinute = coinsPerMinute;
  return { srv, ledger };
}

function connectedCall(srv, { acceptedSecondsAgo = 200 } = {}) {
  const started = srv.callEngine.initiateCall({
    callerId: 'caller_1',
    callerName: 'Caller',
    calleeId: 'callee_1',
    calleeName: 'Callee',
    callType: 'AUDIO'
  });
  const callId = started.call.callId;
  srv.callEngine.acceptCall({ callId, calleeId: 'callee_1' });
  const call = srv.callEngine.calls.get(callId);
  call.acceptedAt = srv.callEngine.now() - acceptedSecondsAgo * 1000;
  return call;
}

test('flag off: a heartbeat is not recorded and no participant is ever ended', async () => {
  const { srv } = boot({ flagOn: false });
  const call = connectedCall(srv);
  srv.callStateSweeper.heartbeat(call.callId, 'caller_1');
  assert.equal(srv.callStateSweeper.lastHeartbeatMs.size, 0, 'nothing recorded with the flag off');
  assert.equal(srv.callStateSweeper.participantHeartbeatsMs.size, 0);

  const result = await srv.runSweeperTick();
  assert.deepEqual(result.closedCalls, []);
  assert.equal(call.status, 'ACTIVE');
});

test('119 seconds of silence on one side is not enough', async () => {
  const { srv } = boot();
  const call = connectedCall(srv);
  const now = srv.callEngine.now();
  srv.callStateSweeper.heartbeat(call.callId, 'callee_1', now - 119_000);
  srv.callStateSweeper.heartbeat(call.callId, 'caller_1', now - 1_000);

  const result = await srv.runSweeperTick();
  assert.deepEqual(result.closedCalls, []);
  assert.equal(call.status, 'ACTIVE');
});

test('121 seconds of silence on the callee ends the call, and the caller pays only up to the mark', async () => {
  const { srv, ledger } = boot();
  const call = connectedCall(srv, { acceptedSecondsAgo: 300 });
  const now = srv.callEngine.now();
  const lastCalleeBeat = now - 121_000;
  srv.callStateSweeper.heartbeat(call.callId, 'callee_1', lastCalleeBeat);
  srv.callStateSweeper.heartbeat(call.callId, 'caller_1', now - 1_000);

  // closedCalls only reports what the stale-call sweep closed; the state-machine sweep ends
  // its own calls and is asserted through the call record.
  await srv.runSweeperTick();

  assert.equal(call.status, 'ENDED');
  assert.equal(call.failureReason, 'PARTICIPANT_SILENT');
  const expectedMark = lastCalleeBeat + SILENCE_MS;
  assert.equal(call.endedAt, expectedMark, 'the end is timestamped at the silence mark, not at the sweep');
  assert.ok(now - call.endedAt > 0, 'the sweep ran after the mark');

  // 300 s of accepted time, silence became decisive at 241 s in, so four minutes are payable.
  const expectedMinutes = Math.floor((expectedMark - call.acceptedAt) / 60_000);
  assert.equal(expectedMinutes, 4);
  assert.equal(call.billedMinutes, expectedMinutes);
  const charges = ledger.ledger.filter((e) => e.entryType === 'CALL_MINUTE_CHARGE' && e.uid === 'caller_1');
  assert.equal(charges.length, expectedMinutes, 'no minute after the mark is charged');
});

test('121 seconds of silence on the caller ends the call the same way', async () => {
  const { srv, ledger } = boot();
  const call = connectedCall(srv, { acceptedSecondsAgo: 300 });
  const now = srv.callEngine.now();
  const lastCallerBeat = now - 121_000;
  srv.callStateSweeper.heartbeat(call.callId, 'caller_1', lastCallerBeat);
  srv.callStateSweeper.heartbeat(call.callId, 'callee_1', now - 1_000);

  await srv.runSweeperTick();

  assert.equal(call.status, 'ENDED');
  assert.equal(call.failureReason, 'PARTICIPANT_SILENT');
  assert.equal(call.endedAt, lastCallerBeat + SILENCE_MS);
  const charges = ledger.ledger.filter((e) => e.entryType === 'CALL_MINUTE_CHARGE' && e.uid === 'caller_1');
  assert.equal(charges.length, Math.floor((call.endedAt - call.acceptedAt) / 60_000));
});

test('a call where both sides keep beating is untouched', async () => {
  const { srv } = boot();
  const call = connectedCall(srv);
  const now = srv.callEngine.now();
  srv.callStateSweeper.heartbeat(call.callId, 'caller_1', now - 2_000);
  srv.callStateSweeper.heartbeat(call.callId, 'callee_1', now - 3_000);

  const result = await srv.runSweeperTick();
  assert.deepEqual(result.closedCalls, []);
  assert.equal(call.status, 'ACTIVE');
});

test('a participant who never sent a beat is not treated as silent', async () => {
  const { srv } = boot();
  const call = connectedCall(srv, { acceptedSecondsAgo: 200 });
  const now = srv.callEngine.now();
  // Only the caller has ever beaten: the callee may still be joining, and the dialing and
  // zombie timers own that case.
  srv.callStateSweeper.heartbeat(call.callId, 'caller_1', now - 1_000);

  const result = await srv.runSweeperTick();
  assert.deepEqual(result.closedCalls, []);
  assert.equal(call.status, 'ACTIVE');
});
