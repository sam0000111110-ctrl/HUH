// P4-1: nothing ended an abandoned ACTIVE call under the flags as shipped.
//
// The zombie and silence sweeps live in CallStateSweeper behind CALL_RELIABILITY_STATE_MACHINE,
// which ships off, and the client only sends a heartbeat when that same flag is on. sweepStaleCalls
// ended an ACTIVE call only at maxCallDurationMinutes, which the owner may set to 0 - no cap at all.
// So when both parties vanished and the LiveKit webhook was late or lost, tickBilling kept charging
// every minute until the balance ran out.
//
// The stop added here asks the provider who is in the room. It needs no flag, no client heartbeat and
// no webhook. These tests pin: the call is ended with the flag off; it is ended at the last moment
// the server had evidence rather than at the sweep; a room with a participant in it is never ended;
// a provider that cannot answer is never treated as an empty room; and one empty answer is not
// enough, because a full reconnection looks like an empty room for a moment.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { LiveKitRoomClient } from '../src/livekitJwt.js';

const QUIET_MS = 120_000;
const PROBE_MS = 60_000;

/** A server whose provider answers the presence probe with whatever this fake is told. */
function boot({ participants = [], presence = null, fail = false, quietMs = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'huh-abandoned-'));
  const ledger = new MemoryLedgerStore({ nowProvider: () => Date.now() });
  for (const uid of ['caller_1', 'callee_1']) {
    const { user } = ledger._ensureUserSync({ uid });
    user.ageVerified = true;
    user.ageVerificationStatus = 'VERIFIED';
    ledger._ensureUserSync({ uid }).wallet.pointsBalance = 1_000;
  }
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), body: init?.body || null, auth: init?.headers?.Authorization || null });
    if (fail) return { ok: false, status: 503, text: async () => 'provider down', json: async () => ({}) };
    const answer = typeof presence === 'function' ? presence() : participants;
    return { ok: true, status: 200, json: async () => ({ participants: answer }) };
  };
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
  // Deliberately no CALL_RELIABILITY_STATE_MACHINE: this is the shipped configuration.
  if (quietMs != null) env.CALL_ABANDONED_QUIET_MS = String(quietMs);
  const srv = createCallServer({ env, ledger, fetchImpl });
  srv.callEngine.coinsPerMinute = 10;
  return { srv, ledger, calls };
}

function connectedCall(srv, { acceptedSecondsAgo = 400 } = {}) {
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
  // Nobody has been seen in the room since it started: the heartbeat is off and no webhook came.
  call.lastServerObservationAt = null;
  return call;
}

test('shipped flags: an ACTIVE call nobody is in is ended and billing stops there', async () => {
  const { srv } = boot({ participants: [] });
  const call = connectedCall(srv, { acceptedSecondsAgo: 400 });
  const acceptedAt = call.acceptedAt;

  // Two sweeps, one probe interval apart: the first asks and gets "nobody", the second confirms.
  let clock = srv.callEngine.now();
  srv.callEngine.now = () => clock;
  const first = await srv.callEngine.sweepStaleCalls();
  assert.deepEqual(first.map((c) => c.callId), [], 'one empty answer is not enough to end a call');
  assert.equal(srv.callEngine.calls.get(call.callId).status, 'ACTIVE');

  clock += PROBE_MS + 1000;
  const later = clock;
  const second = await srv.callEngine.sweepStaleCalls();
  assert.equal(second.length, 1, 'the second empty answer ends the call');
  const ended = second[0];
  assert.equal(ended.status, 'ENDED');
  assert.equal(ended.failureReason, 'ABANDONED_NO_PARTICIPANTS');
  // Billed up to the last moment the server had evidence, not up to the sweep that noticed.
  assert.equal(ended.endedAt, acceptedAt, 'the call is recorded as ending when the evidence did');

  const callNow = srv.callEngine.calls.get(call.callId);
  assert.equal(callNow.status, 'ENDED');
  // A call ended at acceptedAt has no billable minutes left, so the sweep that follows charges none.
  const charges = srv.callEngine.tickBilling({ nowMs: later + 600_000 });
  assert.deepEqual(charges, [], 'no minute is charged after the call ended');
});

test('the abandoned end is what stops the meter, with the duration cap switched off', async () => {
  // maxCallDurationMinutes 0 is the owner's own setting (no cap). It must not be the only thing
  // between a dead call and an empty balance.
  const { srv } = boot({ participants: [] });
  srv.callEngine.updateConfig({ maxCallDurationMinutes: 0 });
  assert.equal(srv.callEngine.callDurationLimit().enabled, false, 'the cap really is off in this test');

  const call = connectedCall(srv, { acceptedSecondsAgo: 1_800 });
  let clock = srv.callEngine.now();
  srv.callEngine.now = () => clock;
  await srv.callEngine.sweepStaleCalls();
  clock += PROBE_MS + 1000;
  const closed = await srv.callEngine.sweepStaleCalls();
  assert.equal(closed.length, 1);
  assert.equal(closed[0].failureReason, 'ABANDONED_NO_PARTICIPANTS');
  assert.equal(srv.callEngine.calls.get(call.callId).status, 'ENDED');
});

