#!/usr/bin/env node
// Every `path:line` in the docs is a claim about a file in this repository, and the claim decays the
// moment the file moves. A citation that points at a blank line, at a different function, or past
// the end of the file is worse than no citation: it reads as evidence and it is not.
//
// This resolves each one and fails when the claim does not hold:
//
//   1. The file exists (resolved repo-relative, or by a unique path suffix, because the docs cite
//      `ui/screens/AgenciesScreen.kt` as well as `app/src/main/java/com/example/ui/...`).
//   2. The line is inside the file, and so is the end of a range.
//   3. The range is not blank.
//   4. One of the identifiers the row names appears on the cited line. A name that is only within
//      +/-2 lines still passes, is counted, and is printed as window-only, so the size of that
//      allowance stays visible. A name that appears only in a comment does not count: the window is
//      there for a signature that moved, not for a word in a note two lines above the line cited.
//      The identifiers are read from the citation's own line, or, when that line names nothing,
//      from the sentence it belongs to - a citation wrapped onto its own line is still the same
//      claim, and must not leave the rule's scope by being wrapped.
//
// Scope: markdown under `docs/` only. The summary says so and prints how many citations are outside
// it, because a rule that silently covers half the tree is the failure this was written for.
//
// Harness rule: run this on an unmutated tree, restored before the run. A mutation renumbers the
// lines the docs cite, so a run against a mutated tree reports the mutation, not the docs. That is
// not a reason to distrust the mutation; it is the reason this is not part of a mutation's proof.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// `DOC_CITATIONS_ROOT` exists for the checker's own test, which builds a tree where a citation's
// line exists and the symbol it names does not.
const ROOT = process.env.DOC_CITATIONS_ROOT
  ? path.resolve(process.env.DOC_CITATIONS_ROOT)
  : path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
