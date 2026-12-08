import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PAID_VIDEO_MIN_PRICE_COINS_DEFAULT,
  PAID_VIDEO_MAX_PRICE_COINS_DEFAULT
} from '../src/paidVideo.js';

// The paid-video price bounds live in two places that cannot talk to each other: paidVideo.js,
// which refuses an unlock outside them, and firestore.rules, which refuses the listing itself.
// A rule cannot read an environment variable, so the rule carries the numbers as literals, and
// the only thing keeping the two copies honest is this test. It reads both files and fails if
// they disagree, so an operator who moves one number and not the other gets a red build instead
// of a listing that can be created and never sold.
//
// This guard arrived with the H31 rule fix, merged as ee70aa20 (PR #505): the rule refuses a
// paid video priced outside 50..600, and this test is the only thing that keeps that copy equal
// to the backend's. If it ever fails, the question is which number moved and why, not which file
// to edit.
//
// Static check on the rule text: it does not run the emulator. The runtime behaviour of the
// bounds is pinned by the emulator test in firestore.test.js ("a paid video cannot be listed at
// a price no unlock would accept").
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

function literal(pattern, name) {
  const m = protectedCreate.match(pattern);
  assert.ok(m, `the protected-document create rule carries the ${name} literal`);
  return Number(m[1]);
}

test('the video price floor in the rule is the backend default', () => {
  const min = literal(
    /mediaPriceCoins >= (\d+)\b[^\n]*PAID_VIDEO_MIN_PRICE_COINS/,
    'PAID_VIDEO_MIN_PRICE_COINS'
  );
  assert.equal(
    min,
    PAID_VIDEO_MIN_PRICE_COINS_DEFAULT,
    'firestore.rules and paidVideo.js disagree on the paid-video floor; move both or neither'
  );
});

test('the video price ceiling in the rule is the backend default', () => {
  const max = literal(
    /mediaPriceCoins <= (\d+)\b[^\n]*PAID_VIDEO_MAX_PRICE_COINS/,
    'PAID_VIDEO_MAX_PRICE_COINS'
  );
  assert.equal(
    max,
    PAID_VIDEO_MAX_PRICE_COINS_DEFAULT,
    'firestore.rules and paidVideo.js disagree on the paid-video ceiling; move both or neither'
  );
});

test('the video bounds only apply to a video listing', () => {
  // The bound is gated on mediaKind, and the comparison is lowercased, so a client cannot dodge
  // the video bounds by writing "VIDEO" instead of "video" - paidVideo.js lowercases the same
  // field when it decides whether to enforce the bounds at unlock.
  assert.match(
    protectedCreate,
    /request\.resource\.data\.mediaKind is string &&\s*\n\s*request\.resource\.data\.mediaKind\.lower\(\) == 'video'/,
    'the video price bound is gated on a lowercased mediaKind'
  );
});

test('a listing that is not a video keeps the chat-media bound', () => {
  assert.match(protectedCreate, /mediaPriceCoins > 0/);
  assert.match(protectedCreate, /mediaPriceCoins <= 1000/);
});
