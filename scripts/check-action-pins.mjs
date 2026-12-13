#!/usr/bin/env node
// Every `uses:` reference in a workflow has to name a commit, not a tag.
//
// A tag is a movable name: the action a run executes is whatever the tag points at that minute, so a
// reviewed pin can become different code with no diff in this repository. #1034 pinned all 38
// references that existed then; the next workflow that landed carried `@v7` and `@v6` again, which is
// why this check exists rather than a one-time edit.
//
// What counts as pinned:
//   owner/repo@<40 hex>                     a commit
//   owner/repo/path@<40 hex>                a subdirectory action, same rule
//   docker://image@sha256:<64 hex>          an image by digest
// Everything else fails, including a branch name, a tag, a short SHA, and `@latest`.
// A local action (`./path`) is not pinned: it is this repository, at the commit under test.

import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const workflows = path.join(root, '.github', 'workflows');
const COMMIT = /^[0-9a-f]{40}$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;

function filesUnder(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return filesUnder(full);
    return /\.ya?ml$/.test(entry.name) ? [full] : [];
  });
}

// Workflows, plus any composite action in this repository: an `action.yml` at the root of a path a
// workflow calls with `./` is where the same rule has to hold.
const targets = [
  ...filesUnder(workflows),
  ...filesUnder(path.join(root, '.github')).filter((file) => /(^|\/)action\.ya?ml$/.test(file)),
];
const unique = [...new Set(targets)].sort();

const offenders = [];
let scanned = 0;

for (const file of unique) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, index) => {
    const match = /^\s*(?:-\s*)?uses:\s*['"]?([^\s'"#]+)['"]?/.exec(line);
    if (!match) return;
    const ref = match[1];
    scanned += 1;
    if (ref.startsWith('./')) return;
    if (ref.startsWith('docker://')) {
      const [, digest] = ref.split('@');
      if (digest && DIGEST.test(digest)) return;
      offenders.push({ file, line: index + 1, ref, why: 'a docker reference needs @sha256:<64 hex>' });
      return;
    }
    const at = ref.lastIndexOf('@');
    const pin = at === -1 ? '' : ref.slice(at + 1);
    if (COMMIT.test(pin)) return;
    offenders.push({ file, line: index + 1, ref, why: pin ? `"${pin}" is not a 40-character commit SHA` : 'no ref at all' });
  });
}

const relative = (file) => path.relative(root, file).split(path.sep).join('/');

if (offenders.length > 0) {
  for (const offender of offenders) {
    console.error(`${relative(offender.file)}:${offender.line} uses: ${offender.ref} - ${offender.why}`);
  }
  console.error(
    `${offenders.length} of ${scanned} uses: references are not pinned to a commit. Resolve the tag once with ` +
      '`git ls-remote --tags <repo-url> <tag>` (or the GitHub API) and put the 40-character commit in the reference, ' +
      'keeping the version in a trailing comment.'
  );
  process.exit(1);
}

console.log(`${scanned} uses: references in ${unique.length} file(s) are pinned to a commit or an image digest.`);
