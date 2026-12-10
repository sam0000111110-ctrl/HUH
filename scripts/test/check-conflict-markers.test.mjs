// The marker check's own test. It exists because the check that shipped before it was a grep that
// skipped markdown, and a head with a conflict block in docs/account-deletion.md merged green: the
// citation checker does not read markers, and nobody had seen the marker grep refuse anything.
//
//   1. a clean tree passes, including a markdown setext heading (`=======` under a title), which is
//      the false positive that makes a plain grep of `=======` unusable;
//   2. a marker in a doc fails, and the message names the file and the line;
//   3. a marker in code fails - code is the half the old grep covered, and it stays covered;
//   4. a block that is never closed fails, because a conflict resolved by deleting the closing
//      marker leaves the file unparseable in a way a two-marker grep cannot see;
//   5. a close marker with no open above it fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const CHECK = path.resolve(new URL('../check-conflict-markers.mjs', import.meta.url).pathname);

function repo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'markers-'));
  for (const [name, body] of Object.entries(files)) {
    const full = path.join(root, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body);
  }
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', '-A'], { cwd: root });
  return root;
}

const run = (root) => spawnSync(process.execPath, [CHECK, '--root', root], { encoding: 'utf8' });

test('a clean tree passes, and a markdown setext heading is not a marker', () => {
  const root = repo({
    'docs/note.md': 'A title\n=======\n\nBody text.\n',
    'backend/thing.js': 'export const x = 1;\n'
  });
  const { status, stdout } = run(root);
  assert.equal(status, 0, stdout);
  assert.match(stdout, /No conflict markers: 2 tracked text files read/);
});

test('a marker in a doc fails and names the file and line', () => {
  const root = repo({ 'docs/note.md': 'one\n<<<<<<< HEAD\ntwo\n=======\nthree\n>>>>>>> other\n' });
  const { status, stderr } = run(root);
  assert.equal(status, 1);
  assert.match(stderr, /docs\/note\.md:2: a conflict block that is still in the file, closed at line 6/);
  assert.match(stderr, /1 conflict marker in 1 tracked text file/);
});

test('a marker in code fails', () => {
  const root = repo({ 'backend/thing.js': 'const a = 1;\n<<<<<<< HEAD\nconst b = 2;\n>>>>>>> other\n' });
  const { status, stderr } = run(root);
  assert.equal(status, 1);
  assert.match(stderr, /backend\/thing\.js:2/);
});

test('a block that is never closed fails', () => {
  const root = repo({ 'docs/note.md': 'one\n<<<<<<< HEAD\ntwo\n=======\nthree\n' });
  const { status, stderr } = run(root);
  assert.equal(status, 1);
  assert.match(stderr, /docs\/note\.md:2: a conflict block that is never closed/);
});

test('a close marker with no open above it fails', () => {
  const root = repo({ 'docs/note.md': 'one\n>>>>>>> other\n' });
  const { status, stderr } = run(root);
  assert.equal(status, 1);
  assert.match(stderr, /a >>>>>>> close marker with no <<<<<<< above it/);
});
