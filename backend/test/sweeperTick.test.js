// The 15-second maintenance pass, driven directly instead of through a timer.
//
// It used to run inline in the module-level boot block, where the call settings it reads were not
// in scope: every tick threw ReferenceError into an empty catch, so unanswered calls were never
// closed and missed minutes were never charged. These tests call the same pass the timer calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const env = (dataFile) => ({
  NODE_ENV: 'test',
  LIVEKIT_URL: 'wss://livekit.test.invalid',
  LIVEKIT_API_KEY: 'lk_key',
  LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
  FIRST_PURCHASE_BONUS_PERCENT: '0',
  RANK_GIFT_DISCOUNT_ENABLED: 'false',
  DATA_FILE: dataFile
});

function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'huh-sweep-'));
  const ledger = new MemoryLedgerStore({ nowProvider: () => Date.now() });
  for (const uid of ['caller_1', 'callee_1']) {
    const { user } = ledger._ensureUserSync({ uid });
    user.ageVerified = true;
    user.ageVerificationStatus = 'VERIFIED';
    ledger._ensureUserSync({ uid }).wallet.pointsBalance = 1_000;
  }
  const srv = createCallServer({ env: env(path.join(dir, 'calls.json')), ledger });
  return { srv, ledger };
}

test('the maintenance pass is exposed and closes a call nobody answered', async () => {
  const { srv } = boot();
  assert.equal(typeof srv.runSweeperTick, 'function', 'the timer needs a pass it can actually call');

  const started = srv.callEngine.initiateCall({
    callerId: 'caller_1',
    callerName: 'Caller',
    calleeId: 'callee_1',
    calleeName: 'Callee',
    callType: 'AUDIO'
  });
  const call = srv.callEngine.calls.get(started.call.callId);
  // Past the 45 second ring timeout.
  call.initiatedAt = srv.callEngine.now() - 50_000;

  const result = await srv.runSweeperTick();

  assert.deepEqual(result.closedCalls, [call.callId]);
  assert.equal(call.status, 'MISSED');
  assert.equal(call.finalized, true);
});

test('the maintenance pass charges minutes a per-call timer missed', async () => {
  const { srv, ledger } = boot();
  const started = srv.callEngine.initiateCall({
    callerId: 'caller_1',
    callerName: 'Caller',
    calleeId: 'callee_1',
    calleeName: 'Callee',
    callType: 'AUDIO'
  });
  const callId = started.call.callId;
  srv.callEngine.acceptCall({ callId, calleeId: 'callee_1' });
  // Two hundred seconds in, with nothing billed yet: minute 1 is overdue by more than the 90 s
  // grace the backstop waits for, and minute 2 is not.
  srv.callEngine.calls.get(callId).acceptedAt = srv.callEngine.now() - 200_000;

  const result = await srv.runSweeperTick();

  assert.equal(result.chargedMinutes, 1);
  const charges = ledger.ledger.filter((e) => e.entryType === 'CALL_MINUTE_CHARGE' && e.uid === 'caller_1');
  assert.equal(charges.length, 1);
  assert.equal(charges[0].idempotencyKey, `call_${callId}_m1`);

  // A second pass must not charge the same minute again.
  const again = await srv.runSweeperTick();
  assert.equal(again.chargedMinutes, 0);
  assert.equal(ledger.ledger.filter((e) => e.entryType === 'CALL_MINUTE_CHARGE').length, 1);
});
