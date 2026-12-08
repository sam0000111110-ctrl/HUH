import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveCallReliabilityConfig, defaultCallReliabilityConfig } from '../src/callReliability.js';

/**
 * `streamClientRecovery` is the app's half of stream reconnection. It has to ship off, like every
 * other flag, and it has to be readable from the environment that already serves the rest.
 *
 * The field is also the one the app reads as a non-null Boolean with a default of false, so a
 * server that does not send it must resolve to off rather than to anything else.
 */
test('streamClientRecovery ships off and the environment can turn it on', () => {
  assert.equal(defaultCallReliabilityConfig().flags.streamClientRecovery, false);
  assert.equal(resolveCallReliabilityConfig({}).flags.streamClientRecovery, false);
  assert.equal(
    resolveCallReliabilityConfig({ CALL_RELIABILITY_STREAM_CLIENT_RECOVERY: 'true' }).flags.streamClientRecovery,
    true
  );
  assert.equal(
    resolveCallReliabilityConfig({ CALL_RELIABILITY_STREAM_CLIENT_RECOVERY: 'off' }).flags.streamClientRecovery,
    false
  );
});

test('every stream flag is independent of the others', () => {
  const config = resolveCallReliabilityConfig({
    CALL_RELIABILITY_STREAM_HOST_GRACE: 'true',
    CALL_RELIABILITY_STREAM_TOKEN_REFRESH: 'true',
    CALL_RELIABILITY_STREAM_CLIENT_RECOVERY: 'false'
  });
  assert.equal(config.flags.streamHostGrace, true);
  assert.equal(config.flags.streamTokenRefresh, true);
  assert.equal(config.flags.streamClientRecovery, false, 'one flag cannot switch another on');
});
