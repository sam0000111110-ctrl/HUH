// The hygiene job is the only thing that stops a decaying citation from reaching main, and until
// this test existed it ran the checker in plain mode. Plain mode allows the symbol to sit two lines
// from the address; --strict requires it on the cited line. So a row could name an address whose
// line is the right file and the wrong statement, pass the gate, and be read as green.
//
// Two cases:
//   1. a citation whose symbol is two lines off the address it names exits 0 plain and 1 strict -
//      the difference the job now relies on, proved against the checker itself rather than assumed;
//   2. the hygiene job in .github/workflows/ci.yml passes --strict, so the proof in case 1 is wired
//      to the gate. Without this, someone drops the flag and every run stays green while the job
//      stops enforcing the rule it was changed to enforce.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const CHECKER = path.resolve(new URL('../check-doc-citations.mjs', import.meta.url).pathname);
const WORKFLOW = path.resolve(new URL('../../.github/workflows/ci.yml', import.meta.url).pathname);

// `nearby` is on line 3 and the doc cites line 5: two lines away, so plain mode accepts it through
// the window and --strict does not. The baseline is empty on purpose - a baselined citation is
// excused in both modes and would prove nothing about the flag.
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'citations-strict-'));
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'src', 'window.js'),
    '// a\n// b\nexport function nearby() {}\n// c\nexport function elsewhere() {}\n'
  );
  fs.writeFileSync(path.join(root, 'docs', 'note.md'), 'The rule lives in `nearby` (`src/window.js:5`).\n');
  fs.writeFileSync(path.join(root, 'docs', 'citation-baseline.txt'), '# empty\n');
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

test('a citation whose symbol is two lines off the address passes plain mode and fails --strict', () => {
  const root = fixture();

  const plain = run(root);
  assert.equal(plain.code, 0, `plain mode should accept the window: ${plain.stderr}`);
  assert.match(plain.stdout, /1 of them only inside the window/);

  const strict = run(root, ['--strict']);
  assert.equal(strict.code, 1, `--strict should refuse it: ${strict.stdout}`);
  assert.match(strict.stderr, /nearby/);
});

test('the hygiene job runs the citation checker with --strict', () => {
  const workflow = fs.readFileSync(WORKFLOW, 'utf8');
  const lines = workflow.split('\n');
  const step = lines.findIndex((line) => line.trim() === '- name: Doc citations point where they say');
  assert.notEqual(step, -1, 'the hygiene job should still have its citation step');
  const runLine = lines.slice(step, step + 4).find((line) => line.trim().startsWith('run:'));
  assert.ok(runLine, 'the step should run something');
  assert.match(
    runLine,
    /check-doc-citations\.mjs --strict\b/,
    'the citation step must pass --strict: plain mode lets a symbol two lines off the address pass, ' +
      'which is how docs/account-deletion.md:37 was exit 0 plain and exit 1 strict on the same tree'
  );
});
