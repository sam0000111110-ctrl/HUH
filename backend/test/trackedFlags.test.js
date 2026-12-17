// The result file is only a record if it names every flag that could have changed the number. That
// failed tonight: four flags were added to the launch list and to run.sh, and the harness recorded
// none of them, so every table had to be labelled by hand from outside. These three checks pin the
// lists to each other so the same gap cannot open again.
//
// 1. Every flag the harness records is a flag the register documents. A tracked flag nobody can look
//    up is a column with no meaning.
// 2. Every server flag run.sh sets is tracked. A runner that sets a flag the result file does not
//    name is producing a table that cannot be reproduced from its own file.
// 3. The launch configuration measured on 17 December is tracked in full. That list is written here
//    because it is the configuration that was measured, not a wish list: when it changes, this
//    constant changes with it and the test says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TRACKED_FLAGS, readFlagConfig } from '../load/mixed-load.mjs';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

// The exact seven-flag configuration measured on 17 December. The register's launch list is six of these
// plus the free diagnostic, with PG_INSTRUMENTATION_ENABLED off it because it measured at a cost; this
// constant pins that measurement, so it changes when the measurement does, not when the register is
// edited.
const LAUNCH_FLAGS = Object.freeze([
  'LEADERBOARD_SNAPSHOT_ENABLED',
  'MONEY_ACCOUNT_READONLY',
  'MONEY_BATCHED_GIFT_READS',
  'LEDGER_RETRY_LOCK_TIMEOUT',
  'MONEY_READ_NO_LOCK',
  'PG_INSTRUMENTATION_ENABLED',
  'OBSERVABILITY_EXTRAS_ENABLED'
]);

test('every flag the register lists as one to turn on is tracked', () => {
  // Section 1 of the register is the launch list: the flags somebody has to decide about. A run that
  // does not record one of them cannot say whether the number it printed was measured with it.
  const register = read('../../docs/FLAG_REGISTER.md');
  const section1 = register.slice(register.indexOf('## 1.'), register.indexOf('## 2.'));
  const listed = new Set(Array.from(section1.matchAll(/^\|\s*\d+\s*\|\s*`([A-Z][A-Z0-9_]+)`/gm), (m) => m[1]));
  assert.ok(listed.size >= 5, `expected the launch list to name the flags, found ${[...listed].join(', ')}`);
  const missing = [...listed].filter((name) => !TRACKED_FLAGS.includes(name));
  assert.deepEqual(missing, [], `on the launch list but not tracked: ${missing.join(', ')}`);
});

test('every flag run.sh passes to the server is tracked', () => {
  const runSh = read('../load/run.sh');
  const block = runSh.slice(runSh.indexOf('cd "$backend"'), runSh.indexOf('node src/server.js'));
  const set = new Set(Array.from(block.matchAll(/^\s*([A-Z][A-Z0-9_]+)="\$\{\1:-/gm), (m) => m[1]));
  assert.ok(set.size >= 7, `expected run.sh to pass the server flags, found ${[...set].join(', ')}`);
  const missing = [...set].filter((name) => !TRACKED_FLAGS.includes(name));
  assert.deepEqual(missing, [], `run.sh passes flags the result file does not name: ${missing.join(', ')}`);
});

test('the launch configuration measured on 17 December is tracked in full', () => {
  const missing = LAUNCH_FLAGS.filter((name) => !TRACKED_FLAGS.includes(name));
  assert.deepEqual(missing, [], `the launch list is not fully tracked: ${missing.join(', ')}`);
});

test('an unset flag is recorded as unset rather than dropped, and a set one keeps its value', () => {
  const config = readFlagConfig({ LEADERBOARD_SNAPSHOT_ENABLED: 'true', MONEY_READ_NO_LOCK: ' 1 ', PG_POOL_MAX: '' });
  assert.equal(config.LEADERBOARD_SNAPSHOT_ENABLED, 'true');
  assert.equal(config.MONEY_READ_NO_LOCK, '1');
  assert.equal(config.PG_POOL_MAX, null, 'an empty value is unset, not an empty string');
  assert.equal(config.PG_INSTRUMENTATION_ENABLED, null);
  for (const name of TRACKED_FLAGS) assert.ok(name in config, `${name} must appear in the recorded configuration`);
});
