#!/usr/bin/env node
// Every `path:line` in the docs is a claim about a file in this repository, and the claim decays the
// moment the file moves. A citation that points at a blank line, at a different function, or past
// the end of the file is worse than no citation: it reads as evidence and it is not.
//
// This resolves each one and fails when the claim does not hold. Strict mode also checks two narrow
// drift signatures on live citations: a server address outside the named API handler (unless it
// cites one exact line containing the named evidence), and a comment/punctuation-only address when
// a named identifier appears as code elsewhere in that file. A concept missing from the file's
// vocabulary is not itself an error. Frozen audit files and reviewed historical citations are exempt.
//
// What this proves: an address is stable - the text the row recorded is still where the row says it
// is. What it does not prove: that the address is the one the sentence is about. A row that names a
// generic token, cites a command string rather than a symbol, or whose symbol sits one line outside
// the range can be stable and wrong at the same time.
//
// Four shapes are known and deliberately not checked here: a near-miss continuation, which resolves
// to a real line in the wrong file or block; a command-string citation, which no symbol rule can
// resolve; a comment-only carrier, which the symbol rule drops before it matches; and a row that
// satisfies its own rule with a token it names itself. The last is the worst, because it let a
// wrong address be re-fingerprinted with a fresh hash - it looks checked instead of stale.
//
// What catches all four is a person reading the line. The gate's job is to keep that reading from
// rotting afterwards.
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
//   5. A bare continuation - `:8389-8390`, with no file of its own - is the same claim as the path it
//      continues and gets the same four checks. It resolves against the most recent path the line
//      named before it, with or without a line address of its own: a row that says
//      `ui/screens/X.kt` and then `:1226` means X.kt's line 1226, and one that says
//      `backend/src/ledgerStore.js:3598-3605 memory, :9038-9048 Postgres` means both are the ledger.
//      A continuation with no path earlier on its line is counted and listed in report mode: the row
//      never said which file it meant, and picking one is the guess this checker exists to refuse.
//      Strict refuses these unhashable addresses; report mode lists them.
//      This population used to be invisible - not counted, not checked, not printed - so a row could
//      carry twenty continuations pointing at blank lines while every full citation in it was green.
//      What a continuation is not checked for, and cannot be: which file it lands in, and whether it
//      sits on its symbol's declaration. The inheritance is textual - the most recent path on the
//      line - so a row that names `CallLiveKitEngine.retry` and then writes `:450` resolves against
//      the file it last named, and 450 can be a real line there. H234 in FINDINGS_INDEX.md did
//      exactly that before this change: AyerViewModel.kt:450 is a comment line, and the catch the
//      sentence means is at calls/CallLiveKitEngine.kt:450. Nothing fails it, because the address
//      does resolve; `--list-bare` prints that continuation next to the line it landed on, and the
//      default run prints none of it.
//
//      The size of the population, from `--list-bare` on this tree, which prints every one of these
//      by name: 186 bare continuations; 10 name no path earlier on their line and are not checked;
//      and 24 of the rest carry none of the row's identifiers in the file they resolve to, which is
//      the class this rule cannot speak to.
//
//      A distance rule ("the row's symbol is N lines below the address") was tried by hand over the
//      continuations whose address sits within five lines of a symbol their row names, and rejected:
//      most of them point at the route, comment, call or body line their sentence describes rather
//      than at a declaration. That count came from a throwaway script and not from a command in this
//      repo, so it is not given here; the split is unmeasured by anything this tree reproduces.
//
//      A wrong-file rule is not decidable with what is here either. A continuation whose row writes a
//      qualified name beside the address has no subject symbol to key on, and a row that names a
//      symbol declared in another file on purpose - `BackendPlatformApiClientTest` is one - is not a
//      mismatch. Making it sound needs a repo-wide declaration index and an extractor that reads
//      qualified names, and even then it needs the per-sentence judgement this checker cannot make.
//      The three citations that were wrong were repaired by hand instead.
//
//   6. A citation the row marks as a record rather than a claim - `...:139-147` (as audited at
//      4f2a1c9) - is checked against the commit it names, counted separately, and not held to the
//      live rules. A findings row carries both kinds of citation: a live claim says where the code
//      is now and must track it, and a record says what the audit saw on that date, so renumbering
//      it repairs nothing and rewrites the record. Two things make the marker honest rather than an
//      escape. The record has to be true at the commit it names: the cited range at that commit must
//      carry one of the row's identifiers, or the marker is a rewritten record and fails. And the
//      address must not still say it here: a line that carries the identifier today is a live claim
//      wearing a record's clothes, and it fails as one. A tree with no history can check neither, so
//      the marker fails there instead of turning the rule off silently. And the marker is only
//      accepted for a citation listed in `docs/citation-records.txt`: a drifted address is exactly
//      the row that wants a sha, and a drifted address is exactly the row the tree cannot show, so
//      the permission has to be a reviewed diff rather than something the row grants itself.
//
// The exit code is computed from what the tool managed to check, not from what the document needs,
// and that one property has produced the same defect twice: a citation the checker cannot locate was
// dropped instead of failed, so `--fix` exited 0 on a document it had not fixed. Every citation the
// run meets is either checked or counted as a failure - there is no third state a citation can reach
// by being unreadable.
//
// Scope: markdown under `docs/` only. The summary says so and prints how many citations are outside
// it, because a rule that silently covers half the tree is the failure this was written for.
//
// Counting rule, and it cost a duplicate device-check row: never take a maximum from a partial
// read. `grep '^| [0-9]' | tail -3` on docs/RELEASE_DEVICE_CHECKS.md gave 56, 57, 58, and the next
// free number was taken to be 59 - but the file is not ordered by number, the paid-photo row 59 sits
// at line 75, and the row added as 59 collided with it. The maximum in the output is not the maximum
// in the file. Extract every number, sort them, and read the last one, and print the number and the
// line it came from so the next reader sees the evidence rather than the conclusion.
//
// Harness rule: run this on an unmutated tree, restored before the run. A mutation renumbers the
// lines the docs cite, so a run against a mutated tree reports the mutation, not the docs. That is
// not a reason to distrust the mutation; it is the reason this is not part of a mutation's proof.

// ---------------------------------------------------------------------------
// What the rules above cannot see, and what was added for it.
//
// The symbol rule answers "is the row's word on the cited line". It cannot answer "is this the line
// the sentence is about", and four failure classes walked through it green: a moved address that
// still lands on a real line; a swapped definition-and-call pair where both lines carry the
// identifier; a literal `None` written by a positional rewrite, which is not a number so the
// citation pattern skipped it and the row's count silently dropped; and a range that brackets the
// wrong block. Three rules below are cheap and need no recorded state:
//
//   7. A colon followed by a non-numeric token is an address, not prose. `server.js:None` used to be
//      invisible - CITATION needs digits, BARE needs digits - so the row lost a citation and nothing
//      said so. The one non-numeric form the docs already use is a symbol anchor,
//      `pgResilience.js:buildPoolConfig`, and it is checked as what it claims: that symbol has to be
//      in that file. A symbol anchor that is not there is a line address that lost its number.
//   8. A row whose text has not changed may not change its citation count. `docs/citation-inventory.txt`
//      records, per row, how many addresses the row carries, keyed by the row's text with every
//      address stripped out. A lost citation keeps the key and loses the count, and that fails.
//   9. One row citing one file at one line twice fails: two facts in one row sharing one address
//      means one of them has no evidence, and the row cannot say which.
//
// And one rule that needs a recorded state, `docs/citation-fingerprints.txt`:
//
//  10. Every resolved live citation, including a continuation, carries a fingerprint: a hash of the cited lines plus one line of context each
//      side. At HEAD the window is re-hashed. When it differs, the checker searches the file for the
//      fingerprint it recorded - one hit is printed as the line the citation would move to, more than
//      one is printed as ambiguous, none means the cited lines were rewritten. All three fail. The
//      honest target is not that the tool repairs its own evidence, which is worse than no tool: it
//      is that a person approves a diff instead of hunting a number. Accepting a move is two reviewed
//      edits, the address in the row and the fingerprint line, and --write-fingerprints writes the
//      second so the diff shows it. A 3-line window with a uniqueness requirement is what makes the
//      proposal worth reading: repeated lines like `}` and `);` are exactly what made an earlier
//      content-mapping guess three wrong addresses.
//
// Both recorded files are behind flags, the same shape --check-symbols uses: a fixture tree must stay
// checkable without them, and deleting a file must not be a way to turn a rule off, so
// --check-fingerprints with no fingerprint file fails, and so does a citation with no entry in it.
//
//  11. A warning, not a failure: `--base <ref> --warn-shifts` reports every citation whose file
//      gained or lost lines above it while the address stayed the same. It cannot prove the address
//      is wrong - the line may still be the one the row means - so it prints and the run continues.
//      The fingerprint rule is the one that fails, and this report is the cause a reader needs when
//      it does.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';

// `DOC_CITATIONS_ROOT` exists for the checker's own test, which builds a tree where a citation's
// line exists and the symbol it names does not.
const ROOT = process.env.DOC_CITATIONS_ROOT
  ? path.resolve(process.env.DOC_CITATIONS_ROOT)
  : path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
// Two levels, because they cost very different amounts to hold:
//   (default)  the file resolves, the line and the range end exist, the range is not blank, and the
//              symbol rule holds within the window.
//   --strict   the symbol rule on the cited line alone.
// `--fix` runs the strict population, because the gate does: `--strict --check-symbols` is what
// fails a head, and a repair pass over the loose population would report "0 failing citations" for
// the one-line shift the gate fails - the commonest case there is - and do nothing about it. A tool
// that is silent exactly where it is needed is worse than no tool.
const STRICT = process.argv.includes('--strict') || process.argv.includes('--fix');
// One flag is the gate, and it is the short one. `--strict` used to mean only "the symbol has to be on
// the cited line", so `--strict` alone printed "Fingerprints (not checked)" and exited 0 on a citation
// whose lines had been rewritten - a green out of the form a person types by hand, which is the same
// defect this whole file exists to remove, one level up. The gate is `--strict` now, and it carries all
// three rules.
//
// The modes that report or repair - --fix, --fix-symbols, --write-*, --list-*, --resolve - are tools,
// not verdicts, so they do not imply the gate: --fix has to run on the tree whose fingerprints are
// stale, which is exactly the tree that needs repairing. And --no-symbols, --no-fingerprints and
// --no-inventory are the explicit opt-out, for a fixture or a one-off look. A run that uses one is not
// a verdict: it says which check it skipped and it exits 2 rather than 0.
const TOOL_MODE = ['--fix', '--fix-symbols', '--write-fingerprints', '--write-inventory', '--resolve']
  .some((flag) => process.argv.includes(flag));
