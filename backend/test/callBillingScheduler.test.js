// Billing must not fire 1,000 charges in the same second when 1,000 calls come due together.
// These tests pin the staggering, the concurrency cap, and the fact that a dead call's timer
// does not charge.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallBillingScheduler } from '../src/callBillingScheduler.js';

function fakeClock(startMs = 1_700_000_000_000) {
  let t = startMs;
  return { now: () => t, advance: (ms) => { t += ms; return t; }, set: (ms) => { t = ms; } };
}

// Captures timers instead of running them, so the test decides when each one fires.
function fakeTimers() {
  let nextId = 1;
  const pending = new Map();
  return {
    setTimeoutFn: (fn, delay) => {
      const id = nextId++;
      pending.set(id, { fn, delay, at: Date.now() + delay });
      return id;
    },
    clearTimeoutFn: (id) => pending.delete(id),
    pending,
    // Fire every armed timer in the order they were armed.
    fireAll() {
      const entries = [...pending.entries()];
      pending.clear();
      for (const [, entry] of entries) entry.fn();
    },
    delays: () => [...pending.values()].map((e) => e.delay)
  };
}

function engineWithCalls(calls) {
  return {
    coinsPerMinute: 10,
    calls: new Map(calls.map((c) => [c.callId, c])),
    tickBilling: () => []
  };
}

const activeCall = (callId, acceptedAt) => ({
  callId,
  callerId: 'caller',
  calleeId: 'callee',
  status: 'ACTIVE',
  acceptedAt,
  billedMinutes: 0
});

test('two calls that start together do not come due at the same instant', () => {
  const clock = fakeClock();
  const timers = fakeTimers();
  const engine = engineWithCalls([
    activeCall('call_a', clock.now()),
    activeCall('call_b', clock.now())
  ]);
  const scheduler = createCallBillingScheduler({
    callEngine: engine,
    billCallMinutes: async () => ({ charged: 1 }),
    now: clock.now,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    spreadMs: 20_000
  });

  scheduler.sync();
  const fires = scheduler.pendingFires();
  assert.equal(fires.length, 2, 'one timer per live call');
  assert.equal(fires[0].minuteIndex, 1, 'first charge is minute 1');
  const delays = fires.map((f) => f.fireAtMs);
  assert.notEqual(delays[0], delays[1], 'the two calls are staggered');

  // Both are inside the first minute boundary plus the spread window.
  for (const fire of fires) {
    const offset = fire.fireAtMs - clock.now();
    assert.ok(offset >= 60_000, `charge waits for the first full minute (got ${offset} ms)`);
    assert.ok(offset <= 60_000 + 20_000, `charge lands inside the spread window (got ${offset} ms)`);
  }
  scheduler.stop();
});

test('1,000 calls spread across the window instead of stacking on one instant', () => {
  const clock = fakeClock();
  const timers = fakeTimers();
  const calls = [];
  for (let i = 0; i < 1000; i += 1) calls.push(activeCall(`call_${i}`, clock.now()));
  const scheduler = createCallBillingScheduler({
    callEngine: engineWithCalls(calls),
    billCallMinutes: async () => ({ charged: 1 }),
    now: clock.now,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    spreadMs: 20_000
  });

  scheduler.sync();
  const fires = scheduler.pendingFires();
  assert.equal(fires.length, 1000, 'every live call is armed');
  const buckets = new Set(fires.map((f) => Math.floor((f.fireAtMs - clock.now()) / 1000)));
  // 20 one-second buckets; with 1,000 calls a random spread fills nearly all of them. A single
  // shared tick would put all 1,000 in one bucket.
  assert.ok(buckets.size >= 15, `charges spread over ${buckets.size} one-second buckets, expected >= 15`);
  scheduler.stop();
});

test('a timer charges its own call only, and re-arms for the next minute', async () => {
  const clock = fakeClock();
  const timers = fakeTimers();
  const call = activeCall('call_x', clock.now());
  const engine = engineWithCalls([call]);
  const billed = [];
  engine.tickBilling = ({ callId }) => {
    billed.push(callId);
    return [{ callId, callerId: 'caller', minuteIndex: 1, amount: 10 }];
  };
  const scheduler = createCallBillingScheduler({
    callEngine: engine,
    billCallMinutes: async ({ callId }) => {
      const charges = engine.tickBilling({ callId });
      call.billedMinutes = 1;
      return { charged: charges.length };
    },
    now: clock.now,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    spreadMs: 1000
  });

  scheduler.sync();
  timers.fireAll();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(billed, ['call_x'], 'only this call was charged');
  assert.equal(call.billedMinutes, 1);
  const next = scheduler.pendingFires();
  assert.equal(next.length, 1, 're-armed after the charge');
  assert.equal(next[0].minuteIndex, 2, 'next charge is minute 2');
  scheduler.stop();
});

test('no more than maxInFlight charges run at once', async () => {
  const clock = fakeClock();
  const timers = fakeTimers();
  const calls = [];
  for (let i = 0; i < 50; i += 1) calls.push(activeCall(`call_${i}`, clock.now()));
  let running = 0;
  let peak = 0;
  const releases = [];
  const scheduler = createCallBillingScheduler({
    callEngine: engineWithCalls(calls),
    billCallMinutes: async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => releases.push(resolve));
      running -= 1;
      return { charged: 1 };
    },
    now: clock.now,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    spreadMs: 1000,
    maxInFlight: 4
  });

  scheduler.sync();
  timers.fireAll();
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));

  assert.equal(peak, 4, `at most 4 charges in flight (saw ${peak})`);
  assert.equal(scheduler.stats().queued, 46, 'the rest wait in the queue');

  // Drain.
  while (releases.length > 0) {
    const pending = releases.splice(0, releases.length);
    for (const release of pending) release();
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(scheduler.stats().charged, 50);
  scheduler.stop();
});

test('an ended call is dropped from the timer set and never charged', async () => {
  const clock = fakeClock();
  const timers = fakeTimers();
  const call = activeCall('call_end', clock.now());
  const engine = engineWithCalls([call]);
  let charged = 0;
  const scheduler = createCallBillingScheduler({
    callEngine: engine,
    billCallMinutes: async () => { charged += 1; return { charged: 1 }; },
    now: clock.now,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    spreadMs: 1000
  });

  scheduler.sync();
  assert.equal(scheduler.pending(), 1);

  call.status = 'ENDED';
  call.finalized = true;
  scheduler.sync();
  assert.equal(scheduler.pending(), 0, 'the ended call has no timer');

  timers.fireAll();
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(charged, 0, 'nothing was charged for the ended call');
  scheduler.stop();
});
