import test from 'node:test';
import assert from 'node:assert/strict';
import { percentile, summarize } from '../../scripts/load/calls-load.mjs';

test('percentile picks the right sample and handles empty input', () => {
  assert.equal(percentile([], 50), null);
  assert.equal(percentile([10, 20, 30, 40], 50), 20);
  assert.equal(percentile([10, 20, 30, 40], 95), 40);
});

test('summary separates overload refusals from real errors', () => {
  const s = summarize([
    { ok: true, ms: 100 },
    { ok: true, ms: 200 },
    { ok: false, overload: true, ms: 5 },
    { ok: false, overload: false, ms: 300 }
  ]);
  assert.equal(s.calls, 4);
  assert.equal(s.overload, 1);
  assert.equal(s.errorRate, 0.25);
  assert.equal(s.p50, 100);
});
