// The two harness features that have to coexist: MODE selects the mix and the pass line, BASE_URLS
// spreads one client across several server processes. Each was added separately, so this file holds
// the combination to three promises.
//
// 1. With BASE_URLS unset the dispatch is what it always was: one URL, and every request to it.
// 2. With MODE unset the run is the mixed run with the capacity pass line, whether or not BASE_URLS
//    is set. The multi-process experiment does not change what a mixed run measures or how it is
//    judged.
// 3. MODE=gift-ramp and BASE_URLS together give the gift mix, the gift-ramp pass line, and every
//    listed process in the dispatch. Neither feature may silently drop the other.
//
// The exports are resolved in a child process because MODE and the flag list are read at module load
// from the environment, which is how the harness is actually run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveBaseUrls } from '../load/mixed-load.mjs';

const modulePath = fileURLToPath(new URL('../load/mixed-load.mjs', import.meta.url));

function resolveIn(env) {
  const script = `import(${JSON.stringify(modulePath)}).then((m) => {
    console.log(JSON.stringify({
      mode: m.ACTIVE_MODE,
      mixIds: m.ACTIVE_MIX.map((e) => e.id),
      mixWeights: m.ACTIVE_MIX.map((e) => e.weight),
      passLine: m.ACTIVE_PASS_LINE,
      bases: m.resolveBaseUrls()
    }));
  });`;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { PATH: process.env.PATH, ...env },
    encoding: 'utf8'
  });
  return JSON.parse(out.trim());
}

test('with BASE_URLS unset every request goes to one URL', () => {
  assert.deepEqual(resolveBaseUrls({}), ['http://127.0.0.1:8480']);
  assert.deepEqual(resolveBaseUrls({ BASE_URL: 'http://127.0.0.1:9000' }), ['http://127.0.0.1:9000']);
  assert.deepEqual(resolveBaseUrls({ BASE_URL: 'http://127.0.0.1:9000/' }), ['http://127.0.0.1:9000']);
});

test('BASE_URLS is the list, in order, with the single-URL form still working underneath', () => {
  assert.deepEqual(
    resolveBaseUrls({ BASE_URLS: 'http://a:1, http://b:2/ ,' }),
    ['http://a:1', 'http://b:2']
  );
  // A list wins over the single form, so setting both is not ambiguous.
  assert.deepEqual(resolveBaseUrls({ BASE_URLS: 'http://a:1,http://b:2', BASE_URL: 'http://c:3' }),
    ['http://a:1', 'http://b:2']);
  assert.deepEqual(resolveBaseUrls({ BASE_URLS: 'http://a:1' }), ['http://a:1']);
});

test('with MODE unset the run is the mixed run on the capacity pass line, with BASE_URLS or without', () => {
  const without = resolveIn({});
  assert.equal(without.mode, 'mixed');
  assert.equal(without.passLine.minRps, 600);
  assert.equal(without.passLine.targetConcurrentUsers, 1000);
  assert.deepEqual(without.mixIds, ['wallet-summary', 'match-poll', 'ranks-leaderboard', 'gifts-feed',
    'gifts-catalog', 'badges-me', 'public-profile', 'config-flags', 'gift-send', 'boost-purchase',
    'stream-heartbeat']);
  const withBases = resolveIn({ BASE_URLS: 'http://127.0.0.1:8480,http://127.0.0.1:8481' });
  assert.deepEqual(withBases, { ...without, bases: ['http://127.0.0.1:8480', 'http://127.0.0.1:8481'] },
    'BASE_URLS must not change the mode, the mix or the pass line');
});

test('MODE=gift-ramp keeps its own mix and pass line while spreading across every process', () => {
  const run = resolveIn({ MODE: 'gift-ramp', BASE_URLS: 'http://127.0.0.1:8480,http://127.0.0.1:8481' });
  assert.equal(run.mode, 'gift-ramp');
  assert.deepEqual(run.mixIds, ['gift-send', 'stream-heartbeat']);
  assert.equal(run.passLine.minRps, 0, 'the gift ramp is judged on failures and latency, not throughput');
  assert.equal(run.passLine.maxP95Ms, 1500);
  assert.equal(run.passLine.maxP99Ms, 3000);
  assert.equal(run.passLine.maxServerErrors, 0);
  assert.deepEqual(run.bases, ['http://127.0.0.1:8480', 'http://127.0.0.1:8481'],
    'the mode must not drop the second process');
  // And the other way round: the gift mix is the only thing that changes.
  assert.deepEqual(resolveIn({ MODE: 'gift-ramp' }).bases, ['http://127.0.0.1:8480']);
});
