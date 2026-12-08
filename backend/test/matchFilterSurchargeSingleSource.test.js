import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MATCH_COSTS, MATCH_FILTER_SURCHARGE_COINS, calculateMatchCost } from '../src/realtimeEngine.js';
import { MATCH_FILTER_SURCHARGE, buildPricingView } from '../src/pricingCatalog.js';

// The filter surcharge had three definitions: the gender constant in realtimeEngine.js, a bare
// `2` three lines below it for the country filter, and `MATCH_FILTER_SURCHARGE` in
// pricingCatalog.js, published to the app. All three were 2, and nothing kept them there: moving
// the published one would have shown the user one number and charged another.
//
// One constant now, spent by the charge, by the refund that gives it back, and by the published
// field. This test is the part that makes a second definition impossible rather than unlikely:
// it walks every backend source file and fails if any of them defines the surcharge again.
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const srcDir = path.join(repo, 'backend/src');

function jsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...jsFiles(full));
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

const files = jsFiles(srcDir).map((file) => ({ file, rel: path.relative(repo, file), text: fs.readFileSync(file, 'utf8') }));

test('the surcharge is defined exactly once in backend/src', () => {
  const definitions = [];
  for (const { rel, text } of files) {
    for (const match of text.matchAll(/(?:export\s+)?const\s+(\w*SURCHARGE\w*)\s*=\s*(\d+)\b/g)) {
      definitions.push({ rel, name: match[1], value: Number(match[2]) });
    }
  }
  assert.deepEqual(
    definitions.map((d) => `${d.rel}:${d.name}=${d.value}`),
    [`backend/src/realtimeEngine.js:MATCH_FILTER_SURCHARGE_COINS=${MATCH_FILTER_SURCHARGE_COINS}`],
    'a second definition of the filter surcharge is a shown price that can drift from the charged one'
  );
});

test('the cost function adds the constant and no bare number', () => {
  const engine = files.find((f) => f.rel === 'backend/src/realtimeEngine.js').text;
  const body = engine.slice(engine.indexOf('export function calculateMatchCost'));
  const fn = body.slice(0, body.indexOf('\n}') + 2);
  assert.match(fn, /genderFilter[^\n]*\+= MATCH_FILTER_SURCHARGE_COINS/);
  assert.match(fn, /countryFilter[^\n]*\+= MATCH_FILTER_SURCHARGE_COINS/);
  assert.equal(/\+=\s*\d/.test(fn), false, 'no bare surcharge literal in the cost function');
  // The gender refund on the match path spends the same constant, not a copy.
  assert.match(engine, /surchargePaid = \(entry\) => \(entry\.genderFilter !== 'ANY' \? MATCH_FILTER_SURCHARGE_COINS : 0\)/);
});

test('the published surcharge is that constant, not a copy of its value', () => {
  const catalog = files.find((f) => f.rel === 'backend/src/pricingCatalog.js').text;
  assert.match(catalog, /MATCH_FILTER_SURCHARGE = MATCH_FILTER_SURCHARGE_COINS/, 'the published name aliases the constant');
  assert.equal(/MATCH_FILTER_SURCHARGE\s*=\s*\d/.test(catalog), false, 'the published name is not a literal');
  assert.equal(MATCH_FILTER_SURCHARGE, MATCH_FILTER_SURCHARGE_COINS);
  assert.equal(buildPricingView({}).matchFilterSurcharge, MATCH_FILTER_SURCHARGE_COINS);
});

test('the published surcharge is what the cost function charges, for every filter', () => {
  const published = buildPricingView({}).matchFilterSurcharge;
  for (const chatType of Object.keys(MATCH_COSTS)) {
    const base = MATCH_COSTS[chatType];
    assert.equal(calculateMatchCost({ chatType }), base, 'no filter, no surcharge');
    assert.equal(calculateMatchCost({ chatType, genderFilter: 'FEMALE' }), base + published, 'gender filter');
    assert.equal(calculateMatchCost({ chatType, countryFilter: 'SA' }), base + published, 'country filter');
    assert.equal(calculateMatchCost({ chatType, genderFilter: 'FEMALE', countryFilter: 'SA' }), base + published * 2, 'both filters');
  }
});

test('the old gender-only name is gone', () => {
  for (const { rel, text } of files) {
    assert.equal(text.includes('GENDER_FILTER_SURCHARGE_COINS'), false, `${rel} still refers to the gender-only constant`);
  }
});
