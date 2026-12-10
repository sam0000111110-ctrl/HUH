#!/usr/bin/env node
// A conflict marker in a tracked file is a merge that did not finish, and the resolved half of a
// conflict looks exactly like the unresolved one - same code, same indentation, a line of seven
// punctuation marks in between. The hygiene job used to grep for two of the four markers and skip
// markdown, which is how a head carrying a conflict block in docs/account-deletion.md reached a green
// run: the citation checker reads citations, not markers, and the grep that did read markers was
// pointed away from the file the markers were in.
//
// Every tracked file is read, code included. The four markers are checked as a block, because
// `=======` on its own is also a markdown setext underline: `<<<<<<<` opens, `|||||||` may sit
// inside, `>>>>>>>` closes, and a separator only counts inside an open block. That is why this is
// not a grep.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const rootAt = process.argv.indexOf('--root');
const ROOT =
  rootAt > 0
    ? path.resolve(process.argv[rootAt + 1])
    : execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();

const OPEN = /^<{7}(?: |$)/;
const BASE = /^\|{7}(?: |$)/;
const SEP = /^={7}\s*$/;
const CLOSE = /^>{7}(?: |$)/;

const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  .split('\0')
  .filter(Boolean);

const problems = [];
let read = 0;
let skipped = 0;

for (const file of tracked) {
  let buf;
  try {
    buf = fs.readFileSync(path.join(ROOT, file));
  } catch {
    skipped += 1;
    continue;
  }
  if (buf.includes(0)) {
    skipped += 1;
    continue;
  }
  read += 1;
  const lines = buf.toString('utf8').split('\n');
  let openAt = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].replace(/\r$/, '');
    if (OPEN.test(line)) {
      if (openAt) problems.push(`${file}:${i + 1}: a <<<<<<< inside the block opened at ${file}:${openAt}`);
      openAt = i + 1;
    } else if (BASE.test(line)) {
      if (!openAt) problems.push(`${file}:${i + 1}: a ||||||| base marker with no <<<<<<< above it`);
    } else if (CLOSE.test(line)) {
      if (!openAt) problems.push(`${file}:${i + 1}: a >>>>>>> close marker with no <<<<<<< above it`);
      else {
        problems.push(`${file}:${openAt}: a conflict block that is still in the file, closed at line ${i + 1}`);
        openAt = 0;
      }
    } else if (SEP.test(line) && !openAt) {
      // A separator outside a block is a markdown setext underline, not a marker.
      continue;
    }
  }
  if (openAt) problems.push(`${file}:${openAt}: a conflict block that is never closed`);
}

if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  console.error(
    `\n${problems.length} conflict marker${problems.length === 1 ? '' : 's'} in ${read} tracked text files. ` +
      'A marker in a tracked file is an unfinished merge: resolve it, or the merge is not finished.'
  );
  process.exit(1);
}

console.log(`No conflict markers: ${read} tracked text files read, ${skipped} binary or unreadable skipped.`);