test('a room the provider says has a participant in it is never ended', async () => {
  const { srv } = boot({ participants: [{ identity: 'caller_1', state: 'ACTIVE' }] });
  const call = connectedCall(srv);
  let clock = srv.callEngine.now();
  srv.callEngine.now = () => clock;
  for (let i = 0; i < 4; i += 1) {
    const closed = await srv.callEngine.sweepStaleCalls();
    assert.deepEqual(closed.map((c) => c.callId), [], 'a call someone is on is left alone');
    clock += PROBE_MS + 1000;
  }
  const still = srv.callEngine.calls.get(call.callId);
  assert.equal(still.status, 'ACTIVE');
  // The provider's answer is server evidence, so the clock the reconnect path bills against moved.
  assert.ok(Number(still.lastServerObservationAt) > 0);
});

test('a provider that cannot answer is not an empty room', async () => {
  const { srv } = boot({ fail: true });
  const call = connectedCall(srv);
  let clock = srv.callEngine.now();
  srv.callEngine.now = () => clock;
  for (let i = 0; i < 5; i += 1) {
    const closed = await srv.callEngine.sweepStaleCalls();
    assert.deepEqual(closed.map((c) => c.callId), [], 'an unreachable provider ends nothing');
    clock += PROBE_MS + 1000;
  }
  assert.equal(srv.callEngine.calls.get(call.callId).status, 'ACTIVE');
});

test('no probe at all when no provider presence reader is wired', async () => {
  const { srv } = boot({ participants: [] });
  srv.callEngine.roomPresence = null;
  const call = connectedCall(srv);
  let clock = srv.callEngine.now();
  srv.callEngine.now = () => clock;
  for (let i = 0; i < 3; i += 1) {
    await srv.callEngine.sweepStaleCalls();
    clock += PROBE_MS + 1000;
  }
  assert.equal(srv.callEngine.calls.get(call.callId).status, 'ACTIVE');
});

test('a call that is quiet for less than the window is not even asked about', async () => {
  const { srv, calls } = boot({ participants: [] });
  const call = connectedCall(srv, { acceptedSecondsAgo: 30 });
  assert.ok(QUIET_MS > 30_000);
  await srv.callEngine.sweepStaleCalls();
  assert.equal(calls.length, 0, 'no provider call for a call that is not quiet yet');
  assert.equal(srv.callEngine.calls.get(call.callId).status, 'ACTIVE');
});

test('the provider is asked for the room the call owns, with a room-admin token', async () => {
  const { srv, calls } = boot({ participants: [] });
  const call = connectedCall(srv);
  await srv.callEngine.sweepStaleCalls();
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/twirp\/livekit\.RoomService\/ListParticipants$/);
  assert.deepEqual(JSON.parse(calls[0].body), { room: call.roomName });
  assert.match(String(calls[0].auth), /^Bearer /);
});

test('LiveKitRoomClient.listParticipants: an unknown room is empty, a broken provider is not', async () => {
  const asked = [];
  const client = new LiveKitRoomClient({
    livekitUrl: 'wss://livekit.test.invalid',
    apiKey: 'k',
    apiSecret: 's',
    fetchImpl: async (url, init) => {
      asked.push({ url: String(url), body: JSON.parse(init.body) });
      return { ok: true, status: 200, json: async () => ({ participants: [{ identity: 'u1', state: 'ACTIVE' }] }) };
    }
  });
  const present = await client.listParticipants('room-1');
  assert.deepEqual(present, { ok: true, participants: [{ identity: 'u1', state: 'ACTIVE' }] });
  assert.match(asked[0].url, /ListParticipants$/);
  assert.deepEqual(asked[0].body, { room: 'room-1' });

  const missing = new LiveKitRoomClient({
    livekitUrl: 'wss://livekit.test.invalid',
    apiKey: 'k',
    apiSecret: 's',
    fetchImpl: async () => ({ ok: false, status: 404, text: async () => 'not found' })
  });
  assert.deepEqual(await missing.listParticipants('room-1'), { ok: true, participants: [], roomMissing: true });

  const down = new LiveKitRoomClient({
    livekitUrl: 'wss://livekit.test.invalid',
    apiKey: 'k',
    apiSecret: 's',
    fetchImpl: async () => ({ ok: false, status: 503, text: async () => 'down' })
  });
  const answer = await down.listParticipants('room-1');
  assert.equal(answer.ok, false, 'a provider that cannot answer is not an empty room');
  assert.equal(answer.status, 503);

  const unconfigured = new LiveKitRoomClient({ livekitUrl: '', apiKey: '', apiSecret: '' });
  assert.equal((await unconfigured.listParticipants('room-1')).ok, false);
});
