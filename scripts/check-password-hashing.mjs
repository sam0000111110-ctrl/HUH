#!/usr/bin/env node
// Nothing in the backend may store a password with a fast hash, and nothing here may reach for a
// password-hashing primitive without the build saying so.
//
// This is an addition, not a replacement for a scanner: it reads text, so it cannot tell whether a
// variable named `password` really holds one, and it is not data-flow analysis. What it does hold is
// the cheapest, most common shape of the mistake:
//
//   1. a password-hashing primitive anywhere in backend/src or backend/scripts - bcrypt, scrypt,
//      pbkdf2, argon2 - in code, or a backend dependency that ships one;
//   2. a createHash('md5') or createHash('sha1') over something named like a password or a secret.
//
// Exit 0 with a count when nothing is found, exit 1 naming every finding otherwise.

import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const SCAN_DIRS = ['backend/src', 'backend/scripts'];
const SKIP_DIRS = new Set(['node_modules', 'coverage', 'data']);
const SOURCE = /\.(?:js|mjs|cjs)$/;
const PACKAGE_JSON = path.join(root, 'backend', 'package.json');

// Named primitives. `scrypt` and `pbkdf2` are checked with their call shape so a word in prose does
// not fail the build; a comment line is skipped for the same reason.
const PRIMITIVES = [
  { name: 'bcrypt', re: /\bbcrypt(?:js)?\b\s*(?:\.|\(|from|require)/ },
  { name: 'argon2', re: /\bargon2\b\s*(?:\.|\(|from|require)/ },
  { name: 'scrypt', re: /\bscrypt(?:Sync)?\s*\(/ },
  { name: 'pbkdf2', re: /\bpbkdf2(?:Sync)?\s*\(/ }
];
const WEAK_HASH = /createHash\(\s*['"](?:md5|sha1)['"]/;
const SECRET_NAME = /\b(?:password|passwd|passphrase|pwd|secret|api[_-]?key)\b/i;
const DEPENDENCIES = /^(?:bcrypt|bcryptjs|argon2|scrypt|pbkdf2|pbkdf2-sha256|crypto-js)$/;

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(path.join(dir, entry.name), out);
    } else if (SOURCE.test(entry.name)) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

const findings = [];
const files = SCAN_DIRS.flatMap((dir) => walk(path.join(root, dir)));

for (const file of files) {
  const rel = path.relative(root, file).split(path.sep).join('/');
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, index) => {
    const code = line.trim();
    if (code.startsWith('//') || code.startsWith('*') || code.startsWith('/*')) return;
    for (const { name, re } of PRIMITIVES) {
      if (re.test(line)) findings.push(`${rel}:${index + 1} uses ${name}: ${code.slice(0, 160)}`);
    }
    if (WEAK_HASH.test(line)) {
      // The same line, or the two lines that follow, has to name what is being hashed: a bare
      // createHash('md5') over a cache key is not a password.
      const context = [line, lines[index + 1] || '', lines[index + 2] || ''].join(' ');
      if (SECRET_NAME.test(context)) {
        findings.push(`${rel}:${index + 1} hashes something named like a password or secret with md5/sha1: ${code.slice(0, 160)}`);
      }
    }
  });
}

if (fs.existsSync(PACKAGE_JSON)) {
  const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON, 'utf8'));
  for (const field of ['dependencies', 'devDependencies']) {
    for (const name of Object.keys(pkg[field] || {})) {
      if (DEPENDENCIES.test(name)) findings.push(`backend/package.json ${field} ships ${name}`);
    }
  }
}

if (findings.length > 0) {
  console.error('Password hashing is not allowed to arrive in the backend unnoticed:');
  for (const finding of findings) console.error(`  ${finding}`);
  console.error('');
  console.error('If one of these is correct, say why where it is used and change this check in the same');
  console.error('commit.');
  process.exit(1);
}

console.log(`No password-hashing primitive in ${files.length} backend files, and none in backend/package.json.`);
console.log('Neither a password-hashing primitive nor a weak hash over a secret-looking name is in the backend.');
