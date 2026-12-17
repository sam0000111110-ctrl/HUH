// The flag register gate, tested against fixture trees.
//
// The gate's value is entirely in what it finds, so these tests are about the scan rather than about
// the message: every shape the backend uses to read a switch must be demanded, and the shapes that are
// not switches must not be. One of them is a regression: `String(process.env.X ?? 'false')` with no
// comparison anywhere near it is a boolean with an inline default and no `_ENABLED` suffix, and the
// first version of the gate walked straight past it.
//
// Each case builds a small tree, drops a copy of the real script into it, and runs it: the script takes
// its root from its own location, so a copy in the fixture is the honest way to point it at fixture
// sources without adding a test-only flag to the tool.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL_SCRIPT = path.resolve(here, '..', 'check-flag-register.mjs');

function fixture({ sources = {}, register = null }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flag-register-'));
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.copyFileSync(REAL_SCRIPT, path.join(root, 'scripts', 'check-flag-register.mjs'));
  fs.mkdirSync(path.join(root, 'backend', 'src'), { recursive: true });
  for (const [name, body] of Object.entries(sources)) {
    fs.writeFileSync(path.join(root, 'backend', 'src', name), body);
  }
  if (register !== null) {
    fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs', 'FLAG_REGISTER.md'), register);
  }
  return root;
}

function run(root, args = []) {
  const result = spawnSync(process.execPath, [path.join(root, 'scripts', 'check-flag-register.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8'
  });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

/** A register page holding one row per name, in the shape the gate counts. */
function registerWith(names) {
  const rows = names.map((name) => `| \`${name}\` | \`false\` | what it changes | evidence | risk | needs |`);
  return `# The flag register\n\n| Flag | Default | What | Evidence | Risk | Needs |\n|---|---|---|---|---|---|\n${rows.join('\n')}\n`;
}

// Every shape the backend reads a switch with, including the one that used to slip through.
const SHAPES = {
  'shapes.js': `
    const a = parseBoolFlag(env.PARSE_FLAG_ENABLED, false);
    const b = envFlag(env, 'ENVFLAG_FLAG_ENABLED', false);
    const c = env.COMPARED_FLAG_ENABLED === 'true';
    const d = String(env.STRING_FLAG_ENABLED ?? '').trim() === 'true';
    const e = process.env.PROCESS_COMPARED_FLAG_ENABLED !== 'false';
    const f = process.env['BRACKET_FLAG_ENABLED'];
    const g = process.env?.OPTIONAL_FLAG_ENABLED;
    const h = env.PLAIN_FLAG_ENABLED;
    // The regression: a boolean default inline, no suffix, no comparison anywhere near it.
    const i = String(process.env.INLINE_DEFAULT_NO_SUFFIX ?? 'false');
  `
};
const SHAPE_NAMES = [
  'PARSE_FLAG_ENABLED',
  'ENVFLAG_FLAG_ENABLED',
  'COMPARED_FLAG_ENABLED',
  'STRING_FLAG_ENABLED',
  'PROCESS_COMPARED_FLAG_ENABLED',
  'BRACKET_FLAG_ENABLED',
  'OPTIONAL_FLAG_ENABLED',
  'PLAIN_FLAG_ENABLED',
  'INLINE_DEFAULT_NO_SUFFIX'
];

test('every shape a switch is read with is demanded, including the inline boolean default', () => {
  const root = fixture({ sources: SHAPES, register: registerWith([]) });
  const { code, out } = run(root);
  assert.equal(code, 1, `the gate should fail on an empty register. Output: ${out}`);
  for (const name of SHAPE_NAMES) {
    assert.ok(out.includes(name), `${name} was not demanded: the scan misses that shape. Output: ${out}`);
  }
});

test('the inline boolean default is a flag even when the name carries no _ENABLED suffix', () => {
  const root = fixture({ sources: SHAPES, register: registerWith(SHAPE_NAMES.filter((n) => n !== 'INLINE_DEFAULT_NO_SUFFIX')) });
  const { code, out } = run(root);
  assert.equal(code, 1, 'removing exactly that row must fail the gate');
  assert.match(out, /INLINE_DEFAULT_NO_SUFFIX/, `the regression shape is not demanded. Output: ${out}`);
});

test('a complete register passes', () => {
  const root = fixture({ sources: SHAPES, register: registerWith(SHAPE_NAMES) });
  const { code, out } = run(root);
  assert.equal(code, 0, `a complete register should pass. Output: ${out}`);
  assert.match(out, /none missing on either side/);
});

test('a row for a flag the code does not read fails, because the page would lie about the product', () => {
  const root = fixture({ sources: SHAPES, register: registerWith([...SHAPE_NAMES, 'GHOST_FLAG_ENABLED']) });
  const { code, out } = run(root);
  assert.equal(code, 1, 'a row with no flag in the code must fail');
  assert.match(out, /GHOST_FLAG_ENABLED/);
  assert.match(out, /not in the code/);
});

test('a string setting is not a flag', () => {
  // One real switch, so the scan is not empty (an empty scan is its own failure, case 7), beside three
  // settings that a looser scan would mistake for switches.
  const root = fixture({
    sources: {
      'settings.js': `
        const url = String(env.LIVEKIT_URL ?? '');
        const port = Number(env.PORT ?? 8080);
        const token = String(env.METRICS_TOKEN ?? '').trim();
        const flag = parseBoolFlag(env.THE_ONLY_FLAG_ENABLED, false);
      `
    },
    register: registerWith(['THE_ONLY_FLAG_ENABLED'])
  });
  const { code, out } = run(root);
  assert.equal(code, 0, `settings must not be demanded as flags. Output: ${out}`);
  for (const name of ['LIVEKIT_URL', 'PORT', 'METRICS_TOKEN']) {
    assert.ok(!out.includes(name), `${name} is a setting and was treated as a flag. Output: ${out}`);
  }
});

test('--list prints what it found and exits 0 without needing a register', () => {
  const root = fixture({ sources: SHAPES });
  const { code, out } = run(root, ['--list']);
  assert.equal(code, 0, `--list should exit 0. Output: ${out}`);
  for (const name of SHAPE_NAMES) assert.ok(out.includes(name), `${name} missing from --list`);
});

test('a missing register is a broken gate, not a clean tree', () => {
  const root = fixture({ sources: SHAPES });
  const { code, out } = run(root);
  assert.equal(code, 2, `no register should exit 2, not 0. Output: ${out}`);
  assert.match(out, /FLAG_REGISTER\.md/);
});
