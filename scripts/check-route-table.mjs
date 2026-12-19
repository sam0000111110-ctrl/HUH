#!/usr/bin/env node
// The route table: every registration in backend/src/server.js, in dispatch order, generated from
// the source and compared against the committed copy.
//
// Why this exists: #1071 moved fifty-odd inline routes into src/routes and proved it by building
// this table before and after and diffing it. The proof was real and it lived in a scratch
// directory, so nobody could re-run it afterwards - the merge queue verified dispatch order by
// monotonic line positions instead. A table a person can edit can drift from the code it describes;
// a generated one cannot, and the diff it fails on is the evidence the next move needs.
//
// What it reads, and what that means:
//   * server.js is walked statement by statement inside the request handler. A statement that
//     dispatches to a module (`if (await xRoutes({...})) return;`) is replaced by that module's own
//     routes, in that module's order, so a route that moved is compared as itself and not as "a
//     module is called here".
//   * A module is read the same way when it dispatches its own routes (a `const dispatch = async`
//     function), and as an object literal of `'METHOD /path': handler` keys when it returns a table.
//   * The phase boundary is the `await authenticateRequest(...)` line: a route above it runs before
//     authentication, a route below it runs after. A route that crosses that line is a behaviour
//     change and shows up as a phase change in the diff.
//
// What it cannot see, stated so a pass is not read as more than it is:
//   * a route registered by a computed key is visible only as the row that dispatches it;
//   * it captures order but cannot say whether the order is the one someone intended - two patterns
//     that both match a path are ordered correctly by position, and that is a reading, not a proof;
//   * it does not evaluate middleware. Moving the rate limiter or App Check would not show up here;
//   * it says nothing about whether a route works.
//
// The one rule that keeps it honest about its own blind spots: a statement inside the dispatch that
// the generator cannot classify fails the check. It is not skipped. Middleware statements are named
// in MIDDLEWARE below with the reason they are not routes, so a new one has to be added on purpose.
//
// Usage:
//   node scripts/check-route-table.mjs            check (exit 1 on drift or an unclassified statement)
//   node scripts/check-route-table.mjs --write     rewrite docs/route-table.txt
//   node scripts/check-route-table.mjs --print     print the table it derives

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const SERVER = path.join(ROOT, 'backend', 'src', 'server.js');
const TABLE = path.join(ROOT, 'docs', 'route-table.txt');
const ARGS = process.argv.slice(2);
const WRITE = ARGS.includes('--write');
const PRINT = ARGS.includes('--print');

