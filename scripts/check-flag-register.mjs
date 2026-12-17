#!/usr/bin/env node
// Every flag the backend reads must be in docs/FLAG_REGISTER.md.
//
// A register that can go stale is worse than no register, because it reads as complete. The operator
// deciding what to turn on at launch reads one page, and if a flag landed after that page was written
// the page is wrong in the direction that costs the most: it says "this is everything" and it is not.
//
// So this gate finds the flags in the code and fails when one of them is missing from the register.
// "Find" means read the source for the patterns this backend actually uses to read a boolean, which is
// four of them:
//
//   1. parseBoolFlag(env.NAME, false)                  the feature flags in resolveFeatureFlags
//   2. envFlag(env, 'NAME', fallback)                  the leaderboard snapshot's own reader
//   3. env.NAME === 'true' / !== 'false'               the older switches, including default-on ones
//   4. String(env?.NAME ?? '').trim() === 'true'       the perf flags added on 17 December
//
// Pattern 4 needs care: `String(env.X ?? '')` is also how a string setting is read, so a name only
// counts when the next few lines compare something to 'true'. Without that the gate would demand a
// register row for LIVEKIT_URL.
//
//   node scripts/check-flag-register.mjs            fail when a flag is not registered
//   node scripts/check-flag-register.mjs --list     print what it found and where, then exit 0
//
// Exit 0 = every flag in the code is in the register and every register row is a flag in the code.
// Exit 1 = at least one is missing from one side. Exit 2 = the register or the source tree is missing.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const SRC = path.join(ROOT, 'backend', 'src');
const REGISTER = path.join(ROOT, 'docs', 'FLAG_REGISTER.md');
const LIST_ONLY = process.argv.includes('--list');

function sourceFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, out);
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

/** name -> {file, line, how}, first sighting wins. */
const found = new Map();
function record(name, file, line, how) {
  if (found.has(name)) return;
  found.set(name, { file: path.relative(ROOT, file), line, how });
}

const files = sourceFiles(SRC);
for (const file of files) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  lines.forEach((text, index) => {
    const line = index + 1;
    for (const match of text.matchAll(/parseBoolFlag\(\s*env\.([A-Z][A-Z0-9_]*)/g)) {
      record(match[1], file, line, 'parseBoolFlag');
    }
    for (const match of text.matchAll(/envFlag\(\s*env\s*,\s*'([A-Z][A-Z0-9_]*)'/g)) {
      record(match[1], file, line, 'envFlag');
    }
    for (const match of text.matchAll(/\benv\??\.([A-Z][A-Z0-9_]*) *(?:===|!==) *'(?:true|false)'/g)) {
      record(match[1], file, line, "compared to 'true'/'false'");
    }
    for (const match of text.matchAll(/process\.env\.([A-Z][A-Z0-9_]*) *(?:===|!==) *'(?:true|false)'/g)) {
      record(match[1], file, line, "process.env compared to 'true'/'false'");
    }
    // Pattern 4: a value read as a string, compared to 'true' within the next few lines.
    for (const match of text.matchAll(/String\(\s*(?:this\.)?env\??\.([A-Z][A-Z0-9_]*) *\?\?/g)) {
      const lookahead = lines.slice(index, index + 4).join('\n');
      if (/===\s*'true'|!==\s*'false'/.test(lookahead)) {
        record(match[1], file, line, "String(env.X ?? '') compared to 'true'");
      }
    }
    // Pattern 5: a boolean default written inline, whatever the name. `String(process.env.X ?? 'false')`
    // with no comparison anywhere near it is a flag that pattern 4 misses and the _ENABLED net below
    // misses too, because the name does not carry the suffix. A 'true' or 'false' default is the tell:
    // a string setting defaults to '', a port to a number, and only a switch defaults to 'false'.
    for (const match of text.matchAll(/String\(\s*(?:this\.)?(?:process\.)?env\??\.([A-Z][A-Z0-9_]*) *\?\? *'(true|false)'/g)) {
      record(match[1], file, line, `boolean default '${match[2]}' inline`);
    }
  });
}

// Anything named *_ENABLED and read from the environment is a flag by construction, whatever pattern
// reads it: `env.X`, `env?.X`, `process.env.X`, `process.env['X']` and `envFlag(env, 'X')` are all
// covered. This is the net under the five patterns above.
//
// What no scan can catch: a switch whose name does not end in _ENABLED, has no inline boolean default,
// and is read as bare truthiness (`if (process.env.SOMETHING)`) with no comparison. By reading that one
// line there is nothing to tell it from a string setting. The convention is therefore part of the gate:
// a new switch carries the _ENABLED suffix, a boolean default, or a comparison against 'true'.
for (const file of files) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  lines.forEach((text, index) => {
    for (const match of text.matchAll(/env\??\.([A-Z][A-Z0-9_]*_ENABLED)\b|env\??\[\s*'([A-Z][A-Z0-9_]*_ENABLED)'\s*\]/g)) {
      record(match[1] || match[2], file, index + 1, 'name ends in _ENABLED');
    }
  });
}

if (found.size === 0) {
  console.error('found no flags in backend/src: the scan is broken, not the tree');
  process.exit(2);
}

if (LIST_ONLY) {
  for (const [name, where] of [...found].sort((a, b) => a[0].localeCompare(b[0]))) {
    console.log(`${name}  ${where.file}:${where.line}  (${where.how})`);
  }
  console.log(`${found.size} flag(s) read from the environment`);
  process.exit(0);
}

if (!fs.existsSync(REGISTER)) {
  console.error(`missing ${path.relative(ROOT, REGISTER)}: every flag needs a row there`);
  process.exit(2);
}
const register = fs.readFileSync(REGISTER, 'utf8');

// A register row is a table line whose first cell is one backticked flag name. Only those rows are
// checked in the other direction: prose that happens to mention a name is not a row.
const rows = [...register.matchAll(/^\| `([A-Z][A-Z0-9_]*)`/gm)].map((match) => match[1]);
const rowSet = new Set(rows);

const missingFromRegister = [...found.keys()].filter((name) => !rowSet.has(name)).sort();
const missingFromCode = rows.filter((name) => !found.has(name)).sort();
const duplicates = rows.filter((name, index) => rows.indexOf(name) !== index);

let problems = 0;
if (missingFromRegister.length) {
  problems += missingFromRegister.length;
  console.error('in the code and not in docs/FLAG_REGISTER.md:');
  for (const name of missingFromRegister) {
    const where = found.get(name);
    console.error(`  ${name}  ${where.file}:${where.line}  (${where.how})`);
  }
  console.error('  a flag the register does not list is a flag nobody can decide about');
}
if (missingFromCode.length) {
  problems += missingFromCode.length;
  console.error('in docs/FLAG_REGISTER.md and not in the code:');
  for (const name of missingFromCode) console.error(`  ${name}`);
  console.error('  a register row for a flag that no longer exists is a page that lies about the product');
}
if (duplicates.length) {
  problems += duplicates.length;
  console.error(`listed more than once in the register: ${[...new Set(duplicates)].join(', ')}`);
}

if (problems) {
  console.error(`${problems} problem(s): ${found.size} flag(s) in the code, ${rows.length} row(s) in the register`);
  process.exit(1);
}

console.log(`flag register: ${found.size} flag(s) read from the environment, ${rows.length} row(s) in docs/FLAG_REGISTER.md, none missing on either side`);