const GATE = process.argv.includes('--strict') && !TOOL_MODE;
const SKIPPED = [
  process.argv.includes('--no-symbols') && 'the symbol rule (--no-symbols)',
  process.argv.includes('--no-fingerprints') && 'the fingerprint rule (--no-fingerprints)',
  process.argv.includes('--no-inventory') && 'the inventory rule (--no-inventory)'
].filter(Boolean);
// `--base <ref>` adds the question a full-tree check cannot ask: did this branch's own insertions
// move a line a continuation cites? The tree can be consistent with itself and still have been
// broken by the commit under review - the row named line 6296 of a file, the branch added 18 lines
// above it, and 6296 now points at the statement before the one the row is about. Only a diff
// against the merge-base can tell that apart from a row that was always wrong.
const BASE_AT = process.argv.indexOf('--base');
const BASE = BASE_AT >= 0 ? process.argv[BASE_AT + 1] : null;
// The recorded state, rules 10 and 8. Two flags per rule: one checks, one writes the reviewed file.
// Neither write mode ever edits a doc - which line a sentence is about is the row's to say.
const CHECK_FINGERPRINTS = process.argv.includes('--check-fingerprints') || (GATE && !process.argv.includes('--no-fingerprints'));
const WRITE_FINGERPRINTS = process.argv.includes('--write-fingerprints');
const CHECK_INVENTORY = process.argv.includes('--check-inventory') || (GATE && !process.argv.includes('--no-inventory'));
const WRITE_INVENTORY = process.argv.includes('--write-inventory');
// Rule 11, the diff-aware report. Prints, never fails.
const WARN_SHIFTS = process.argv.includes('--warn-shifts');
const FINGERPRINTS_FILE = path.join(ROOT, 'docs', 'citation-fingerprints.txt');
const INVENTORY_FILE = path.join(ROOT, 'docs', 'citation-inventory.txt');
// The symbol-first rule, which is where the hand-typed number is going. A citation must name the
// symbol it is about - one symbol per address - and the number must be the line that symbol is on.
// The row-scoped identifier rule above only asks whether the row mentions something the file
// contains, so `sUpd` cited at a range holding an unrelated `users` passes it. This asks the
// question a reader asks: is the thing this sentence is about actually here.
//
// `--check-symbols` fails when the answer is no. `--fix-symbols` prints the number the resolver
// gives and writes nothing: a row is a sentence with several statements, the resolver answers for the
// one symbol it can attach, and the continuations inherit it - so a write mode collapses five
// distinct addresses onto one line. That is worse than the defect it was built to fix, and the
// information needed to tell the five apart is in the prose, not in the citation.
const SYMBOLS = process.argv.includes('--check-symbols') || process.argv.includes('--fix-symbols') || (GATE && !process.argv.includes('--no-symbols'));
const FIX_SYMBOLS = process.argv.includes('--fix-symbols');
// `--fix --dry-run` prints the repairs it would make and writes nothing, so a test can assert that a
// tree with an honest seed has nothing to repair without risking an edit to the docs.
const FIX_DRY = process.argv.includes('--dry-run');
const symbolWrong = [];
const symbolGone = [];
const symbolAmbiguous = [];
const symbolFixes = [];
const symbolRefused = [];
// How many citations name a symbol adjacent to the address, so the rule can speak to them at all.
let symbolChecked = 0;
// The symbol-first rule, and the ratchet it used to carry.
//
// Turning `--check-symbols` on in CI would have failed 128 citations on the day it landed, so the
// rule shipped with `docs/citation-symbols-baseline.txt` beside it: a list of the citations it failed
// then, failing for a key that was not listed and for a listed key that no longer failed, so the list
// could only shrink. The docs pass that burned it down finished on 2026-12-11 and the file is gone.
//
// What that leaves is the rule with nothing excusing it, which is the state it was built for and the
// one that matters to a future reader: a citation whose parenthetical names no symbol, names several,
// or names one that is not on the cited line now fails outright. A doc edit can go red for a reason
// the baseline used to forgive.
//
// Two things about this rule are easy to read past, and both are printed here rather than left to a
// review thread:
//
//   - A local `--strict` run without `--check-symbols` does not check this rule at all. The complete
//     gate is the citation step in .github/workflows/ci.yml, which passes both flags. A run without
//     the flag says so.
//   - "The token is on the line" is not "the address proves the sentence". `legal/evidence-notes.md`
//     cited `server.js:2092-2130` for `shouldTerminateStream`, and line 2127 did carry it - as
//     `shouldTerminateStream: false,`, an object key in a response, while the branch that reads the
//     flag was at 2162, outside the cited range. The rule is right that the token is there, and that
//     is not evidence the address supports the claim. Nothing here reads the prose.
//
// There is no baseline file to read and no stale half to check: a citation that names no symbol, or
// names several, fails here.
// How far from the cited line a named symbol may sit. Zero under --strict. Two by default: an edit
// that adds a signature above a function moves it a line or two, and anything further is a citation
// that has drifted past the symbol it names.
const WINDOW = STRICT ? 0 : 2;
const DOCS_DIR = path.join(ROOT, 'docs');
const CODE_EXT = 'kts|kt|java|js|mjs|cjs|ts|py|json|rules|yml|yaml|sh|md|xml|sql|pro';
// `backend/src/paidMediaDelivery.js:124`, `ui/screens/AgenciesScreen.kt:135-140`, `storage.rules:77`.
const CITATION = new RegExp(`([A-Za-z0-9_][A-Za-z0-9_./-]*\\.(?:${CODE_EXT})):(\\d+)(?:-(\\d+))?`, 'g');
// A path a line names, with or without a line address and with or without backticks, so a bare
// continuation can attach to it. Deliberately not anchored to a line number: `ui/screens/X.kt` alone
// is a path a row named, and `:1226` four words later continues it.
const NAMED_PATH = new RegExp(`([A-Za-z0-9_][A-Za-z0-9_./-]*\\.(?:${CODE_EXT}))`, 'g');
// A bare continuation: a colon address with no file in front of it. The lookbehind keeps `file.js:12`,
// `localhost:8080`, `10:30` and `::` out of it; the lookahead keeps `:12abc` out.
// `>` joins the excluded characters because `<your-PC-LAN-IP>:8480` is a port on a placeholder host, not
// a line address, and README.md writes one. Nothing in this tree continues a path across a `>`.
const BARE = /(?<![\w.:/>]):(\d{1,6})(?:-(\d{1,6}))?(?![\w])/g;
// A colon address whose token is not a number. `server.js:None` and `server.js:2127-None` are what a
// positional rewrite leaves behind, and neither CITATION nor BARE matches them, so the row's citation
// count dropped and the run stayed green. `pgResilience.js:buildPoolConfig` is the same shape and is
// a form the docs already use: a symbol anchor, checked as the claim it makes.
const NON_NUMERIC_ADDRESS = new RegExp(`([A-Za-z0-9_][A-Za-z0-9_./-]*\\.(?:${CODE_EXT})):(?!\\d)([A-Za-z_][A-Za-z0-9_]*)`, 'g');
const NON_NUMERIC_END = new RegExp(`([A-Za-z0-9_][A-Za-z0-9_./-]*\\.(?:${CODE_EXT})):(\\d+)-(?!\\d)([A-Za-z_][A-Za-z0-9_]*)`, 'g');
// Extensions the docs cite and this rule does not parse. Counted and printed rather than silently
// dropped: `build.gradle.kts:41` is parsed, `gradle.properties:12` is not.
const UNPARSED = /([A-Za-z0-9_][A-Za-z0-9_./-]*\.(?:toml|gradle|txt|properties|cfg|ini|conf)):(\d+)/g;
const BACKTICKED = /`([^`]+)`/g;
// A citation the row itself marks as gone - "`webrtc/WebRTCManager.kt:139-147` (deleted in #581)" -
// is a record of what the audit saw. The marker belongs to the one citation it follows, and it is
// only honest if the file was in fact deleted: a marker on a path that never existed is a claim
// nobody checked.
const DELETED_MARKER = /^`?\s*\(deleted in #\d+\)/;
// A citation the row marks as a record rather than a claim - "`webrtc/WebRTCManager.kt:139-147` (as
// audited at 4f2a1c9)" - is the other kind of citation a findings row carries. A live claim says
// where the code is now and has to track it; a record says what the audit saw on that date, so
// renumbering it repairs nothing and rewrites the record. The marker is only honest when the record
// is true at the commit it names and is no longer true here, which is what makes it a record and not
// an escape from the live rule.
const AUDIT_MARKER = /^`?\s*\)?\s*\(as audited at ([0-9a-f]{7,40})\)/;
// A line that is only a comment. The window may look past the cited line, but not into a note.
const COMMENT_LINE = /^\s*(\/\/|\/\*|\*|#|--|<!--)/;

function repoFiles() {
  try {
    const out = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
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
  // The findings register. Its evidence addresses are records read at the sha in each row's status
  // cell, and the file says so in its own header; the column that stays current is the status cell,
  // not the address. Freezing it here is the same treatment the audit files above get, and it is the
  // alternative to renumbering forty rows, which would assert a current location for a finding
  // written against a different tree. The frozen report below still prints how many of its addresses
  // do not resolve, so the drift stays a visible number.
  //
  // The freeze covers the rows that exist today. A row added from now on must carry the
  // `(as audited at <sha>)` marker on its record citations and an entry in
  // docs/citation-records.txt, which is the mechanism this set is not: a rule that enforces that on
  // post-freeze rows is the follow-up, and until it exists the marker is the author's obligation.
  'docs/FINDINGS_INDEX.md',
  'docs/AUDIT_TRANCHES_2026-12-07.md',
  'docs/COVERAGE_2026-12-06.md',
  // Prompts and a readiness report that were sent to AI Studio, stored under a hash of their text.
  // Their addresses were true of the tree they describe, editing them would rewrite the record, and
  // the file name carries the hash of the text they hold. They used to sit in the "outside this rule"
  // count and be read by nothing; the summary now prints their count and every address in them that
  // does not resolve, so the number is visible rather than absent.
  'public/assets/aistudio/AI_Studio_Prompt_Ayer_v2_5a5263c2.md',
  'public/assets/aistudio/AI_Studio_Prompt_HUH_v3__1__f0b9b509.md',
  'public/assets/aistudio/AI_Studio_Prompt_HUH_v3_f0b9b509.md',
  'public/assets/aistudio/AI_Studio_Prompt_HUH_v4_a54c9d19.md',
  'public/assets/aistudio/Ayer_HUH_release_readiness_report_bdb845dd.md'
]);

// The row rule carries no ratchet. It used to: `docs/citation-baseline.txt` listed the citations
// whose symbol was not where the row said, failing for a wrong citation that was not listed and for
// a listed one that had been fixed. The docs pass that burned it down finished on 2026-12-11 and the
// file is gone. Both of its last two entries turned out to be stale - the citations they excused
// passed with the file emptied - so removing it changed no verdict on the tree.
//
// What is left is the rule with nothing excusing it: a citation whose row names an identifier in the file, but not at the cited code, fails the row rule.
// If the row names no identifier the file contains, the checker reports it without failing. The file that used to soften that is not read, and there is no
// mode that writes one.
// A record is a reviewed change, not something a row grants itself. `docs/citation-records.txt` lists
// every citation allowed to carry `(as audited at <sha>)`, keyed exactly like the baseline: the doc,
// the citation as written, and the identifiers the row names. Without a list, the marker is a way to
// leave a drifted address alone and append a sha instead of renumbering - and a drifted address is
// the one case the tree cannot show, because it no longer carries the identifier there, so the
// still-says-it-here guard is silent exactly where the damage is. A listed entry whose citation no
// longer carries the marker is stale and fails, so the list cannot outlive what it describes.
const RECORDS_FILE = path.join(ROOT, 'docs', 'citation-records.txt');
// A multiset, not a set. The key has no line number and no occurrence count of its own, so two
// identical rows in one doc used to share one entry: both passed, and the count said two records
// when one had been reviewed. Counting the lines makes each occurrence cost its own entry, and an
// entry with no citation behind it is still stale - which is what keeps the list from outliving the
// rows it describes.
const recordKeys = new Map();
for (const line of (fs.existsSync(RECORDS_FILE) ? fs.readFileSync(RECORDS_FILE, 'utf8').split('\n') : [])) {
  const key = line.trim();
  if (!key || key.startsWith('#')) continue;
  recordKeys.set(key, (recordKeys.get(key) || 0) + 1);
}
const seenRecords = new Map();
// Every failure, with what a repair needs: which doc line it sits on, the address as written, the
// symbol the row names, and where that symbol is in the file the citation resolved to. Only `--fix`
// reads this; the check itself is unchanged by it.
const failures = [];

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

// What a file said at a commit, for an `(as audited at <sha>)` record. Null when the commit or the
// path is not there: a record the tree cannot show is a claim nobody verified, and passing it would
// be the silence a missing deleted-marker check used to be.
function fileAtCommit(sha, file) {
  try {
    const out = execFileSync('git', ['show', `${sha}:${file}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split('\n');
  } catch {
    return null;
  }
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
        { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }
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

// SQL keywords are not symbols. A parenthetical that names `UPDATE` and `WHERE` is describing the
// statement the address is in, and reading those two as two competing symbols refused the citation
// for a reason that had nothing to do with the code - the guard on `admin_role` was on the very
// lines it pointed at. Dropping them from the candidate set leaves such a parenthetical naming
// nothing, which is the same state as a prose parenthetical: the citation is reported and not
// checked, rather than failed for naming two things it never meant to name.
const SQL_KEYWORDS = new Set(['UPDATE', 'WHERE', 'SELECT', 'FROM', 'INSERT', 'DELETE', 'SET', 'JOIN', 'ON', 'AND', 'OR']);
const isSqlKeyword = (token) => SQL_KEYWORDS.has(token.toUpperCase());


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

function isCommentOrBrace(line) {
  return COMMENT_LINE.test(line) || /^[\s{}()[\];,]*$/.test(line);
}