// Statements inside the dispatch that are gates or bookkeeping, not registrations. Each one is here
// because it mentions a path or a method without registering a route, and it has to be added by
// hand: that is the point. A statement that is neither a registration nor on this list fails.
const MIDDLEWARE = [
  [/^if \(pathname !== '\/health' && pathname !== '\/ready'\)/, 'the per-IP flood guard, skipped for the two health paths'],
  [/^if \(appCheck\.enabled && pathname\.startsWith\('\/api\/'\)/, 'the global App Check gate'],
  [/^if \(moneyAppCheckMode !== APP_CHECK_MODES\.OFF && method === 'POST' && MONEY_ROUTES\.has\(pathname\)\)/, 'App Check in money mode, keyed on the path'],
  [/^if \(method === 'POST' && MONEY_ROUTES\.has\(pathname\)\)/, 'the per-user money rate limiter, keyed on the path'],
  [/^const isAdminRequest = pathname\.startsWith\('\/api\/admin\/'\)/, 'which gate to read fresh; not a dispatch'],
  [/^const appealPath = method === 'POST' && pathname === '\/api\/moderation\/appeal'/, 'the banned-account appeal exemption, applied before dispatch'],
  [/^if \(requestDeviceId\)/, 'the device ban check'],
  [/^if \(isDeviceSensitiveRoute\(method, pathname\)\)/, 'the required device id on the two routes that mint free coins; a refusal, not a dispatch'],
  [/^if \(!appealExempt\) assertAccountActive/, 'the account gate'],
  [/^if \(tokenRevocationEnabled\)/, 'the token-revocation check'],
];

// Inside a module's dispatcher: the fall-through and the matcher declarations that belong to the
// next registration.
const MODULE_MIDDLEWARE = [
  [/^return false;/, 'no route in this module matched'],
  [/^const \w+Match = pathname\.match\(/, 'a pattern bound for the registration below it'],
];

const KEYWORDS = new Set(('if else for while do return const let var function async await try catch finally throw new typeof ' +
  'instanceof in of delete void yield class extends super this true false null undefined switch case default break ' +
  'continue import export from as static get set').split(' '));

function blank(text) {
  return text.replace(/[^\n]/g, ' ');
}

// Blank comments and the text of string and template literals, keeping `${...}` interpolations:
// an identifier that only appears inside one is still an identifier, and line structure is kept so
// a reported line number means something.
function stripCode(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') {
      const j = src.indexOf('\n', i);
      const end = j === -1 ? n : j;
      out += blank(src.slice(i, end));
      i = end;
    } else if (c === '/' && src[i + 1] === '*') {
      const j = src.indexOf('*/', i + 2);
      const end = j === -1 ? n : j + 2;
      out += blank(src.slice(i, end));
      i = end;
    } else if (c === '`') {
      let j = i + 1;
      out += ' ';
      while (j < n) {
        const ch = src[j];
        if (ch === '\\') {
          out += '  ';
          j += 2;
        } else if (ch === '`') {
          out += ' ';
          j += 1;
          break;
        } else if (ch === '$' && src[j + 1] === '{') {
          let depth = 1;
          let k = j + 2;
          while (k < n && depth > 0) {
            const ck = src[k];
            if (ck === '{') depth += 1;
            else if (ck === '}') depth -= 1;
            else if (ck === "'" || ck === '"' || ck === '`') {
              const q = ck;
              k += 1;
              while (k < n) {
                if (src[k] === '\\') { k += 2; continue; }
                if (src[k] === q) break;
                k += 1;
              }
            }
            k += 1;
          }
          out += src.slice(j, k);
          j = k;
        } else {
          out += ch === '\n' ? '\n' : ' ';
          j += 1;
        }
      }
      i = j;
    } else if (c === "'" || c === '"') {
      const q = c;
      let j = i + 1;
      while (j < n) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === q) { j += 1; break; }
        j += 1;
      }
      out += blank(src.slice(i, j));
      i = j;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

// Comments blanked, literals kept: this is what the path and method literals are read from.
function stripComments(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') {
      const j = src.indexOf('\n', i);
      const end = j === -1 ? n : j;
      out += blank(src.slice(i, end));
      i = end;
    } else if (c === '/' && src[i + 1] === '*') {
      const j = src.indexOf('*/', i + 2);
      const end = j === -1 ? n : j + 2;
      out += blank(src.slice(i, end));
      i = end;
    } else if (c === "'" || c === '"' || c === '`') {
      const q = c;
      let j = i + 1;
      while (j < n) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === q) { j += 1; break; }
        j += 1;
      }
      out += src.slice(i, j);
      i = j;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

function depthsOf(codeLines) {
  let d = 0;
  return codeLines.map((ln) => {
    const at = d;
    d += (ln.match(/{/g) || []).length - (ln.match(/}/g) || []).length;
    return at;
  });
}

function load(file) {
  const src = fs.readFileSync(file, 'utf8');
  const lines = src.split('\n');
  return {
    file,
    lines,
    code: stripCode(src).split('\n'),
    raw: stripComments(src).split('\n'),
  };
}

