import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// A template that leaves out a secret the production server requires is a launch-order trap: the
// deployment follows the template, boots, and answers 503 to every Google Play RTDN, so refunds
// silently wait for the six-hour reconciliation. .env.example already carried PLAY_RTDN_SECRET;
// env.docker.example did not.

const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('both env templates name PLAY_RTDN_SECRET and say what leaving it empty costs', () => {
  for (const rel of ['../.env.example', '../env.docker.example']) {
    const text = read(rel.replace('../', ''));
    assert.equal(text.includes('PLAY_RTDN_SECRET'), true, `${rel} names PLAY_RTDN_SECRET`);
    assert.match(text, /503/, `${rel} says what an unset secret does`);
  }
});