function apiRoutesOn(row) {
  return [...row.matchAll(/(?:(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+)?(\/api\/(?:[\w-]+|[:][\w-]+|<[\w-]+>|\{[\w-]+\})(?:\/(?:[\w-]+|[:][\w-]+|<[\w-]+>|\{[\w-]+\}))*)(?![\w/-])/g)]
    .map(([, method, route]) => ({ method, route: route.replace(/\/(:[\w-]+|<[\w-]+>|\{[\w-]+\})/g, '/:param') }));
}

// Initialized before the live citation scan.
const routeBlockCache = new WeakMap();
function routeBlocks(lines) {
  if (routeBlockCache.has(lines)) return routeBlockCache.get(lines);
  const routes = [];
  const bindings = new Map();
  const matchCapture = String.raw`([^/]+)`;
  for (const [i, line] of lines.entries()) {
    const binding = /^\s*const (\w+) =/.exec(line);
    if (!binding) continue;
    const expression = lines.slice(i, i + 2).join('\n');
    const routePattern = /pathname\.match\(\/\^(.+?)\$\/\)/.exec(expression)?.[1];
    if (routePattern && expression.includes(String.raw`\/api\/`)) {
      bindings.set(binding[1], { from: i + 1, route: routePattern.replaceAll(String.raw`\/`, '/').replaceAll(matchCapture, ':param') });
    }
    const dispatch = /pathname === ['"](\/api\/[^'"]+)['"]\s*\?/.exec(line);
    if (dispatch) bindings.set(binding[1], { from: i + 1, route: dispatch[1] });
  }
  for (const [i, line] of lines.entries()) {
    const indent = /^(\s*)if\s*\(/.exec(line)?.[1];
    if (indent === undefined) continue;
    // Follow the source's formatted condition and its closing brace at the same indentation.
    // This avoids interpreting braces in string literals, regexes, templates, and nested blocks.
    let headerEnd = i;
    while (headerEnd < i + 12 && headerEnd < lines.length && !/\)\s*\{\s*(?:\/\/.*)?$/.test(lines[headerEnd])) {
      headerEnd += 1;
      if (lines[headerEnd]?.startsWith(`${indent}if `) || lines[headerEnd]?.trim() === '') break;
    }
    if (!lines[headerEnd] || !/\)\s*\{\s*(?:\/\/.*)?$/.test(lines[headerEnd])) continue;
    const header = lines.slice(i, headerEnd + 1).join('\n');
    const method = /\bmethod\s*===\s*['"]([A-Z]+)['"]/.exec(header)?.[1];
    const matches = [...header.matchAll(/\bpathname\s*===\s*['"](\/api\/[^'"]+)['"]/g)].map(([, route]) => ({ route, from: i + 1 }));
    const prefixSuffix = /pathname\.startsWith\(['"](\/api\/[^'"]+\/)['"]\)\s*&&\s*pathname\.endsWith\(['"](\/[^'"]+)['"]\)/.exec(header);
    if (prefixSuffix) matches.push({ route: `${prefixSuffix[1]}:param${prefixSuffix[2]}`, from: i + 1 });
    for (const [name, binding] of bindings) {
      if (i + 1 - binding.from <= 4 && i + 1 > binding.from && containsWord(header, name)) matches.push(binding);
    }
    if (matches.length === 0) continue;
    const end = lines.findIndex((candidate, n) => n > headerEnd && candidate.startsWith(`${indent}}`) && !/^\s*}\s*else\b/.test(candidate));
    if (end >= 0) for (const match of matches) routes.push({ ...match, method, to: end + 1 });
  }
  routeBlockCache.set(lines, routes);
  return routes;
}

function containsWord(text, word) {
  return new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(text);
}

const cache = new Map();
function linesOf(file) {
  if (!cache.has(file)) cache.set(file, fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n'));
  return cache.get(file);
}

// `split('\n')` yields a trailing empty element for every file that ends in a newline, so the length
// is one more than the last addressable line. Named once because four rules need it.
function lastLineOf(fileLines) {
  return fileLines.length > 0 && fileLines[fileLines.length - 1] === '' ? fileLines.length - 1 : fileLines.length;
}

// The cited lines plus one line of context each side, trailing whitespace dropped so a formatter that
// strips it does not invalidate every fingerprint in the tree. The address is not in the hash: the
// hash has to be findable somewhere else in the same file for a move to be proposable at all.
function windowLines(fileLines, start, end) {
  const last = lastLineOf(fileLines);
  const from = Math.max(1, start - 1);
  const to = Math.min(last, end + 1);
  const out = [];
  for (let n = from; n <= to; n += 1) out.push((fileLines[n - 1] ?? '').replace(/\s+$/, ''));
  return out;
}

function hashWindow(lines) {
  return crypto.createHash('sha1').update(lines.join('\n')).digest('hex').slice(0, 16);
}

// Every line whose window hashes to the same value, so a citation whose content moved can be told
// where it went. More than one hit is reported as ambiguous rather than picked: an earlier attempt to
// map content back to an address guessed wrong three times on repeated lines like `}` and `);`.
function windowsHashingTo(fileLines, hash, width) {
  const last = lastLineOf(fileLines);
  const hits = [];
  for (let start = 1; start + width - 1 <= last; start += 1) {
    if (hashWindow(windowLines(fileLines, start, start + width - 1)) === hash) hits.push(start);
  }
  return hits;
}

// The row's text with every address taken out. Two rows that differ only in the numbers they cite
// share a key, which is what lets a changed count read as a change to a reviewed row rather than as a
// new row nobody has seen before.
function rowKey(line) {
  const stripped = line
    .replace(CITATION, (m, citedPath) => (String(citedPath).endsWith('.md') ? m : ''))
    .replace(NON_NUMERIC_ADDRESS, (m, citedPath) => (String(citedPath).endsWith('.md') ? m : ''))
    .replace(BARE, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { stripped, hash: crypto.createHash('sha1').update(stripped).digest('hex').slice(0, 16) };
}

// How many addresses the row carries that the rules here can check. A token that is not a number is
// not counted: that is the whole point of the count rule, and `server.js:None` is a row that lost one.
function addressCount(line) {
  const fulls = [...line.matchAll(CITATION)].filter((m) => !m[1].endsWith('.md'));
  const bare = [...line.matchAll(BARE)].filter(
    (m) => !fulls.some((f) => f.index <= m.index && f.index + f[0].length >= m.index + m[0].length)
  );
  return fulls.length + bare.length;
}

// Every address on a row, with the file a bare continuation inherits, so two citations of one file at
// one line can be compared without running the whole check twice.
function addressesOn(line) {
  const out = [];
  const fulls = [...line.matchAll(CITATION)].filter((m) => !m[1].endsWith('.md'));
  for (const m of fulls) out.push({ path: m[1], start: Number(m[2]), end: Number(m[3] || m[2]), index: m.index, length: m[0].length });
  const paths = pathsOn(line);
  for (const m of line.matchAll(BARE)) {
    if (fulls.some((f) => f.index <= m.index && f.index + f[0].length >= m.index + m[0].length)) continue;
    const before = paths.filter((path) => path.index < m.index);
    if (before.length === 0) continue;
    out.push({
      path: before[before.length - 1].path,
      start: Number(m[1]),
      end: Number(m[2] || m[1]),
      index: m.index,
      length: m[0].length
    });
  }
  return out.sort((a, b) => a.index - b.index);
}

// The identity of an address: one file and one line, whatever spelling the row used to reach them. A
// suffix form and a full path are the same address, which is the whole question a duplicate asks.
function addressIdentity(address) {
  const resolvedAddress = resolve(address.path);
  return `${resolvedAddress.error ? address.path : resolvedAddress.file}|${address.start}`;
}

// Every markdown file in the tree, not only the ones under docs/. The rule used to say "markdown
// under docs/ only" and print how many citations sat outside it, which was honest and still meant 30
// citations in 10 files were read by nothing. They are read now, by the same rules, and the files
// that are records rather than maps are named in FROZEN instead of being counted and skipped.
const docFiles = [
  ...(fs.existsSync(DOCS_DIR) ? docFilesUnder(DOCS_DIR) : []),
  ...files.filter((f) => f.endsWith('.md') && !f.startsWith('docs/') && !f.startsWith('node_modules/'))
];
const problems = [];
let checked = 0;
let historical = 0;
// Records, counted apart from `checked`: the live number must not include a citation nobody should
// renumber, or every report of it is inflated by rows that cannot be fixed.
let auditRecords = 0;
const auditRecorded = [];
// Four populations, because the check they get is not the same.
let namedIdentifier = 0;
let namedPathOnly = 0;
let namedNothing = 0;
// The 12 that name nothing are the population no rule here can touch, so the summary lists them by
// name instead of only counting them: a number a reader cannot act on is a number they will skip.
const nothingNamed = [];
// Every citation the symbol rule could not check, with the reason, so the number in the summary can be
// read as a list instead of trusted as a count. `--list-unchecked` prints it.
const uncheckedReport = [];
let strictFailures = 0;
let windowOnlyPasses = 0;
let uncheckedSymbol = 0;
let unparsedCitations = 0;
// The bare continuations. Counted separately from `checked` because the summary's "N citations
// checked" has always meant citations that name their file, and widening it silently would make the
// number impossible to compare across runs.
let bareContinuations = 0;
let bareUnresolved = 0;
let bareFailures = 0;
// A symbol miss on a continuation is reported and counted here, not failed: the identifier rule is
// row-scoped, and a row names a dozen symbols across several files, so it cannot speak to one
// inherited address. The facts a continuation can be held to - out of range, blank, file gone - fail.
let bareSymbolReported = 0;
let fullFailures = 0;
const unresolvedBare = [];
const bareReport = [];
// Rule 10 and rule 8: what the recorded files say, and what this tree says now.
let fingerprintChecked = 0;
let fingerprintSkipped = 0;
const fingerprintDrift = [];
const fingerprintMissing = [];
const fingerprintNow = new Map();
let anchorChecked = 0;
let tokenRefused = 0;
const cheapInvariantProblems = [];
let duplicateInRow = 0;
let inventoryRows = 0;
let inventoryUnlisted = 0;
let inventoryStale = 0;
const inventoryFailures = [];
const shiftCandidates = [];
const shiftWarnings = [];
const frozenReport = [];
let frozenCitations = 0;
let frozenDrift = 0;

// `doc|path:span|hash|the cited line as it read when the fingerprint was taken`. The last field is for
// the person reading the diff; only the first three are read back.
const fingerprintKeys = new Map();
if (fs.existsSync(FINGERPRINTS_FILE)) {
  for (const entry of fs.readFileSync(FINGERPRINTS_FILE, 'utf8').split('\n')) {
    if (!entry.trim() || entry.startsWith('#')) continue;
    const [doc, rowHash, address, hash] = entry.split('|');
    if (!doc || !rowHash || !address || !hash) continue;
    const key = `${doc}|${rowHash}|${address}`;
    const seen = fingerprintKeys.get(key);
    if (seen && seen.hash !== hash) {
      cheapInvariantProblems.push(`${key}: docs/citation-fingerprints.txt records two different fingerprints for one row's citation (${seen.hash} and ${hash}) - one of them is wrong, and a list that contradicts itself is not a record of anything`);
    } else if (!seen) fingerprintKeys.set(key, { hash });
  }
}

// `count|doc|row-hash|the row's text with its addresses removed`. One line per occurrence, so a
// document that carries the same row twice costs two lines and both are compared.
const inventoryExpected = new Map();
if (fs.existsSync(INVENTORY_FILE)) {
  for (const entry of fs.readFileSync(INVENTORY_FILE, 'utf8').split('\n')) {
    if (!entry.trim() || entry.startsWith('#')) continue;
    const [countText, distinctText, doc, hash] = entry.split('|');
    if (!countText || !distinctText || !doc || !hash) continue;
    const key = `${doc}|${hash}`;
    if (!inventoryExpected.has(key)) inventoryExpected.set(key, { doc, counts: [], distincts: [] });
    inventoryExpected.get(key).counts.push(Number(countText));
    inventoryExpected.get(key).distincts.push(Number(distinctText));
  }
}
// What each continuation actually points at, as text. A verdict says "the symbol rule cannot speak
// to this"; the line itself says why in a way a reader sees instantly - `rejectionReason:
// r.rejection_reason || null` where `accountDeleted` was expected is the whole diagnosis, and it
// needs no history and no base commit. `--list-bare` prints these next to the verdicts.
const barePointed = [];

// Every path a line names, in column order, with or without a line address. A `.md` path is prose,
// not a code claim, so it is never the thing a continuation continues.
function pathsOn(line) {
  return [...line.matchAll(NAMED_PATH)]
    .filter((m) => !m[1].endsWith('.md'))
    .map((m) => ({ index: m.index, path: m[1] }));
}

// One citation gets the same four checks whether it names its own file or continues one named
// earlier on its line. The only difference is where the path came from, and every message says which.
function checkCitation({ doc, index, column, docLines, cited, rawPath, start, end, bare, inheritedSymbol }) {
  const at = `${doc}:${index + 1}`;
  const label = bare ? `${cited} (continuing ${rawPath})` : cited;
  const fail = (message) => {
    problems.push(message);
    if (bare) {
      bareFailures += 1;
      bareReport.push(`${at} ${label}: ${message.slice(`${at} cites ${label}: `.length)}`);
    } else fullFailures += 1;
  };
  // A citation that cannot be located is a failure like any other, and `--fix` has to see it: it
  // iterates `failures`, so anything that fails before reaching that list was invisible to the fixer,
  // which then exited 0 on a document it had not fixed. `unfixable` carries the reason so the fix
  // pass can say why it refused instead of quietly skipping.
  const unlocatable = (message, why, extra = {}) => {
    fingerprintSkipped += 1;
    fail(message);
    failures.push({ doc, index, column, cited, rawPath, bare, start, end, message, unfixable: why, ...extra });
  };
  const resolved = resolve(rawPath);
  if (resolved.error) return unlocatable(`${at} cites ${label}: ${resolved.error}`, `the cited path does not resolve (${resolved.error}), so there is no line to move the address to`);
  const fileLines = linesOf(resolved.file);
  // `split('\n')` yields a trailing empty element for every file that ends in a newline, so the
  // length is one more than the last addressable line.
  const lastLine = fileLines.length > 0 && fileLines[fileLines.length - 1] === '' ? fileLines.length - 1 : fileLines.length;
  if (start < 1 || end < start || start > lastLine) return unlocatable(`${at} cites ${label}: ${resolved.file} has ${lastLine} lines`, `the address is outside ${resolved.file}, which has ${lastLine} lines - a number that is not in the file is not repaired by arithmetic`, { file: resolved.file });
  if (end > lastLine) return unlocatable(`${at} cites ${label}: the range ends at ${end} and ${resolved.file} has ${lastLine} lines`, `the range ends past the last line of ${resolved.file} - its extent is a fact about the file, not something to guess`, { file: resolved.file });
  const range = fileLines.slice(start - 1, end).join('\n');
  const whole = fileLines.join('\n');
  const { identifiers, pathSegments } = namedForCitation(docLines, index, docLines[index]);
  const wanted = identifiers.filter((token) => containsWord(whole, token));
  if (SYMBOLS) {
    const own = subjectFor(docLines[index], column, column + cited.length);
    // A continuation inherits the symbol of the nearest preceding address on the row, because it is
    // the same sentence continuing: `:6090` after an address about `users` is about `users`.
    const subject = own.symbol || (bare ? inheritedSymbol : null);
    if (!subject && own.refused) {
      symbolRefused.push(`${at} cites ${label}: refused - ${own.refused}`);
    }
    if (subject) {
      symbolChecked += 1;
      const { hits } = linesCarrying(resolved.file, [subject]);
      if (hits.length === 0) {
        // "is not in the file" is a claim a reader can disprove in ten seconds when the name is
        // sitting in a comment two lines above the address. Say which of the two it is.
        const commented = linesCarrying(resolved.file, [subject], true).hits;
        const why = commented.length > 0
          ? `\`${subject}\` appears only in a comment (${resolved.file}:${commented.slice(0, 3).join(', ')}), which does not count`
          : `\`${subject}\` is not in ${resolved.file}`;
        symbolGone.push(`${at} cites ${label}: ${why}`);
      } else if (!hits.some((h) => h >= start && h <= end)) {
        if (hits.length === 1) {
          if (FIX_SYMBOLS) symbolFixes.push({ doc, index, column, cited, subject, from: start, toEnd: end, to: hits[0], file: resolved.file });
          else symbolWrong.push(`${at} cites ${label}: \`${subject}\` is at ${resolved.file}:${hits[0]}, and the citation says ${start}`);
        } else {
          symbolAmbiguous.push(`${at} cites ${label}: \`${subject}\` sits on ${hits.length} lines outside that range (${hits.slice(0, 5).join(', ')}); the sentence has to name the enclosing function`);
        }
      }
    }
  }
  if (bare) {
    barePointed.push({
      at,
      cited,
      file: resolved.file,
      start,
      end,
      wanted,
      text: (range.split('\n')[0] || '').trim().replace(/\s+/g, ' ').slice(0, 180)
    });
  }
  const key = `${doc}|${cited}|${[...identifiers].sort().join(',')}`;
  if (!bare) {
    if (wanted.length > 0) namedIdentifier += 1;
    else if (pathSegments.length > 0) namedPathOnly += 1;
    else { namedNothing += 1; nothingNamed.push(`${at} ${cited}`); }
  }
  if (range.trim() === '') return unlocatable(`${at} cites ${label}: ${resolved.file}:${start} is blank`, `${resolved.file}:${start} is a blank line, so there is nothing for the row to be about and no nearby address to prefer`, { file: resolved.file });
  const rangeLines = range.split('\n');
  if (STRICT && wanted.length > 0 && rangeLines.every(isCommentOrBrace)) {
    const elsewhere = fileLines.flatMap((line, i) =>
      (i + 1 < start || i + 1 > end) && !isCommentOrBrace(line) && wanted.some((token) => containsWord(line.split(/\s\/\//, 1)[0], token)) ? [i + 1] : []);
    if (elsewhere.length > 0) {
      fail(`${at} cites ${label}: rule B (comment or brace only); named code elsewhere in ${resolved.file} at ${elsewhere.slice(0, 8).join(', ')}`);
    }
  }
  if (STRICT && resolved.file === 'backend/src/server.js') {
    const rowRoutes = apiRoutesOn(docLines[index]);
    if (rowRoutes.length > 0) {
      const blocks = routeBlocks(fileLines);
      const handlers = blocks.filter((route) => rowRoutes.some((row) =>
        row.route === route.route && (!row.method || !route.method || row.method === route.method)));
      // An exact line that states the cited identifier or route literal (a flag, dispatch list, etc.)
      // is independent evidence, not a claim about the handler. A wide range cannot use one token as cover.
      const namedLine = start === end && !isCommentOrBrace(range) && (
        identifiers.some((token) => containsWord(range.split(/\s\/\//, 1)[0], token)) ||
        (!blocks.some(({ from, to }) => start >= from && end <= to) &&
          rowRoutes.some((row) => range.includes(`'${row.route}'`) || range.includes(`"${row.route}"`)))
      );
      if (!namedLine && !handlers.some(({ from, to }) => start >= from && end <= to)) {
        fail(`${at} cites ${label}: rule A (route anchor); ${resolved.file}:${start}-${end} is outside ${handlers.length ? handlers.map(({ route, from, to }) => `${route}:${from}-${to}`).join(', ') : `the handler for ${rowRoutes.map(({ route }) => route).join(', ')}`}`);
      }
    }
  }
  // Record every live address that resolves, including continuations, under the inherited path.
  // The write mode gathers fingerprints without treating old values as its verdict.
  {
    const span = end > start ? `${start}-${end}` : `${start}`;
    const address = `${rawPath}:${span}`;
    // Keyed by the row as well as the address. Without the row, two rows in one doc that swap their
    // addresses leave the same set of keys behind and nothing changes: that is the definition-and-call
    // swap this rule exists to catch, and a doc-only key would pass it.
    const key = `${doc}|${rowKey(docLines[index]).hash}|${address}`;
    const now = hashWindow(windowLines(fileLines, start, end));
    if (!fingerprintNow.has(key)) {
      fingerprintNow.set(key, {
        key,
        hash: now,
        excerpt: (fileLines[start - 1] ?? '').trim().replace(/\s+/g, ' ').slice(0, 100).trimEnd()
      });
    }
    if (CHECK_FINGERPRINTS) {
      fingerprintChecked += 1;
      const recorded = fingerprintKeys.get(key);
      const width = end - start + 1;
      if (!recorded) {
        const sameAddress = [...fingerprintKeys.keys()].filter((k) => k.startsWith(`${doc}|`) && k.endsWith(`|${address}`)).length;
        const why =
          sameAddress > 0
            ? `docs/citation-fingerprints.txt records this address for ${sameAddress} other row${sameAddress === 1 ? '' : 's'} in this doc and not for this one, so either the row's text changed or two rows traded addresses - both are a claim nobody has approved`
            : 'docs/citation-fingerprints.txt records no fingerprint for it, and an address nobody hashed is an address nobody has shown is the line the row is about';
        fingerprintMissing.push(
          `${at} cites ${label}: ${why}. Run \`node scripts/check-doc-citations.mjs --write-fingerprints\` and review the lines it changes`
        );
      } else if (recorded.hash !== now) {
        const hits = windowsHashingTo(fileLines, recorded.hash, width);
        const proposal =
          hits.length === 1
            ? `the content it recorded is at ${resolved.file}:${hits[0]}${width > 1 ? `-${hits[0] + width - 1}` : ''}, which is a proposal for a person to approve and not a rewrite`
            : hits.length > 1
              ? `the content it recorded appears at ${hits.length} places in ${resolved.file} (${hits.slice(0, 5).join(', ')}), so there is no single number to propose and the row needs the hand that wrote it`
              : `the content it recorded is not in ${resolved.file} any more, so the cited lines were rewritten and only a person can say whether the row is still true`;
        fingerprintDrift.push(
          `${at} cites ${label}: ${resolved.file}:${span} is not the text this citation recorded (${recorded.hash} -> ${now}); ${proposal}. Accepting it is two reviewed edits: the address in the row, then \`node scripts/check-doc-citations.mjs --write-fingerprints\``
        );
      }
    }
  }
  if (wanted.length === 0) {
    // Nothing the row names is in the file at all, so there is no symbol to look for. Counted, and
    // for a continuation printed, because this is the silence a dead pointer survives in.
    if (bare) bareReport.push(`${at} ${label}: ${resolved.file}:${start}-${end} - no identifier the row names is in that file, so the symbol rule cannot check it`);
    else {
      uncheckedSymbol += 1;
      uncheckedReport.push(`${at} ${label}: ${resolved.file}:${start}-${end} - the row names identifiers and not one of them is in that file`);
    }
    return;
  }
  // The cited line first. The window is the allowance, and it does not look into comments.
  // A name inside a comment is not evidence about the code. Twenty citations at the tree this rule
  // was tightened on were satisfied only by a name in a comment above or beside the statement -
  // `// H30. This used to build a LiveStreamRoom` satisfied a `LiveStreamRoom` citation - so the
  // cited line is read with its comment-only lines dropped. A trailing comment on a code line still
  // counts: telling that apart from a `//` inside a string needs a parser, and this is not one.
  const codeRange = range.split('\n').filter((l) => !COMMENT_LINE.test(l)).join('\n');
  const onTheLine = wanted.some((token) => containsWord(codeRange, token));
  let hit = onTheLine;
  let windowed = false;
  if (!hit && WINDOW > 0) {
    const from = Math.max(1, start - WINDOW);
    const to = Math.min(lastLine, end + WINDOW);
    const around = fileLines
      .slice(from - 1, to)
      .filter((l) => !COMMENT_LINE.test(l))
      .join('\n');
    hit = wanted.some((token) => containsWord(around, token));
    if (hit) windowed = true;
  }
  if (hit) {
    if (bare) bareReport.push(`${at} ${label}: ${resolved.file}:${start}-${end}${windowed ? ' (inside the window only)' : ''} carries one of ${wanted.slice(0, 4).join(', ')}`);
    if (windowed && !bare) windowOnlyPasses += 1;
    return;
  }
  if (bare) {
    bareSymbolReported += 1;
    const winFrom = Math.max(1, start - WINDOW);
    const winTo = Math.min(lastLine, end + WINDOW);
    bareReport.push(`${at} ${label}: ${resolved.file}:${winFrom}-${winTo} mentions none of ${wanted.slice(0, 6).join(', ')} - reported, not failed: the row-scoped symbol rule cannot speak to a continuation`);
    uncheckedReport.push(`${at} ${label}: ${resolved.file}:${winFrom}-${winTo} - a continuation whose cited line carries none of ${wanted.slice(0, 6).join(', ')}`);
    return;
  }
  strictFailures += 1;
  const from = Math.max(1, start - WINDOW);
  const to = Math.min(lastLine, end + WINDOW);
  const message = `${at} cites ${label}: ${resolved.file}:${from}-${to} mentions none of ${wanted.slice(0, 6).join(', ')}`;
  failures.push({
    doc,
    index,
    column,
    cited,
    rawPath,
    file: resolved.file,
    start,
    end,
    wanted,
    key,
    bare,
    message
  });
  fail(message);
}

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
    const fulls = [...line.matchAll(CITATION)].filter((m) => !m[1].endsWith('.md'));
    // The paths this line marks deleted: a continuation of one of them is a record of what the audit
    // saw, exactly like the citation it continues, and not a live claim about the tree.
    const deletedHere = new Set(
      fulls.filter((m) => DELETED_MARKER.test(line.slice(m.index + m[0].length))).map((m) => m[1])
    );
    const paths = pathsOn(line);
    const items = [
      ...fulls.map((m) => ({ bare: false, match: m })),
      ...[...line.matchAll(BARE)]
        // A `:NNN` inside a full citation is that citation's line number, not a continuation.
        .filter((m) => !fulls.some((f) => f.index <= m.index && f.index + f[0].length >= m.index + m[0].length))
        .map((m) => ({ bare: true, match: m }))
    ].sort((a, b) => a.match.index - b.match.index);
    let lastSymbol = null;
    for (const { bare, match } of items) {
      const cited = match[0];
      const at = `${doc}:${index + 1}`;
      const after = line.slice(match.index + match[0].length);
      let rawPath = bare ? null : match[1];
      const rawStart = bare ? match[1] : match[2];
      const rawEnd = bare ? match[2] : match[3];
      if (bare) {
        bareContinuations += 1;
        // The most recent path the line named before this colon. A path named later on the line is
        // not a candidate: `(`:10`, `src/thing.js:10`)` is not a claim about src/thing.js:10.
        const before = paths.filter((p) => p.index < match.index);
        if (before.length === 0) {
          bareUnresolved += 1;
          unresolvedBare.push(`${at} ${cited}: the row names no file before it, so there is nothing to continue`);
          bareReport.push(`${at} ${cited}: UNRESOLVED - no path earlier on this line`);
          if (GATE) problems.push(`${at} cites ${cited}: no preceding file on this line, so the address cannot be fingerprinted; name the file explicitly`);
          continue;
        }
        rawPath = before[before.length - 1].path;
        if (deletedHere.has(rawPath)) {
          historical += 1;
          bareReport.push(`${at} ${cited} (continuing ${rawPath}): the row marks that path deleted, so this is a record, not a claim`);
          continue;
        }
      }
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
      const audit = AUDIT_MARKER.exec(after);
      if (audit) {
        // A record of what an audit saw, not a claim about where the code is now. Checked against the
        // commit the row names, counted apart from the live population, and never renumbered: `--fix`
        // only ever sees failures, and a record is not one.
        if (bare) {
          problems.push(`${at} ${cited}: the record marker belongs to a citation that names its file; a continuation inherits its address from the row and cannot say when the record was taken`);
          continue;
        }
        const sha = audit[1];
        const recorded = resolve(rawPath);
        if (recorded.error) {
          problems.push(`${at} cites ${cited}: marked as audited, but ${recorded.error}; a file that is gone is \`(deleted in #N)\``);
          continue;
        }
        const { identifiers: rowNames } = namedForCitation(text, index, line);
        const span = rawEnd ? `${rawStart}-${rawEnd}` : `${rawStart}`;
        const recordKey = `${doc}|${cited}|${[...rowNames].sort().join(',')}`;
        const recordedLines = recordKeys.get(recordKey) || 0;
        if (recordedLines === 0) {
          problems.push(`${at} cites ${cited}: marked as audited at ${sha}, but this citation is not listed in docs/citation-records.txt - a record is a reviewed change, not something a row grants itself`);
          continue;
        }
        const usedLines = (seenRecords.get(recordKey) || 0) + 1;
        seenRecords.set(recordKey, usedLines);
        if (usedLines > recordedLines) {
          problems.push(`${at} cites ${cited}: ${usedLines} rows carry this record but docs/citation-records.txt lists it ${recordedLines} time(s) - each occurrence is its own reviewed line, or one review is standing in for two`);
          continue;
        }
        if (rowNames.length === 0) {
          problems.push(`${at} cites ${cited}: marked as audited at ${sha}, but the row names no identifier, so the record cannot be checked`);
          continue;
        }
        const past = fileAtCommit(sha, recorded.file);
        if (past === null) {
          problems.push(`${at} cites ${cited}: marked as audited at ${sha}, and this repository cannot show ${recorded.file} at that commit (no such commit, or no history to read)`);
          continue;
        }
        const thenRange = past.slice(Number(rawStart) - 1, Number(rawEnd || rawStart)).join('\n');
        const thenCarries = rowNames.filter((token) => containsWord(thenRange, token));
        if (thenRange.trim() === '' || thenCarries.length === 0) {
          const saw = thenRange.trim() === '' ? 'blank' : `\`${thenRange.trim().split('\n')[0].trim().slice(0, 80)}\``;
          problems.push(`${at} cites ${cited}: marked as audited at ${sha}, but ${recorded.file}:${span} at ${sha} is ${saw} and carries none of ${rowNames.join(', ')} - a record cannot be rewritten, so the address or the marker is wrong`);
          continue;
        }
        // The marker is refused where it is a live claim in disguise: if the address still says it
        // here, the row is about the code as it is, and the live rule is the one that applies.
        const nowRange = linesOf(recorded.file).slice(Number(rawStart) - 1, Number(rawEnd || rawStart)).join('\n');
        const nowCarries = rowNames.filter((token) => containsWord(nowRange, token));
        if (nowCarries.length > 0) {
          problems.push(`${at} cites ${cited}: marked as audited at ${sha}, but ${recorded.file}:${span} still carries ${nowCarries.join(', ')} here - that is a live claim about where the code is now, and it is checked as one`);
          continue;
        }
        auditRecords += 1;
        auditRecorded.push(`${at} ${cited} (as audited at ${sha})`);
        continue;
      }
      if (!bare) {
        checked += 1;
        if (BASE && WARN_SHIFTS) shiftCandidates.push({ doc, index, rawPath, cited, text: line, start: Number(rawStart), end: Number(rawEnd || rawStart) });
      }
      const own = subjectFor(line, match.index, match.index + cited.length);
      const ownSubject = own.symbol;
      // A continuation inherits the line's last symbol only when that symbol actually resolves in the
      // file the continuation inherits. A row that changes subject with no address in between would
      // otherwise hand the previous subject to an address about something else, and the fixer would
      // move a number that was right. The guard costs nothing but turns that into a named refusal.
      let inherited = ownSubject;
      // A refusal is not an absence: when the citation's own parenthetical names several symbols, the
      // rule cannot pick one and says so. Letting a continuation fall back to the line's last symbol
      // would be the pick the refusal exists to avoid - `:170` after an address about `email` and
      // `dob` is not about whichever of them was written first.
      if (!inherited && !own.refused && bare && lastSymbol) {
        const inheritedFile = resolve(rawPath);
        if (!inheritedFile.error && blockContains(inheritedFile.file, lastSymbol, Number(rawStart), Number(rawEnd || rawStart))) inherited = lastSymbol;
      }
      if (inherited) lastSymbol = inherited;
      checkCitation({
        doc,
        index,
        column: match.index,
        docLines: text,
        cited,
        inheritedSymbol: inherited,
        rawPath,
        start: Number(rawStart),
        end: Number(rawEnd || rawStart),
        bare
      });
    }
  });
}

// A table's numbering is a reference system, and two rows with the same number mean a reader who
// cites "row 59" cannot say which one they mean. This check exists because that happened: a device
// check added as row 59 collided with a row 59 thirty lines above it, and the number had been read
// off the tail of a grep on a file that is not ordered by number. Order cannot hide a duplicate, so
// the check asks the table rather than the file. Frozen docs are exempt, and a table whose first
// column is not a number is not numbered at all and is skipped.
//
// Per file and not per table, which is the one place this departs from the obvious shape: the
// instance that prompted it had the two 59s in two different tables in the same file, because
// docs/RELEASE_DEVICE_CHECKS.md numbers its rows across sections rather than restarting at 1 in
// each. A per-table check would have passed that file. A file that carries two unrelated numbered
// tables would be reported here as a duplicate; that has not happened in this tree, and if it does
// the fix is a heading-scoped rule rather than a narrower check.
for (const doc of docFiles) {
  if (FROZEN.has(doc.split(path.sep).join('/'))) continue;
  const tableLines = fs.readFileSync(path.join(ROOT, doc), 'utf8').split('\n');
  const numbered = new Map();
  for (let i = 0; i < tableLines.length; i++) {
    const row = /^\s*\|\s*(\d+[a-z]?)\s*\|/.exec(tableLines[i]);
    if (!row) continue;
    const n = row[1];
    // A second table that starts again at 1 is a new numbering, not a duplicate: docs/account-deletion.md
    // carries two such tables and a reference to "row 1" there is scoped by its heading. A table that
    // restarts anywhere else would still be reported, which is the conservative side.
    if (n === '1' && numbered.has('1')) numbered.clear();
    if (numbered.has(n)) {
      problems.push(`${doc}:${numbered.get(n)} and ${doc}:${i + 1}: two rows in one document are numbered ${n}, so a reference to that number cannot say which row it means`);
    } else {
      numbered.set(n, i + 1);
    }
  }
}

// A record the tree no longer carries is a list describing a tree that has moved on: the citation
// was re-pointed or the marker was dropped, and the entry has to go with it or the list becomes a
// permission nobody can see the reason for.
for (const [key, listed] of recordKeys) {
  const used = seenRecords.get(key) || 0;
  if (used < listed) {
    problems.push(`${key}: listed ${listed} time(s) in docs/citation-records.txt but only ${used} citation(s) carry a record marker for it - remove the extra line, or the list describes a tree that has moved on`);
  }
}

// ---------------------------------------------------------------------------
// Rule 10's failures, then the three invariants that need no recorded state, then the inventory.

for (const line of fingerprintMissing) problems.push(line);
for (const line of fingerprintDrift) problems.push(line);

// 7. A colon followed by a non-numeric token is an address, not prose.
for (const doc of docFiles) {
  linesOf(doc).forEach((line, index) => {
    const at = `${doc}:${index + 1}`;
    for (const m of line.matchAll(NON_NUMERIC_END)) {
      if (m[1].endsWith('.md')) continue;
      tokenRefused += 1;
      const message = `${at} cites ${m[1]}:${m[2]}-${m[3]}: the end of the range is not a number. A positional rewrite that writes \`None\` there is invisible to the citation pattern, which needs digits, so the row loses a citation and the run stays green`;
      cheapInvariantProblems.push(message);
      problems.push(message);
    }
    for (const m of line.matchAll(NON_NUMERIC_ADDRESS)) {
      if (m[1].endsWith('.md')) continue;
      const anchor = m[2];
      const anchored = resolve(m[1]);
      if (anchored.error) {
        tokenRefused += 1;
        const message = `${at} names \`${m[1]}:${anchor}\`, which is a symbol anchor rather than a line address, and ${anchored.error}`;
        cheapInvariantProblems.push(message);
        problems.push(message);
        continue;
      }
      if (!linesOf(anchored.file).some((fileLine) => containsWord(fileLine, anchor))) {
        tokenRefused += 1;
        const message = `${at} names \`${m[1]}:${anchor}\` and \`${anchor}\` is not in ${anchored.file}: a colon followed by something that is not a number is either a symbol anchor that is not there or a line address that lost its number`;
        cheapInvariantProblems.push(message);
        problems.push(message);
        continue;
      }
      anchorChecked += 1;
    }
  });
}

// 9. Two facts collapsed onto one address: the same file at the same line twice with nothing but
// punctuation between them, `(a.js:100, a.js:100)`. That is the shape a positional rewrite leaves when
// it maps several addresses onto one. A row that repeats an address with prose between the mentions is
// not this shape: 87 rows in this tree cite one line two or three times on purpose, for clauses the
// same line answers, and a rule that failed those would fail the tree it protects. So the failure here
// is the collapse, and the inventory below records how many distinct lines a row names, so a collapse
// with words in it is caught too.
for (const doc of docFiles) {
  linesOf(doc).forEach((line, index) => {
    const seen = new Map();
    for (const address of addressesOn(line)) {
      const key = addressIdentity(address);
      if (seen.has(key)) {
        const previous = seen.get(key);
        const gap = line.slice(previous.index + previous.length, address.index);
        if (/^[`\s,;:()\[\]|-]*$/.test(gap)) {
          const message = `${doc}:${index + 1}: the row cites \`${previous.path}:${previous.start}\` and \`${address.path}:${address.start}\` with nothing between them but punctuation - that is two facts collapsed onto one address, and the row cannot say which one the line is evidence for`;
          cheapInvariantProblems.push(message);
          problems.push(message);
          duplicateInRow += 1;
        }
        continue;
      }
      seen.set(key, address);
    }
  });
}

// 8. A row whose text has not changed may not change its citation count.
const inventorySeen = new Map();
for (const doc of docFiles) {
  linesOf(doc).forEach((line, index) => {
    const count = addressCount(line);
    if (count === 0) return;
    const distinct = new Set(addressesOn(line).map(addressIdentity)).size;
    const { stripped, hash } = rowKey(line);
    const key = `${doc}|${hash}`;
    if (!inventorySeen.has(key)) inventorySeen.set(key, { doc, hash, counts: [], distincts: [], lines: [], stripped });
    inventorySeen.get(key).counts.push(count);
    inventorySeen.get(key).distincts.push(distinct);
    inventorySeen.get(key).lines.push(index + 1);
  });
}
if (CHECK_INVENTORY) {
  if (!fs.existsSync(INVENTORY_FILE)) {
    const message =
      'docs/citation-inventory.txt is not in this tree, so the rule that a row cannot change its citation count while its text stands still has nothing to compare against - a missing list is not a passing list. Run `node scripts/check-doc-citations.mjs --write-inventory` and review the diff';
    inventoryFailures.push(message);
    problems.push(message);
  } else {
    for (const [key, seen] of inventorySeen) {
      inventoryRows += 1;
      const expected = inventoryExpected.get(key);
      if (!expected) {
        inventoryUnlisted += 1;
        continue;
      }
      const before = [...expected.counts].sort((a, b) => a - b).join(',');
      const now = [...seen.counts].sort((a, b) => a - b).join(',');
      if (before === now) {
        const distinctBefore = [...expected.distincts].sort((a, b) => a - b).join(',');
        const distinctNow = [...seen.distincts].sort((a, b) => a - b).join(',');
        if (distinctBefore === distinctNow) continue;
        const collapsed = `${seen.doc}:${seen.lines.join(',')}: this row cites ${now} address${now === '1' ? '' : 'es'} as before, but it now names ${distinctNow} distinct line${distinctNow === '1' ? '' : 's'} where docs/citation-inventory.txt records ${distinctBefore} - two facts have been collapsed onto one address, and the row cannot say which line is evidence for which`;
        inventoryFailures.push(collapsed);
        problems.push(collapsed);
        continue;
      }
      const message = `${seen.doc}:${seen.lines.join(',')}: this row cites ${now} address${now === '1' ? '' : 'es'} and its text is unchanged since docs/citation-inventory.txt was written, which records ${before} for it - a citation that was lost or added does not get to pass on a green exit code`;
      inventoryFailures.push(message);
      problems.push(message);
    }
  }
  for (const [key] of inventoryExpected) if (!inventorySeen.has(key)) inventoryStale += 1;
}

// What the frozen records say, and how far they have drifted. A frozen file is a record of the tree it
// was written against, so its citations are not failed here - but a record nobody counts is how five
// archived prompt files held 29 citations that no rule in this file had ever read.
for (const doc of [...FROZEN].sort()) {
  if (!files.includes(doc)) continue;
  linesOf(doc).forEach((line, index) => {
    for (const m of line.matchAll(CITATION)) {
      if (m[1].endsWith('.md')) continue;
      frozenCitations += 1;
      const resolvedFrozen = resolve(m[1]);
      if (resolvedFrozen.error) {
        frozenDrift += 1;
        frozenReport.push(`${doc}:${index + 1} \`${m[0]}\`: ${resolvedFrozen.error}`);
        continue;
      }
      const frozenLines = linesOf(resolvedFrozen.file);
      const last = lastLineOf(frozenLines);
      const start = Number(m[2]);
      const end = Number(m[3] || m[2]);
      if (start > last || end > last) {
        frozenDrift += 1;
        frozenReport.push(`${doc}:${index + 1} \`${m[0]}\`: ${resolvedFrozen.file} has ${last} lines`);
        continue;
      }
      if (frozenLines.slice(start - 1, end).join('').trim() === '') {
        frozenDrift += 1;
        frozenReport.push(`${doc}:${index + 1} \`${m[0]}\`: ${resolvedFrozen.file}:${start} is blank`);
      }
    }
  });
}

// The write modes: mechanical, printed, and never an edit to a doc. What they rewrite is the record a
// person reviews - a moved fingerprint line or a row whose count changed - so accepting drift is a
// visible diff rather than a quiet pass.
if (WRITE_FINGERPRINTS) {
  const rows = [...fingerprintNow.values()].sort((a, b) => a.key.localeCompare(b.key));
  const body = [
    '# One line per citation: doc|sha1-16 of the row|path:line (or path:start-end)|sha1-16 of the window|the cited line as it read.',
    '# Written by `node scripts/check-doc-citations.mjs --write-fingerprints`. Every changed line here is',
    '# a citation whose content a person is accepting; --check-fingerprints fails on a mismatch, on a',
    '# citation with no line here, and on a mismatch that lands in more than one place in the file.',
    ...rows.map((row) => `${row.key}|${row.hash}|${row.excerpt}`)
  ];
  fs.writeFileSync(FINGERPRINTS_FILE, `${body.join('\n')}\n`);
  console.log(
    `--write-fingerprints: ${rows.length} fingerprints written to docs/citation-fingerprints.txt, ` +
      `${fingerprintSkipped} citation${fingerprintSkipped === 1 ? '' : 's'} could not be fingerprinted because their address does not resolve, is out of range or is blank, and the citation rule fails those separately.`
  );
}
if (WRITE_INVENTORY) {
  const rows = [];
  for (const [key, seen] of [...inventorySeen].sort((a, b) => a[0].localeCompare(b[0]))) {
    seen.counts.forEach((count, at) => {
      rows.push(`${count}|${seen.distincts[at]}|${seen.doc}|${key.split('|')[1]}|${seen.stripped.slice(0, 120)}`);
    });
  }
  const body = [
    '# One line per row that carries an address: occurrences|distinct lines|doc|sha1-16 of the row with',
    '# its addresses removed|the row. Written by `node scripts/check-doc-citations.mjs --write-inventory`.',
    '# A row that keeps this key and changes either number is a citation that was lost, added or collapsed,',
    '# and --check-inventory fails on it.',
    ...rows
  ];
  fs.writeFileSync(INVENTORY_FILE, `${body.join('\n')}\n`);
  console.log(`--write-inventory: ${rows.length} rows written to docs/citation-inventory.txt (${inventorySeen.size} distinct row texts, ${inventoryStale} listed entries no row carries any more were dropped).`);
}
if (WRITE_FINGERPRINTS || WRITE_INVENTORY) {
  // The problems are printed before the exit: a write mode that says how many lines it wrote and
  // nothing about the citation it could not read is the silence this file is about.
  for (const problem of problems) console.error(problem);
  process.exit(problems.length > 0 ? 1 : 0);
}

// What this rule does not read, printed so the summary cannot be read as more than it is.
// Markdown outside docs/ is checked by the same rules now, so this is no longer a list of what the
// run does not read: it is the count of what it gained. The files left out are the frozen records,
// counted separately below with the addresses in them that no longer resolve.
const outsideAll = files.filter((f) => f.endsWith('.md') && !f.startsWith('docs/') && !f.startsWith('node_modules/'));
const outsideDocs = outsideAll.filter((f) => !FROZEN.has(f));
const outsideFrozen = outsideAll.filter((f) => FROZEN.has(f));
let outsideCitations = 0;
for (const file of outsideDocs) {
  try {
    for (const _ of fs.readFileSync(path.join(ROOT, file), 'utf8').matchAll(CITATION)) outsideCitations += 1;
  } catch { /* unreadable file is not a citation */ }
}

// `--fix` repairs the one failure it can prove: a citation whose symbol is now somewhere else in
// the same file, at exactly one address, and where that address DECLARES the symbol rather than
// mentioning it. It rewrites the address and nothing else - the row's words, its identifiers and the
// doc's line count stay as they were, so the claim the row makes is the claim it made before.
// Everything else is refused and named: a symbol that is gone, a symbol that is declared in two
// places, a symbol whose only lines mention it (a call site, a read, a name in a trailing comment), a
// doc that is frozen. Refusing is the point - a repair tool that guesses is how a citation gets
// pointed at a plausible wrong line, and a mention is the most plausible wrong line there is, because
// the address it produces passes the symbol rule and lands on code the sentence is not about.
//
// With `--base <ref>` it also repairs the commonest defect of all, a line this branch pushed down: the
// shift is read from the branch's own `git diff -U0` hunks, and the repair is taken only where the
// row's symbol sits on the line the shift names and sat on the cited line at the base. Where it does
// not, the citation is refused with the old and the new line side by side, because a shift that lands
// on something else is not a shift. A range moves only when the move is provable: no hunk of the
// branch's own diff touches any line of it, and both ends sit outside every hunk with the same shift,
// which says the lines were carried and not rewritten. That proves the lines moved; it says nothing
// about whether the range is the block the sentence is about, and the report claims only the move. A
// range whose interior a hunk touches is left to a human with the address it would have become. This
// is the mode a person runs instead of doing the arithmetic.
// Did this branch move the line this continuation cites? For each resolved continuation, the number
// of lines the branch inserted at or above its address; if the row's own identifiers sat in the range
// at the merge-base and do not sit there now, the branch broke a citation that was correct, and that
// is a failure rather than a report: it is exactly the defect a green run hides.
// The branch's own line map, read from `git diff -U0` one hunk at a time. This is the only thing that
// knows how far a line moved: a total insertion count is arithmetic on a number that says nothing
// about where the insertions were, and a +/-2 window cannot tell "moved by the same amount" from
// "moved and now points at something else". A hunk that covers the line itself is not a shift at
// all - the line was rewritten - and callers are told that rather than handed a number.
const hunkCache = new Map();
const baseFileCache = new Map();
function hunksOf(file) {
  if (!hunkCache.has(file)) {
    let hunks = [];
    if (BASE) {
      try {
        const out = execFileSync('git', ['diff', '-U0', '--no-renames', `${BASE}..HEAD`, '--', file], {
          cwd: ROOT,
          encoding: 'utf8',
          maxBuffer: 32 * 1024 * 1024,
          stdio: ['ignore', 'pipe', 'ignore']
        });
        hunks = [...out.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].map((m) => ({
          oldStart: Number(m[1]),
          oldCount: m[2] === undefined ? 1 : Number(m[2]),
          newStart: Number(m[3]),
          newCount: m[4] === undefined ? 1 : Number(m[4])
        }));
      } catch {
        hunks = [];
      }
    }
    hunkCache.set(file, hunks);
  }
  return hunkCache.get(file);
}
function lineMap(file, line) {
  let shift = 0;
  for (const hunk of hunksOf(file)) {
    // A pure insertion (`-5,0`) sits after old line 5, so it moves 6 and below and leaves 5 where it
    // was. Anything at or above the line is a rewrite, not a shift.
    const oldEnd = hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart + hunk.oldCount - 1;
    if (hunk.oldCount === 0) {
      if (hunk.oldStart < line) shift += hunk.newCount;
      continue;
    }
    if (line >= hunk.oldStart && line <= oldEnd) return { shift, inside: true };
    if (oldEnd < line) shift += hunk.newCount - hunk.oldCount;
    else break;
  }
  return { shift, inside: false };
}
function baseLinesOf(file) {
  if (!baseFileCache.has(file)) {
    let out = null;
    try {
      out = execFileSync('git', ['show', `${BASE}:${file}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).split('\n');
    } catch {
      out = null;
    }
    baseFileCache.set(file, out);
  }
  return baseFileCache.get(file);
}
if (BASE) {
  const insertedAtOrAbove = (file, line) => lineMap(file, line).shift;
  const drift = [];
  for (const b of barePointed) {
    const shift = insertedAtOrAbove(b.file, b.start);
    if (shift === 0 || b.wanted.length === 0) continue;
    const baseLines = baseLinesOf(b.file);
    if (!baseLines) continue;
    const baseRange = baseLines.slice(b.start - 1, b.end).join('\n');
    const baseWanted = b.wanted.filter((token) => containsWord(baseLines.join('\n'), token));
    const wasRight = baseWanted.length > 0 && baseWanted.some((token) => containsWord(baseRange, token));
    if (!wasRight) continue;
    const headLines = linesOf(b.file);
    const headRange = headLines.slice(b.start - 1, b.end).join('\n');
    const isRight = b.wanted.some((token) => containsWord(headRange, token));
    if (isRight) continue;
    const nowText = (headRange.split('\n')[0] || '').trim().replace(/\s+/g, ' ').slice(0, 140);
    const baseText = (baseRange.split('\n')[0] || '').trim().replace(/\s+/g, ' ').slice(0, 140);
    drift.push(
      `${b.at} ${b.cited} (continuing ${b.file}): correct at ${BASE} - ${b.file}:${b.start} read "${baseText}" - and this branch inserted ` +
        `${shift} lines at or above it, so the address now reads "${nowText}". The line it names is ${b.file}:${b.start + shift}.`
    );
  }
  for (const line of drift) problems.push(line);
}

// 11. A citation a file moved under, reported and not failed.
if (BASE && WARN_SHIFTS) {
  const baseDocCache = new Map();
  const baseDocLines = (doc) => {
    if (!baseDocCache.has(doc)) {
      let out = null;
      try {
        out = execFileSync('git', ['show', `${BASE}:${doc}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).split('\n');
      } catch {
        out = null;
      }
      baseDocCache.set(doc, out);
    }
    return baseDocCache.get(doc);
  };
  for (const candidate of shiftCandidates) {
    const resolvedCandidate = resolve(candidate.rawPath);
    if (resolvedCandidate.error) continue;
    const { shift, inside } = lineMap(resolvedCandidate.file, candidate.start);
    if (inside || shift === 0) continue;
    const past = baseDocLines(candidate.doc);
    if (!past) continue;
    const { hash } = rowKey(candidate.text);
    const span = candidate.end > candidate.start ? `${candidate.start}-${candidate.end}` : `${candidate.start}`;
    const asWritten = `${candidate.rawPath}:${span}`;
    const sameRow = past.filter((line) => addressCount(line) > 0 && rowKey(line).hash === hash);
    if (sameRow.length === 0) continue;
    const saidThen = sameRow.some((line) =>
      addressesOn(line).some((address) => `${address.path}:${address.end > address.start ? `${address.start}-${address.end}` : `${address.start}`}` === asWritten)
    );
    if (!saidThen) continue;
    shiftWarnings.push(
      `${candidate.doc}:${candidate.index + 1} \`${candidate.cited}\`: ${resolvedCandidate.file} ` +
        `${shift > 0 ? `gained ${shift} line${shift === 1 ? '' : 's'}` : `lost ${-shift} line${-shift === 1 ? '' : 's'}`} above this address since ${BASE}, ` +
        `and the address did not change - the line it names now is ${resolvedCandidate.file}:${candidate.start + shift}. ` +
        `Reported, not failed: this cannot prove the address is wrong, and the fingerprint rule is the one that fails when it is`
    );
  }
}


// The report mode stops here, before anything can fail: a warning that fails a PR is a warning people
// route around, and the gate is the step that passes --check-fingerprints. What this mode exists for is
// the sentence a reader needs when the fingerprint rule has just failed: the file moved and the number
// did not follow it.
if (BASE && WARN_SHIFTS) {
  for (const warning of shiftWarnings) console.log(warning);
  console.log(
    `\n${shiftWarnings.length} citation${shiftWarnings.length === 1 ? '' : 's'} in a file that moved under it since ${BASE} with the address unchanged. ` +
      `Reported, not failed: this cannot prove the address is wrong, and --warn-shifts is a report, so it exits 0 whatever the checks above found. ` +
      `The rule that fails on a moved citation is the fingerprint one, and the gate passes --check-fingerprints.`
  );
  process.exit(0);
}

// Where a symbol is, given a file and the names a row uses: every line outside a comment that carries
// all of them. This is the whole of the symbol-first migration in one function - the checker renders
// the number from the symbol, a row names its enclosing function when a symbol sits on more than one
// line, and a bare number only survives where it carries its line text beside it. `--fix` calls it
// today; `--resolve` calls it from the command line so the migration can ask the question without a
// citation, and it is deliberately not a method on anything.
// The block a declaration opens, so an inherited symbol can be checked for actually containing the
// address it is being lent to. A continuation `:4141` under a row about PAYOUT_HOLD_HOURS (declared
// at line 57) is not about that constant - it is the throw the row claims - and inheriting the name
// because it appears somewhere in the file is how ten entries in the baseline were invented.
function declarationBlock(fileLines, symbol) {
  const escaped = symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const decl = new RegExp(
    `(?:\\b(?:function|class|const|let|var|def|fun|val|interface|object|type|enum|struct|func|public|private|protected|internal|static|export|async|override|suspend|get|set)\\b[^;=\\n]*\\b${escaped}\\b)` +
      `|(?:\\b${escaped}\\b\\s*[:=]\\s*(?:async\\s*)?(?:function|\\())`
  );
  for (let i = 0; i < fileLines.length; i += 1) {
    if (!containsWord(fileLines[i], symbol)) continue;
    if (!decl.test(fileLines[i])) continue;
    let depth = 0;
    let opened = false;
    for (let j = i; j < fileLines.length; j += 1) {
      for (const ch of fileLines[j]) {
        if (ch === '{') {
          depth += 1;
          opened = true;
        } else if (ch === '}') {
          depth -= 1;
        }
      }
      if (opened && depth <= 0) return { from: i + 1, to: j + 1 };
    }
    return { from: i + 1, to: i + 1 };
  }
  return null;
}

// True when the address sits inside the block the symbol declares. Fail closed: a symbol whose
// declaration cannot be found is not inherited, because the row's claim is then only the address.
function blockContains(file, symbol, start, end) {
  const lines = linesOf(file);
  if (!lines || lines.length === 0) return false;
  const block = declarationBlock(lines, symbol);
  if (!block) return false;
  return start >= block.from && end <= block.to;
}

function linesCarrying(file, wanted, includeComments = false) {
  const fileLines = linesOf(file);
  const last = fileLines.length > 0 && fileLines[fileLines.length - 1] === '' ? fileLines.length - 1 : fileLines.length;
  const hits = [];
  fileLines.forEach((line, i) => {
    if (i + 1 > last) return;
    if (!includeComments && COMMENT_LINE.test(line)) return;
    if (wanted.every((token) => containsWord(line, token))) hits.push(i + 1);
  });
  return { hits, last };
}

// A repair has to land on the line that DECLARES the symbol, not on one that mentions it. A call
// site, a read, and a name inside a trailing comment all carry the identifier, and none of them is
// the statement a row means when it says the symbol is declared here. This is the difference between
// a repair and a plausible wrong address that then passes the gate: the checker's symbol rule asks
// only that the cited line carries an identifier the row names, so a repair that lands on a mention
// is green and wrong.
//
// The trailing comment is the case that makes the comment filter insufficient: COMMENT_LINE skips a
// line that begins with a marker, and `const x = 1; // trailingMarker set by the loader` does not
// begin with one, so it was a candidate before this existed. The line is read with any trailing
// `//` removed, which is the same heuristic the rest of this file uses and is wrong exactly where a
// `//` sits inside a string - telling those apart needs a parser, and this is not one.
const DECLARED_BY_KEYWORD = (t) =>
  new RegExp(`\\b(?:function|fun|def|class|interface|object|enum|struct|type|const|let|var|val)\\s+${t}\\b`);
const MODIFIERS = /^\s*(?:(?:public|private|protected|internal|open|override|suspend|static|final|inline|abstract|async|export|default|lateinit|const)\s+)*/;
function declaresSymbol(line, token) {
  const cut = line.indexOf('//');
  const code = cut === -1 ? line : line.slice(0, cut);
  const t = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (DECLARED_BY_KEYWORD(t).test(code)) return true;
  // A method, a Kotlin function with a body, a property with a type: `_publicUser(user) {`,
  // `fun getBearerHeader(): String? =`, `val subscriptionStatus =`.
  return new RegExp(`^${t}\\s*[:(=]`).test(code.replace(MODIFIERS, ''));
}

// Which symbol a citation is about, in the order the docs actually write it: the parenthetical that
// follows it (`:8582` (`users`)), the parenthetical it sits inside, a symbol written beside it with
// only punctuation between, and otherwise nothing - the caller decides whether a continuation may
// inherit the line's last symbol. More than one identifier in the chosen parenthetical is a refusal,
// not a pick: choosing among them is how `users` answered for an address that was about `sUpd`.
function subjectFor(line, start, end) {
  const idents = (chunk) => [...chunk.matchAll(BACKTICKED)]
    .map((m) => m[1].trim())
    .filter((t) => IDENTIFIER.test(t) && !isSqlKeyword(t));
  // The address is nearly always written inside backticks, so `end` points at the closing backtick
  // and a `/^\s*\(/` test on it sees a backtick, not a parenthesis. The parenthetical that names
  // this citation's own symbol was therefore invisible, and the rule fell through to the nearest
  // preceding backticked identifier - the previous citation's symbol. `paidMediaDelivery.js:470` is
  // cited for `deliverPaidMediaToChat` and was checked against `DELIVERED_MEDIA_PREFIX` from the
  // citation above it. Step over the closing backtick and the spaces first.
  let after = end;
  if (line[after] === '`') after += 1;
  while (after < line.length && line[after] === ' ') after += 1;
  if (line[after] === '(') {
    const rest = line.slice(after);
    const close = rest.indexOf(')');
    if (close > 0) {
      const found = idents(rest.slice(0, close + 1));
      if (found.length === 1) return { symbol: found[0] };
      if (found.length > 1) return { refused: `the parenthetical after it names ${found.length} symbols (${found.slice(0, 4).join(', ')})` };
      // The citation has its own parenthetical and it is prose: `(buyer and seller read, nobody
      // writes)`. That describes the address; it is not a licence to inherit a symbol from
      // somewhere else on the row, and searching past it is how `storage.rules:89-92` came to be
      // checked against `deliverPaidMediaToChat`, a function in another file.
      return {};
    }
  }
  let open = -1;
  let depth = 0;
  for (let i = start - 1; i >= 0; i--) {
    if (line[i] === ')') depth += 1;
    else if (line[i] === '(') {
      if (depth === 0) { open = i; break; }
      depth -= 1;
    }
  }
  if (open >= 0) {
    const close = line.indexOf(')', end);
    if (close > 0) {
      // Only a parenthetical that opens with the identifier speaks for this address. One identifier
      // somewhere inside a long parenthetical is how `AccountStatusGate.kt:34` came to be checked
      // against `canEnterApp`, which the parenthetical attributes to `MainActivity.kt:264`: the
      // identifier leads the citation that owns it, and this address is not that citation.
      const inside = line.slice(open + 1, close);
      const found = idents(inside);
      const head = inside.replace(/^\s+/, '');
      const leads = found.length > 0 && head.startsWith('`') && head.slice(1, 1 + found[0].length) === found[0];
      if (found.length > 1) return { refused: `the parenthetical around it names ${found.length} symbols (${found.slice(0, 4).join(', ')})` };
      if (leads && found.length === 1) return { symbol: found[0] };
    }
  }
  // Each address in a comma list has its own subject. A symbol written before an intervening address
  // belongs to that address, not to this one - borrowing across a file boundary is how
  // `UserProfileBadgesActivityCards.kt:874-878` was checked against a symbol from
  // `HighlightTags.kt:62-66`, and how `BadgePhoneMark.kt:14` got a symbol from another file.
  let lastAddressEnd = -1;
  for (const span of line.matchAll(BACKTICKED)) {
    const spanEnd = span.index + span[0].length;
    // Any backticked token that is not an identifier is a path or an address, and a path counts:
    // `LiveConnectionState.kt` (`LiveConnectionRules`), `CallReconnectSource.kt:64-72` is two
    // citations, and the second one is not about `LiveConnectionRules`.
    if (spanEnd <= start && !IDENTIFIER.test(span[1].trim())) lastAddressEnd = spanEnd;
  }
  // An identifier inside parentheses is the subject of that parenthetical, and the parenthetical
  // belongs to the nearest address before it. It is not a symbol standing beside this address, so it
  // cannot be borrowed: `LiveConnectionState.kt` (`LiveConnectionRules`), `CallReconnectSource.kt:64-72`
  // is two citations and the second is not about `LiveConnectionRules`.
  const parenDepth = [];
  for (let i = 0, d = 0; i < line.length; i += 1) {
    parenDepth.push(d);
    if (line[i] === '(') d += 1;
    else if (line[i] === ')') d = Math.max(0, d - 1);
  }
  let before = null;
  let afterSym = null;
  for (const span of line.matchAll(BACKTICKED)) {
    const text = span[1].trim();
    if (!IDENTIFIER.test(text)) continue;
    const spanEnd = span.index + span[0].length;
    if (spanEnd <= start && spanEnd > lastAddressEnd && parenDepth[span.index] === 0 && /^[\s`(),:;]*$/.test(line.slice(spanEnd, start))) before = text;
    else if (span.index >= end && /^[\s`(),:;]*$/.test(line.slice(end, span.index)) && afterSym === null) {
      // In "`file:51`, `SYMBOL` at `other.kt:131`" the symbol is the second address's subject, and
      // the doc says so in words. Take the identifier after the address only when no other address
      // follows it across prose: `PLAY_CONSOLE_FACTS:38` had AndroidManifest.xml:51 keyed to
      // FOREGROUND_SERVICE_TYPE_CAMERA, which the sentence attributes to CallForegroundService.kt:131.
      const rest = line.slice(spanEnd);
      const next = [...rest.matchAll(BACKTICKED)][0] || null;
      const gap = next ? rest.slice(0, next.index) : rest;
      const nextIsAddress = next ? !IDENTIFIER.test(next[1].trim()) : false;
      if (!(nextIsAddress && /[A-Za-z]/.test(gap))) afterSym = text;
    }
  }
  if (before || afterSym) return { symbol: before || afterSym };
  return {};
}

const RESOLVE_AT = process.argv.indexOf('--resolve');
if (RESOLVE_AT >= 0) {
  const cited = process.argv[RESOLVE_AT + 1] || '';
  const tokens = (process.argv[RESOLVE_AT + 2] || '').split(',').map((t) => t.trim()).filter(Boolean);
  const resolved = resolve(cited);
  if (resolved.error) {
    console.error(`${cited}: ${resolved.error}`);
    process.exit(2);
  }
  const { hits, last } = linesCarrying(resolved.file, tokens);
  console.log(
    `${resolved.file} has ${last} lines; ${tokens.join(', ') || '(no identifiers given)'} ` +
      `${hits.length === 0 ? 'sit on no line outside a comment' : `sit on ${hits.length} line${hits.length === 1 ? '' : 's'}`}`
  );
  for (const n of hits.slice(0, 20)) console.log(`${n}: ${linesOf(resolved.file)[n - 1].trim().slice(0, 140)}`);
  process.exit(0);
}

if (FIX_SYMBOLS) {
  // A report, not a repair. This mode used to write the number the resolver gives, and that is how a
  // row with five statements and one symbol came to say the same address five times. Nothing here
  // touches a file on any flag: what a person needs is the address, the symbol, the line it would
  // write and the line as it is now, and then a decision that is theirs.
  const cache = new Map();
  const textOf = (doc) => {
    if (!cache.has(doc)) cache.set(doc, fs.readFileSync(path.join(ROOT, doc), 'utf8').split('\n'));
    return cache.get(doc);
  };
  const view = (line, at, len) => {
    const a = Math.max(0, at - 80);
    const b = Math.min(line.length, at + len + 80);
    return `${a > 0 ? '...' : ''}${line.slice(a, b).trim()}${b < line.length ? '...' : ''}`;
  };
  const ordered = [...symbolFixes].sort((x, y) => x.doc.localeCompare(y.doc) || x.index - y.index || x.column - y.column);
  let count = 0;
  for (const fix of ordered) {
    const line = textOf(fix.doc)[fix.index] ?? '';
    const oldTok = fix.toEnd > fix.from ? `:${fix.from}-${fix.toEnd}` : `:${fix.from}`;
    const newTok = `:${fix.to}`;
    const at = line.indexOf(oldTok, fix.column);
    const would = at < 0 ? line : `${line.slice(0, at)}${newTok}${line.slice(at + oldTok.length)}`;
    const shown = at < 0 ? fix.column : at;
    count += 1;
    console.log(`${fix.doc}:${fix.index + 1}  ${oldTok} -> ${newTok}  \`${fix.subject}\` (${fix.file})`);
    console.log(`  now:   ${view(line, shown, oldTok.length)}`);
    console.log(`  would: ${view(would, shown, newTok.length)}`);
  }
  console.error(
    `\n--fix-symbols: ${count} address${count === 1 ? '' : 'es'} the resolver would move, printed and not written; ` +
      `${symbolAmbiguous.length} need a human to name the enclosing function. This mode never edits a file.`
  );
  process.exit(0);
}
if (SYMBOLS) {
  for (const line of symbolRefused) problems.push(line);
  for (const line of symbolGone) problems.push(line);
  for (const line of symbolWrong) problems.push(line);
  for (const line of symbolAmbiguous) problems.push(line);
}

if (process.argv.includes('--fix')) {
  if (!process.argv.includes('--strict')) {
    console.error('--fix runs the strict population, which is the one the gate fails a head on; --strict is implied.');
  }
  const repaired = [];
  const refused = [];
  // Nothing is excused here: every failure in this list is either repaired or refused, and a refusal
  // is why the mode exits non-zero.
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
      if (failure.unfixable) {
        refused.push({ failure, why: failure.unfixable });
        continue;
      }
      // A continuation does not say which file it means - it inherits the row's path - so a new
      // number here is a guess at what the row was talking about, and a guess that then passes the
      // checker is exactly the laundering this tool must not do. The row is a human's to re-derive.
      if (failure.bare) {
        refused.push({ failure, why: `a bare continuation (${failure.cited}) inherits its file from the row; a new number would be a guess about which file the row meant, so it is left for the hand that owns the row` });
        continue;
      }
      // The branch's own insertions, before anything else: the diff knows how far this line moved, so
      // ask it first and take its answer only where the row's symbol is still on the line it names.
      // This is the case the resolver cannot do - a symbol on several lines has no single address -
      // and it is the commonest way a head breaks docs, because a person shifting numbers by hand
      // does arithmetic where the diff has the answer.
      if (BASE) {
        const { shift, inside } = lineMap(failure.file, failure.start);
        const span = failure.end - failure.start;
        if (inside) {
          refused.push({
            failure,
            why: `this branch rewrote ${failure.file}:${failure.start} itself, so there is no shift to follow - a new number there would be a guess`
          });
          continue;
        }
        if (shift !== 0) {
          const fileLines = linesOf(failure.file);
          const newStart = failure.start + shift;
          const newEnd = failure.end + shift;
          const moved = shift > 0 ? `inserted ${shift} line${shift === 1 ? '' : 's'}` : `deleted ${-shift} line${shift === -1 ? '' : 's'}`;
          const newText = (fileLines[newStart - 1] ?? '').trim().replace(/\s+/g, ' ').slice(0, 120);
          const oldText = ((baseLinesOf(failure.file) || [])[failure.start - 1] ?? '').trim().replace(/\s+/g, ' ').slice(0, 120);
          const newRange = fileLines.slice(newStart - 1, newEnd).join('\n');
          const carries = failure.wanted.some((token) => containsWord(newRange, token));
          const wasRight = failure.wanted.some((token) => containsWord(oldText, token));
          // A range moves only when the move is provable rather than inferred. Two facts make it
          // provable: no hunk of this branch's own diff touches any line of [start, end], so the
          // lines were carried and not rewritten, and both ends sit outside every hunk with the same
          // shift, so they moved together by that amount. What that proves is that these lines moved.
          // It does not prove the range is the block the sentence is about, and the report says the
          // move and nothing more. A range whose interior a hunk touches stays a human repair.
          if (span > 0) {
            const endMap = lineMap(failure.file, failure.end);
            const touched = hunksOf(failure.file).some((h) => {
              // A pure insertion (`-5,0`) sits after old line 5, so it falls inside the range only
              // when its anchor is at or after the start and before the end.
              if (h.oldCount === 0) return h.oldStart >= failure.start && h.oldStart < failure.end;
              const oldEnd = h.oldStart + h.oldCount - 1;
              return h.oldStart <= failure.end && oldEnd >= failure.start;
            });
            if (!touched && !endMap.inside && endMap.shift === shift && newEnd <= fileLines.length) {
              const written = `${failure.rawPath}:${newStart}-${newEnd}`;
              const line = docLines[failure.index];
              const oldLine = line;
              const newLine = line.slice(0, failure.column) + written + line.slice(failure.column + failure.cited.length);
              docLines[failure.index] = newLine;
              repaired.push({ failure, written, oldLine, newLine, newStart, shift, moved, rangeMoved: true });
              continue;
            }
            refused.push({
              failure,
              why: touched
                ? `this branch rewrote a line inside the range ${failure.cited}, so the range was not carried whole - a range whose interior a hunk touches is a human repair, and it would now start at ${failure.file}:${newStart}`
                : `a range this branch moved to ${failure.file}:${newStart}-${newEnd} (${moved} above it) - a range is left to a human, and the line it starts on ` +
                  `reads "${newText}". old: "${oldText}"`
            });
            continue;
          }
          if (wasRight && carries) {
            const written = `${failure.rawPath}:${newStart}`;
            const line = docLines[failure.index];
            const newLine = line.slice(0, failure.column) + written + line.slice(failure.column + failure.cited.length);
            docLines[failure.index] = newLine;
            repaired.push({ failure, written, oldLine: line, newLine, newStart, shift, moved });
            continue;
          }
          refused.push({
            failure,
            why:
              `the branch ${moved} above it, so the address it names is ${failure.file}:${newStart}, and ` +
              (!wasRight
                ? `the row was already wrong at ${BASE} - ${failure.file}:${failure.start} read "${oldText}" - so the shift is not the explanation`
                : `the symbol is not on the line the shift names - it reads "${newText}" - so the shift is not the explanation`)
          });
          continue;
        }
      }
      const fileLines = linesOf(failure.file);
      const { hits: candidates, last: lastLine } = linesCarrying(failure.file, failure.wanted);
      if (candidates.length === 0) {
        refused.push({ failure, why: `no line outside a comment in ${failure.file} carries ${failure.wanted.join(', ')} - the symbol is gone, and moving the address would be a guess` });
        continue;
      }
      const declarers = candidates.filter((n) => failure.wanted.some((token) => declaresSymbol(fileLines[n - 1], token)));
      if (declarers.length === 0) {
        const shown = candidates
          .slice(0, 3)
          .map((n) => `${failure.file}:${n} reads "${(fileLines[n - 1] || '').trim().replace(/\s+/g, ' ').slice(0, 90)}"`)
          .join('; ');
        refused.push({
          failure,
          why: `every line carrying ${failure.wanted.join(', ')} mentions it and none declares it - ${shown} - so the address it would get is a call site or a comment, not the declaration the row is about`
        });
        continue;
      }
      if (declarers.length > 1) {
        refused.push({ failure, why: `${failure.file} declares ${failure.wanted.join(', ')} on ${declarers.length} lines (${declarers.slice(0, 5).join(', ')}${declarers.length > 5 ? ', ...' : ''}) - a repair has to be one address, not a choice` });
        continue;
      }
      // A range is two facts and the resolver knows one of them: it finds the line the symbol is on,
      // not where the block the row describes ends. Writing `:10-11` from a single match invents the
      // second line, which is the same guess the --base route refuses to make, so a range is left to
      // a human on this route too. Single-line repairs are unaffected.
      if (failure.end > failure.start) {
        refused.push({
          failure,
          why: `the row cites a range (${failure.cited}) and one matching line cannot say where the range ends - the symbol is declared at ${failure.file}:${declarers[0]}, and the extent is the row's to re-derive`
        });
        continue;
      }
      const newStart = declarers[0];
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
      repaired.push({ failure, written, oldLine, newLine, newStart, span });
    }
    if (!FIX_DRY) fs.writeFileSync(path.join(ROOT, doc), docLines.join('\n'));
  }
  for (const { failure, written, oldLine, newLine, shift, moved, rangeMoved } of repaired) {
    const why =
      shift === undefined
        ? `symbol at ${failure.file}:${failure.start === failure.end ? failure.start : `${failure.start}-${failure.end}`} -> ${written.split(':').slice(1).join(':')}`
        : rangeMoved
          ? `this branch ${moved} above it and carried the whole range with it: no hunk of this branch touches a line of it. This says those lines moved, not that the range is the block the sentence is about`
          : `this branch ${moved} above it and the symbol is on the line it names`;
    console.log(`${failure.doc}:${failure.index + 1} ${failure.cited} -> ${written} (${why})`);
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
  const shifted = repaired.filter((entry) => entry.shift !== undefined).length;
  const resolverRanges = repaired.filter((entry) => entry.shift === undefined && entry.span > 0).length;
  console.error(
    `\n--fix: ${repaired.length} repaired, ${refused.length} refused, ` +
      `of ${failures.length} failing citations. ` +
      (BASE
        ? `${shifted} of the repairs followed this branch's own diff, ${resolverRanges} moved a range by the symbol resolver, and every range a shifted line was in was left to a human. `
        : `${resolverRanges} of the repairs moved a range by the symbol resolver; without --base there is no diff to follow. `) +
      `No baseline file is read or written: the row rule has nothing excusing it.`
  );
  process.exit(refused.length > 0 ? 1 : 0);
}

if (process.argv.includes('--list-bare')) {
  for (const line of bareReport) console.log(line);
  for (const line of unresolvedBare) console.log(line);
  // The text each continuation points at. This is the cheapest guard against a head that inserted
  // lines above a citation and left the number where it was: the verdict can stay quiet, because the
  // row names identifiers the file contains somewhere, and the line still reads as the wrong thing.
  console.log('\nWhat each continuation points at:');
  for (const b of barePointed) {
    console.log(`${b.at} ${b.cited} (continuing ${b.file}): ${b.file}:${b.start} -> ${b.text || '(blank line)'}`);
  }
  console.log(`\n${bareContinuations} bare continuations: ${bareContinuations - bareUnresolved} resolved to a path their row names, ${bareUnresolved} name no path earlier on their line and are not checked.`);
}

if (process.argv.includes('--list-unchecked')) {
  for (const line of uncheckedReport) console.log(line);
  console.log(
    `\n${uncheckedReport.length} citations the symbol rule cannot check: ` +
      `${uncheckedSymbol} name no identifier the cited file contains, ${bareSymbolReported} are continuations whose cited line carries none of the row's identifiers. ` +
      `This is the population a green run does not cover, listed so it can be read rather than counted.`
  );
  // No exit here: the flag lists what the rule could not check, and the run still reports and exits on
  // what it could. A listing mode that swallowed a red tree would be the same silence in a new place.
}

if (problems.length > 0) {
  if (STRICT) console.error('Frozen audit records are exempt from the live route-anchor and comment-or-brace rules.');
  for (const problem of problems) console.error(problem);
  console.error(
    `\n${problems.length} problems: of ${checked} citations that name a file, ${fullFailures} do not point where the doc says they do; ` +
    `of ${bareContinuations} bare continuations, ${bareContinuations - bareUnresolved} resolved to a file, ${bareFailures} of those are wrong and ` +
    `${bareUnresolved} name no path earlier on their line so there was nothing to fingerprint; ${bareSymbolReported} more carry none of the row's identifiers ` +
    `on the cited line and are reported, not failed, because the row-scoped symbol rule cannot speak to a continuation.` +
    (SYMBOLS
      ? ` Symbol-first rule: ${symbolChecked} of ${checked} citations name a symbol next to the address; ${symbolWrong.length} would change, ` +
        `${symbolGone.length} name a symbol the file does not contain, ${symbolAmbiguous.length} need the enclosing function named. ` +
        `Symbol-first: ${symbolWrong.length + symbolGone.length + symbolAmbiguous.length + symbolRefused.length} failures, none excused. ` +
        `Row-identifier: ${fullFailures + bareFailures} failures, none excused.`
      : '')
  );
  if (nothingNamed.length > 0) {
    console.error(`The ${nothingNamed.length} citations that name nothing at all, which no rule here can check: ${nothingNamed.join(', ')}`);
  }
  process.exit(1);
}
// The summary is the honest description of what just passed, not a cheer.
console.log(
  `${checked + auditRecords} citations in ${docFiles.length} markdown files, under docs/ and outside it: ${checked} live claim${checked === 1 ? '' : 's'} checked and ${auditRecords} record${auditRecords === 1 ? '' : 's'} counted separately. ` +
  `Of the live claims, ${namedIdentifier} sit in a row that names an identifier the cited file contains, ` +
  `${namedPathOnly} name only a path segment, ${namedNothing} name nothing. ` +
  `Symbol rule (${STRICT ? 'cited line only' : `cited line, then +/-${WINDOW} lines outside comments`}): ` +
  `${namedIdentifier - strictFailures} of the first group have their symbol there, ` +
  `${windowOnlyPasses} of them only inside the window; ` +
  `Every failure is a failure: the row rule has nothing excusing it. ` +
  `${uncheckedSymbol} citations name no identifier the cited file contains, so the symbol rule cannot check them and does not claim to. ` +
  `${bareContinuations} bare continuations (\`:NNN\` with no file of its own) were resolved against the path their row names: ` +
  `${bareContinuations - bareUnresolved} checked and ${bareFailures} wrong, ${bareUnresolved} naming no path earlier on their line, so ${GATE ? 'strict rejects them' : 'not checked in report mode'}; ` +
  `${bareSymbolReported} of the checked ones carry none of the row's identifiers on the cited line, which the row-scoped symbol rule cannot speak to, so they are reported and not failed. ` +
  `Markdown outside docs/: ${outsideCitations} citations in ${outsideDocs.length} files are checked by the same rules now, and ${outsideFrozen.length} more are frozen records, counted below. ${unparsedCitations} citations in docs/ point at extensions this rule does not parse (.toml, .gradle, .txt, .properties).` +
  (!SYMBOLS
    ? ` This run did not check the symbol rule: only --strict does, and the complete gate is the one in .github/workflows/ci.yml.`
    : '') +
  (SYMBOLS ? ` Symbol-first rule: ${symbolChecked} of ${checked} citations name a symbol next to the address, so the number can be resolved from the symbol. ` +
    `Symbol-first: 0 failures, none excused. Row-identifier: 0 failures, none excused.` : '') +
  (historical > 0 ? ` ${historical} citations are marked as pointing at code that was deleted, each by a marker on its own citation.` : '')
);
// The record count gets its own line and is printed even when it is zero, so the live number and the
// record number cannot be quoted apart from each other.
console.log(
  `Audit records: ${auditRecords} citation${auditRecords === 1 ? ' is a record' : 's are records'} of what an audit saw, marked \`(as audited at <sha>)\`, checked against the commit they name, counted separately and not included in the ${checked} live claim${checked === 1 ? '' : 's'} above.` +
    (auditRecords > 0 ? ` ${auditRecorded.join(', ')}.` : '')
);
if (nothingNamed.length > 0) {
  console.log(`The ${nothingNamed.length} citations that name nothing at all, which no rule here can check: ${nothingNamed.join(', ')}`);
}

// A run that skipped a rule has not passed anything, and a 0 out of it is the false green that started
// all of this. It says which rule it skipped and exits 2, which is neither a pass nor a failure.
if (SKIPPED.length > 0) {
  console.log(
    `This run is not a verdict: it skipped ${SKIPPED.join(', ')}, and it exits 2 for that reason rather than 0. ` +
      'The gate is `--strict`, which checks all three.'
  );
  process.exit(2);
}

// The three new rules get their own lines, printed even when the count is zero, so a green run states
// what it proved rather than only that it did not fail.
console.log(
  `Fingerprints ${CHECK_FINGERPRINTS ? '(checked)' : '(not checked: this run did not pass --strict or --check-fingerprints, so it is a report and not a verdict)'}: ` +
    `${fingerprintChecked} citation${fingerprintChecked === 1 ? '' : 's'} re-hashed against docs/citation-fingerprints.txt, ` +
    `${fingerprintDrift.length} whose recorded content is not at the address any more, ${fingerprintMissing.length} with no fingerprint recorded. ` +
    `${fingerprintNow.size} distinct address${fingerprintNow.size === 1 ? '' : 'es'} carry a fingerprint, ${fingerprintSkipped} citation${fingerprintSkipped === 1 ? '' : 's'} could not be fingerprinted at all because the address does not resolve, is out of range or is blank (the citation rule fails those). ` +
    `A mismatch fails and proposes the line it found: the tool proves the line still exists and has not moved, and a person approves the diff.`
);
console.log(
  `Row invariants: ${anchorChecked} symbol anchor${anchorChecked === 1 ? '' : 's'} (\`path:symbol\`) checked against the file that must contain the symbol, ` +
    `${tokenRefused} non-numeric address token${tokenRefused === 1 ? '' : 's'} refused, ` +
    `${duplicateInRow} row${duplicateInRow === 1 ? '' : 's'} citing one file at one line twice with nothing between the two. ` +
    (CHECK_INVENTORY
      ? `Inventory: ${inventoryRows} row${inventoryRows === 1 ? '' : 's'} carrying addresses compared against docs/citation-inventory.txt, ${inventoryFailures.length} whose count or distinct-line count changed with the row's text unchanged, ${inventoryUnlisted} rows the file does not list (new text, nothing to compare), ${inventoryStale} listed rows no row carries any more.`
      : 'Inventory: not checked: this run did not pass --strict or --check-inventory, so it is a report and not a verdict.')
);
if (frozenReport.length > 0) {
  console.log('Frozen records whose address does not resolve in this tree (a record is not edited: renumbering one falsifies it):');
  for (const entry of frozenReport) console.log(`  ${entry}`);
}
console.log(
  `Frozen records: ${frozenCitations} citation${frozenCitations === 1 ? '' : 's'} in ${[...FROZEN].filter((doc) => files.includes(doc)).length} file${[...FROZEN].filter((doc) => files.includes(doc)).length === 1 ? '' : 's'} that are records of the tree they were written against, ` +
    `${frozenDrift} of which do not resolve in this tree. Frozen audit records are exempt from the live route-anchor and comment-or-brace rules, and they are not edited: renumbering a record falsifies it.`
);
