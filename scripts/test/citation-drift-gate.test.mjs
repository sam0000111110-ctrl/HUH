// The gate this proves is the one that answers a question the old checker could not: is this the line
// the row is about, or only a real line that carries the row's word.
//
// Every case here is a citation that the checker as it stood at f982d4aa exits 0 on - that is not an
// assertion about a copy of the old code, it is the old code, read out of git and run against the same
// fixture. A rule that only fails trees the previous rule also failed would be worth nothing.
//
// The four classes, in the order they were caught by hand:
//   1. a moved address that still lands on a real line (`:2` -> `:11`, both carry the identifier);
//   2. a swapped definition-and-call pair, where both addresses carry the identifier and only the
//      pairing with the sentence is wrong;
//   3. a literal `None` written by a positional rewrite - not a number, so the old pattern skipped it
//      and the row's citation count dropped with a green exit code;
//   4. a range that brackets the wrong block, with the row's identifier inside it.
//
// And the rules that keep the new ones honest: a repeated address with prose between the mentions is
// not a collapse; a cited line that was rewritten fails instead of passing silently; a deleted
// fingerprints or inventory file fails instead of turning its rule off; and the shift report prints
// without failing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const CHECKER = path.resolve(new URL('../check-doc-citations.mjs', import.meta.url).pathname);
const REPO = path.resolve(path.dirname(CHECKER), '..');
// The checker as it stood before this rule, so "the old gate passes this" is run rather than claimed.
// If this commit ever stops resolving, this test fails loudly instead of quietly dropping the proof.
const BEFORE = 'f982d4aa';

// Line numbers are load-bearing in every case below, so the fixture says what each line is:
//   2  the declaration of doTheThing
//   6  the declaration of other
//   11 a call site that carries doTheThing without being the line the row means
const THING = [
  '// 1',
  'export function doTheThing() {',
  '  return 1;',
  '}',
  '// 5',
  'export function other() {',
  '  return 2;',
  '}',
  '// 9',
  'export function useIt() {',
  '  return doTheThing();',
  '}',
  ''
].join('\n');

function oldChecker() {
  const body = execFileSync('git', ['show', `${BEFORE}:scripts/check-doc-citations.mjs`], {
    cwd: REPO,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024
  });
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'old-checker-')), 'check-doc-citations.mjs');
  fs.writeFileSync(file, body);
  return file;
}

function fixture({ doc, thing = THING, files = {}, git = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'citation-drift-'));
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'thing.js'), thing);
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(root, name), body);
  fs.writeFileSync(path.join(root, 'docs', 'note.md'), doc);
  if (git) {
    const run = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
    run('init', '-q');
    run('config', 'user.email', 'test@example.invalid');
    run('config', 'user.name', 'test');
    run('add', '-A');
    run('commit', '-qm', 'fixture');
  }
  return root;
}

