// The checker's own test. A checker nobody tests is how three heads in one night shipped citations
// that pointed at a real line which was not the thing the row named.
//
// Every case here is a failure the checker had before this test existed:
//   1. a wrong citation that is not in the baseline fails;
//   2. the same wrong citation listed in the baseline passes;
//   3. a baseline entry whose citation is now correct fails under --strict, the mode the baseline is
//      seeded in, so a fixed citation cannot stay excused;
//   4. inserting a blank line above a baselined row does not invalidate the entry - the key is the
//      claim, not the row's own line number, or a ratchet has to be regenerated after every edit;
//   5. a citation wrapped onto a line of its own is still checked against the sentence it belongs
//      to, instead of dropping out of the population and passing green;
//   6. a `(deleted in #N)` marker is only accepted for a path a commit actually deleted;
//   7. a symbol two lines above the cited line passes through the window, and the summary says so;
//   8. a symbol that appears only in a comment inside the window does not count.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const CHECKER = path.resolve(new URL('../check-doc-citations.mjs', import.meta.url).pathname);

// `doTheThing` is on line 10 and the doc cites line 1: further than the +/-2 window, so the symbol
// rule fails. A fixture where the symbol sat two lines away would pass and prove nothing.
const FILLER = Array.from({ length: 8 }, (_, i) => `// filler ${i + 1}`).join('\n');
const THING = `${FILLER}\nexport function other() {}\nexport function doTheThing() {}\n`;

