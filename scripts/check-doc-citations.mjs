#!/usr/bin/env node
// Every `path:line` in the docs is a claim about a file in this repository, and the claim decays the
// moment the file moves. A citation that points at a blank line, at a different function, or past
// the end of the file is worse than no citation: it reads as evidence and it is not.
//
// This resolves each one and fails when the claim does not hold:
//
//   1. The file exists (resolved repo-relative, or by a unique path suffix, because the docs cite
//      `ui/screens/AgenciesScreen.kt` as well as `app/src/main/java/com/example/ui/...`).
//   2. The line is inside the file, and so is the end of a range. A range whose end runs past the
//      last line is a claim about text that is not there.
//   3. The range is not blank. A citation that lands on whitespace is the failure this was written
//      for: the symbol moved and the number stayed.
//   4. (--strict only) One of the identifiers the row puts in backticks, and that the cited file
//      contains, appears in the cited range. A backticked path, a quoted literal and a directory
//      segment are not identifiers, and are not counted as evidence that the line was read.
//
// The default is rules 1-3, and the summary line says exactly that, because the difference is what
// the hygiene job guarantees. Of the citations in the tree, three populations are printed: those
// whose row names an identifier the cited file contains (the only ones the symbol rule could ever
// check), those whose only backticked candidates are path segments, and those that name nothing.
//
// It does not judge whether the row's prose is true. It judges that the evidence the row points at
// is where the row says it is.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
// Two levels, because they cost very different amounts to hold:
//   (default)  the file resolves, the line and the range end exist, and the range is not blank.
//   --strict   the symbol rule on, for the citations whose row names an identifier the cited file
//              contains. Kept for the day the docs are rewritten to name their symbols; the number
//              that fail it is printed by both modes rather than implied.
const STRICT = process.argv.includes('--strict');
const DOCS_DIR = path.join(ROOT, 'docs');
// `backend/src/paidMediaDelivery.js:124`, `ui/screens/AgenciesScreen.kt:135-140`, `storage.rules:77`.
// The extensions are the ones the docs actually cite: `.kts`, `.xml`, `.sql` and `.pro` were invisible
// to the first version of this, so thirteen build-script and rules citations were never looked at.
const CITATION = /([A-Za-z0-9_][A-Za-z0-9_./-]*\.(?:kts|kt|java|js|mjs|cjs|ts|py|json|rules|yml|yaml|sh|md|xml|sql|pro)):(\d+)(?:-(\d+))?/g;
const BACKTICKED = /`([^`]+)`/g;
// A citation the row itself marks as gone - "`webrtc/WebRTCManager.kt:139-147` (deleted in #581)" -
// is a record of what the audit saw, and it is honest as it stands. The marker belongs to the one
// citation it follows: a line with four citations and one marker used to skip all four, which is a
// live claim silenced by a note about a different file.
const DELETED_MARKER = /^`?\s*\(deleted in #\d+\)/;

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

// Every markdown file under docs/, not just the ones directly in it: `docs/legal/` and
// `docs/call-reliability/` hold 119 citations, and the first version of this walked one level and
// skipped them whole.
function docFilesUnder(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...docFilesUnder(full));
    else if (entry.name.endsWith('.md')) out.push(path.relative(ROOT, full));
  }
  return out;
}

function resolve(cited) {
  if (files.includes(cited)) return { file: cited };
  // `.github/workflows/ci.yml` is cited both ways; a leading dot is a directory name, not a path.
  if (files.includes(`.${cited}`)) return { file: `.${cited}` };
  const matches = bySuffix.get(cited) || [];
  if (matches.length === 1) return { file: matches[0] };
  if (matches.length > 1) return { error: `ambiguous: ${matches.length} files end with ${cited} (${matches.slice(0, 3).join(', ')})` };
  return { error: `no file ends with ${cited}` };
}

const FILE_LIKE = /\.(kts|kt|java|js|mjs|cjs|ts|py|json|rules|yml|yaml|sh|md|xml|sql|pro)$/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

