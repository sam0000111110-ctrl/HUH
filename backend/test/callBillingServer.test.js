// The last minute of a call: a call that ends before its per-call timer fires still pays for the
// minutes it fully used, and never pays twice.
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
  COINS_PER_MINUTE: '10',
  FIRST_PURCHASE_BONUS_PERCENT: '0',
  RANK_GIFT_DISCOUNT_ENABLED: 'false',
  DATA_FILE: dataFile
});

function boot(dataFile) {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000 });
  for (const uid of ['caller_1', 'callee_1']) {
    const { user } = ledger._ensureUserSync({ uid });
    user.ageVerified = true;
    user.ageVerificationStatus = 'VERIFIED';
    ledger._ensureUserSync({ uid }).wallet.pointsBalance = 1_000;
  }
  const srv = createCallServer({ env: env(dataFile), ledger });
  return { srv, ledger };
}

test('a call that ends before its timer fires still pays for the minutes it used, once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'huh-bill-'));
  const { srv, ledger } = boot(path.join(dir, 'calls.json'));
  try {
    const started = srv.callEngine.initiateCall({
      callerId: 'caller_1',
      callerName: 'Caller',
      calleeId: 'callee_1',
      calleeName: 'Callee',
      callType: 'AUDIO'
    });
    const callId = started.call.callId;
    srv.callEngine.acceptCall({ callId, calleeId: 'callee_1' });

    // Pretend two and a half minutes passed and the call has just ended, before any timer fired.
    const call = srv.callEngine.calls.get(callId);
    call.acceptedAt = srv.callEngine.now() - 150_000;
    call.status = 'ENDED';
    call.finalized = true;
    call.endedAt = call.acceptedAt + 150_000;

    const result = await srv.billEndedCallMinutes();
    assert.equal(result.charged, 2, 'two full minutes charged');

    const again = await srv.billEndedCallMinutes();
    assert.equal(again.charged, 0, 'a second pass charges nothing');

    const charges = ledger.ledger.filter((e) => e.entryType === 'CALL_MINUTE_CHARGE' && e.uid === 'caller_1');
    assert.equal(charges.length, 2, 'two ledger entries, no double charge');
    assert.equal(call.billedMinutes, 2);
  } finally {
    srv.server.close();
  }
});

test('a live call is charged by its own timer only, and the backstop leaves it alone', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'huh-bill2-'));
  const { srv, ledger } = boot(path.join(dir, 'calls.json'));
  try {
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
    call.acceptedAt = srv.callEngine.now() - 70_000; // one minute due, 10 s inside its window

    const backstop = await srv.billActiveCallMinutes({ minOverdueMs: 90_000 });
    assert.equal(backstop.charged, 0, 'the backstop does not take a minute the timer owns');

    const timerPath = await srv.billActiveCallMinutes({ callId });
    assert.equal(timerPath.charged, 1, 'the per-call path charges it');

    const again = await srv.billActiveCallMinutes({ callId });
    assert.equal(again.charged, 0, 'and only once');
    const charges = ledger.ledger.filter((e) => e.entryType === 'CALL_MINUTE_CHARGE');
    assert.equal(charges.length, 1);
  } finally {
    srv.server.close();
  }
});

test('an ended minute survives a ledger outage past ten minutes and restart', async (t) => {
  const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'huh-retry-')), 'calls.json');
  let now = Date.UTC(2026, 11, 12, 18);
  const { ledger } = boot(dbFile);
  const make = () => createCallServer({ env: env(dbFile), ledger, nowProvider: () => now });
  const first = make();
  await first.getCallStore();
  const { call: { callId } } = first.callEngine.initiateCall({ callerId: 'caller_1', calleeId: 'callee_1', callType: 'AUDIO' });
  first.callEngine.acceptCall({ callId, calleeId: 'callee_1' });
  const c = first.callEngine.calls.get(callId);
  now += 120_000;
  Object.assign(c, { status: 'ENDED', finalized: true, endedAt: now });
  await first.persistCallMutation({ calls: [c] });
  const spend = ledger.spendCoins.bind(ledger);
  const warn = t.mock.method(console, 'warn', () => {});
  ledger.spendCoins = async () => { throw Object.assign(new Error('synthetic connection outage'), { code: '08006' }); };
  const failed = await first.billEndedCallMinutes();
  assert.equal(failed.charged, 0);
  now += 20 * 60_000;
  ledger.spendCoins = spend;
  const after = make();
  try {
    await after.getCallStore();
    assert.equal((await after.billEndedCallMinutes()).charged, 2, 'the expired lookback cannot drop known unbilled minutes');
    assert.equal((await after.billEndedCallMinutes()).charged, 0, 'the retry leaves no second charge');
    assert.equal(ledger.ledger.filter((r) => r.entryType === 'CALL_MINUTE_CHARGE').length, 2);
    assert.ok(warn.mock.calls.some(({ arguments: [line] }) => JSON.parse(line).msg === 'ended_call_billing_failed'));
  } finally {
    first.server.close();
    after.server.close();
  }
});

test('a definitive wallet refusal does not become a delayed charge', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'huh-refusal-'));
  const { srv, ledger } = boot(path.join(dir, 'calls.json'));
  t.after(() => { srv.server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const { call: { callId } } = srv.callEngine.initiateCall({ callerId: 'caller_1', calleeId: 'callee_1', callType: 'AUDIO' });
  srv.callEngine.acceptCall({ callId, calleeId: 'callee_1' });
  const c = srv.callEngine.calls.get(callId);
  c.acceptedAt = srv.callEngine.now() - 60_100;
  Object.assign(c, { status: 'ENDED', finalized: true, endedAt: srv.callEngine.now() });
  const wallet = ledger.wallets.get('caller_1');
  wallet.pointsBalance = 0;
  assert.equal((await srv.billEndedCallMinutes()).charged, 0);
  wallet.pointsBalance = 100;
  assert.equal((await srv.billEndedCallMinutes()).charged, 0);
  assert.equal(wallet.pointsBalance, 100);
});