// Top-level statements of a block, in source order.
function statements(f, base, start, end) {
  const depth = depthsOf(f.code);
  const out = [];
  let i = start;
  while (i <= end) {
    const stripped = f.lines[i].trim();
    const startsStatement = depth[i] === base && (stripped.startsWith('if (') || stripped.startsWith('const ') || stripped.startsWith('return '));
    if (!startsStatement) { i += 1; continue; }
    if (stripped.startsWith('const ') && !/Routes\[/.test(f.lines.slice(i, i + 3).join('\n'))) {
      i += 1;
      continue;
    }
    let j = i;
    while (j + 1 <= end && depth[j + 1] > base) j += 1;
    while (j + 1 <= end && depth[j + 1] === base && !/[;{}]$/.test(f.code[j].trimEnd())) j += 1;
    out.push({ start: i, end: j, text: f.raw.slice(i, j + 1).join('\n'), first: stripped });
    i = j + 1;
  }
  return out;
}

function matcherIndex(lines) {
  const map = new Map();
  for (const ln of lines) {
    const m = /const\s+(\w+)\s*=\s*pathname\.match\((\/.*?\/)\)/.exec(ln);
    if (m) map.set(m[1], m[2]);
  }
  return map;
}

function registrations(f, base, start, end, allowlist, findings) {
  const matchers = matcherIndex(f.lines);
  const rows = [];
  for (const st of statements(f, base, start, end)) {
    const entries = [];
    let method = null;
    const mm = /method\s*===\s*'([A-Z]+)'/.exec(st.text);
    if (mm) method = mm[1];

    const single = /const\s+\w+\s*=\s*pathname\s*===\s*'([^']*)'\s*\?\s*(\w+Routes)\[/.exec(st.text);
    const table = /const\s+\w+\s*=\s*(\w+Routes)\[/.exec(st.text);
    const call = /if \(await (\w+)\(/.exec(st.text);

    if (single) {
      // `pathname === '/api/config/copy' ? appCopyRoutes[`GET ${pathname}`] : null`: the method is in
      // the template, not in the condition, so read it there rather than recording '-'.
      const inTemplate = /\[[`'"]([A-Z]+) \$\{pathname\}[`'"]\]/.exec(st.text);
      entries.push({ method: inTemplate ? inTemplate[1] : method, path: single[1], kind: 'table' });
    }
    else if (table) entries.push({ method: null, path: `<${table[1]} table>`, kind: 'table' });
    else {
      for (const m of st.text.matchAll(/pathname\s*===\s*'([^']*)'/g)) entries.push({ method, path: m[1], kind: 'exact' });
      for (const m of st.text.matchAll(/pathname\.startsWith\('([^']*)'\)/g)) {
        if (m[1] === '/api/') continue;
        if (m[1] === '/api/admin/') { entries.push({ method: null, path: m[1], kind: 'table-guard' }); continue; }
        entries.push({ method, path: m[1], kind: 'prefix' });
      }
      for (const [name, re] of matchers) {
        if (new RegExp('&&\\s*' + name + '\\b').test(st.text)) entries.push({ method, path: re, kind: 'regex' });
      }
    }
    // A gate block that dispatches inside itself (`if (pathname.startsWith('/api/admin/')) { ... if (await
    // handleAdminRoutes(...)) return; }`) is a route family behind a gate, and its routes belong in the
    // table after the gate row: that is the order the chain has.
    if (call && (entries.length === 0 || entries.some((e) => e.kind === 'table-guard'))) {
      entries.push({ method: null, path: `CALL ${call[1]}`, kind: 'call' });
    }

    if (entries.length === 0) {
      const known = allowlist.find(([re]) => re.test(st.first));
      // Route-shaped means it could be registering a route: it mentions a path, or it mentions
      // `pathname` at all. Anything else - an auth check, a limiter verdict, the 404 - is not
      // pretending to be a route and is not reported. A route written in a shape this cannot see
      // would have to name neither a path nor `pathname`, and that is stated in the header.
      const routeShaped = /'\/api/.test(st.text) || /\bpathname\b/.test(st.text) || /pathname\.match\(/.test(st.text);
      if (!known && routeShaped) {
        findings.push(`${path.relative(ROOT, f.file)}:${st.start + 1}: route-shaped statement this generator cannot classify - it names a path or pathname but registers nothing it can read, and it is not on the middleware list: ${st.first.slice(0, 120)}`);
      } else if (known && PRINT) {
        console.error(`  middleware: ${known[1]}`);
      }
      continue;
    }
    for (const e of entries) rows.push({ ...e, line: st.start + 1, file: f.file });
  }
  return rows;
}

// The routes inside the module a `CALL name` dispatches to, in that module's order.
function moduleRows(importerFile, callName, findings) {
  const src = fs.readFileSync(importerFile, 'utf8');
  let factory = callName;
  const fm = new RegExp('const ' + callName + ' = (create\\w+)\\(').exec(src);
  if (fm) factory = fm[1];
  const im = new RegExp("import \\{ " + factory + " \\} from '([^']+)'").exec(src);
  if (!im) {
    findings.push(`${path.relative(ROOT, SERVER)}: dispatches to ${callName}, whose module this generator cannot find - the import is not in the shape it reads`);
    return null;
  }
  // The specifier is relative to the file the import was read from, which is not always server.js.
  const file = path.normalize(path.join(path.dirname(importerFile), im[1]));
  const f = load(file);
  const depth = depthsOf(f.code);
  // Three shapes are read, in the order they appear in this repository:
  //   1. a factory that dispatches its own ifs from `const dispatch = async (...)`;
  //   2. a factory that returns an object literal of `'METHOD /path': handler` keys;
  //   3. a module exported as one async function that walks its own ifs.
  const dispatchAt = f.lines.findIndex((l) => /^\s*const dispatch = async \(/.test(l));
  if (dispatchAt !== -1) {
    return registrations(f, depth[dispatchAt] + 1, dispatchAt + 1, f.lines.length - 1, MODULE_MIDDLEWARE, findings);
  }
  const fn = f.lines.findIndex((l) => new RegExp('export async function ' + factory + '\\(').test(l));
  if (fn !== -1) {
    return registrations(f, depth[fn] + 1, fn + 1, f.lines.length - 1, MODULE_MIDDLEWARE, findings);
  }
  // An object literal of `'METHOD /path': handler` keys.
  const start = f.lines.findIndex((l) => /^\s*return \{/.test(l));
  if (start === -1) {
    findings.push(`${path.relative(ROOT, file)}: ${factory} returns neither a dispatcher nor a table of routes`);
    return null;
  }
  const rows = [];
  for (let i = start; i < f.lines.length; i += 1) {
    for (const m of f.raw[i].matchAll(/'([A-Z]+) (\/api\/[^']*)':/g)) {
      rows.push({ method: m[1], path: m[2], kind: 'exact', line: i + 1 });
    }
  }
  return rows;
}

// A module may itself dispatch into another module (adminRoutes hands its permission routes to
// adminPermissions.js). Expanding is therefore recursive, and a chain that loops is reported rather
// than followed: a route table that cannot finish is a finding, not a hang.
function expand(rows, serverDir, findings, depth) {
  const out = [];
  for (const r of rows) {
    if (r.kind === 'table' && r.path.startsWith('<')) {
      // `const walletHandler = walletRoutes[...]`: the table is dispatched here, so its keys belong in
      // the table at this position. A table dispatched twice lists its keys twice, which is what the
      // chain does.
      const name = r.path.slice(1, r.path.indexOf(' table>'));
      const inner = moduleRows(r.file || SERVER, name, findings);
      if (inner === null) { out.push(r); continue; }
      for (const ir of inner) out.push({ ...ir, phase: r.phase });
      continue;
    }
    if (r.kind !== 'call') { out.push(r); continue; }
    if (depth >= 5) {
      findings.push(`route table: the dispatches nest more than 5 deep at ${r.path}; this generator will not follow a chain that deep`);
      out.push(r);
      continue;
    }
    const inner = moduleRows(r.file || SERVER, r.path.split(' ')[1], findings);
    if (inner === null) { out.push(r); continue; }
    for (const ir of expand(inner, serverDir, findings, depth + 1)) out.push({ ...ir, phase: r.phase });
  }
  return out;
}

function buildTable() {
  const findings = [];
  const f = load(SERVER);
  const depth = depthsOf(f.code);
  const handler = f.lines.findIndex((l) => l.includes('http.createServer(async (req, res)'));
  if (handler === -1) {
    findings.push('backend/src/server.js: the request handler this generator reads is not in the shape it expects');
    return { rows: [], findings };
  }
  const base = depth[handler] + 2;
  const fallback = f.lines.findIndex((l, i) => l.includes("return sendJson(res, 404, { error: 'NOT_FOUND'") && depth[i] === base);
  // The auth call sits one level deeper in server.js (inside its own try, so a refused token can be
  // audited) and at the dispatch level in a tree that calls it plainly. Either is the boundary.
  const auth = f.lines.findIndex((l, i) => l.includes('await authenticateRequest(req, env, tokenVerifier)') && (depth[i] === base || depth[i] === base + 1));
  const serverDir = path.dirname(SERVER);

  const top = registrations(f, base, handler + 1, fallback, MIDDLEWARE, findings)
    .map((r) => ({ ...r, phase: r.line - 1 < auth ? 'public' : 'authed' }));
  return { rows: expand(top, serverDir, findings, 0), findings };
}

function render(rows) {
  const out = ['# Generated by scripts/check-route-table.mjs --write. Do not edit: run it.', '# phase\tmethod\tpath\tkind'];
  for (const r of rows) out.push(`${r.phase}\t${r.method || '-'}\t${r.path}\t${r.kind}`);
  return out.join('\n') + '\n';
}

function main() {
  const { rows, findings } = buildTable();
  const rendered = render(rows);
  if (PRINT) process.stdout.write(rendered);
  if (WRITE) {
    fs.writeFileSync(TABLE, rendered);
    console.log(`route table: wrote ${rows.length} rows to ${path.relative(ROOT, TABLE)}`);
  } else {
    const current = fs.existsSync(TABLE) ? fs.readFileSync(TABLE, 'utf8') : '';
    const want = rendered.split('\n').filter((l) => l && !l.startsWith('#'));
    const have = current.split('\n').filter((l) => l && !l.startsWith('#'));
    // A route added or removed shifts every row after it, so a line-by-line report would name the
    // whole tail. Trim the shared prefix and suffix and print only the rows that actually moved:
    // that is the row the reviewer has to look at.
    let head = 0;
    while (head < want.length && head < have.length && want[head] === have[head]) head += 1;
    let tail = 0;
    while (tail < want.length - head && tail < have.length - head && want[want.length - 1 - tail] === have[have.length - 1 - tail]) tail += 1;
    const wantMiddle = want.slice(head, want.length - tail);
    const haveMiddle = have.slice(head, have.length - tail);
    if (wantMiddle.length > 0 || haveMiddle.length > 0) {
      console.error('route table: docs/route-table.txt does not match the code. Run `node scripts/check-route-table.mjs --write` and review the diff.');
      console.error(`  first difference at row ${head + 1} of ${want.length} (code) / ${have.length} (file):`);
      for (const row of haveMiddle) console.error(`  - file: ${row}`);
      for (const row of wantMiddle) console.error(`  + code: ${row}`);
      process.exitCode = 1;
    } else {
      console.log(`route table: ${rows.length} rows match docs/route-table.txt`);
    }
  }
  for (const finding of findings) console.error(`route table: ${finding}`);
  if (findings.length > 0) process.exitCode = 1;
}

main();
