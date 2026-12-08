import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PAID_VIDEO_BOUNDS_DOC_PATH,
  PAID_VIDEO_MAX_PRICE_COINS_DEFAULT,
  PAID_VIDEO_MIN_PRICE_COINS_DEFAULT,
  paidVideoBoundsForPublish
} from '../src/paidVideo.js';

// The paid-video price band lives in two places that cannot talk to each other: paidVideo.js,
// which refuses an unlock outside it, and firestore.rules, which refuses the listing itself.
//
// H31 made the rule carry the numbers as literals, with this test keeping the copies equal. H152
// gave the rule something it can actually read: the backend publishes its resolved band to
// config/paidVideo at startup, and the rule narrows its literals with that document. The
// literals stay, as the fallback and as the absolute band - a published number outside 50..600,
// malformed, or inside out is ignored - so the document can narrow the band and never widen it.
//
// These are static checks on the two files plus the publisher's own rules; the runtime behaviour
// is pinned on the emulator in firestore.test.js ("the paid-video band follows the published
// config and can only narrow (H152)").
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const rules = fs.readFileSync(path.join(repo, 'firestore.rules'), 'utf8');

function block(start) {
  const i = rules.indexOf(start);
  assert.ok(i >= 0, `${start} block exists`);
  const open = rules.indexOf('{\n', i);
  let depth = 0;
  for (let j = open; j < rules.length; j++) {
    if (rules[j] === '{') depth++;
    if (rules[j] === '}') { depth--; if (depth === 0) return rules.slice(i, j + 1); }
  }
  throw new Error('unbalanced');
}

const protectedCreate = block('match /private_chats/{chatId}/protected/{messageId}');
const minFunction = block('function paidVideoMinPriceCoins()');
const maxFunction = block('function paidVideoMaxPriceCoins()');

test('the fallback floor in the rule is the backend default', () => {
  const fallback = minFunction.match(/:\s*(\d+)\s*;\s*\}/);
  assert.ok(fallback, 'the floor function ends in a literal fallback');
  assert.equal(
    Number(fallback[1]),
    PAID_VIDEO_MIN_PRICE_COINS_DEFAULT,
    'firestore.rules and paidVideo.js disagree on the paid-video floor; move both or neither'
  );
});

test('the fallback ceiling in the rule is the backend default', () => {
  const fallback = maxFunction.match(/:\s*(\d+)\s*;\s*\}/);
  assert.ok(fallback, 'the ceiling function ends in a literal fallback');
  assert.equal(
    Number(fallback[1]),
    PAID_VIDEO_MAX_PRICE_COINS_DEFAULT,
    'firestore.rules and paidVideo.js disagree on the paid-video ceiling; move both or neither'
  );
});

test('a published band is only trusted inside the absolute band', () => {
  for (const fn of [minFunction, maxFunction]) {
    assert.match(fn, /is int/, 'a non-integer published value is not trusted');
    assert.match(fn, new RegExp(`>= ${PAID_VIDEO_MIN_PRICE_COINS_DEFAULT}\\b`), 'the published value is floored by the absolute band');
    assert.match(fn, new RegExp(`<= ${PAID_VIDEO_MAX_PRICE_COINS_DEFAULT}\\b`), 'the published value is capped by the absolute band');
  }
  // Inside out is not trusted either: a band that would accept nothing falls back.
  assert.match(minFunction, /minPriceCoins <=\s*\n?\s*get\(paidVideoBoundsDocument\(\)\)\.data\.maxPriceCoins/);
  assert.match(maxFunction, /maxPriceCoins >=\s*\n?\s*get\(paidVideoBoundsDocument\(\)\)\.data\.minPriceCoins/);
});

test('the create rule reads the published band and is still gated on mediaKind', () => {
  assert.match(
    protectedCreate,
    /mediaPriceCoins >= paidVideoMinPriceCoins\(\)/,
    'the listing floor comes from the published band'
  );
  assert.match(
    protectedCreate,
    /mediaPriceCoins <= paidVideoMaxPriceCoins\(\)/,
    'the listing ceiling comes from the published band'
  );
  assert.match(
    protectedCreate,
    /request\.resource\.data\.mediaKind is string &&\s*\n\s*request\.resource\.data\.mediaKind\.lower\(\) == 'video'/,
    'the video price bound is gated on a lowercased mediaKind'
  );
  assert.match(protectedCreate, /mediaPriceCoins > 0/);
  assert.match(protectedCreate, /mediaPriceCoins <= 1000/);
});

test('the rule reads the document the backend publishes, with the fields it publishes', () => {
  assert.match(
    rules,
    new RegExp(`documents/${PAID_VIDEO_BOUNDS_DOC_PATH.replace('/', '/')}`),
    `the rule reads ${PAID_VIDEO_BOUNDS_DOC_PATH}`
  );
  const published = paidVideoBoundsForPublish({});
  assert.deepEqual(Object.keys(published).sort(), ['maxPriceCoins', 'minPriceCoins']);
  for (const field of Object.keys(published)) {
    assert.match(rules, new RegExp(`data\\.${field}\\b`), `the rule reads data.${field}`);
  }
});

test('a band outside the absolute band, or inside out, is never published', () => {
  assert.deepEqual(paidVideoBoundsForPublish({}), {
    minPriceCoins: PAID_VIDEO_MIN_PRICE_COINS_DEFAULT,
    maxPriceCoins: PAID_VIDEO_MAX_PRICE_COINS_DEFAULT
  });
  // Narrowing is the point: an operator may tighten either end.
  assert.deepEqual(paidVideoBoundsForPublish({ PAID_VIDEO_MIN_PRICE_COINS: '100', PAID_VIDEO_MAX_PRICE_COINS: '400' }), {
    minPriceCoins: 100,
    maxPriceCoins: 400
  });
  // Widening is not.
  assert.equal(paidVideoBoundsForPublish({ PAID_VIDEO_MIN_PRICE_COINS: '10' }), null);
  assert.equal(paidVideoBoundsForPublish({ PAID_VIDEO_MAX_PRICE_COINS: '900' }), null);
  // Nor is a band that is inside out, or one that would accept nothing.
  assert.equal(paidVideoBoundsForPublish({ PAID_VIDEO_MIN_PRICE_COINS: '300', PAID_VIDEO_MAX_PRICE_COINS: '200' }), null);
});