// Two levels, because they cost very different amounts to hold:
//   (default)  the file resolves, the line and the range end exist, the range is not blank, and the
//              symbol rule holds within the window.
//   --strict   the symbol rule on the cited line alone.
const STRICT = process.argv.includes('--strict');
// How far from the cited line a named symbol may sit. Zero under --strict. Two by default: an edit
// that adds a signature above a function moves it a line or two, and anything further is a citation
// that has drifted past the symbol it names.
const WINDOW = STRICT ? 0 : 2;
const DOCS_DIR = path.join(ROOT, 'docs');
// `backend/src/paidMediaDelivery.js:124`, `ui/screens/AgenciesScreen.kt:135-140`, `storage.rules:77`.
const CITATION = /([A-Za-z0-9_][A-Za-z0-9_./-]*\.(?:kts|kt|java|js|mjs|cjs|ts|py|json|rules|yml|yaml|sh|md|xml|sql|pro)):(\d+)(?:-(\d+))?/g;
// Extensions the docs cite and this rule does not parse. Counted and printed rather than silently
// dropped: `build.gradle.kts:41` is parsed, `gradle.properties:12` is not.
const UNPARSED = /([A-Za-z0-9_][A-Za-z0-9_./-]*\.(?:toml|gradle|txt|properties|cfg|ini|conf)):(\d+)/g;
const BACKTICKED = /`([^`]+)`/g;
// A citation the row itself marks as gone - "`webrtc/WebRTCManager.kt:139-147` (deleted in #581)" -
// is a record of what the audit saw. The marker belongs to the one citation it follows, and it is
// only honest if the file was in fact deleted: a marker on a path that never existed is a claim
// nobody checked.
const DELETED_MARKER = /^`?\s*\(deleted in #\d+\)/;
// A line that is only a comment. The window may look past the cited line, but not into a note.
const COMMENT_LINE = /^\s*(\/\/|\/\*|\*|#|--|<!--)/;

function repoFiles() {
  try {
    const out = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' });
    return out.split('\0').filter(Boolean);
  } catch {
    // The checker's own test builds a tree with no git in it. Walking the directory is the same
    // answer for a fixture and would be a different answer in this repo (it would list ignored
    // files), so it is only the fallback.
    const walk = (dir) => {
      const out = [];
      for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = dir ? `${dir}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (entry.name === '.git' || entry.name === 'node_modules') continue;
          out.push(...walk(rel));
        } else out.push(rel);
      }
      return out;
    };
    return walk('');
  }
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

// The ratchet. `docs/citation-baseline.txt` lists the citations whose symbol is not where the row
// says it is - the debt the rule was turned on with. It fails for a wrong citation that is not
// listed, and for a listed citation that is now correct, so the list can only shrink.
//
// The key is the claim, not the address: the doc, the citation as written, and the identifiers the
// row names. It deliberately does not contain the doc's own line number, because inserting a blank
// line at the top of a table must not renumber every claim below it - a ratchet that has to be
// regenerated after a blank line is a rubber stamp. And it is not just the address, because a row
// rewritten to claim something else while keeping its `file:line` is exactly the failure this
// exists to catch: that changes the identifier set, so the key changes, so the entry stops matching
// and the citation has to be fixed or the baseline re-argued in review.
const BASELINE_FILE = path.join(ROOT, 'docs', 'citation-baseline.txt');
const baseline = new Set(
  (fs.existsSync(BASELINE_FILE) ? fs.readFileSync(BASELINE_FILE, 'utf8').split('\n') : [])
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
);
const seenInBaseline = new Set();
let baselinedFailures = 0;
const failingKeys = [];
// Every failure, with what a repair needs: which doc line it sits on, the address as written, the
// symbol the row names, and where that symbol is in the file the citation resolved to. Only `--fix`
// reads this; the check itself is unchanged by it.
const failures = [];
// How many citations each entry excuses. One entry excusing three identical claims is a review
// question, not a detail: copying an excused row multiplies the excused citations silently.
const excusedPerKey = new Map();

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

// Every path git records as deleted, so a `(deleted in #NNN)` marker can be checked against history
// rather than against the current tree. Null when git is unavailable, which is the fixture.
let deletedPaths = null;
function wasDeleted(cited) {
  if (deletedPaths === null) {
    try {
      const out = execFileSync(
        'git',
        ['log', '--all', '--diff-filter=D', '--name-only', '--pretty=format:'],
        { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
      );
      deletedPaths = new Set(out.split('\n').map((s) => s.trim()).filter(Boolean));
    } catch {
      deletedPaths = false;
    }
  }
  // No git, no proof. A marker that cannot be checked is a claim nobody verified, and passing it
  // was how a tree without history turned the rule off without saying so.
  if (deletedPaths === false) return false;
  for (const gone of deletedPaths) if (gone === cited || gone.endsWith(`/${cited}`)) return true;
  return false;
}

const FILE_LIKE = /\.(kts|kt|java|js|mjs|cjs|ts|py|json|rules|yml|yaml|sh|md|xml|sql|pro)$/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

// What a row names, split by whether it can be evidence about the file it cites:
//   identifiers   - a name that is not a path, not a quoted literal and not a sentence fragment.
//   pathSegments  - what is left of a backticked path or literal. `backend/src/routes/wallet.js:267`
//                   yields `backend` and `routes`, which say nothing about the cited line.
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

// The claim a citation makes is the sentence around it, not the physical line it was typed on: a
// sentence wrapped so that the citation lands on a line of its own names nothing on that line, and
// used to drop out of the population and pass green pointing anywhere.
function namedForCitation(docLines, index, line) {
  const own = namedIn(line);
  if (own.identifiers.length > 0) return own;
  // A table row stands alone; looking up would borrow the previous row's symbols.
  if (/^\s*\|/.test(line)) return own;
  // A blank line is a paragraph break, not a wall: a sentence and the citation it introduces are
  // often separated by one, and stopping there let a wrapped citation pass green again. Three
  // non-blank lines is the reach, and a table row or a heading ends it.
  let seen = 0;
  for (let i = index - 1; i >= 0 && seen < 3; i--) {
    const previous = docLines[i];
    if (previous.trim() === '') continue;
    if (/^\s*[|#]/.test(previous)) break;
    seen += 1;
    const fromAbove = namedIn(previous);
    if (fromAbove.identifiers.length > 0) return fromAbove;
  }
  return own;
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
// Four populations, because the check they get is not the same.
let namedIdentifier = 0;
let namedPathOnly = 0;
let namedNothing = 0;
let strictFailures = 0;
let windowOnlyPasses = 0;
let uncheckedSymbol = 0;
let unparsedCitations = 0;

for (const doc of docFiles) {
  if (FROZEN.has(doc.split(path.sep).join('/'))) continue;
  const text = fs.readFileSync(path.join(ROOT, doc), 'utf8').split('\n');
  const wholeDoc = text.join('\n');
  for (const m of wholeDoc.matchAll(UNPARSED)) {
    // Only count the ones in a line that is not frozen-by-extension noise: every `.txt`/`.toml`
    // citation the docs make, reported as outside the rule.
    unparsedCitations += 1;
  }
  text.forEach((line, index) => {
    for (const match of line.matchAll(CITATION)) {
      const [cited, rawPath, rawStart, rawEnd] = match;
      // A doc citing another doc is prose, not a code claim.
      if (rawPath.endsWith('.md')) continue;
      const at = `${doc}:${index + 1}`;
      const after = line.slice(match.index + match[0].length);
      if (DELETED_MARKER.test(after)) {
        const stillThere = resolve(rawPath);
        if (!stillThere.error) {
          problems.push(`${at} cites ${cited}: marked as deleted, but ${stillThere.file} is in the tree`);
        } else if (!/^no file ends with /.test(stillThere.error)) {
          problems.push(`${at} cites ${cited}: marked as deleted, but ${stillThere.error}`);
        } else if (wasDeleted(rawPath) === false) {
          problems.push(`${at} cites ${cited}: marked as deleted, but no commit in this repository deleted ${rawPath} (or this tree has no history to check)`);
        } else {
          historical += 1;
        }
        continue;
      }
      checked += 1;
      const resolved = resolve(rawPath);
      if (resolved.error) {
        problems.push(`${at} cites ${cited}: ${resolved.error}`);
        continue;
      }
      const fileLines = linesOf(resolved.file);
      // `split('\n')` yields a trailing empty element for every file that ends in a newline, so the
      // length is one more than the last addressable line.
      const lastLine = fileLines.length > 0 && fileLines[fileLines.length - 1] === '' ? fileLines.length - 1 : fileLines.length;
      const start = Number(rawStart);
      const end = rawEnd ? Number(rawEnd) : start;
      if (start < 1 || end < start || start > lastLine) {
        problems.push(`${at} cites ${cited}: ${resolved.file} has ${lastLine} lines`);
        continue;
      }
      if (end > lastLine) {
        problems.push(`${at} cites ${cited}: the range ends at ${end} and ${resolved.file} has ${lastLine} lines`);
        continue;
      }
      const range = fileLines.slice(start - 1, end).join('\n');
      const whole = fileLines.join('\n');
      const { identifiers, pathSegments } = namedForCitation(text, index, line);
      const wanted = identifiers.filter((token) => containsWord(whole, token));
      const key = `${doc}|${cited}|${[...identifiers].sort().join(',')}`;
      if (wanted.length > 0) namedIdentifier += 1;
      else if (pathSegments.length > 0) namedPathOnly += 1;
      else namedNothing += 1;
      if (range.trim() === '') {
        problems.push(`${at} cites ${cited}: ${resolved.file}:${start} is blank`);
        continue;
      }
      if (wanted.length === 0) {
        uncheckedSymbol += 1;
        continue;
      }
      // The cited line first. The window is the allowance, and it does not look into comments.
      const onTheLine = wanted.some((token) => containsWord(range, token));
      let hit = onTheLine;
      if (!hit && WINDOW > 0) {
        const from = Math.max(1, start - WINDOW);
        const to = Math.min(lastLine, end + WINDOW);
        const around = fileLines
          .slice(from - 1, to)
          .filter((l) => !COMMENT_LINE.test(l))
          .join('\n');
        hit = wanted.some((token) => containsWord(around, token));
        if (hit) windowOnlyPasses += 1;
      }
      if (!hit) {
        strictFailures += 1;
        failingKeys.push(key);
        const from = Math.max(1, start - WINDOW);
        const to = Math.min(lastLine, end + WINDOW);
        const message = `${at} cites ${cited}: ${resolved.file}:${from}-${to} mentions none of ${wanted.slice(0, 6).join(', ')}`;
        failures.push({
          doc,
          index,
          column: match.index,
          cited,
          rawPath,
          file: resolved.file,
          start,
          end,
          wanted,
          key,
          baselined: baseline.has(key),
          message
        });
        if (baseline.has(key)) {
          baselinedFailures += 1;
          seenInBaseline.add(key);
          excusedPerKey.set(key, (excusedPerKey.get(key) || 0) + 1);
        } else {
          problems.push(message);
        }
      }
    }
  });
}

// An entry that is no longer failing is a fixed citation still being excused: the ratchet has to
// tighten on its own or nobody will tighten it.
for (const key of baseline) {
  if (!seenInBaseline.has(key)) {
    problems.push(`${key}: listed in docs/citation-baseline.txt but no longer fails - remove it so the ratchet holds`);
  }
}

// What this rule does not read, printed so the summary cannot be read as more than it is.
const sharedKeys = [...excusedPerKey.values()].filter((n) => n > 1).length;
const worstShare = excusedPerKey.size > 0 ? Math.max(...excusedPerKey.values()) : 0;
const outsideDocs = files.filter((f) => f.endsWith('.md') && !f.startsWith('docs/') && !f.startsWith('node_modules/'));
let outsideCitations = 0;
for (const file of outsideDocs) {
  try {
    for (const _ of fs.readFileSync(path.join(ROOT, file), 'utf8').matchAll(CITATION)) outsideCitations += 1;
  } catch { /* unreadable file is not a citation */ }
}

// `--fix` repairs the one failure it can prove: a citation whose symbol is now somewhere else in
// the same file, at exactly one address. It rewrites the address and nothing else - the row's words,
// its identifiers and the doc's line count stay as they were, so the claim the row makes is the claim
// it made before. Everything else is refused and named: a symbol that is gone, a symbol that is in
// two places, a doc that is frozen, an entry the baseline already excuses. Refusing is the point -
// a repair tool that guesses is how a citation gets pointed at a plausible wrong line.
if (process.argv.includes('--fix')) {
  const repaired = [];
  const refused = [];
  // A citation the baseline already excuses is not this pass's business: repairing it would leave an
  // entry that no longer fails, which the ratchet refuses. Counted separately so a run on a tree that
  // still carries debt exits zero for the debt and one only for what it could not prove.
  const skipped = [];
  const byDoc = new Map();
  for (const failure of failures) {
    if (!byDoc.has(failure.doc)) byDoc.set(failure.doc, []);
    byDoc.get(failure.doc).push(failure);
  }
  for (const [doc, list] of byDoc) {
    if (FROZEN.has(doc.split(path.sep).join('/'))) {
      for (const failure of list) refused.push({ failure, why: 'frozen doc: its citations are evidence about the tree the audit ran against' });
      continue;
    }
    const docLines = fs.readFileSync(path.join(ROOT, doc), 'utf8').split('\n');
    // Right to left, so an earlier address on the same line keeps its column after a later one moved.
    for (const failure of [...list].sort((a, b) => b.index - a.index || b.column - a.column)) {
      if (failure.baselined) {
        skipped.push({ failure, why: `listed in docs/citation-baseline.txt: repairing it would leave an entry that no longer fails, so it is fixed by hand with its entry deleted` });
        continue;
      }
      const fileLines = linesOf(failure.file);
      const lastLine = fileLines.length > 0 && fileLines[fileLines.length - 1] === '' ? fileLines.length - 1 : fileLines.length;
      const candidates = [];
      fileLines.forEach((line, i) => {
        if (COMMENT_LINE.test(line)) return;
        if (failure.wanted.every((token) => containsWord(line, token))) candidates.push(i + 1);
      });
      if (candidates.length === 0) {
        refused.push({ failure, why: `no line outside a comment in ${failure.file} carries ${failure.wanted.join(', ')} - the symbol is gone, and moving the address would be a guess` });
        continue;
      }
      if (candidates.length > 1) {
        refused.push({ failure, why: `${failure.file} carries ${failure.wanted.join(', ')} on ${candidates.length} lines (${candidates.slice(0, 5).join(', ')}${candidates.length > 5 ? ', ...' : ''}) - a repair has to be one address, not a choice` });
        continue;
      }
      const newStart = candidates[0];
      const span = failure.end - failure.start;
      const newEnd = newStart + span;
      if (newEnd > lastLine) {
        refused.push({ failure, why: `the symbol is at ${failure.file}:${newStart}, and the range would end at ${newEnd} with ${lastLine} lines in the file` });
        continue;
      }
      const newRange = fileLines.slice(newStart - 1, newEnd).join('\n');
      if (newRange.trim() === '') {
        refused.push({ failure, why: `${failure.file}:${newStart} is blank` });
        continue;
      }
      const written = span > 0 ? `${failure.rawPath}:${newStart}-${newEnd}` : `${failure.rawPath}:${newStart}`;
      const line = docLines[failure.index];
      const oldLine = line;
      const newLine = line.slice(0, failure.column) + written + line.slice(failure.column + failure.cited.length);
      docLines[failure.index] = newLine;
      repaired.push({ failure, written, oldLine, newLine, newStart });
    }
    fs.writeFileSync(path.join(ROOT, doc), docLines.join('\n'));
  }
  for (const { failure, written, oldLine, newLine } of repaired) {
    console.log(`${failure.doc}:${failure.index + 1} ${failure.cited} -> ${written} (symbol at ${failure.file}:${failure.start === failure.end ? failure.start : `${failure.start}-${failure.end}`} -> ${written.split(':').slice(1).join(':')})`);
    console.log(`  old  ${oldLine}`);
    console.log(`  new  ${newLine}`);
  }
  for (const { failure, why } of refused) {
    console.error(`${failure.doc}:${failure.index + 1} ${failure.cited} not repaired: ${why}`);
  }
  // The docs this pass does not open, named rather than implied, because a fix that quietly edited
  // an audit record would falsify it about the tree it names.
  for (const doc of [...FROZEN].sort()) {
    if (!files.includes(doc)) continue;
    const held = fs.readFileSync(path.join(ROOT, doc), 'utf8').match(CITATION) || [];
    console.log(`${doc}: frozen, not read or edited (${held.length} citations)`);
  }
  // The repaired citations are no longer problems; what is left is what this pass could not prove.
  const stillFailing = new Set(refused.map(({ failure }) => failure.message));
  for (const message of problems) {
    if (repaired.some(({ failure }) => failure.message === message)) continue;
    console.error(message);
  }
  console.error(`\n--fix: ${repaired.length} repaired, ${refused.length} refused, ${skipped.length} skipped as already excused by the baseline, of ${failures.length} failing citations. docs/citation-baseline.txt was not touched.`);
  process.exit(refused.length > 0 ? 1 : 0);
}

if (process.argv.includes('--write-baseline')) {
  const unique = [...new Set(failingKeys)].sort();
  fs.writeFileSync(
    BASELINE_FILE,
    '# Citations whose symbol is not where the row says it is. The checker fails for a wrong citation\n' +
      '# that is not listed here, and for a listed citation that is now correct, so this list can only\n' +
      '# shrink. Key: doc|citation as written|the identifiers the row names. It contains no line number,\n' +
      '# so inserting a line above a row does not invalidate the entry.\n' +
      unique.join('\n') +
      '\n'
  );
  console.log(`${unique.length} entries written to docs/citation-baseline.txt`);
  process.exit(0);
}

if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  console.error(`\n${problems.length} of ${checked} citations do not point where the doc says they do.`);
  process.exit(1);
}
// The summary is the honest description of what just passed, not a cheer.
console.log(
  `${checked} citations checked, in markdown under docs/ only: ${namedIdentifier} sit in a row that names an identifier the cited file contains, ` +
  `${namedPathOnly} name only a path segment, ${namedNothing} name nothing. ` +
  `Symbol rule (${STRICT ? 'cited line only' : `cited line, then +/-${WINDOW} lines outside comments`}): ` +
  `${namedIdentifier - strictFailures} of the first group have their symbol there, ` +
  `${windowOnlyPasses} of them only inside the window; ` +
  `${baselinedFailures} of the failures are listed in the baseline, which holds ${baseline.size} entries` +
  (sharedKeys > 0 ? `, ${sharedKeys} of them excusing more than one citation (the worst ${worstShare})` : '') + '. ' +
  `${uncheckedSymbol} citations name no identifier the cited file contains, so the symbol rule cannot check them and does not claim to. ` +
  `Outside this rule: ${outsideCitations} citations in ${outsideDocs.length} markdown files outside docs/, and ${unparsedCitations} citations in docs/ to extensions it does not parse (.toml, .gradle, .txt, .properties).` +
  (historical > 0 ? ` ${historical} citations are marked as pointing at code that was deleted, each by a marker on its own citation.` : '')
);
