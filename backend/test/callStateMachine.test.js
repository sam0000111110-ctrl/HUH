import test from 'node:test';
import assert from 'node:assert/strict';
import { CALL_EVENT, CallStateSweeper, isLegal, nextStatus } from '../src/callStateMachine.js';
import { CALL_STATUS } from '../src/callEngine.js';
import { defaultCallReliabilityConfig } from '../src/callReliability.js';

function enabledConfig() {
  const config = defaultCallReliabilityConfig();
  config.flags.stateMachine = true;
  return config;
}

test('legal transitions are the only moves', () => {
  assert.equal(nextStatus(CALL_STATUS.DIALING, CALL_EVENT.ACCEPT), CALL_STATUS.ACTIVE);
  assert.equal(nextStatus(CALL_STATUS.DIALING, CALL_EVENT.REJECT), CALL_STATUS.REJECTED);
  assert.equal(nextStatus(CALL_STATUS.DIALING, CALL_EVENT.CANCEL), CALL_STATUS.CANCELLED);
  assert.equal(nextStatus(CALL_STATUS.ACTIVE, CALL_EVENT.PEER_LEFT), CALL_STATUS.RECONNECTING);
  assert.equal(nextStatus(CALL_STATUS.RECONNECTING, CALL_EVENT.PEER_REJOINED), CALL_STATUS.ACTIVE);
  assert.equal(nextStatus(CALL_STATUS.RECONNECTING, CALL_EVENT.END), CALL_STATUS.ENDED);
});

test('a finished call never moves again, so a late webhook is harmless', () => {
  for (const status of [CALL_STATUS.ENDED, CALL_STATUS.REJECTED, CALL_STATUS.CANCELLED, CALL_STATUS.MISSED, CALL_STATUS.FAILED]) {
    assert.equal(nextStatus(status, CALL_EVENT.ACCEPT), null);
    assert.equal(nextStatus(status, CALL_EVENT.PEER_LEFT), null);
    assert.equal(isLegal(status, CALL_EVENT.END), false);
  }
  assert.equal(nextStatus('NOT_A_STATUS', CALL_EVENT.END), null);
  assert.equal(nextStatus(CALL_STATUS.ACTIVE, 'NOT_AN_EVENT'), null);
});

test('the sweeper does nothing while the flag is off', () => {
  const sweeper = new CallStateSweeper({ config: defaultCallReliabilityConfig(), now: () => 0 });
  sweeper.heartbeat('c1', 0);
  const actions = sweeper.sweep({ calls: [{ callId: 'c1', status: CALL_STATUS.ACTIVE, acceptedAt: 0 }], atMs: 10_000_000 });
  assert.deepEqual(actions, []);
});

test('a call with no heartbeat past the zombie timeout is ended', () => {
  const config = enabledConfig();
  config.stateMachine.zombieTimeoutMs = 60_000;
  const sweeper = new CallStateSweeper({ config, now: () => 0 });
  const calls = [{ callId: 'c1', status: CALL_STATUS.ACTIVE, acceptedAt: 1000 }];
  assert.deepEqual(sweeper.sweep({ calls, atMs: 30_000 }), []);
  const actions = sweeper.sweep({ calls, atMs: 61_500 });
  assert.equal(actions.length, 1);
  assert.equal(actions[0].reason, 'ZOMBIE_CLEANUP');
  assert.equal(actions[0].action, 'END');
});

test('a fresh heartbeat keeps a long call alive', () => {
  const config = enabledConfig();
  config.stateMachine.zombieTimeoutMs = 60_000;
  const sweeper = new CallStateSweeper({ config, now: () => 0 });
  const calls = [{ callId: 'c1', status: CALL_STATUS.ACTIVE, acceptedAt: 0 }];
  sweeper.heartbeat('c1', 50_000);
  assert.deepEqual(sweeper.sweep({ calls, atMs: 100_000 }), []);
  assert.equal(sweeper.sweep({ calls, atMs: 111_000 }).length, 1);
});

test('a call stuck reconnecting past the rejoin window ends with REJOIN_TIMEOUT', () => {
  const config = enabledConfig();
  config.stateMachine.rejoinWindowMs = 30_000;
  const sweeper = new CallStateSweeper({ config, now: () => 0 });
  const reconnecting = [{ callId: 'c1', status: CALL_STATUS.RECONNECTING, acceptedAt: 0 }];
  assert.deepEqual(sweeper.sweep({ calls: reconnecting, atMs: 5000 }), []);
  const actions = sweeper.sweep({ calls: reconnecting, atMs: 36_000 });
  assert.equal(actions.length, 1);
  assert.equal(actions[0].reason, 'REJOIN_TIMEOUT');
  // A call that came back is not ended.
  sweeper.heartbeat('c1', 36_000);
  assert.deepEqual(sweeper.sweep({ calls: [{ callId: 'c1', status: CALL_STATUS.ACTIVE, acceptedAt: 0 }], atMs: 40_000 }), []);
});

test('terminal calls are forgotten so memory does not grow', () => {
  const sweeper = new CallStateSweeper({ config: enabledConfig(), now: () => 0 });
  sweeper.heartbeat('c1', 1000);
  sweeper.observe({ callId: 'c1', status: CALL_STATUS.RECONNECTING }, 1000);
  assert.equal(sweeper.lastHeartbeatMs.size, 1);
  sweeper.sweep({ calls: [{ callId: 'c1', status: CALL_STATUS.ENDED }], atMs: 2000 });
  assert.equal(sweeper.lastHeartbeatMs.size, 0);
  assert.equal(sweeper.reconnectingSinceMs.size, 0);
});

test('a dialing call is never swept as a zombie', () => {
  const config = enabledConfig();
  config.stateMachine.zombieTimeoutMs = 10_000;
  const sweeper = new CallStateSweeper({ config, now: () => 0 });
  const calls = [{ callId: 'c1', status: CALL_STATUS.DIALING, acceptedAt: null }];
  assert.deepEqual(sweeper.sweep({ calls, atMs: 500_000 }), []);
});
