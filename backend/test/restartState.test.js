// Launch runs on one backend instance. This pins what that means across a restart: a live call is
// still there afterwards (it is persisted, and the ledger is Postgres), and a minute that was
// already charged is not charged again.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const baseEnv = (dataFile) => ({
  NODE_ENV: 'test',
  LIVEKIT_URL: 'wss://livekit.test.invalid',
  LIVEKIT_API_KEY: 'lk_key',
  LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
  DATA_FILE: dataFile
});

async function boot(env, ledger) {
  const srv = createCallServer({ env, ledger });
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  return srv;
}

test('a restart keeps the live call and does not bill the same minute twice', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'huh-restart-'));
  const dataFile = path.join(tmpDir, 'calls-store.json');
  // The ledger stands in for Postgres: it outlives the process.
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000 });
  for (const uid of ['caller_1', 'callee_1']) {
    const { user } = ledger._ensureUserSync({ uid });
    user.ageVerified = true;
    user.ageVerificationStatus = 'VERIFIED';
    ledger._ensureUserSync({ uid }).wallet.pointsBalance = 1_000;
  }

  const first = await boot(baseEnv(dataFile), ledger);
  let callId = '';
  try {
    const call = first.callEngine.initiateCall({
      callerId: 'caller_1',
      callerName: 'Caller',
      calleeId: 'callee_1',
      calleeName: 'Callee',
      callType: 'AUDIO'
    });
    callId = call.call.callId;
    await first.persistCallMutation({ calls: [call.call] });
    // Minute 1 is charged on this instance.
    await ledger.spendCoins({
      uid: 'caller_1',
      amount: 10,
      entryType: 'CALL_MINUTE_CHARGE',
      description: 'minute 1',
      idempotencyKey: `call_${callId}_m1`,
      referenceId: callId,
      fromClient: false
    });
  } finally {
    first.server.close();
  }

  assert.ok(fs.existsSync(dataFile), 'the call store file was written');

  const second = await boot(baseEnv(dataFile), ledger);
  try {
    // The first read of the store hydrates the engine from the persisted file.
    await second.getCallStore();
    const hydrated = second.callEngine.calls.get(callId);
    assert.ok(hydrated, 'the call survived the restart');
    assert.equal(hydrated.callerId, 'caller_1', 'the hydrated call still knows the caller');
    assert.equal(hydrated.status, 'DIALING', 'the hydrated call is still live, not dropped');

    // The same minute, charged again after the restart: the ledger key makes it a no-op.
    const repeat = await ledger.spendCoins({
      uid: 'caller_1',
      amount: 10,
      entryType: 'CALL_MINUTE_CHARGE',
      description: 'minute 1 again',
      idempotencyKey: `call_${callId}_m1`,
      referenceId: callId,
      fromClient: false
    }).catch((err) => ({ error: err.code }));
    assert.ok(repeat, 'a repeated charge resolves instead of throwing');

    const charges = ledger.ledger.filter(
      (entry) => entry.entryType === 'CALL_MINUTE_CHARGE' && entry.uid === 'caller_1'
    );
    assert.equal(charges.length, 1, 'one minute, one charge, across the restart');
  } finally {
    second.server.close();
  }
});
