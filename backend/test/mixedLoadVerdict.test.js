// The load harness's verdict: throughput and correctness are two answers, and a run that fails
// requests is a failed run however fast it went.
//
// These tests exist because the rule is easy to break by accident. Every load test ever written
// prints a big rps number; the failure mode this one has to make impossible is a broken endpoint
// averaging out against fast ones and the run reporting "609 rps" with no mention that a tenth of
// the requests answered 500.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PASS_LINE, MIX, MODES, GIFT_RAMP_MIX, ACTIVE_MIX, ACTIVE_MODE, summarize, verdictFor, classify, percentile } from '../load/mixed-load.mjs';

function sample(endpoint, kind, ms = 10, extra = {}) {
  return { endpoint, kind, ms, status: extra.status ?? (kind === 'ok' ? 200 : 500), code: extra.code ?? null, body: extra.body ?? null };
}

test('the mix is what the app calls, and it adds up to 100 percent', () => {
  const total = MIX.reduce((sum, e) => sum + e.weight, 0);
  assert.equal(total, 100);
  const ids = MIX.map((e) => e.id);
  // The endpoint the audit found answering 500 under load, and the money writes, have to be in the
  // mix: a harness that leaves them out is the December test again.
  assert.ok(ids.includes('ranks-leaderboard'), 'the leaderboard is in the mix');
  assert.ok(ids.includes('gift-send'), 'the gift write is in the mix');
  assert.ok(ids.includes('boost-purchase'), 'the boost write is in the mix');
  assert.ok(ids.includes('stream-heartbeat'), 'the stream heartbeat is in the mix');
});

test('the pass line is the product target plus headroom, not a round number', () => {
  // 1,000 concurrent users issuing one request every 2s is 500 rps by Little's law; 600 is that
  // with 20% headroom. p95 400ms is a fifth of the 2s poll period.
  assert.equal(PASS_LINE.targetConcurrentUsers / 2, 500);
  assert.equal(PASS_LINE.minRps, 600);
  assert.equal(PASS_LINE.maxP95Ms, 400);
  assert.equal(PASS_LINE.maxServerErrors, 0);
});

test('1,000 rps with 5% failures is a failed run, not a fast one', () => {
  const samples = [];
  for (let i = 0; i < 950; i += 1) samples.push(sample('wallet-summary', 'ok', 5));
  for (let i = 0; i < 50; i += 1) samples.push(sample('ranks-leaderboard', 'server_error', 5000));
  const summary = summarize(samples);
  const verdict = verdictFor({ summary, rps: 1000 });
  assert.equal(summary.serverErrors, 50);
  assert.equal(verdict.pass, false);
  assert.equal(verdict.class, 'correctness');
  assert.equal(verdict.rpsIsCapacity, false, 'the rps must not be presented as a capacity number');
});

test('600 clean rps passes, 599 does not', () => {
  const clean = summarize([sample('wallet-summary', 'ok', 20), sample('match-poll', 'ok', 3)]);
  assert.equal(verdictFor({ summary: clean, rps: 600 }).pass, true);
  const slow = verdictFor({ summary: clean, rps: 599.9 });
  assert.equal(slow.pass, false);
  assert.equal(slow.class, 'capacity');
});

test('a clean run that misses the latency line fails on capacity, not correctness', () => {
  const summary = summarize([sample('wallet-summary', 'ok', 450), sample('wallet-summary', 'ok', 420)]);
  const verdict = verdictFor({ summary, rps: 800 });
  assert.equal(verdict.pass, false);
  assert.equal(verdict.class, 'capacity');
  assert.equal(verdict.rpsIsCapacity, true);
});

test('a business refusal is not an error, and only the ones we expect are refusals', () => {
  const boost = MIX.find((e) => e.id === 'boost-purchase');
  const already = classify({ status: 409, json: { error: 'BOOST_ALREADY_ACTIVE' }, text: '' }, boost);
  assert.equal(already.kind, 'expected_refusal');

  const other409 = classify({ status: 409, json: { error: 'SOMETHING_ELSE' }, text: '' }, boost);
  assert.equal(other409.kind, 'unexpected_client_error');

  // A 402 on a gift is a real answer (the account cannot pay), but it is not an expected one: if it
  // shows up the seed was wrong, and the run should say so rather than count it as success.
  const gift = MIX.find((e) => e.id === 'gift-send');
  const poor = classify({ status: 402, json: { error: 'INSUFFICIENT_COINS' }, text: '' }, gift);
  assert.equal(poor.kind, 'unexpected_client_error');
});

test('a timeout counts against the run, not against the latency distribution', () => {
  const summary = summarize([sample('ranks-leaderboard', 'timeout', 10000), sample('wallet-summary', 'ok', 5)]);
  assert.equal(summary.timeouts, 1);
  assert.equal(summary.p95, 5, 'a timed-out request has no latency to average');
  assert.equal(verdictFor({ summary, rps: 900 }).pass, false);
});

test('percentiles take the nearest rank, so a small sample still has a p99', () => {
  assert.equal(percentile([1, 2, 3, 4], 50), 2);
  assert.equal(percentile([1, 2, 3, 4], 95), 4);
  assert.equal(percentile([], 95), null);
});

test('the gift ramp is a mode with its own mix and its own pass line', () => {
  assert.ok(MODES['gift-ramp'], 'the mode exists');
  assert.equal(MODES.mixed.passLine, PASS_LINE, 'the mixed mode keeps the capacity pass line');
  const ramp = MODES['gift-ramp'].passLine;
  assert.notEqual(ramp.minRps, PASS_LINE.minRps, 'a one-endpoint ramp is not judged on whole-app throughput');
  assert.equal(ramp.minRps, 0, 'the ceiling is read off the table, not asserted as a pass');
  assert.equal(ramp.maxServerErrors, 0, 'a failed gift is still a failed run');
  assert.equal(GIFT_RAMP_MIX.some((m) => m.id === 'gift-send' && m.money), true, 'it drives the money write');
  assert.equal(GIFT_RAMP_MIX.some((m) => m.id === 'stream-heartbeat'), true, 'and keeps a stream live so the gift is not refused');
  assert.equal(GIFT_RAMP_MIX.length, 2, 'and nothing else');
});

test('the default mode is the mixed one, and it drives the app mix', () => {
  assert.equal(ACTIVE_MODE, 'mixed');
  assert.equal(ACTIVE_MIX, MIX);
});

test('the gift ramp pass line passes a run the capacity line would fail', () => {
  // 237 rps of gift send with a 176 ms p95 is a good gift ramp and a failed app capacity run.
  const summary = summarize([
    sample('gift-send', 'ok', 80), sample('gift-send', 'ok', 120), sample('gift-send', 'ok', 176)
  ]);
  const asCapacity = verdictFor({ summary, rps: 237, passLine: PASS_LINE });
  const asRamp = verdictFor({ summary, rps: 237, passLine: MODES['gift-ramp'].passLine });
  assert.equal(asCapacity.pass, false, 'the capacity line is not calibrated for one endpoint');
  assert.equal(asRamp.pass, true, 'the ramp line is');
});

test('a failed gift fails the ramp too: correctness is not a rate', () => {
  const summary = summarize([sample('gift-send', 'ok', 80), sample('gift-send', 'serverError', 2000, { code: 'INTERNAL_ERROR' })]);
  const verdict = verdictFor({ summary, rps: 237, passLine: MODES['gift-ramp'].passLine });
  assert.equal(verdict.pass, false);
  assert.equal(verdict.class, 'correctness');
});
