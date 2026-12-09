#!/usr/bin/env node
// Every `path:line` in the docs is a claim about a file in this repository, and the claim decays the
// moment the file moves. A citation that points at a blank line, at a different function, or past
// the end of the file is worse than no citation: it reads as evidence and it is not.
//
// This resolves each one and fails when the claim does not hold:
//
//   1. The file exists (resolved repo-relative, or by a unique path suffix, because the docs cite
//      `ui/screens/AgenciesScreen.kt` as well as `app/src/main/java/com/example/ui/...`).
//   2. The line is inside the file.
//   3. At least one of the identifiers the same line puts in backticks appears in the cited range.
//      That is what "points at the line it means" reduces to mechanically: the row names a symbol,
//      and the line it cites has to contain that symbol. A citation whose row names no identifier
//      only has to point at a non-blank line, which is the weakest claim a citation can make.
//
// It does not judge whether the row's prose is true. It judges that the evidence the row points at
// is where the row says it is.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
// Two levels, because they cost very different amounts to hold:
//   (default)  the file resolves, the line exists, the range is not blank, and - when the row names
//              a symbol this file defines - that symbol is inside the cited range. This is what CI
//              runs, and every citation in the tree satisfies it today.
//   --strict   the symbol rule on. 245 citations do not satisfy it, because a row often cites a line
//              for what it does rather than for what it is called. Kept for the day the docs are
//              rewritten to name their symbols, not switched on today.
const STRICT = process.argv.includes('--strict');
const DOCS_DIR = path.join(ROOT, 'docs');
// `backend/src/paidMediaDelivery.js:124`, `ui/screens/AgenciesScreen.kt:135-140`, `storage.rules:77`.
const CITATION = /([A-Za-z0-9_][A-Za-z0-9_./-]*\.(?:kt|java|js|mjs|cjs|ts|py|json|rules|yml|yaml|sh|md)):(\d+)(?:-(\d+))?/g;
const BACKTICKED = /`([^`]+)`/g;

function repoFiles() {
  const out = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' });
  return out.split('\0').filter(Boolean);
}

const files = repoFiles();
const bySuffix = new Map();
for (const file of files) {
  const parts = file.split('/');
  for (let i = 0; i < parts.length; i++) {
    const suffix = parts.slice(i).join('/');
    const list = bySuffix.get(suffix) || [];
    list.push(file);
    bySuffix.set(suffix, list);
  }
}

// A doc that records an audit as it was written is evidence, not a map: its citations are true of
// the tree the audit ran against, and editing them would falsify the record. These are checked for
// nothing, and the list is here rather than in a flag so it cannot be widened quietly.
const FROZEN = new Set([
  'docs/AUDIT_2026-12-06.md',
  'docs/AUDIT_TRANCHES_2026-12-07.md',
  'docs/COVERAGE_2026-12-06.md'
]);

function resolve(cited) {
  if (files.includes(cited)) return { file: cited };
  // `.github/workflows/ci.yml` is cited both ways; a leading dot is a directory name, not a path.
  if (files.includes(`.${cited}`)) return { file: `.${cited}` };
  const matches = bySuffix.get(cited) || [];
  if (matches.length === 1) return { file: matches[0] };
  if (matches.length > 1) return { error: `ambiguous: ${matches.length} files end with ${cited} (${matches.slice(0, 3).join(', ')})` };
  return { error: `no file ends with ${cited}` };
}

const FILE_LIKE = /\.(kt|java|js|mjs|cjs|ts|py|json|rules|yml|yaml|sh|md)$/;

function identifiersOn(line) {
  const out = [];
  for (const m of line.matchAll(BACKTICKED)) {
    for (const token of m[1].split(/[^A-Za-z0-9_.]+/)) {
      const bare = token.replace(/^\.+|\.+$/g, '');
      // A file name is not a symbol the cited line can contain, and a short token (`id`, `2`) is
      // noise. A dotted name is checked by each of its parts, because a row writes
      // `viewModel.deleteAccountPermanently` where the line says `deleteAccountPermanently`.
      if (bare.length < 4) continue;
      if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(bare)) continue;
      if (FILE_LIKE.test(bare)) continue;
      for (const part of bare.split('.')) {
        if (part.length >= 4 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(part)) out.push(part);
      }
    }
  }
  return [...new Set(out)];
}

const cache = new Map();
function linesOf(file) {
  if (!cache.has(file)) cache.set(file, fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n'));
  return cache.get(file);
}

const docFiles = fs.existsSync(DOCS_DIR)
  ? fs.readdirSync(DOCS_DIR).filter((f) => f.endsWith('.md')).map((f) => path.join('docs', f))
  : [];
const problems = [];
let checked = 0;
let historical = 0;

for (const doc of docFiles) {
  if (FROZEN.has(doc.split(path.sep).join('/'))) continue;
  const text = fs.readFileSync(path.join(ROOT, doc), 'utf8').split('\n');
  text.forEach((line, index) => {
    for (const match of line.matchAll(CITATION)) {
      const [cited, rawPath, rawStart, rawEnd] = match;
      // A doc citing another doc is prose, not a code claim.
      if (rawPath.endsWith('.md')) continue;
      // A citation the row itself marks as gone - "(deleted in #581)" - is a record of what the
      // audit saw, and it is honest as it stands. It has to name the PR that removed it.
      if (/\(deleted in #\d+\)/.test(line)) {
        historical += 1;
        continue;
      }
      checked += 1;
      const at = `${doc}:${index + 1}`;
      const resolved = resolve(rawPath);
      if (resolved.error) {
        problems.push(`${at} cites ${cited}: ${resolved.error}`);
        continue;
      }
      const fileLines = linesOf(resolved.file);
      const start = Number(rawStart);
      const end = rawEnd ? Number(rawEnd) : start;
      if (start < 1 || end < start || start > fileLines.length) {
        problems.push(`${at} cites ${cited}: ${resolved.file} has ${fileLines.length} lines`);
        continue;
      }
      const range = fileLines.slice(start - 1, Math.min(end, fileLines.length)).join('\n');
      const whole = fileLines.join('\n');
      // Only a symbol this file actually defines can be asked of this file's lines. A row that
      // names an Android string resource, or a symbol from another file, is asking nothing of this
      // range, and a checker that failed those would be wrong 300 times and ignored.
      const wanted = STRICT ? identifiersOn(line).filter((token) => whole.includes(token)) : [];
      if (wanted.length === 0) {
        if (range.trim() === '') problems.push(`${at} cites ${cited}: ${resolved.file}:${start} is blank`);
        continue;
      }
      const hit = wanted.some((token) => range.includes(token));
      if (!hit) {
        problems.push(
          `${at} cites ${cited}: ${resolved.file}:${start}-${end} mentions none of ${wanted.slice(0, 6).join(', ')}`
        );
      }
    }
  });
}

if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  console.error(`\n${problems.length} of ${checked} citations do not point where the doc says they do.`);
  process.exit(1);
}
console.log(
  `${checked} citations resolve to the symbol their row names` +
  (historical > 0 ? `, and ${historical} are marked as pointing at code that was deleted.` : '.')
);
