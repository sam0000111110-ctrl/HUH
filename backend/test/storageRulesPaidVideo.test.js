import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Static checks on storage.rules. They read the rules text; they do not run the Firebase
// emulator, so they catch a regression in the rule text but do not prove runtime behavior.
const rules = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../storage.rules'), 'utf8');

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

test('paid_media takes JPEG for images, because the delivery step refuses anything else', () => {
  // A PNG was allowed here and then refused at delivery, after the charge was committed: the buyer
  // paid for an image they would never receive. The rule now says what the pipeline accepts.
  const b = block('match /paid_media/');
  assert.match(b, /contentType == 'image\/jpeg'/);
  assert.equal(/image\/\.\*/.test(b), false, 'no wildcard image type on the paid path');
  assert.match(b, /contentType == 'video\/mp4'/, 'the paid video branch is untouched');
});

test('paid_media accepts mp4 up to 25 MB and is still unreadable by clients', () => {
  const b = block('match /paid_media/');
  assert.match(b, /allow read: if false;/);
  assert.match(b, /contentType == 'video\/mp4'/);
  assert.match(b, /25 \* 1024 \* 1024/);
  assert.match(b, /5 \* 1024 \* 1024/);
  assert.match(b, /request\.auth\.uid == uid/);
});

test('video is not allowed on the client-readable chat path', () => {
  const b = block('match /private_chats/');
  assert.doesNotMatch(b, /video/);
});

test('delivered_paid stays backend-write-only and nothing else is open', () => {
  const b = block('match /delivered_paid/');
  assert.match(b, /allow write: if false;/);
  const catchAll = block('match /{allPaths=**}');
  assert.match(catchAll, /allow read, write: if false;/);
});
