import test from 'node:test';
import assert from 'node:assert/strict';
import { AuthoritativeCallEngine, CALL_STATUS, CALL_TYPES } from '../src/callEngine.js';
import { RingRetryScheduler } from '../src/ringRetry.js';

function fakeTimers() {
  const queue = new Map();
  let nextId = 1;
  return {
    setTimeout(fn, _ms) {
      const id = nextId++;
      queue.set(id, fn);
      return id;
    },
    clearTimeout(id) {
      queue.delete(id);
    },
    async fireAll() {
      // Fire once per pending timer, like a clock tick.
      const entries = Array.from(queue.entries());
      queue.clear();
      for (const [, fn] of entries) {
        await fn();
      }
      return entries.length;
    },
    pendingCount() {
      return queue.size;
    }
  };
}

function setup({ maxAttempts = 3 } = {}) {
  const engine = new AuthoritativeCallEngine({
    livekitUrl: 'wss://test.livekit.local',
    apiKey: 'k',
    apiSecret: 'lk_secret_super_strong_test',
    roomCloser: async () => ({ ok: true })
  });
  const call = engine.initiateCall({
    callerId: 'user_a',
    callerName: 'A',
    calleeId: 'user_b',
    calleeName: 'B',
    callType: CALL_TYPES.AUDIO
  }).call;
  const sent = [];
  const push = { notifyIncomingCall: async ({ call: c }) => { sent.push(c.callId); } };
  const timers = fakeTimers();
  const scheduler = new RingRetryScheduler({ engine, push, maxAttempts, intervalMs: 5000, timers });
  return { engine, call, sent, timers, scheduler };
}

test('retries are off when the budget is zero', async () => {
  const { call, sent, timers, scheduler } = setup({ maxAttempts: 0 });
  assert.equal(scheduler.start(call.callId), false);
  assert.equal(timers.pendingCount(), 0);
  assert.deepEqual(sent, []);
});

test('a ring that is not acknowledged is re-sent up to the attempt budget', async () => {
  const { call, sent, timers, scheduler } = setup({ maxAttempts: 3 });
  assert.equal(scheduler.start(call.callId), true);

  await timers.fireAll();
  await timers.fireAll();
  await timers.fireAll();

  assert.equal(sent.length, 3);
  assert.equal(timers.pendingCount(), 0);
});

test('an acknowledged ring stops the retries immediately', async () => {
  const { engine, call, sent, timers, scheduler } = setup({ maxAttempts: 3 });
  scheduler.start(call.callId);

  engine.ackRing({ callId: call.callId, actorId: 'user_b' });
  await timers.fireAll();

  assert.deepEqual(sent, []);
  assert.equal(timers.pendingCount(), 0);
});

test('a call that stops ringing stops the retries', async () => {
  const { engine, call, sent, timers, scheduler } = setup({ maxAttempts: 3 });
  scheduler.start(call.callId);

  await engine.endCall({ callId: call.callId, actorId: 'user_b', finalStatus: CALL_STATUS.REJECTED });
  await timers.fireAll();

  assert.deepEqual(sent, []);
});

test('a push failure does not stop the next attempt', async () => {
  const { engine, call, timers } = setup({ maxAttempts: 2 });
  let calls = 0;
  const scheduler = new RingRetryScheduler({
    engine,
    push: { notifyIncomingCall: async () => { calls += 1; throw new Error('fcm down'); } },
    maxAttempts: 2,
    intervalMs: 5000,
    timers
  });
  scheduler.start(call.callId);
  await timers.fireAll();
  await timers.fireAll();
  assert.equal(calls, 2);
});

test('stopping every retry leaves nothing scheduled', async () => {
  const { call, timers, scheduler } = setup({ maxAttempts: 3 });
  scheduler.start(call.callId);
  scheduler.stopAll();
  assert.equal(timers.pendingCount(), 0);
});

test('the same call is never scheduled twice', async () => {
  const { call, timers, scheduler } = setup({ maxAttempts: 3 });
  assert.equal(scheduler.start(call.callId), true);
  assert.equal(scheduler.start(call.callId), false);
  assert.equal(timers.pendingCount(), 1);
});

test('each retry tells the push which attempt it is', async () => {
  const { engine, call, timers } = setup({ maxAttempts: 3 });
  const attempts = [];
  const scheduler = new RingRetryScheduler({
    engine,
    push: { notifyIncomingCall: async ({ attempt }) => { attempts.push(attempt); } },
    maxAttempts: 3,
    intervalMs: 5000,
    timers
  });
  scheduler.start(call.callId);
  await timers.fireAll();
  await timers.fireAll();
  await timers.fireAll();
  assert.deepEqual(attempts, [1, 2, 3]);
});
