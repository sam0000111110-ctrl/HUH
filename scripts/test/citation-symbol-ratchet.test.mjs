// The symbol-first ratchet, and the comment filter that made 20 citations visible.
//
// Turning `--check-symbols` on in CI without a ratchet would have failed 128 citations on the day it
// landed, every pull request with it. The ratchet is the same shape as docs/citation-baseline.txt one
// rule further in: it lists today's debt, fails for a key that is not listed, and fails for a listed
// key that no longer fails, so the list can only shrink.
//
// Four cases, each a way the ratchet could lie:
//   1. a symbol-first failure that is not listed fails, so new debt cannot ride in;
//   2. a listed key passes and the run says how much it is excusing, so the gate reads as a fact;
//   3. a listed key that no longer fails is stale and fails, so a fixed citation cannot stay excused;
//   4. a name that appears only inside a comment on the cited line does not satisfy the
//      row-identifier rule any more - it used to, and twenty citations at 964990de passed that way;
//   5. a citation is checked against the symbol in its own parenthetical, not the one written before
//      it - in a comma list the two are one space apart and the rule used to take the wrong one;
//   6. plain mode exits 0 on a baseline seeded under --strict, because the report step that runs
//      beside the gate is plain and a red report step fails the job;
//   7. a citation with a prose parenthetical, or with another address written before it, is not
//      checked against a symbol borrowed from its neighbour - that borrow invented debt and hid
//      real citations behind a symbol that belonged to a different file;
//   8. a symbol the file carries only in a comment is reported as that, not as missing from the
//      file, because a reader can disprove the wrong message in ten seconds;
//   9. the citations that name nothing are listed by name, not only counted - they are the
//      population no rule here can touch, so a bare number leaves the reader nothing to act on;
//  10. a run without --check-symbols says the gate it just ran is not the whole one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const CHECKER = path.resolve(new URL('../check-doc-citations.mjs', import.meta.url).pathname);

// `doTheThing` is on line 10 and the doc cites line 8: close enough for the row-identifier rule's
// +/-2 window, so that rule passes and only the symbol-first rule fails. A citation the other rule
// already failed would make these cases pass or fail for the wrong reason.
const FILLER = Array.from({ length: 8 }, (_, i) => `// filler ${i + 1}`).join('\n');
const THING = `${FILLER}\nexport function other() {}\nexport function doTheThing() {}\n`;
const DOC = 'The rule lives in `doTheThing` (`src/thing.js:8`).\n';
const KEY = 'docs/note.md|src/thing.js:8|doTheThing';

function fixture({ ratchet } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'citations-symbols-'));
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'thing.js'), THING);
  fs.writeFileSync(path.join(root, 'docs', 'note.md'), DOC);
  fs.writeFileSync(path.join(root, 'docs', 'citation-baseline.txt'), '# empty\n');
  if (ratchet !== undefined) fs.writeFileSync(path.join(root, 'docs', 'citation-symbols-baseline.txt'), ratchet);
  return root;
}

