// The monthly video cap is a money control, and the boundary day is where it decides whether a
// heavy user is cut off wrongly or gets minutes free. These cases sit on that edge.
//
// The store loads a session by updated_at, so a call accepted on the last day of a month and still
// running after midnight is loaded for the new month. The engine used to key the call on the month
// it was ACCEPTED in, so the minutes it used after midnight were counted against no month at all:
// the row was there and the monthly cap ignored it. The daily cap already counted by when minutes
// were used; the month now does the same.
//
// The clock is injected, so this is the boundary itself being tested, not a date in the past.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { AuthoritativeCallEngine, CALL_TYPES } from '../src/callEngine.js';

const NOV_30 = Date.UTC(2026, 10, 30);
const DEC_01 = Date.UTC(2026, 11, 1);

function createEngine(config) {
  let current = NOV_30;
  const engine = new AuthoritativeCallEngine({
    livekitUrl: 'wss://test.livekit.local',
    apiKey: 'lk_key',
    apiSecret: 'lk_secret_super_strong_test',
    roomCloser: async () => ({ ok: true }),
    nowProvider: () => current,
    initialState: { config }
  });
  return {
    engine,
    at(ms) {
      current = ms;
    }
  };
}

// A completed video call of `minutes`, accepted at `startMs`, on the engine's clock.
async function videoCall(ctx, { callerId, startMs, minutes }) {
  ctx.at(startMs);
  const started = ctx.engine.initiateCall({
    callerId,
    callerName: 'أحمد',
    calleeId: 'user_b',
    calleeName: 'سارة',
    callType: CALL_TYPES.VIDEO
  });
  ctx.engine.acceptCall({ callId: started.call.callId, calleeId: 'user_b' });
  ctx.at(startMs + minutes * 60_000);
  await ctx.engine.endCall({ callId: started.call.callId, actorId: callerId });
  return started.call;
}

// The caps that are not under test are switched off, so a refusal here can only come from the
// monthly video limit: 20 minutes.
const ONLY_MONTHLY_VIDEO = {
  monthlyVideoLimitMinutes: 20,
  perUserDailyCallLimitMinutes: 0,
  perUserDailyVideoLimitMinutes: 0,
  maxCallDurationMinutes: 0
};

function nextCallType(ctx, callerId = 'user_a') {
  ctx.at(DEC_01 + 60 * 60 * 1000); // 01:00 on the first of the month
  return ctx.engine.initiateCall({
    callerId,
    callerName: 'أحمد',
    calleeId: 'user_b',
    calleeName: 'سارة',
    callType: CALL_TYPES.VIDEO
  }).call.callType;
}

test('minutes a call uses after the month edge count against the new month', async () => {
  const ctx = createEngine(ONLY_MONTHLY_VIDEO);
  // 23:30 on the last day of November, one hour long: 30 minutes in November, 30 in December.
  await videoCall(ctx, { callerId: 'user_a', startMs: NOV_30 + 23.5 * 60 * 60 * 1000, minutes: 60 });

  assert.equal(
    nextCallType(ctx),
    CALL_TYPES.AUDIO,
    'the 30 minutes used after midnight are December minutes: they are over the 20-minute monthly ' +
      'video cap, so a new video call is downgraded to audio'
  );
});

test('minutes a call used before the month edge do not count against the new month', async () => {
  const ctx = createEngine(ONLY_MONTHLY_VIDEO);
  // 22:00 to 22:30 on the last day of November: every minute belongs to November.
  await videoCall(ctx, { callerId: 'user_a', startMs: NOV_30 + 22 * 60 * 60 * 1000, minutes: 30 });

  assert.equal(
    nextCallType(ctx),
    CALL_TYPES.VIDEO,
    'a call that ended before midnight used no December minutes, so the cap must not refuse a ' +
      'video call on the first of the month'
  );
});

test('a call inside the month still counts against it', async () => {
  const ctx = createEngine(ONLY_MONTHLY_VIDEO);
  // 00:10 to 00:40 on the first: 30 minutes, all in December.
  await videoCall(ctx, { callerId: 'user_a', startMs: DEC_01 + 10 * 60 * 1000, minutes: 30 });

  assert.equal(
    nextCallType(ctx),
    CALL_TYPES.AUDIO,
    'the overlap must not zero out ordinary in-month minutes: 30 December minutes are over the cap'
  );
});

test('the same call counts for both months it spans, once each', async () => {
  const ctx = createEngine(ONLY_MONTHLY_VIDEO);
  await videoCall(ctx, { callerId: 'user_a', startMs: NOV_30 + 23.5 * 60 * 60 * 1000, minutes: 60 });

  const november = ctx.engine._computeUsageStats(NOV_30 + 23.9 * 60 * 60 * 1000);
  const december = ctx.engine._computeUsageStats(DEC_01 + 60 * 60 * 1000);

  assert.equal(Math.round(november.monthlyVideoMinutes), 30, 'November keeps the half it held');
  assert.equal(Math.round(december.monthlyVideoMinutes), 30, 'December gets the half it held');
  assert.equal(Math.round(november.monthlyVideoMinutes + december.monthlyVideoMinutes), 60, 'no minute is counted twice or lost');
});
