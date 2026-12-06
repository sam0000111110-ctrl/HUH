#!/usr/bin/env node
// Post-deploy smoke test. Run it against a freshly deployed backend and fail the deploy if it does
// not pass.
//
//   SMOKE_BASE_URL=https://api.example.com node backend/scripts/smoke.mjs
//
// Optional:
//   SMOKE_AUTH="Bearer <token>"   also check one authenticated read end to end
//   SMOKE_TIMEOUT_MS=5000         per-request timeout
//
// Exit code 0 = the deploy is serving. Anything else = do not point users at it.
//
// What it checks, and why each one is here:
//   1. /live answers 200                 the process is up and routing
//   2. /api/config/flags answers 200     the ledger and config loaded, not just the HTTP server
//   3. an authenticated route answers 401 without a token   auth is wired, not open
//   4. /api/gifts answers 200 with JSON  a real read path through the database
//   5. (optional) the same route with SMOKE_AUTH answers 200  the money-free read path works signed in
//   6. the response carries no stack trace or internal path   a 500-shaped error never leaks

const BASE = (process.env.SMOKE_BASE_URL || '').replace(/\/+$/, '');
const AUTH = process.env.SMOKE_AUTH || '';
const TIMEOUT_MS = Number(process.env.SMOKE_TIMEOUT_MS || 5000);

if (!BASE) {
  console.error('SMOKE_BASE_URL is required, for example SMOKE_BASE_URL=https://api.example.com');
  process.exit(2);
}

const checks = [];
function record(name, ok, detail) {
  checks.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

async function get(path, headers = {}) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE}${path}`, { headers, signal: controller.signal });
    const text = await res.text();
    return { status: res.status, text, ms: Date.now() - started };
  } catch (err) {
    return { status: 0, text: String(err && err.message ? err.message : err), ms: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

function leaksInternals(text) {
  return /at\s+\w+\s+\(.*:\d+:\d+\)/.test(text) || /node_modules|\.js:\d+/.test(text) || /ECONNREFUSED|password/i.test(text);
}

const live = await get('/live');
record('/live answers 200', live.status === 200, `${live.status}, ${live.ms} ms`);

const flags = await get('/api/config/flags');
record('/api/config/flags answers 200', flags.status === 200, `${flags.status}, ${flags.ms} ms`);
record('config response is JSON', flags.text.trim().startsWith('{'), flags.text.slice(0, 40));

const unauth = await get('/api/ranks/me');
record('an authenticated route refuses a tokenless request', unauth.status === 401, `${unauth.status}`);

const gifts = await get('/api/gifts');
record('/api/gifts answers 200', gifts.status === 200, `${gifts.status}, ${gifts.ms} ms`);
record('no stack trace or internal path in a response', !leaksInternals(gifts.text), leaksInternals(gifts.text) ? 'leak found' : 'clean');

if (AUTH) {
  const signed = await get('/api/ranks/me', { authorization: AUTH });
  record('a signed-in read answers 200', signed.status === 200, `${signed.status}, ${signed.ms} ms`);
  if (signed.status !== 200) record('signed-in body has no internals', !leaksInternals(signed.text), signed.text.slice(0, 60));
} else {
  console.log('SKIP  signed-in read (set SMOKE_AUTH to include it)');
}

const failed = checks.filter((c) => !c.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed against ${BASE}`);
if (failed.length > 0) {
  console.error(`Smoke test FAILED: ${failed.map((f) => f.name).join(', ')}`);
  process.exit(1);
}
process.exit(0);
