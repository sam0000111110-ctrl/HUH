// App Check off in production has to be visible. The app sends a token and refuses to send without
// one, so from the client side it looks enforced; the server only verifies it in shadow or enforce.
// The device cap, the free-coin ceilings and push registration all rest on that token.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appCheckBootWarning, APP_CHECK_MODES } from '../src/appCheck.js';

test('a production boot with App Check off warns, and names what is advisory', () => {
  const line = appCheckBootWarning({ mode: APP_CHECK_MODES.OFF, nodeEnv: 'production' });
  assert.ok(line, 'production with App Check off says something');
  const parsed = JSON.parse(line);
  assert.equal(parsed.msg, 'app_check_not_enforcing');
  assert.equal(parsed.mode, 'off');
  assert.deepEqual(parsed.advisory, ['device cap', 'free-coin ceilings', 'push registration']);
  assert.match(parsed.howToEnable, /Play Integrity/);
  assert.match(parsed.howToEnable, /APP_CHECK_MODE=enforce/);
});

test('shadow still warns, because nothing is refused in shadow', () => {
  const parsed = JSON.parse(appCheckBootWarning({ mode: APP_CHECK_MODES.SHADOW, nodeEnv: 'production' }));
  assert.equal(parsed.mode, 'shadow');
});

test('enforce is quiet, and so is anything that is not production', () => {
  assert.equal(appCheckBootWarning({ mode: APP_CHECK_MODES.ENFORCE, nodeEnv: 'production' }), null);
  assert.equal(appCheckBootWarning({ mode: APP_CHECK_MODES.OFF, nodeEnv: 'development' }), null);
  assert.equal(appCheckBootWarning({ mode: APP_CHECK_MODES.OFF, nodeEnv: '' }), null);
  // An unset mode resolves to off, which is the state worth warning about.
  assert.equal(JSON.parse(appCheckBootWarning({ nodeEnv: 'production' })).mode, 'off');
});
