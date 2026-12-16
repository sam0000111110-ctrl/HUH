// Exercise the exact verifier body embedded in build-release.sh. jarsigner can exit 0 for an
// unsigned archive, so the AAB gate must require its positive "jar verified" result line.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const BUILD_SCRIPT = path.resolve(new URL('../build-release.sh', import.meta.url).pathname);
const buildSource = fs.readFileSync(BUILD_SCRIPT, 'utf8');
const embeddedVerifier = buildSource.match(/"\$IMAGE" bash -lc '\n([\s\S]*?)\n  '; then/);
assert.ok(embeddedVerifier, 'build-release.sh should keep its Docker verifier body in the expected block');

function runVerifier(t, output, exitCode = 0) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-signature-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const androidHome = path.join(root, 'android');
  const buildTools = path.join(androidHome, 'build-tools', '36.0.0');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(buildTools, { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(buildTools, 'apksigner'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(
    path.join(bin, 'jarsigner'),
    '#!/bin/sh\nprintf \'%s\\n\' "$JARSIGNER_FIXTURE_OUTPUT"\nexit "$JARSIGNER_FIXTURE_EXIT"\n',
    { mode: 0o755 }
  );
  return spawnSync('bash', ['-c', embeddedVerifier[1]], {
    encoding: 'utf8',
    env: {
      ...process.env,
      ANDROID_HOME: androidHome,
      PATH: `${bin}:${process.env.PATH}`,
      JARSIGNER_FIXTURE_OUTPUT: output,
      JARSIGNER_FIXTURE_EXIT: String(exitCode)
    }
  });
}

test('exit 0 without jarsigner success text refuses an unsigned AAB', (t) => {
  const result = runVerifier(t, 'jar is unsigned. (signatures missing or not parsable)', 0);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /AAB signature verification did not confirm a signed bundle/);
});

test('the positive jarsigner success line is required and accepted', (t) => {
  const result = runVerifier(t, 'jar verified.\n', 0);
  assert.equal(result.status, 0, result.stderr);
});

test('a nonzero jarsigner result still fails with the artifact and tool named', (t) => {
  const result = runVerifier(t, 'signature invalid', 1);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /AAB signature verification failed with jarsigner: \/out\/app-release\.aab/);
});