// What a row names, split by whether it can be evidence about the file it cites:
//   identifiers   - a name that is not a path, not a quoted literal and not a sentence fragment.
//   pathSegments  - what is left of a backticked path or literal. `backend/src/routes/wallet.js:267`
//                   yields `backend` and `routes`, which the first version of this counted as symbols
//                   the row had named, and which say nothing about the cited line.
function namedIn(line) {
  const identifiers = new Set();
  const pathSegments = new Set();
  for (const span of line.matchAll(BACKTICKED)) {
    const text = span[1].trim();
    // A quoted literal, a sentence fragment or a shell command is prose in backticks, not a symbol.
    if (/[\s'"]/.test(text)) continue;
    const isPath = /[\\/]/.test(text) || FILE_LIKE.test(text) || /\.\w+:\d+/.test(text);
    for (const raw of text.split(/[^A-Za-z0-9_.]+/)) {
      const bare = raw.replace(/^\.+|\.+$/g, '');
      if (bare.length < 4) continue;
      if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(bare)) continue;
      for (const part of bare.split('.')) {
        if (part.length < 4 || !IDENTIFIER.test(part)) continue;
        (isPath ? pathSegments : identifiers).add(part);
      }
    }
  }
  return { identifiers: [...identifiers], pathSegments: [...pathSegments] };
}

function containsWord(text, word) {
  return new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(text);
}

const cache = new Map();
function linesOf(file) {
  if (!cache.has(file)) cache.set(file, fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n'));
  return cache.get(file);
}

const docFiles = fs.existsSync(DOCS_DIR) ? docFilesUnder(DOCS_DIR) : [];
const problems = [];
let checked = 0;
let historical = 0;
// Three populations, because the check they get is not the same: only the first can have its content
// checked, and saying "370 resolve" while the symbol rule was off was the same false assurance this
// whole row is about.
let namedIdentifier = 0;
let namedPathOnly = 0;
let namedNothing = 0;
let strictFailures = 0;

for (const doc of docFiles) {
  if (FROZEN.has(doc.split(path.sep).join('/'))) continue;
  const text = fs.readFileSync(path.join(ROOT, doc), 'utf8').split('\n');
  text.forEach((line, index) => {
    for (const match of line.matchAll(CITATION)) {
      const [cited, rawPath, rawStart, rawEnd] = match;
      // A doc citing another doc is prose, not a code claim.
      if (rawPath.endsWith('.md')) continue;
      // Declared before the marker branch, which reports a problem too: a reference below its own
      // `const` threw a ReferenceError and lost the diagnostic and the summary.
      const at = `${doc}:${index + 1}`;
      const after = line.slice(match.index + match[0].length);
      if (DELETED_MARKER.test(after)) {
        // The marker claims the file is gone. Only "no file ends with this path" says that: an
        // ambiguous bare name is a live citation the marker would otherwise silence, so it is a
        // problem of its own. A marker on a file that is still in the tree is a doc-only edit that
        // turns the check off without a reviewer seeing a code change.
        const stillThere = resolve(rawPath);
        if (stillThere.error && /^no file ends with /.test(stillThere.error)) historical += 1;
        else if (stillThere.error) problems.push(`${at} cites ${cited}: marked as deleted, but ${stillThere.error}`);
        else problems.push(`${at} cites ${cited}: marked as deleted, but ${stillThere.file} is in the tree`);
        continue;
      }
      checked += 1;
      const resolved = resolve(rawPath);
      if (resolved.error) {
        problems.push(`${at} cites ${cited}: ${resolved.error}`);
        continue;
      }
      const fileLines = linesOf(resolved.file);
      // `split('\n')` yields a trailing empty element for every file that ends in a newline, which is
      // almost all of them, so the length is one more than the last addressable line. Comparing
      // against the raw length let a range end on that phantom empty line and pass.
      const lastLine = fileLines.length > 0 && fileLines[fileLines.length - 1] === '' ? fileLines.length - 1 : fileLines.length;
      const start = Number(rawStart);
      const end = rawEnd ? Number(rawEnd) : start;
      if (start < 1 || end < start || start > lastLine) {
        problems.push(`${at} cites ${cited}: ${resolved.file} has ${lastLine} lines`);
        continue;
      }
      // A range that starts inside the file and ends outside it claims text that is not there.
      if (end > lastLine) {
        problems.push(`${at} cites ${cited}: the range ends at ${end} and ${resolved.file} has ${lastLine} lines`);
        continue;
      }
      const range = fileLines.slice(start - 1, end).join('\n');
      const whole = fileLines.join('\n');
      const { identifiers, pathSegments } = namedIn(line);
      const wanted = identifiers.filter((token) => containsWord(whole, token));
      if (wanted.length > 0) namedIdentifier += 1;
      else if (pathSegments.length > 0) namedPathOnly += 1;
      else namedNothing += 1;
      if (range.trim() === '') {
        problems.push(`${at} cites ${cited}: ${resolved.file}:${start} is blank`);
        continue;
      }
      if (wanted.length > 0) {
        const hit = wanted.some((token) => containsWord(range, token));
        if (!hit) {
          // Counted in both modes: a green log that shows 349 rows naming an identifier while hiding
          // that 222 of them fail the symbol rule is the false assurance this row exists to kill.
          strictFailures += 1;
          if (STRICT) {
            problems.push(
              `${at} cites ${cited}: ${resolved.file}:${start}-${end} mentions none of ${wanted.slice(0, 6).join(', ')}`
            );
          }
        }
      }
    }
  });
}

if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  console.error(`\n${problems.length} of ${checked} citations do not point where the doc says they do.`);
  process.exit(1);
}
// The summary is the honest description of what just passed, not a cheer.
console.log(
  `${checked} citations checked: ${namedIdentifier} sit in a row that names an identifier the cited file contains, ` +
  `${namedPathOnly} name only a path segment, ${namedNothing} name nothing. ` +
  (STRICT
    ? `Symbol rule on: ${strictFailures} of the first group do not contain their symbol.`
    : `Default mode, symbol rule off: each file resolves, each line and range end is inside its file, and no range is blank. ` +
      `${strictFailures} of the first group would fail the symbol rule (--strict).`) +
  (historical > 0 ? ` ${historical} citations are marked as pointing at code that was deleted, each by a marker on its own citation.` : '')
);