function runIn(root, checker, args = []) {
  const result = spawnSync('node', [checker, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, DOC_CITATIONS_ROOT: root }
  });
  return { code: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

const run = (root, args = []) => runIn(root, CHECKER, args);
const runOld = (root, args = []) => runIn(root, oldChecker(), args);
const GATE = ['--strict', '--check-symbols', '--check-fingerprints', '--check-inventory'];

function seed(root) {
  const fingerprints = run(root, ['--write-fingerprints']);
  assert.equal(fingerprints.code, 0, `seeding the fingerprints should pass: ${fingerprints.stderr}`);
  const inventory = run(root, ['--write-inventory']);
  assert.equal(inventory.code, 0, `seeding the inventory should pass: ${inventory.stderr}`);
}

const docPath = (root) => path.join(root, 'docs', 'note.md');
const thingPath = (root) => path.join(root, 'src', 'thing.js');

test('class 1: an address rewritten to another real line carrying the identifier', () => {
  const root = fixture({ doc: 'The rule lives in `doTheThing` (`src/thing.js:2`).\n' });
  seed(root);
  // The positional rewrite: the same row, a different real line, and that line carries the word.
  fs.writeFileSync(docPath(root), 'The rule lives in `doTheThing` (`src/thing.js:11`).\n');

  const before = runOld(root, GATE);
  assert.equal(before.code, 0, `the old gate must pass this to be worth replacing: ${before.stderr}`);

  const after = run(root, GATE);
  assert.equal(after.code, 1, `the new gate must refuse it: ${after.stdout}`);
  assert.match(after.stderr, /src\/thing\.js:11: docs\/citation-fingerprints\.txt records no fingerprint for it/);
});

test('class 2: two rows that trade a definition address and a call address', () => {
  const root = fixture({
    doc:
      'The declaration is `doTheThing` (`src/thing.js:2`).\n' +
      'The call is `doTheThing` (`src/thing.js:11`).\n'
  });
  seed(root);
  fs.writeFileSync(
    docPath(root),
    'The declaration is `doTheThing` (`src/thing.js:11`).\n' +
      'The call is `doTheThing` (`src/thing.js:2`).\n'
  );

  const before = runOld(root, GATE);
  assert.equal(before.code, 0, `both lines carry doTheThing, so the old rule passes: ${before.stderr}`);

  const after = run(root, GATE);
  assert.equal(after.code, 1, `the swap must fail: ${after.stdout}`);
  assert.match(after.stderr, /records this address for 1 other row in this doc and not for this one, so either the row's text changed or two rows traded addresses/);
});

test('class 3: a literal None where a line number was, which the old pattern never saw', () => {
  const root = fixture({
    doc: 'The rule lives in `doTheThing` (`src/thing.js:2`) and the other in `other` (`src/thing.js:6`).\n'
  });
  seed(root);
  fs.writeFileSync(
    docPath(root),
    'The rule lives in `doTheThing` (`src/thing.js:2`) and the other in `other` (`src/thing.js:None`).\n'
  );

  const before = runOld(root, GATE);
  assert.equal(before.code, 0, `None is not a number, so the old pattern skips it: ${before.stderr}`);
  assert.doesNotMatch(before.stderr, /None/, 'the old gate never mentions the token it could not read');

  const after = run(root, GATE);
  assert.equal(after.code, 1, `the new gate must refuse it: ${after.stdout}`);
  assert.match(after.stderr, /`None` is not in src\/thing\.js: a colon followed by something that is not a number/);
  assert.match(after.stderr, /this row cites 1 address and its text is unchanged .* which records 2 for it/);
});

test('class 4: a range that brackets the wrong block, identifier included', () => {
  const root = fixture({ doc: 'The rule lives in `doTheThing` (`src/thing.js:2-4`).\n' });
  seed(root);
  fs.writeFileSync(docPath(root), 'The rule lives in `doTheThing` (`src/thing.js:10-12`).\n');

  const before = runOld(root, GATE);
  assert.equal(before.code, 0, `line 11 carries doTheThing, so the old range rule passes: ${before.stderr}`);

  const after = run(root, GATE);
  assert.equal(after.code, 1, `the new gate must refuse it: ${after.stdout}`);
  assert.match(after.stderr, /src\/thing\.js:10-12: docs\/citation-fingerprints\.txt records no fingerprint for it/);
});

test('a cited line that was rewritten fails, and the old content is proposed where it moved', () => {
  const root = fixture({ doc: 'The rule lives in `doTheThing` (`src/thing.js:2`).\n' });
  seed(root);
  fs.writeFileSync(thingPath(root), `// a\n// b\n// c\n// d\n${THING}`);

  const after = run(root, GATE);
  assert.equal(after.code, 1, `a move under a correct address must fail: ${after.stdout}`);
  assert.match(after.stderr, /the content it recorded is at src\/thing\.js:6, which is a proposal for a person to approve and not a rewrite/);
});

test('a cited line that was rewritten in place fails rather than passing silently', () => {
  const root = fixture({ doc: 'The rule lives in `doTheThing` (`src/thing.js:2`).\n' });
  seed(root);
  // Same address, different statement: nothing to propose, and a person has to say whether the row
  // is still true. A tool that accepted this would be approving its own evidence.
  fs.writeFileSync(
    thingPath(root),
    THING.replace('export function doTheThing() {', 'export function doTheThingRenamed() {')
  );

  const after = run(root, GATE);
  assert.equal(after.code, 1, `a rewritten line must fail: ${after.stdout}`);
  assert.match(after.stderr, /the content it recorded is not in src\/thing\.js any more, so the cited lines were rewritten/);
});

test('an address repeated with prose between the mentions is not a collapse', () => {
  // The tree carries 87 rows like this - one line cited two or three times for two or three clauses
  // it answers - and a rule that failed them would fail the tree it protects.
  const root = fixture({
    doc:
      'The gate reads it twice: `doTheThing` (`src/thing.js:2`) is the declaration, and the `doTheThing` ' +
      'at (`src/thing.js:2`) is the same line named again for the second clause.\n'
  });
  seed(root);
  const result = run(root, GATE);
  assert.equal(result.code, 0, `a repeat with words between it is not a collapse: ${result.stderr}`);
  assert.match(result.stdout, /0 rows citing one file at one line twice with nothing between the two/);
});

test('two addresses collapsed onto one line with nothing between them fails', () => {
  const root = fixture({
    doc: '`doTheThing` and `other` live at (`src/thing.js:2`, `src/other.js:2`).\n',
    files: { 'src/other.js': '// 1\nexport function other() {\n  return 2;\n}\n' }
  });
  seed(root);
  // A positional rewrite that maps both facts onto one line: same number of addresses, one line fewer.
  fs.writeFileSync(docPath(root), '`doTheThing` and `other` live at (`src/thing.js:2`, `src/thing.js:2`).\n');
  const result = run(root, GATE);
  assert.equal(result.code, 1, `the collapsed shape must fail: ${result.stdout}`);
  assert.match(result.stderr, /with nothing between them but punctuation - that is two facts collapsed onto one address/);
  assert.match(result.stderr, /it now names 1 distinct line where docs\/citation-inventory\.txt records 2/);
});

test('deleting a recorded file turns its rule red, not off', () => {
  const root = fixture({ doc: 'The rule lives in `doTheThing` (`src/thing.js:2`).\n' });
  seed(root);
  fs.unlinkSync(path.join(root, 'docs', 'citation-fingerprints.txt'));
  const noFingerprints = run(root, GATE);
  assert.equal(noFingerprints.code, 1, 'a missing fingerprint file is not a passing fingerprint file');
  assert.match(noFingerprints.stderr, /records no fingerprint for it/);

  seed(root);
  fs.unlinkSync(path.join(root, 'docs', 'citation-inventory.txt'));
  const noInventory = run(root, GATE);
  assert.equal(noInventory.code, 1, 'a missing inventory is not a passing inventory');
  assert.match(noInventory.stderr, /docs\/citation-inventory\.txt is not in this tree, so the rule that a row cannot change its citation count/);
});

test('the shift report prints and does not fail', () => {
  const root = fixture({ doc: 'The rule lives in `doTheThing` (`src/thing.js:2`).\n', git: true });
  const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  seed(root);
  // The branch adds four lines above the address and leaves the number alone. The fingerprint rule
  // fails this - correctly - so the shift report is asked about the tree as it was, where it is the
  // only thing that can see the move.
  fs.writeFileSync(thingPath(root), `// a\n// b\n// c\n// d\n${THING}`);
  // Committed, because the shift is read from the branch's own diff: `git diff base..HEAD` says nothing
  // about a working tree, and a report that read the working tree would not describe a pull request.
  execFileSync('git', ['add', '-A'], { cwd: root, stdio: 'ignore' });
  execFileSync('git', ['commit', '-qm', 'move the lines'], { cwd: root, stdio: 'ignore' });
  const report = run(root, ['--base', base, '--warn-shifts']);
  assert.equal(report.code, 0, `a report must not fail the run: ${report.stderr}${report.stdout}`);
  assert.match(report.stdout, /src\/thing\.js gained 4 lines above this address since/);
  assert.match(report.stdout, /the address did not change - the line it names now is src\/thing\.js:6/);
});

test('a new row is not a change to a reviewed row', () => {
  const root = fixture({ doc: 'The rule lives in `doTheThing` (`src/thing.js:2`).\n' });
  seed(root);
  fs.appendFileSync(docPath(root), 'A second row, added after the inventory was written: `other` (`src/thing.js:6`).\n');
  // The inventory is the rule under test here: a row nobody has counted before is a row with nothing to
  // compare, so it is reported and not failed. Its citation still needs a reviewed fingerprint, which is
  // the separate rule the case after this one covers.
  const result = run(root, ['--check-inventory']);
  assert.equal(result.code, 0, `adding a row is not changing one: ${result.stderr}`);
  assert.match(result.stdout, /1 rows the file does not list/);
  const withFingerprints = run(root, GATE);
  assert.equal(withFingerprints.code, 1, 'a new citation still needs a fingerprint a person has seen');
  assert.match(withFingerprints.stderr, /docs\/citation-fingerprints\.txt records no fingerprint for it/);
});

// The form a person types by hand has to be the gate. `--strict` used to mean only "the symbol is on
// the cited line", so it printed "Fingerprints (not checked)" and exited 0 on a citation whose lines
// had been rewritten - a false green out of the short invocation, which is the defect these rules
// exist to remove, one level up.
test('--strict alone is the gate: it carries the fingerprint rule', () => {
  const root = fixture({ doc: 'The rule lives in `doTheThing` (`src/thing.js:2`).\n' });
  seed(root);
  fs.writeFileSync(docPath(root), 'The rule lives in `doTheThing` (`src/thing.js:11`).\n');

  const short = run(root, ['--strict']);
  assert.equal(short.code, 1, `--strict alone must refuse a moved address: ${short.stdout}`);
  assert.match(short.stderr, /src\/thing\.js:11: docs\/citation-fingerprints\.txt records no fingerprint for it/);
  assert.doesNotMatch(short.stdout, /Fingerprints \(not checked/);
});

test('--strict alone is the gate: it carries the inventory rule', () => {
  // Two lines that both carry the row's word, so the only rule this tree breaks is the one under test.
  const root = fixture({ doc: 'The rules live in `doTheThing` (`src/thing.js:2`, `src/thing.js:11`).\n' });
  seed(root);
  fs.writeFileSync(docPath(root), 'The rules live in `doTheThing` (`src/thing.js:2`, `src/thing.js:2`).\n');

  const short = run(root, ['--strict']);
  assert.equal(short.code, 1, `--strict alone must refuse the collapsed pair: ${short.stdout}`);
  assert.match(short.stderr, /two facts collapsed onto one address|two facts have been collapsed onto one address/);
});

test('a run that skips a rule is not a verdict, and exits 2 rather than 0', () => {
  const root = fixture({ doc: 'The rule lives in `doTheThing` (`src/thing.js:2`).\n' });
  seed(root);
  fs.writeFileSync(docPath(root), 'The rule lives in `doTheThing` (`src/thing.js:11`).\n');

  // The address moved and the symbol rule is satisfied by it, so the only rule that would fail this
  // tree is the one being switched off. The run must not report that as a pass.
  const opted = run(root, ['--strict', '--no-fingerprints']);
  assert.equal(opted.code, 2, `an opted-out run exits 2, not 0 and not 1: ${opted.stdout}${opted.stderr}`);
  assert.match(opted.stdout, /This run is not a verdict: it skipped the fingerprint rule \(--no-fingerprints\)/);
  assert.match(opted.stdout, /it exits 2 for that reason rather than 0/);
});

test('strict fails for the exact live continuation whose fingerprint entry alone is removed', () => {
  const root = fixture({ doc: 'The evidence is `src/thing.js:2` and `:11`.\n' });
  seed(root);
  assert.equal(run(root, ['--strict']).code, 0);
  const manifest = path.join(root, 'docs', 'citation-fingerprints.txt');
  const lines = fs.readFileSync(manifest, 'utf8').split('\n');
  const remove = 'src/thing.js:11';
  assert.equal(lines.filter((line) => line.split('|')[2] === remove).length, 1);
  fs.writeFileSync(manifest, lines.filter((line) => line.split('|')[2] !== remove).join('\n'));
  const result = run(root, ['--strict']);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /docs\/note\.md:1 cites :11 \(continuing src\/thing\.js\): docs\/citation-fingerprints\.txt records no fingerprint for it/);
  assert.doesNotMatch(result.stderr, /cites src\/thing\.js:2:/);
});

test('strict refuses a continuation with no preceding file to fingerprint', () => {
  const root = fixture({ doc: 'The evidence is at `:11`.\n' });
  seed(root);
  const result = run(root, ['--strict']);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /docs\/note\.md:1 cites :11: no preceding file on this line/);
});