function run(root, args = []) {
  const result = spawnSync('node', [CHECKER, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, DOC_CITATIONS_ROOT: root }
  });
  return { code: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

test('a symbol-first failure that is not in the ratchet fails', () => {
  const { code, stderr } = run(fixture(), ['--check-symbols']);
  assert.equal(code, 1);
  assert.match(stderr, /`doTheThing` is at src\/thing\.js:10, and the citation says 8/);
});

test('a listed key passes and the run says how much it is excusing', () => {
  const { code, stdout } = run(fixture({ ratchet: `# debt\n${KEY}\n` }), ['--check-symbols']);
  assert.equal(code, 0, stdout);
  assert.match(stdout, /Symbol-first: 1 known, 0 new, 0 stale/);
});

test('a listed key that no longer fails is stale and fails', () => {
  const { code, stderr } = run(fixture({ ratchet: '# debt\ndocs/note.md|src/thing.js:10|doTheThing\n' }), ['--check-symbols']);
  assert.equal(code, 1);
  assert.match(stderr, /no longer fails - remove it so the ratchet holds/);
});

test('a name that appears only in a comment on the cited line does not satisfy the row rule', () => {
  // Line 1 is a comment that names `helperThing`; line 2 is code that does not. Before the comment
  // filter the cited line satisfied the row-identifier rule through the comment alone.
  const root = fixture();
  fs.writeFileSync(
    path.join(root, 'src', 'commented.js'),
    '// the old path mentioned helperThing here\nexport function elsewhere() {}\n'
  );
  fs.writeFileSync(path.join(root, 'docs', 'note.md'), 'The rule lives in `helperThing` (`src/commented.js:1`).\n');
  const { code, stderr } = run(root, ['--strict']);
  assert.equal(code, 1);
  assert.match(stderr, /mentions none of helperThing/);
});

test('a citation is checked against the symbol in its own parenthetical, not the one before it', () => {
  // The docs write several citations in a comma list, each with its own parenthetical:
  //   `src/a.js:1` (`alpha`), `src/b.js:2` (`beta`)
  // The address sits inside backticks, so the character after it is the closing backtick. Reading
  // only from there found no parenthesis, and the rule fell through to the nearest identifier
  // written before it - `alpha`, the previous citation's symbol - which is on line 2 of b.js and so
  // passed. The row is about `beta`, which b.js does not contain at all.
  const root = fixture();
  fs.writeFileSync(path.join(root, 'src', 'a.js'), '// a\nexport function alpha() {}\n');
  fs.writeFileSync(path.join(root, 'src', 'b.js'), '// a\nexport function alpha() {}\n');
  fs.writeFileSync(path.join(root, 'docs', 'note.md'), 'See `src/a.js:1` (`alpha`), `src/b.js:2` (`beta`).\n');

  const { code, stderr } = run(root, ['--check-symbols']);
  assert.equal(code, 1, 'the citation must be checked against the symbol its own parenthetical names');
  assert.match(stderr, /`beta` is not in src\/b\.js/);
  assert.doesNotMatch(stderr, /`alpha` is at src\/b\.js/, 'alpha belongs to the citation before it');
});

test('plain mode exits 0 on a row baseline seeded under --strict', () => {
  // The baseline is seeded in the mode CI runs, --strict, and it holds citations the row-identifier
  // rule fails there. Plain mode's +/-2 window lets some of them pass, so a plain run saw them as
  // fixed-but-still-excused and failed as stale. The `--list-bare` report step is plain and runs
  // under pipefail, so that reddened the job on a tree where the gate itself was green.
  const root = fixture();
  fs.writeFileSync(
    path.join(root, 'src', 'window.js'),
    '// a\n// b\nexport function nearby() {}\n// c\nexport function elsewhere() {}\n'
  );
  fs.writeFileSync(path.join(root, 'docs', 'note.md'), 'The rule lives in `nearby` (`src/window.js:5`).\n');
  fs.writeFileSync(path.join(root, 'docs', 'citation-baseline.txt'), '# debt\ndocs/note.md|src/window.js:5|nearby\n');

  const plain = run(root);
  assert.equal(plain.code, 0, `plain mode must not call a strict-seeded entry stale: ${plain.stderr}`);

  const strict = run(root, ['--strict']);
  assert.equal(strict.code, 0, `--strict excuses the listed citation: ${strict.stderr}`);
});

test('a continuation whose own parenthetical names several symbols is refused, not given the line symbol', () => {
  // `:5` continues the row's file, so the row-identifier rule reads it as part of the same sentence.
  // Its own parenthetical names two symbols, and the rule cannot pick one. Inheriting the previous
  // citation's `alpha` - which does sit on line 5 - would answer the question by picking, and the
  // answer would look like a check that passed.
  const root = fixture();
  fs.writeFileSync(path.join(root, 'src', 'a.js'), '// a\n// b\n// c\n// d\nexport function alpha() {}\n');
  fs.writeFileSync(path.join(root, 'docs', 'note.md'), 'See `src/a.js:1` (`alpha`), `:5` (`beta`, `gamma`).\n');

  const { code, stderr } = run(root, ['--check-symbols']);
  assert.equal(code, 1, 'a refusal must be reported, not resolved by borrowing a symbol');
  assert.match(stderr, /refused - the parenthetical after it names 2 symbols/);
});

test('a citation is not checked against a symbol borrowed from the citation before it', () => {
  // Two shapes the docs use constantly, both of which used to borrow the neighbour's symbol:
  //   `src/a.js:2` (`alpha`), `src/b.js:2` (the caller)     - its own parenthetical is prose
  //   `src/a.js:2` (`alpha`), `src/b.js:2`                  - no parenthetical, another address before
  // Neither is about `alpha`, and `alpha` is not in b.js at all, so borrowing it failed a citation
  // that says exactly what the file says. The row's only claim is the address.
  const root = fixture();
  fs.writeFileSync(path.join(root, 'src', 'a.js'), '// a\nexport function alpha() {}\n');
  fs.writeFileSync(path.join(root, 'src', 'b.js'), '// a\nexport function beta() {}\n');
  fs.writeFileSync(
    path.join(root, 'docs', 'note.md'),
    'See `src/a.js:2` (`alpha`), `src/b.js:2` (the caller), and `src/a.js:2` (`alpha`), `src/b.js:2`.\n'
  );

  const { code, stderr } = run(root, ['--check-symbols']);
  assert.equal(code, 0, `neither citation borrows alpha: ${stderr}`);
  assert.doesNotMatch(stderr, /`alpha` is not in src\/b\.js/);
});

test('a symbol inside a parenthetical belongs to the address before it, not to this one', () => {
  // `LiveConnectionState.kt` (`LiveConnectionRules`), `CallReconnectSource.kt:64-72` is two
  // citations. The second one used to be checked against `LiveConnectionRules`, which is a symbol in
  // another file that the first citation had already named.
  const root = fixture();
  fs.writeFileSync(path.join(root, 'src', 'a.js'), '// a\nexport function LiveConnectionRules() {}\n');
  fs.writeFileSync(path.join(root, 'src', 'b.js'), '// a\nexport function somethingElse() {}\n');
  fs.writeFileSync(
    path.join(root, 'docs', 'note.md'),
    'The state lives in `src/a.js` (`LiveConnectionRules`), `src/b.js:2` (the one caller).\n'
  );

  const { code, stderr } = run(root, ['--check-symbols']);
  assert.equal(code, 0, `the second citation is not about LiveConnectionRules: ${stderr}`);
  assert.doesNotMatch(stderr, /LiveConnectionRules/);
});

test('a prose parenthetical stops the search, even for a symbol written beside the address', () => {
  // The identifier here is not masked by the paren-depth guard: it sits outside any parentheses and
  // is separated from the address by punctuation only, so it is a borrow candidate. The prose
  // parenthetical after the address is what has to stop it. Without that guard the citation is
  // checked against `alpha`, which is not in b.js, and a citation that says exactly what the file
  // says is failed.
  const root = fixture();
  fs.writeFileSync(path.join(root, 'src', 'a.js'), '// a\nexport function alpha() {}\n');
  fs.writeFileSync(path.join(root, 'src', 'b.js'), '// a\nexport function beta() {}\n');
  fs.writeFileSync(path.join(root, 'docs', 'note.md'), 'See `alpha`, `src/b.js:2` (the caller).\n');

  const { code, stderr } = run(root, ['--check-symbols']);
  assert.equal(code, 0, `the prose parenthetical stops the borrow: ${stderr}`);
  assert.doesNotMatch(stderr, /`alpha` is not in src\/b\.js/);
});

test('a parenthetical that names a symbol and a SQL keyword resolves to the symbol', () => {
  // `UPDATE` is the statement the address sits in, not a second symbol. Before the keyword filter
  // this parenthetical named three identifiers, so the rule refused to choose and excused the
  // citation; the fix is that the one real name is the subject and the keywords are prose.
  const root = fixture();
  fs.writeFileSync(path.join(root, 'docs', 'note.md'),
    'The guard is in `doTheThing` (`src/thing.js:10`, the `UPDATE` branch and its `WHERE`).\n');
  const { code, stdout, stderr } = run(root, ['--check-symbols']);
  assert.equal(code, 0, `${stdout}${stderr}`);
  assert.doesNotMatch(stderr, /refused/);
  assert.match(`${stdout}${stderr}`, /1 of 1 citations name a symbol/);
});

test('a parenthetical that names only SQL keywords names nothing, and is not a refusal', () => {
  // The DEPLOY_RUNBOOK shape: the address is described by the statement it is in. Naming nothing is
  // the prose-parenthetical state - reported, not checked - and it must not fail as if the two
  // keywords were two competing symbols.
  const root = fixture();
  fs.writeFileSync(path.join(root, 'docs', 'note.md'),
    'The guard on the update (`src/thing.js:10`, the `UPDATE`\'s `WHERE`) and `doTheThing` is the function.\n');
  const { code, stdout, stderr } = run(root, ['--check-symbols']);
  assert.equal(code, 0, `${stdout}${stderr}`);
  assert.doesNotMatch(stderr, /refused/);
});

test('the resolver proposes the re-point the seed would excuse, proved on a fixture', () => {
  // This is the non-vacuity half of the seed test below, moved off the tree on purpose: the tree's
  // count of provable moves falls as the docs pass repairs citations, and a guard that goes red for
  // that reason punishes the work. On this fixture the resolver always has exactly one move -
  // `doTheThing` is on line 10 and the doc cites line 8 - so a resolver that stopped proposing
  // anything still reddens here, and a run that proposes the wrong address reddens on the values.
  const root = fixture();
  const { code, stdout, stderr } = run(root, ['--fix-symbols']);
  assert.equal(code, 0, `${stdout}${stderr}`);
  const proposed = `${stdout}${stderr}`
    .split('\n')
    .map((line) => line.match(/^(docs\/\S+?):\d+\s+(\S+)\s+->\s+(\S+)\s+`([^`]+)`/))
    .filter(Boolean);
  assert.equal(proposed.length, 1, `one provable move: ${stdout}${stderr}`);
  const [, doc, cited, to, symbol] = proposed[0];
  assert.equal(doc, 'docs/note.md');
  assert.equal(cited, ':8');
  assert.equal(to, ':10');
  assert.equal(symbol, 'doTheThing');
});

test('the seed accounts for every move the resolver can prove, and --fix --dry-run writes nothing', () => {
  // The seed's job is to freeze the debt, not to hide it: any address the resolver can prove wrong
  // must already be a key. And a dry run must leave every doc byte-identical, or a test that checks
  // the seed would itself be an edit to the docs.
  const root = path.resolve(new URL('../..', import.meta.url).pathname);
  const snapshot = () => {
    const out = new Map();
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.md')) out.set(full, fs.readFileSync(full, 'utf8'));
      }
    };
    walk(path.join(root, 'docs'));
    return out;
  };
  const env = { ...process.env, DOC_CITATIONS_ROOT: root };
  const seed = new Set(
    fs
      .readFileSync(path.join(root, 'docs', 'citation-symbols-baseline.txt'), 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '' && !line.startsWith('#'))
      .map((line) => line.trim())
  );
  const before = snapshot();

  const fix = spawnSync('node', [CHECKER, '--fix', '--dry-run'], { cwd: root, encoding: 'utf8', env });
  assert.equal(fix.status, 0, `--fix has nothing to repair on a seeded tree: ${fix.stdout}${fix.stderr}`);
  assert.match(fix.stderr, /--fix: 0 repaired/);

  const resolver = spawnSync('node', [CHECKER, '--fix-symbols'], { cwd: root, encoding: 'utf8', env });
  const proposed = `${resolver.stdout}${resolver.stderr}`
    .split('\n')
    .map((line) => line.match(/^(docs\/\S+?):\d+\s+(\S+)\s+->\s+(\S+)\s+`([^`]+)`/))
    .filter(Boolean);
  // A continuation's key carries the row's full address while the proposal prints the bare `:NNN`,
  // so the seed excuses it under the longer form: match on the suffix.
  // The non-vacuity half of this test moved to the fixture below. It used to assert that
  // `--fix-symbols` proposes more than zero moves on this tree, with a count of 11 taken when the
  // seed held that many provable ones - a number the docs pass drives to zero by design, so the
  // guard reddened as the debt was paid off. A fixture cannot go stale: `doTheThing` is always one
  // line below the address the doc cites there, so the resolver always has one move to propose.
  const keys = [...seed].map((key) => key.split('|'));
  for (const [, doc, cited, , symbol] of proposed) {
    const excused = keys.some(([d, address, sym]) => d === doc && sym === symbol && (address === cited || address.endsWith(cited)));
    assert.ok(excused, `the seed must already excuse the move the resolver proposes: ${doc}|${cited}|${symbol}`);
  }

  const after = snapshot();
  assert.equal(after.size, before.size);
  for (const [file, text] of before) {
    assert.equal(after.get(file), text, `${file} must not change under --fix --dry-run`);
  }
});

test('--fix --dry-run prints the repair it would make and writes nothing', () => {
  // On a tree whose seed is honest there is nothing to repair, so the flag has to be proved where a
  // repair exists: a citation whose symbol sits on exactly one line, four lines below the address.
  const root = fixture();
  // The row has to name the symbol, or the row-identifier rule has nothing to check and `--fix` has
  // nothing to repair: a row whose only claim is the address is not a failure in this pass.
  fs.writeFileSync(path.join(root, 'docs', 'note.md'), 'The rule lives in `doTheThing` (`src/thing.js:1`).\n');
  const docPath = path.join(root, 'docs', 'note.md');
  const before = fs.readFileSync(docPath, 'utf8');

  const dry = run(root, ['--fix', '--dry-run']);
  assert.match(`${dry.stdout}${dry.stderr}`, /--fix: 1 repaired/);
  assert.equal(fs.readFileSync(docPath, 'utf8'), before, 'a dry run must not write');

  const wet = run(root, ['--fix']);
  assert.match(`${wet.stdout}${wet.stderr}`, /--fix: 1 repaired/);
  assert.match(fs.readFileSync(docPath, 'utf8'), /src\/thing\.js:10/, 'a real run repairs the address');
});

test('the identifier after an address is not its subject when another address follows across prose', () => {
  // "`src/a.js:2`, `beta` at `src/b.js:2`" - `beta` is the second address's subject and the sentence
  // says so. Read as the first address's, the citation fails on a symbol that was never its own:
  // PLAY_CONSOLE_FACTS had AndroidManifest.xml:51 keyed to a permission the doc attributes to
  // CallForegroundService.kt:131.
  const root = fixture();
  fs.writeFileSync(path.join(root, 'src', 'a.js'), '// a\nexport function alpha() {}\n');
  fs.writeFileSync(path.join(root, 'src', 'b.js'), '// a\nexport function beta() {}\n');
  fs.writeFileSync(path.join(root, 'docs', 'note.md'), 'See `src/a.js:2`, `beta` at `src/b.js:2`.\n');

  const { code, stderr } = run(root, ['--check-symbols']);
  assert.equal(code, 0, `beta belongs to the second address: ${stderr}`);
  assert.doesNotMatch(stderr, /`beta` is not in src\/a\.js/);
});

test('a parenthetical that does not open with the identifier does not give the address a subject', () => {
  // "The gate (`src/a.js:2`, which asks `canEnterApp` in `src/b.js:2`)" is two citations; the
  // identifier belongs to the first. The second used to be checked against it, and
  // AgeVerificationGateScreen.kt:72-75 was failed for `canEnterApp`, which lives in another file.
  const root = fixture();
  fs.writeFileSync(path.join(root, 'src', 'a.js'), '// a\nexport function canEnterApp() {}\n');
  fs.writeFileSync(path.join(root, 'src', 'b.js'), '// a\nexport function other() {}\n');
  fs.writeFileSync(
    path.join(root, 'docs', 'note.md'),
    'The gate (`src/a.js:2`, which asks `canEnterApp` in `src/b.js:2`).\n'
  );

  const { code, stderr } = run(root, ['--check-symbols']);
  assert.equal(code, 0, `the identifier does not lead, so it is not this address's subject: ${stderr}`);
  assert.doesNotMatch(stderr, /`canEnterApp` is not in src\/b\.js/);
});

test('a continuation inherits a symbol only inside that symbol\'s own block', () => {
  // `helper` is declared and closed in lines 1-3; line 40 is far outside it. Inheriting the name
  // because it appears somewhere in the file is how ten baseline entries were invented - a
  // continuation `:4141` under a row about a constant declared at line 57 was checked against that
  // constant, when the line is a throw the row itself names.
  const root = fixture();
  const body = ['// a', 'export function helper() {', '  return 1;', '}'];
  while (body.length < 39) body.push(`// filler ${body.length + 1}`);
  body.push('const unrelated = 1;');
  fs.writeFileSync(path.join(root, 'src', 'a.js'), `${body.join('\n')}\n`);
  fs.writeFileSync(path.join(root, 'docs', 'note.md'), 'See `src/a.js:2` (`helper`), `:40`.\n');

  const { code, stderr } = run(root, ['--check-symbols']);
  assert.equal(code, 0, `line 40 is outside helper's block, so the continuation inherits nothing: ${stderr}`);
  assert.doesNotMatch(stderr, /`helper`/);
});

test('a symbol the file carries only in a comment is reported as that, not as missing from the file', () => {
  const root = fixture();
  fs.writeFileSync(
    path.join(root, 'src', 'thing.js'),
    `${FILLER}\n// doTheThing used to live here\n\nexport function other() {}\n`
  );
  const { code, stderr } = run(root, ['--check-symbols']);
  assert.equal(code, 1);
  assert.match(stderr, /`doTheThing` appears only in a comment \(src\/thing\.js:9\)/);
  assert.doesNotMatch(stderr, /`doTheThing` is not in src\/thing\.js/);
});

test('the citations that name nothing are listed by name, not only counted', () => {
  const root = fixture();
  fs.writeFileSync(path.join(root, 'docs', 'note.md'), 'The build is at src/thing.js:8.\n');
  const { code, stdout } = run(root);
  assert.equal(code, 0);
  assert.match(stdout, /1 citations that name nothing at all[^\n]*docs\/note\.md:1 src\/thing\.js:8/);
});

test('a run without --check-symbols says the gate it ran is not the whole one', () => {
  const { code, stdout } = run(fixture({ ratchet: `${KEY}\n` }));
  assert.equal(code, 0);
  assert.match(stdout, /the complete gate is the one in \.github\/workflows\/ci\.yml/);
});
