/**
 * `streamForeground` is the host's half of a live broadcast: a foreground service so the camera and
 * the microphone are not stopped when the host leaves the app. It ships off, like every flag here,
 * and off has to mean the app starts no service.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultCallReliabilityConfig, resolveCallReliabilityConfig } from '../src/callReliability.js';

test('streamForeground ships off and the environment can turn it on', () => {
  assert.equal(defaultCallReliabilityConfig().flags.streamForeground, false);
  assert.equal(resolveCallReliabilityConfig({}).flags.streamForeground, false);
  assert.equal(
    resolveCallReliabilityConfig({ CALL_RELIABILITY_STREAM_FOREGROUND: 'true' }).flags.streamForeground,
    true
  );
  assert.equal(
    resolveCallReliabilityConfig({ CALL_RELIABILITY_STREAM_FOREGROUND: 'off' }).flags.streamForeground,
    false
  );
});

test('streamForeground does not turn on any other stream flag', () => {
  const config = resolveCallReliabilityConfig({ CALL_RELIABILITY_STREAM_FOREGROUND: 'true' });
  assert.equal(config.flags.streamHostGrace, false);
  assert.equal(config.flags.streamTokenRefresh, false);
  assert.equal(config.flags.streamClientRecovery, false);
});

test('the config route serves the flag with every other flag', () => {
  const config = resolveCallReliabilityConfig({ CALL_RELIABILITY_STREAM_FOREGROUND: 'true' });
  assert.equal(config.flags.streamForeground, true, 'one flag cannot switch another on');
});
