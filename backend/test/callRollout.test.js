import test from 'node:test';
import assert from 'node:assert/strict';
import { rolloutBucket, isInRolloutCohort, resolveCallReliabilityConfig, defaultCallReliabilityConfig } from '../src/callReliability.js';

// Same vectors as app/src/test/java/com/example/calls/CallRolloutTest.kt. If one side
// changes, both tests fail, so server and app can never disagree about who is in the cohort.
const VECTORS = [['user_a', 2], ['abc', 31], ['', 61], ['uid-123', 68], ['Zm9vYmFy', 20]];

test('bucket function matches the pinned vectors', () => {
  for (const [uid, bucket] of VECTORS) assert.equal(rolloutBucket(uid), bucket, uid);
});

test('rollout 100 includes everyone and keeps today\'s meaning of a flag', () => {
  assert.equal(defaultCallReliabilityConfig().rollout.percent, 100);
  assert.equal(isInRolloutCohort('anyone', 100), true);
  assert.equal(isInRolloutCohort('', 100), true);
});

test('rollout 0 includes nobody and an unknown user is control below 100', () => {
  assert.equal(isInRolloutCohort('user_a', 0), false);
  assert.equal(isInRolloutCohort('', 50), false);
});

test('a user is assigned the same way every time and the share is about the percent', () => {
  assert.equal(isInRolloutCohort('user_a', 3), true);
  assert.equal(isInRolloutCohort('user_a', 2), false);
  let n = 0;
  for (let i = 0; i < 5000; i++) if (isInRolloutCohort(`user-${i}`, 25)) n++;
  assert.ok(n > 1000 && n < 1500, `got ${n}`);
});

test('percent comes from CALL_ROLLOUT_PERCENT and is clamped', () => {
  assert.equal(resolveCallReliabilityConfig({ CALL_ROLLOUT_PERCENT: '10' }).rollout.percent, 10);
  assert.equal(resolveCallReliabilityConfig({ CALL_ROLLOUT_PERCENT: '500' }).rollout.percent, 100);
  assert.equal(resolveCallReliabilityConfig({}).rollout.percent, 100);
});