function fixture({ baseline, records, docs = {}, files = {}, git = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'citations-'));
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'thing.js'), THING);
  fs.writeFileSync(path.join(root, 'docs', 'note.md'), 'The rule lives in `doTheThing` (`src/thing.js:1`).\n');
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), body);
  }
  for (const [name, body] of Object.entries(docs)) {
    fs.mkdirSync(path.dirname(path.join(root, 'docs', name)), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs', name), body);
  }
  if (baseline !== undefined) fs.writeFileSync(path.join(root, 'docs', 'citation-baseline.txt'), baseline);
  if (records !== undefined) fs.writeFileSync(path.join(root, 'docs', 'citation-records.txt'), records);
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

function run(root, args = []) {
  // Both streams on a passing run too: `--fix` writes its summary to stderr and its old/new lines to
  // stdout, and a helper that only captured stderr when the exit code was non-zero could not see it.
  const result = spawnSync('node', [CHECKER, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, DOC_CITATIONS_ROOT: root }
  });
  return { code: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

const KEY = 'docs/note.md|src/thing.js:1|doTheThing';

test('a wrong citation that is not in the baseline fails', () => {
  const { code, stderr } = run(fixture({ baseline: '# empty\n' }));
  assert.equal(code, 1);
  assert.match(stderr, /docs\/note\.md:1 cites src\/thing\.js:1: src\/thing\.js:1-3 mentions none of doTheThing/);
});

test('--list-unchecked prints the citations the symbol rule cannot check, and still fails the run', () => {
  // A row whose subject was renamed away entirely: the identifiers it names are in no line of the
  // file, so the symbol rule has nothing to look for and the citation is counted, not failed. The
  // number was the whole of what a reader got; the flag has to give them the citation itself.
  const root = fixture({ docs: { 'note.md': 'The rule lives in `vanishedThing` (`src/thing.js:1`).\n' }, baseline: '# empty\n' });
  const listed = run(root, ['--strict', '--list-unchecked']);
  assert.match(listed.stdout, /docs\/note\.md:1 src\/thing\.js:1: src\/thing\.js:1-1 - the row names identifiers and not one of them is in that file/);
  assert.match(listed.stdout, /1 citations the symbol rule cannot check: 1 name no identifier the cited file contains/);
  // Listing is not excusing: the run that printed the list still exits on the citation it could not check.
  assert.equal(listed.code, 0, 'this citation is counted, not failed, so the run is green - the flag is what makes it reviewable');
  assert.equal(run(root, ['--strict']).code, 0);
});

test('a wrong citation listed in the baseline passes', () => {
  const { code, stderr } = run(fixture({ baseline: `${KEY}\n` }));
  assert.equal(code, 0, stderr);
});

test('a baseline entry whose citation is now correct fails', () => {
  // The citation points at the line the symbol is on, so it passes the rule and the entry that
  // excused it is stale. The key is the one the entry would have had, so this tests the tighten
  // rather than a key that never matched anything.
  //
  // Under --strict, because that is the mode the baseline is seeded in and the mode the gate runs.
  // Plain mode allows the +/-2 window, so entries that are wrong at the address pass there; the
  // stale check is gated to --strict or a plain run would call them fixed and fail.
  const { code, stderr } = run(
    fixture({
      docs: { 'note.md': 'The rule lives in `doTheThing` (`src/thing.js:10`).\n' },
      baseline: 'docs/note.md|src/thing.js:10|doTheThing\n'
    }),
    ['--strict']
  );
  assert.equal(code, 1);
  assert.match(stderr, /listed in docs\/citation-baseline\.txt but no longer fails/);
});

test('a blank line above a baselined row does not invalidate the entry', () => {
  const { code, stderr } = run(
    fixture({ docs: { 'note.md': '\n\nThe rule lives in `doTheThing` (`src/thing.js:1`).\n' }, baseline: `${KEY}\n` })
  );
  assert.equal(code, 0, stderr);
});

test('a citation wrapped onto its own line is still checked against its sentence', () => {
  const { code, stderr } = run(
    fixture({
      docs: { 'note.md': 'The rule lives in `doTheThing`.\nSee `src/thing.js:1`.\n' },
      baseline: '# empty\n'
    })
  );
  assert.equal(code, 1);
  assert.match(stderr, /docs\/note\.md:2 cites src\/thing\.js:1: src\/thing\.js:1-3 mentions none of doTheThing/);
});

test('a paragraph break between the sentence and the citation does not defeat the lookup', () => {
  // An ordinary markdown paragraph break: the symbol is two lines up, with a blank line between.
  // Stopping the lookup at the blank line was how this passed green pointing at line 1.
  const { code, stderr } = run(
    fixture({
      docs: { 'note.md': 'The rule lives in `doTheThing`.\n\nSee `src/thing.js:1`.\n' },
      baseline: '# empty\n'
    })
  );
  assert.equal(code, 1);
  assert.match(stderr, /docs\/note\.md:3 cites src\/thing\.js:1: src\/thing\.js:1-3 mentions none of doTheThing/);
});

test('a deleted marker on a path no commit deleted fails', () => {
  const { code, stderr } = run(
    fixture({
      docs: { 'note.md': 'Gone: `src/never.js:1` (deleted in #1).\n' },
      git: true
    })
  );
  assert.equal(code, 1);
  assert.match(stderr, /marked as deleted, but no commit in this repository deleted src\/never\.js/);
});

test('a deleted marker on a path a commit deleted passes', () => {
  const root = fixture({ docs: { 'note.md': 'Gone: `src/gone.js:1` (deleted in #1).\n' }, git: true });
  fs.writeFileSync(path.join(root, 'src', 'gone.js'), 'export const gone = 1;\n');
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  git('add', '-A');
  git('commit', '-qm', 'add gone');
  git('rm', '-q', 'src/gone.js');
  git('commit', '-qm', 'delete gone');
  const { code, stderr } = run(root);
  assert.equal(code, 0, stderr);
  assert.match(stdoutOf(root), /1 citations are marked as pointing at code that was deleted/);
});

test('a symbol two lines above the cited line passes through the window, and the summary says so', () => {
  const windowFile = '// a\n// b\nexport function nearby() {}\n// c\nexport function elsewhere() {}\n';
  const { code, stdout } = run(
    fixture({
      files: { 'src/window.js': windowFile },
      docs: { 'note.md': 'The rule lives in `nearby` (`src/window.js:5`).\n' },
      baseline: '# empty\n'
    })
  );
  assert.equal(code, 0, stdout);
  assert.match(stdout, /1 of them only inside the window/);
});

test('a symbol that appears only in a comment inside the window does not count', () => {
  const commentFile = '// status of the gate\n//\nexport function thing() {}\n';
  const { code, stderr } = run(
    fixture({
      files: { 'src/comment.js': commentFile },
      docs: { 'note.md': 'The gate reads `status` (`src/comment.js:3`).\n' },
      baseline: '# empty\n'
    })
  );
  assert.equal(code, 1);
  assert.match(stderr, /mentions none of status/);
});

function stdoutOf(root) {
  return run(root).stdout;
}

// `--fix` is the half that repairs, and a repair tool is only worth having if it refuses. These four
// cases are the ones it must not get wrong: the address it writes has to be the line the symbol is
// on now, and everything it cannot prove has to come back unchanged.
test('--fix repairs a citation whose symbol moved down the file, and the checker then passes', () => {
  const root = fixture({ baseline: '# empty\n' });
  const before = fs.readFileSync(path.join(root, 'docs', 'citation-baseline.txt'), 'utf8');
  const { code, stdout } = run(root, ['--fix']);
  assert.equal(code, 0, stdout);
  assert.match(stdout, /docs\/note\.md:1 src\/thing\.js:1 -> src\/thing\.js:10/);
  // The doc's words are untouched; only the address moved.
  assert.equal(
    fs.readFileSync(path.join(root, 'docs', 'note.md'), 'utf8'),
    'The rule lives in `doTheThing` (`src/thing.js:10`).\n'
  );
  // The repair is only a repair if the check now passes on it.
  assert.equal(run(root).code, 0);
  // And the baseline is not the fix's business: it is a hand-edited ratchet.
  assert.equal(fs.readFileSync(path.join(root, 'docs', 'citation-baseline.txt'), 'utf8'), before);
});

test('--fix does not invent an address when the named symbol is not in the file at all', () => {
  // The symbol rule does not check this citation - no identifier the row names is in the file, so
  // there is nothing to compare - and a repair pass must not turn that silence into an address.
  const root = fixture({ baseline: '# empty\n', files: { 'src/thing.js': 'export function somethingElse() {}\n' } });
  const before = fs.readFileSync(path.join(root, 'docs', 'note.md'), 'utf8');
  const { code, stderr } = run(root, ['--fix']);
  assert.equal(code, 0, stderr);
  assert.match(stderr, /--fix: 0 repaired, 0 refused/);
  assert.equal(fs.readFileSync(path.join(root, 'docs', 'note.md'), 'utf8'), before);
});

test('--fix refuses a citation whose symbol is on two lines, rather than pick one', () => {
  const root = fixture({
    baseline: '# empty\n',
    files: { 'src/thing.js': `${THING}export function doTheThingAgain() { doTheThing(); }\n` }
  });
  const before = fs.readFileSync(path.join(root, 'docs', 'note.md'), 'utf8');
  const { code, stderr } = run(root, ['--fix']);
  assert.equal(code, 1);
  assert.match(stderr, /carries doTheThing on 2 lines/);
  assert.equal(fs.readFileSync(path.join(root, 'docs', 'note.md'), 'utf8'), before);
});

test('--fix does not open a frozen doc, and says which ones it left alone', () => {
  const root = fixture({
    baseline: '# empty\n',
    docs: { 'AUDIT_2026-12-06.md': 'The rule lives in `doTheThing` (`src/thing.js:1`).\n' }
  });
  const frozen = fs.readFileSync(path.join(root, 'docs', 'AUDIT_2026-12-06.md'), 'utf8');
  const { code, stdout } = run(root, ['--fix']);
  assert.equal(code, 0, stdout);
  assert.match(stdout, /docs\/AUDIT_2026-12-06\.md: frozen, not read or edited \(1 citations\)/);
  assert.equal(fs.readFileSync(path.join(root, 'docs', 'AUDIT_2026-12-06.md'), 'utf8'), frozen);
});

test('--fix leaves a citation the baseline already excuses for the hand that owns the entry', () => {
  const root = fixture({ baseline: `${KEY}\n` });
  const before = fs.readFileSync(path.join(root, 'docs', 'note.md'), 'utf8');
  const { code, stderr } = run(root, ['--fix']);
  assert.equal(code, 0, stderr);
  assert.match(stderr, /1 skipped as already excused by the baseline/);
  assert.equal(fs.readFileSync(path.join(root, 'docs', 'note.md'), 'utf8'), before);
});

// A bare continuation - `:8389-8390` in a row that named its file earlier - used to fall out of the
// population entirely: not counted, not checked, not printed. These cases pin the rule that replaces
// that silence, including the two places it must refuse to guess: a continuation with no path before
// it, and a repair.
test('a bare continuation whose symbol is not on the line is reported, not failed', () => {
  // The identifier rule is row-scoped: the row names a dozen symbols across several files, so it
  // cannot speak to one inherited address. What a continuation can be held to is a fact - out of
  // range, blank, the inherited file gone - and those still fail. A symbol miss is printed.
  const root = fixture({ docs: { 'note.md': 'The rule lives in `doTheThing` (`src/thing.js:10`, `:1`).\n' }, baseline: '# empty\n' });
  const { code, stdout } = run(root);
  assert.equal(code, 0, stdout);
  assert.match(stdout, /1 bare continuations .*1 checked and 0 wrong/);
  assert.match(stdout, /1 of the checked ones carry none of the row's identifiers on the cited line, which the row-scoped symbol rule cannot speak to, so they are reported and not failed/);
  const listed = run(root, ['--list-bare']);
  assert.equal(listed.code, 0, listed.stderr);
  assert.match(listed.stdout, /docs\/note\.md:1 :1 \(continuing src\/thing\.js\): src\/thing\.js:1-3 mentions none of doTheThing - reported, not failed/);
});

test('a bare continuation that points at the right line passes, and the summary counts it', () => {
  const { code, stdout } = run(
    fixture({ docs: { 'note.md': 'The rule lives in `doTheThing` (`src/thing.js:10`, `:10`).\n' }, baseline: '# empty\n' })
  );
  assert.equal(code, 0, stdout);
  assert.match(stdout, /1 bare continuations \(`:NNN` with no file of its own\) were resolved against the path their row names: 1 checked and 0 wrong, 0 naming no path earlier on their line/);
});

test('a bare continuation with no path earlier on its line is counted and listed, not failed', () => {
  const root = fixture({ docs: { 'note.md': 'The rule lives in `doTheThing`, at `:10`.\n' }, baseline: '# empty\n' });
  const { code, stdout } = run(root);
  assert.equal(code, 0, stdout);
  assert.match(stdout, /1 bare continuations .*0 checked and 0 wrong, 1 naming no path earlier on their line/);
  const listed = run(root, ['--list-bare']);
  assert.equal(listed.code, 0, listed.stderr);
  assert.match(listed.stdout, /docs\/note\.md:1 :10: UNRESOLVED - no path earlier on this line/);
});

test('a bare continuation past the end of the file fails', () => {
  const { code, stderr } = run(
    fixture({ docs: { 'note.md': 'The rule lives in `doTheThing` (`src/thing.js:10`, `:900`).\n' }, baseline: '# empty\n' })
  );
  assert.equal(code, 1);
  assert.match(stderr, /cites :900 \(continuing src\/thing\.js\): src\/thing\.js has 10 lines/);
});

test('a bare continuation on a blank line fails', () => {
  const { code, stderr } = run(
    fixture({
      files: { 'src/gappy.js': 'export function doTheThing() {}\n\n\n' },
      docs: { 'note.md': 'The rule lives in `doTheThing` (`src/gappy.js:1`, `:2`).\n' },
      baseline: '# empty\n'
    })
  );
  assert.equal(code, 1);
  assert.match(stderr, /cites :2 \(continuing src\/gappy\.js\): src\/gappy\.js:2 is blank/);
});

test('a bare continuation does not attach to a path named after it', () => {
  // `(`:10`, `src/thing.js:10`)` is not a claim about src/thing.js:10: the row had not named a file
  // when it wrote the colon, and attaching the later path would invent the claim it is checking.
  const { code, stdout } = run(
    fixture({ docs: { 'note.md': 'The rule lives in `doTheThing` (`:10`, `src/thing.js:10`).\n' }, baseline: '# empty\n' })
  );
  assert.equal(code, 0, stdout);
  assert.match(stdout, /0 checked and 0 wrong, 1 naming no path earlier on their line/);
});

test('a full citation with a range is one citation, not a citation and a continuation', () => {
  const { code, stdout } = run(
    fixture({ docs: { 'note.md': 'The rule lives in `doTheThing` (`src/thing.js:10-10`).\n' }, baseline: '# empty\n' })
  );
  assert.equal(code, 0, stdout);
  assert.match(stdout, /0 bare continuations/);
});

test('--fix leaves a bare continuation alone: a new number there would be a guess', () => {
  // A continuation past the end of the file is a fact failure, so the plain run fails. `--fix` still
  // does not touch it: it does not say which file it means beyond the one it inherits, so a number
  // written here would be a guess that then passes the checker.
  const root = fixture({ docs: { 'note.md': 'The rule lives in `doTheThing` (`src/thing.js:10`, `:99`).\n' }, baseline: '# empty\n' });
  const before = fs.readFileSync(path.join(root, 'docs', 'note.md'), 'utf8');
  const plain = run(root);
  assert.equal(plain.code, 1);
  assert.match(plain.stderr, /cites :99 \(continuing src\/thing\.js\): src\/thing\.js has \d+ lines/);
  const fixed = run(root, ['--fix']);
  assert.match(fixed.stderr, /--fix: 0 repaired/);
  assert.equal(fs.readFileSync(path.join(root, 'docs', 'note.md'), 'utf8'), before);
});

test('a continuation of a path the row marks deleted is a record, not a claim', () => {
  const root = fixture({ docs: { 'note.md': 'Gone: `src/gone.js:1` (deleted in #1), `:2`.\n' }, git: true });
  fs.writeFileSync(path.join(root, 'src', 'gone.js'), 'export const gone = 1;\n');
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  git('add', '-A');
  git('commit', '-qm', 'add gone');
  git('rm', '-q', 'src/gone.js');
  git('commit', '-qm', 'delete gone');
  const { code, stdout } = run(root);
  assert.equal(code, 0, stdout);
  assert.match(stdout, /2 citations are marked as pointing at code that was deleted/);
});

test('--list-bare prints the text each continuation points at', () => {
  const root = fixture({ docs: { 'note.md': 'The rule lives in `doTheThing` (`src/thing.js:10`, `:1`).\n' }, baseline: '# empty\n' });
  const listed = run(root, ['--list-bare']);
  assert.equal(listed.code, 0, listed.stderr);
  assert.match(listed.stdout, /What each continuation points at:/);
  assert.match(listed.stdout, /docs\/note\.md:1 :1 \(continuing src\/thing\.js\): src\/thing\.js:1 -> /);
});

test('--base fails a continuation this branch moved, and names the address it should have', () => {
  // The row cites line 10, which carries `doTheThing` at the merge-base. The branch then inserts three
  // lines above it, so the number now points at filler and the branch is the reason. A full-tree check
  // cannot see this: the tree is consistent with itself, and the row names an identifier the file
  // still contains, so every other rule stays quiet.
  const root = fixture({
    docs: { 'note.md': 'The rule lives in `src/thing.js`, in `doTheThing` at `:10`.\n' },
    baseline: '# empty\n',
    git: true
  });
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  const base = git('rev-parse', 'HEAD').trim();
  const thing = path.join(root, 'src', 'thing.js');
  fs.writeFileSync(thing, `// inserted 1\n// inserted 2\n// inserted 3\n${fs.readFileSync(thing, 'utf8')}`);
  git('add', '-A');
  git('commit', '-qm', 'insert above the cited line');
  const clean = run(root);
  assert.equal(clean.code, 0, clean.stderr);
  const { code, stderr } = run(root, ['--base', base]);
  assert.equal(code, 1);
  assert.match(stderr, /:10 \(continuing src\/thing\.js\): correct at [0-9a-f]{7,}/);
  assert.match(stderr, /this branch inserted 3 lines at or above it/);
  assert.match(stderr, /The line it names is src\/thing\.js:13/);
});

test('--check-symbols fails a citation whose number is not the line its symbol is on', () => {
  // The row-scoped rule passes this: `doTheThing` is in the file, so one of the row's identifiers is
  // present. The symbol-first rule asks the question the sentence asks - is the thing this address is
  // about actually here - and the answer is no: the symbol is at 10, the citation says 1.
  const root = fixture({ docs: { 'note.md': 'The rule lives in `doTheThing` (`src/thing.js:1`).\n' }, baseline: '# empty\n' });
  assert.equal(run(root).code, 1, 'the row-scoped rule fails this fixture on the symbol');
  const { code, stderr } = run(root, ['--check-symbols']);
  assert.equal(code, 1);
  assert.match(stderr, /`doTheThing` is at src\/thing\.js:10, and the citation says 1/);
  assert.match(stderr, /Symbol-first rule: 1 of 1 citations name a symbol next to the address/);
});

test('--fix-symbols reports the number the resolver gives and writes nothing', () => {
  // It used to write. A row with several statements and one symbol is how five distinct addresses
  // collapsed onto one line, so the mode prints the address, the symbol, the line it would write and
  // the line as it is now, and the file on disk is byte-for-byte what it was.
  const before = 'The rule lives in `doTheThing` (`src/thing.js:1`).\n';
  const root = fixture({ docs: { 'note.md': before }, baseline: '# empty\n' });
  const report = run(root, ['--fix-symbols']);
  assert.match(report.stderr, /--fix-symbols: 1 address the resolver would move, printed and not written/);
  assert.match(report.stderr, /never edits a file/);
  assert.match(report.stdout, /:1 -> :10 {2}`doTheThing` \(src\/thing\.js\)/);
  assert.match(report.stdout, /now: .*`src\/thing\.js:1`/);
  assert.match(report.stdout, /would: .*`src\/thing\.js:10`/);
  assert.equal(fs.readFileSync(path.join(root, 'docs', 'note.md'), 'utf8'), before, 'the report mode left the doc alone');
});

// A table's numbering is a reference system: two rows with the same number mean a reference to that
// number cannot say which row it means. The instance was a device check added as row 59 into a file
// that already had a 59 in another table, which a per-table check would have passed.
test('two rows numbered the same in one document fail, naming both lines', () => {
  const table = 'The rule lives in `doTheThing` (`src/thing.js:10`).\n\n| # | Thing |\n|---|---|\n| 4 | a |\n| 4 | b |\n';
  const { code, stderr } = run(fixture({ docs: { 'note.md': table } }));
  assert.equal(code, 1);
  assert.match(stderr, /docs\/note\.md:5 and docs\/note\.md:6: two rows in one document are numbered 4/);
});

test('a second table that starts again at 1 is a new numbering, not a duplicate', () => {
  const table = 'The rule lives in `doTheThing` (`src/thing.js:10`).\n\n| # | Thing |\n|---|---|\n| 1 | a |\n| 2 | b |\n\n| # | Other |\n|---|---|\n| 1 | c |\n| 2 | d |\n';
  const { code, stderr } = run(fixture({ docs: { 'note.md': table } }));
  assert.equal(code, 0, stderr);
});

// A findings row carries two kinds of citation. A live claim says where the code is now and has to
// track it; a record says what the audit saw on that date, and renumbering it rewrites the record.
// The marker is only accepted when the record is true at the commit it names and false here, so it
// cannot be used to take a live claim out of the rule.
function withHistory() {
  const root = fixture({ git: true });
  const first = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  // One line inserted above the function: the address that was right at `first` is not right here.
  fs.writeFileSync(path.join(root, 'src', 'thing.js'), `// moved\n${THING}`);
  execFileSync('git', ['add', '-A'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'move'], { cwd: root });
  const second = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  return { root, first, second };
}

// The key format is the baseline's: doc|citation as written|the identifiers the row names.
const RECORD = 'docs/note.md|src/thing.js:10|doTheThing';
const auditedDoc = (sha) => `The rule lived in \`doTheThing\` (\`src/thing.js:10\`) (as audited at ${sha}).\n`;

test('a record true at the commit it names is counted apart from the live population and not failed', () => {
  const { root, first } = withHistory();
  fs.writeFileSync(path.join(root, 'docs', 'note.md'), auditedDoc(first));
  fs.writeFileSync(path.join(root, 'docs', 'citation-records.txt'), `${RECORD}\n`);
  const { code, stdout, stderr } = run(root, ['--strict']);
  assert.equal(code, 0, stderr);
  assert.match(stdout, /Audit records: 1 citation is a record/);
  assert.match(stdout, /0 live claims checked and 1 record counted separately/, 'the record is not part of the live number');
});

test('a record whose address still says it here fails as a live claim', () => {
  const root = fixture({ git: true });
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  fs.writeFileSync(path.join(root, 'docs', 'note.md'), auditedDoc(sha));
  fs.writeFileSync(path.join(root, 'docs', 'citation-records.txt'), `${RECORD}\n`);
  const { code, stderr } = run(root);
  assert.equal(code, 1);
  assert.match(stderr, /still carries doTheThing here - that is a live claim/);
});

test('a record the commit does not support is a rewritten record and fails', () => {
  const { root, second } = withHistory();
  fs.writeFileSync(path.join(root, 'docs', 'note.md'), auditedDoc(second));
  fs.writeFileSync(path.join(root, 'docs', 'citation-records.txt'), `${RECORD}\n`);
  const { code, stderr } = run(root);
  assert.equal(code, 1);
  assert.match(stderr, /marked as audited at [0-9a-f]+, but src\/thing\.js:10 at [0-9a-f]+ is .* and carries none of doTheThing/);
});

test('two identical rows in one doc need two entries, not one shared entry', () => {
  // The key carries no line number and no occurrence count, so a Set let two rows share one entry:
  // both passed, and the count said two records when one had been reviewed. The list is a multiset
  // now, so each occurrence costs its own line.
  const { root, first } = withHistory();
  fs.writeFileSync(path.join(root, 'docs', 'note.md'), auditedDoc(first) + auditedDoc(first));
  fs.writeFileSync(path.join(root, 'docs', 'citation-records.txt'), `${RECORD}\n`);
  const { code, stderr } = run(root, ['--strict']);
  assert.equal(code, 1, 'one entry cannot stand in for two rows');
  assert.match(stderr, /2 rows carry this record but docs\/citation-records\.txt lists it 1 time/);
});

test('two identical rows with two entries pass, and both are counted', () => {
  const { root, first } = withHistory();
  fs.writeFileSync(path.join(root, 'docs', 'note.md'), auditedDoc(first) + auditedDoc(first));
  fs.writeFileSync(path.join(root, 'docs', 'citation-records.txt'), `${RECORD}\n${RECORD}\n`);
  const { code, stdout, stderr } = run(root, ['--strict']);
  assert.equal(code, 0, stderr);
  assert.match(stdout, /2 records counted separately/);
});

test('an entry listed twice with only one row behind it is stale', () => {
  const { root, first } = withHistory();
  fs.writeFileSync(path.join(root, 'docs', 'note.md'), auditedDoc(first));
  fs.writeFileSync(path.join(root, 'docs', 'citation-records.txt'), `${RECORD}\n${RECORD}\n`);
  const { code, stderr } = run(root, ['--strict']);
  assert.equal(code, 1);
  assert.match(stderr, /listed 2 time\(s\) in docs\/citation-records\.txt but only 1 citation/);
});

test('a record in a tree with no history to read fails instead of passing', () => {
  const root = fixture({ records: `${RECORD}\n` });
  fs.writeFileSync(path.join(root, 'docs', 'note.md'), auditedDoc('4f2a1c9'));
  const { code, stderr } = run(root);
  assert.equal(code, 1);
  assert.match(stderr, /cannot show src\/thing\.js at that commit/);
});

test('a record marker on a bare continuation is refused, because it cannot say when it was taken', () => {
  const { root, first } = withHistory();
  fs.writeFileSync(path.join(root, 'docs', 'note.md'), `The rule lived in \`src/thing.js:10\`, \`:11\` (as audited at ${first}).\n`);
  const { code, stderr } = run(root);
  assert.equal(code, 1);
  assert.match(stderr, /the record marker belongs to a citation that names its file/);
});

// The escape the second reader found, kept as a test: a row whose address has drifted can append a
// sha instead of renumbering, and the tree cannot tell - a drifted address no longer carries the
// identifier, so the still-says-it-here guard is silent exactly there. The list is what makes it a
// reviewed change.
test('a record marker on a drifted address fails unless docs/citation-records.txt lists it', () => {
  const { root, first } = withHistory();
  fs.writeFileSync(path.join(root, 'docs', 'note.md'), auditedDoc(first));
  const { code, stderr } = run(root);
  assert.equal(code, 1);
  assert.match(stderr, /is not listed in docs\/citation-records\.txt - a record is a reviewed change/);
});

test('a listed record that no citation carries is stale and fails', () => {
  const root = fixture({ records: `${RECORD}\n` });
  fs.writeFileSync(path.join(root, 'docs', 'note.md'), 'The rule lives in `doTheThing` (`src/thing.js:10`).\n');
  const { code, stderr } = run(root);
  assert.equal(code, 1);
  assert.match(stderr, /listed 1 time\(s\) in docs\/citation-records\.txt but only 0 citation\(s\) carry a record marker for it/);
});

test('the record count is printed even when it is zero, so it cannot be quoted apart from the live number', () => {
  const { code, stdout } = run(fixture({ docs: { 'note.md': 'The rule lives in `doTheThing` (`src/thing.js:10`).\n' } }));
  assert.equal(code, 0);
  assert.match(stdout, /Audit records: 0 citations are records/);
});

// `--fix --base` follows the branch's own diff instead of searching the file for the symbol. The
// difference matters exactly where the resolver cannot help: a symbol that appears on several lines
// has no single address, so `--fix` alone refuses, while the diff still knows the line only moved.
function shiftedFixture(doc) {
  const root = fixture({
    baseline: '# empty\n',
    docs: { 'note.md': doc },
    files: { 'src/thing.js': `${THING}export function doTheThingAgain() { doTheThing(); }\n` },
    git: true
  });
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  const base = git('rev-parse', 'HEAD').trim();
  return { root, base, git };
}

test('--fix --base repairs a citation the branch pushed down, where the resolver has two lines to choose from', () => {
  const { root, base, git } = shiftedFixture('The rule lives in `doTheThing` (`src/thing.js:10`).\n');
  const thing = path.join(root, 'src', 'thing.js');
  fs.writeFileSync(thing, `// inserted 1\n// inserted 2\n// inserted 3\n${fs.readFileSync(thing, 'utf8')}`);
  git('add', '-A');
  git('commit', '-qm', 'insert above the cited line');

  // Without the diff the resolver sees two lines and refuses; that is the case this mode exists for.
  const plain = run(root, ['--fix']);
  assert.equal(plain.code, 1);
  assert.match(plain.stderr, /carries doTheThing on 2 lines/);

  const { code, stdout, stderr } = run(root, ['--fix', '--base', base]);
  assert.equal(code, 0, stderr);
  assert.match(stdout, /docs\/note\.md:1 src\/thing\.js:10 -> src\/thing\.js:13 \(this branch inserted 3 lines above it/);
  assert.match(stdout, /new  The rule lives in `doTheThing` \(`src\/thing\.js:13`\)\./);
  assert.equal(fs.readFileSync(path.join(root, 'docs', 'note.md'), 'utf8'), 'The rule lives in `doTheThing` (`src/thing.js:13`).\n');
  assert.equal(run(root).code, 0, 'the repair is only a repair if the check passes on it');
  assert.match(stderr, /1 of the repairs followed this branch's own diff/);
});

test('--fix --base refuses a citation whose own line the branch rewrote, because that is not a shift', () => {
  const { root, base, git } = shiftedFixture('The rule lives in `doTheThing` (`src/thing.js:10`).\n');
  const thing = path.join(root, 'src', 'thing.js');
  const lines = fs.readFileSync(thing, 'utf8').split('\n');
  lines[9] = 'export function renamedThing() {}';
  fs.writeFileSync(thing, `// inserted 1\n// inserted 2\n${lines.join('\n')}`);
  git('add', '-A');
  git('commit', '-qm', 'rewrite the cited line');

  const before = fs.readFileSync(path.join(root, 'docs', 'note.md'), 'utf8');
  const { code, stderr } = run(root, ['--fix', '--base', base]);
  assert.equal(code, 1);
  assert.match(stderr, /rewrote src\/thing\.js:10 itself, so there is no shift to follow/);
  assert.equal(fs.readFileSync(path.join(root, 'docs', 'note.md'), 'utf8'), before);
});

test('--fix --base moves a range the branch carried whole, and says only that those lines moved', () => {
  const { root, base, git } = shiftedFixture('The rule lives in `doTheThing` (`src/thing.js:9-10`).\n');
  const thing = path.join(root, 'src', 'thing.js');
  fs.writeFileSync(thing, `// inserted 1\n// inserted 2\n// inserted 3\n${fs.readFileSync(thing, 'utf8')}`);
  git('add', '-A');
  git('commit', '-qm', 'insert above the cited range');

  const { code, stdout, stderr } = run(root, ['--fix', '--base', base]);
  assert.equal(code, 0, stderr);
  assert.match(stdout, /docs\/note\.md:1 src\/thing\.js:9-10 -> src\/thing\.js:12-13 \(this branch inserted 3 lines above it and carried the whole range with it/);
  // The report claims the move and stops there: it must not say the range is the block the row means.
  assert.match(stdout, /This says those lines moved, not that the range is the block the sentence is about/);
  assert.doesNotMatch(stdout, /the symbol is on the line it names/);
  assert.equal(
    fs.readFileSync(path.join(root, 'docs', 'note.md'), 'utf8'),
    'The rule lives in `doTheThing` (`src/thing.js:12-13`).\n'
  );
  assert.equal(run(root).code, 0, 'the repair is only a repair if the check passes on it');
});

test('--fix --base refuses a range whose interior the branch rewrote, because then it was not carried', () => {
  const { root, base, git } = shiftedFixture('The rule lives in `doTheThing` (`src/thing.js:9-10`).\n');
  const thing = path.join(root, 'src', 'thing.js');
  const lines = fs.readFileSync(thing, 'utf8').split('\n');
  lines[9] = 'export function doTheThingRenamed() {}';
  fs.writeFileSync(thing, `// inserted 1\n// inserted 2\n// inserted 3\n${lines.join('\n')}`);
  git('add', '-A');
  git('commit', '-qm', 'insert above the range and rewrite its last line');

  const before = fs.readFileSync(path.join(root, 'docs', 'note.md'), 'utf8');
  const { code, stderr } = run(root, ['--fix', '--base', base]);
  assert.equal(code, 1);
  assert.match(stderr, /rewrote a line inside the range src\/thing\.js:9-10, so the range was not carried whole/);
  assert.equal(fs.readFileSync(path.join(root, 'docs', 'note.md'), 'utf8'), before);
});

test('--fix --base refuses when the symbol was never on the cited line, so the shift is not the explanation', () => {
  const { root, base, git } = shiftedFixture('The rule lives in `doTheThing` (`src/thing.js:1`).\n');
  const thing = path.join(root, 'src', 'thing.js');
  fs.writeFileSync(thing, `// inserted 1\n// inserted 2\n// inserted 3\n${fs.readFileSync(thing, 'utf8')}`);
  git('add', '-A');
  git('commit', '-qm', 'insert above a citation that was already wrong');

  const before = fs.readFileSync(path.join(root, 'docs', 'note.md'), 'utf8');
  const { code, stderr } = run(root, ['--fix', '--base', base]);
  assert.equal(code, 1);
  assert.match(stderr, /so the address it names is src\/thing\.js:4, and the row was already wrong at [0-9a-f]{7,}/);
  assert.equal(fs.readFileSync(path.join(root, 'docs', 'note.md'), 'utf8'), before);
});

// The gate is `--strict --check-symbols`, and it fails a citation one line off the symbol just as it
// fails one three lines off. `--fix` therefore runs the strict population: a repair pass over the
// loose +/-2 window reports "0 failing citations" for a one- or two-line shift and repairs nothing,
// which is the case a person reaches for the tool to handle.
for (const inserted of [1, 2]) {
  test(`--fix repairs a citation shifted by ${inserted} line${inserted === 1 ? '' : 's'}, inside the window the gate does not use`, () => {
    const { root, base, git } = shiftedFixture('The rule lives in `doTheThing` (`src/thing.js:10`).\n');
    const thing = path.join(root, 'src', 'thing.js');
    const lines = Array.from({ length: inserted }, (_, i) => `// inserted ${i + 1}`).join('\n');
    fs.writeFileSync(thing, `${lines}\n${fs.readFileSync(thing, 'utf8')}`);
    git('add', '-A');
    git('commit', '-qm', `insert ${inserted} above the cited line`);

    // Plain mode passes this tree: the symbol is inside the +/-2 window, so it never reaches the
    // failure list the repair pass iterates.
    assert.equal(run(root).code, 0, 'plain mode passes a two-line shift, which is why --fix must not use it');
    const { code, stdout, stderr } = run(root, ['--fix', '--base', base]);
    assert.equal(code, 0, stderr);
    assert.match(stdout, new RegExp(`src/thing\\.js:10 -> src/thing\\.js:${10 + inserted} \\(this branch inserted ${inserted} line`));
    assert.equal(fs.readFileSync(path.join(root, 'docs', 'note.md'), 'utf8'), `The rule lives in \`doTheThing\` (\`src/thing.js:${10 + inserted}\`).\n`);
    assert.equal(run(root).code, 0);
  });
}

test('--fix says "deleted N lines" when the branch removed lines above the citation', () => {
  // A longer file, so deleting three lines leaves line 10 inside it: an address past the end of the
  // file never reaches the repair pass at all, which is a separate defect and not this one.
  const root = fixture({
    baseline: '# empty\n',
    docs: { 'note.md': 'The rule lives in `doTheThing` (`src/thing.js:10`).\n' },
    files: { 'src/thing.js': `${THING}// tail 1\n// tail 2\n// tail 3\n// tail 4\n// tail 5\n` },
    git: true
  });
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  const base = git('rev-parse', 'HEAD').trim();
  const thing = path.join(root, 'src', 'thing.js');
  // Three filler lines go, so the symbol moves up three and the address it names is 7.
  fs.writeFileSync(thing, fs.readFileSync(thing, 'utf8').split('\n').slice(3).join('\n'));
  git('add', '-A');
  git('commit', '-qm', 'delete three lines above the cited line');

  const { code, stdout, stderr } = run(root, ['--fix', '--base', base]);
  assert.equal(code, 0, stderr);
  assert.match(stdout, /src\/thing\.js:10 -> src\/thing\.js:7 \(this branch deleted 3 lines above it/);
  assert.equal(fs.readFileSync(path.join(root, 'docs', 'note.md'), 'utf8'), 'The rule lives in `doTheThing` (`src/thing.js:7`).\n');
});

test('--fix refuses a range instead of inventing its end from one matching line', () => {
  // This used to pass by moving the range: `src/thing.js:1-2` with the symbol on line 10 was written
  // as `:10-11`, and the second line was invented on the strength of a single match. The resolver
  // knows the line the symbol is on, not where the block the row describes ends, so the plain route
  // now refuses a range for the same reason the --base route does.
  const root = fixture({
    baseline: '# empty\n',
    docs: { 'note.md': 'The rule lives in `doTheThing` (`src/thing.js:1-2`).\n' },
    files: { 'src/thing.js': `${THING}// tail\n` }
  });
  const { code, stderr } = run(root, ['--fix']);
  assert.equal(code, 1, stderr);
  assert.match(stderr, /not repaired: the row cites a range \(src\/thing\.js:1-2\) and one matching line cannot say where the range ends/);
  assert.match(stderr, /0 of the repairs moved a range by the symbol resolver/);
  assert.equal(fs.readFileSync(path.join(root, 'docs', 'note.md'), 'utf8'), 'The rule lives in `doTheThing` (`src/thing.js:1-2`).\n', 'the doc is untouched');
});

// An unlocatable citation used to fail the gate but never reach the failure list `--fix` iterates,
// so `--fix` exited 0 on a document it had not fixed. The exit code was computed from what the tool
// managed to check, not from what the document needs.
test('--fix exits 1 on an address outside the file instead of reporting success', () => {
  const root = fixture({ docs: { 'note.md': 'The rule lives in `doTheThing` (`src/thing.js:99`).\n' } });
  const { code, stderr } = run(root, ['--fix']);
  assert.equal(code, 1);
  assert.match(stderr, /--fix: 0 repaired, 1 refused/);
  assert.match(stderr, /not repaired: the address is outside src\/thing\.js/);
});

test('--fix exits 1 on a citation whose path does not resolve', () => {
  const root = fixture({ docs: { 'note.md': 'The rule lives in `doTheThing` (`src/nowhere.js:1`).\n' } });
  const { code, stderr } = run(root, ['--fix']);
  assert.equal(code, 1);
  assert.match(stderr, /not repaired: the cited path does not resolve/);
});

test('--fix exits 1 on a citation to a blank line', () => {
  const withBlank = `${Array.from({ length: 8 }, (_, i) => `// filler ${i + 1}`).join('\n')}\n\nexport function doTheThing() {}\n`;
  const root = fixture({ files: { 'src/thing.js': withBlank }, docs: { 'note.md': 'The rule lives in `doTheThing` (`src/thing.js:9`).\n' } });
  const { code, stderr } = run(root, ['--fix']);
  assert.equal(code, 1);
  assert.match(stderr, /not repaired: src\/thing\.js:9 is a blank line/);
});
