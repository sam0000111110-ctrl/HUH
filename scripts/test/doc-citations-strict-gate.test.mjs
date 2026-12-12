// The hygiene job is the only thing that stops a decaying citation from reaching main, and until
// this test existed it ran the checker in plain mode. Plain mode allows the symbol to sit two lines
// from the address; --strict requires it on the cited line. So a row could name an address whose
// line is the right file and the wrong statement, pass the gate, and be read as green.
//
// Four cases:
//   1. a citation whose symbol is two lines off the address it names exits 0 plain and 1 strict -
//      the difference the job now relies on, proved against the checker itself rather than assumed;
//   2. the hygiene job in .github/workflows/ci.yml passes --strict, so the proof in case 1 is wired
//      to the gate;
//   3. the same step passes --check-symbols. The symbol-first rule and the ratchet that keeps it
//      affordable are both behind that flag, so a line that loses it turns the rule off without a
//      failure anywhere. The checker cannot refuse the run on its own: --strict alone has to exit 0
//      on a clean tree, and the report step beside the gate is plain. This is the guard that the
//      flag is still there;
//   4. the step cannot be softened. A flag that is present but whose failure is swallowed - `|| true`
//      in the command, `continue-on-error: true` on the step - keeps the job green while the check
//      stops failing, which is the exact shape of the defect this rule exists to catch: a green that
//      survives its own check being disabled.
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

// The citation step, read the way a workflow reads it: the step is found by its name, then its
// `run:` value is collected - inline, or the body of a `|`/`>` block - and the flags are matched
// inside that one command. Reading the raw file instead would pass on a flag that sits in another
// step or in a comment, and fail on a re-wrapped line for no reason. Both directions matter: the
// job's green is the only thing between a decaying citation and main, and a guard that cries wolf
// gets routed around.
function citationStep() {
  const lines = fs.readFileSync(WORKFLOW, 'utf8').split('\n');
  const start = lines.findIndex((line) => /^\s*- name:\s*Doc citations point where they say\s*$/.test(line));
  assert.notEqual(start, -1, 'the hygiene job should still have its citation step');
  const indent = lines[start].search(/\S/);
  const block = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === '') {
      block.push(line);
      continue;
    }
    if (line.search(/\S/) <= indent) break;
    block.push(line);
  }
  const runAt = block.findIndex((line) => /^\s*run:/.test(line));
  assert.notEqual(runAt, -1, 'the step should run something');
  const inline = block[runAt].replace(/^\s*run:\s*/, '').trim();
  let command = inline;
  if (inline === '' || /^[|>][-+]?$/.test(inline)) {
    const body = [];
    for (const line of block.slice(runAt + 1)) {
      if (line.trim() === '') {
        body.push('');
        continue;
      }
      if (line.search(/\S/) <= block[runAt].search(/\S/)) break;
      body.push(line);
    }
    command = body.join('\n');
  }
  return { step: [lines[start], ...block].join('\n'), command };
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
  const { command } = citationStep();
  assert.match(command, /check-doc-citations\.mjs/, 'the step should run the citation checker');
  assert.match(
    command,
    /--strict\b/,
    'the citation step must pass --strict: plain mode lets a symbol two lines off the address pass, ' +
      'which is how docs/account-deletion.md:37 was exit 0 plain and exit 1 strict on the same tree'
  );
});

// This used to read the flag off the command line, `--check-symbols`, because the rule was inert
// without it. `--strict` carries the rule now, so the guarantee is asserted where it can be seen: the
// same fixture, the same tree, and the symbol rule refusing it under the flag the step passes.
test('--strict alone carries the symbol rule, which is the flag the gate passes', () => {
  const root = fixture();
  const strict = run(root, ['--strict']);
  assert.equal(strict.code, 1, `--strict alone must apply the symbol rule: ${strict.stdout}`);
  assert.match(
    strict.stderr,
    /cites src\/window\.js:5: src\/window\.js:5-5 mentions none of nearby/,
    'the refusal has to be the symbol rule, not the fingerprint rule failing the same tree for its own reason'
  );
  const { command } = citationStep();
  assert.match(command, /--strict\b/, 'the step passes --strict, which is what carries all three rules');
});

// `--strict` carries all three rules now, so the step passes nothing else. What has to stay true is
// that the step does not opt out of one: an opt-out exits 2, and a job that quietly asked for less than
// the short invocation would be the same defect one level down.
test('the hygiene job does not opt the citation gate out of a rule', () => {
  const { command } = citationStep();
  assert.match(command, /check-doc-citations\.mjs/, 'the step should run the citation checker');
  for (const optOut of ['--no-symbols', '--no-fingerprints', '--no-inventory']) {
    assert.doesNotMatch(
      command,
      new RegExp(`${optOut}\\b`),
      `the citation step must not pass ${optOut}: --strict carries the symbol, fingerprint and ` +
        'inventory rules, and a run that skips one exits 2 rather than reporting a pass'
    );
  }
});

test('the shift report is not the gate', () => {
  const { command } = citationStep();
  assert.doesNotMatch(
    command,
    /--warn-shifts\b/,
    '--warn-shifts exits 0 whatever it finds, so a citation step that passed it would keep the job ' +
      'green while nothing failed - the report belongs in its own step, beside the gate'
  );
});

test('the citation step cannot be softened without failing this test', () => {
  const { step, command } = citationStep();
  assert.doesNotMatch(
    step,
    /continue-on-error:\s*true/i,
    'continue-on-error on the citation step keeps the job green when the check fails, which is the ' +
      'shape of defect the rule exists to catch'
  );
  for (const softener of [/\|\|\s*true\b/, /&&\s*true\b/, /\|\|\s*exit\s+0\b/, /;\s*true\b/]) {
    assert.doesNotMatch(
      command,
      softener,
      `the citation command must not swallow its own exit status (${softener}): a flag that is ` +
        'present but whose failure is ignored turns the gate off without turning the job red'
    );
  }
});
