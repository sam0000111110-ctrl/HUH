#!/usr/bin/env node
// Synthetic call load against a STAGING backend. Never point this at production.
//
// What it does: pairs of test users run initiate -> accept -> a few heartbeats -> end, in
// waves of growing concurrency. It reports latency percentiles, error rate and how many new
// calls were refused with SERVER_OVERLOAD, and stops when the service starts to degrade.
//
// What it does NOT do: it does not open media. Signaling and server state only. TURN and
// media load need turnutils_uclient (see README.md). Nothing here has been run by the
// author; any number it prints is a measurement of YOUR staging, not a promise.
//
// Usage:
//   BASE_URL=https://staging.example USERS_FILE=users.json node scripts/load/calls-load.mjs
// users.json: [{ "uid": "...", "token": "<Firebase ID token>" }, ...] (at least 2 per pair)
// Optional: WAVES="5,10,20,40" HOLD_MS=3000 MAX_ERROR_RATE=0.02 MAX_P95_MS=1500
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';

export function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export function summarize(samples) {
  const lat = samples.filter((s) => s.ok).map((s) => s.ms).sort((a, b) => a - b);
  const errors = samples.filter((s) => !s.ok && !s.overload).length;
  const overload = samples.filter((s) => s.overload).length;
  return {
    calls: samples.length,
    p50: percentile(lat, 50),
    p95: percentile(lat, 95),
    p99: percentile(lat, 99),
    errorRate: samples.length ? errors / samples.length : 0,
    overload
  };
}

async function api(base, token, method, path, body) {
  const started = performance.now();
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined
  });
  let json = null;
  try { json = await res.json(); } catch { /* empty body */ }
  return { status: res.status, json, ms: performance.now() - started };
}

async function oneCall(base, caller, callee, holdMs) {
  const init = await api(base, caller.token, 'POST', '/api/calls/initiate', {
    calleeId: callee.uid, callType: 'AUDIO', callerName: 'load', calleeName: 'load'
  });
  if (init.status === 503 && init.json?.error?.code === 'SERVER_OVERLOAD') return { ok: false, overload: true, ms: init.ms };
  if (init.status !== 201) return { ok: false, overload: false, ms: init.ms, status: init.status };
  const callId = init.json?.call?.callId;
  const acc = await api(base, callee.token, 'POST', `/api/calls/${callId}/accept`, {});
  const ok = acc.status === 200;
  if (ok) {
    const end = Date.now() + holdMs;
    while (Date.now() < end) {
      await api(base, caller.token, 'POST', `/api/calls/${callId}/heartbeat`, {});
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  await api(base, caller.token, 'POST', `/api/calls/${callId}/end`, {});
  return { ok, overload: false, ms: init.ms + acc.ms, status: acc.status };
}

async function main() {
  const base = process.env.BASE_URL;
  if (!base || !process.env.USERS_FILE) throw new Error('BASE_URL and USERS_FILE are required');
  if (/\b(prod|production)\b/i.test(base) && process.env.I_KNOW_THIS_IS_NOT_PRODUCTION !== 'yes') {
    throw new Error('Refusing: the URL looks like production. This script is for staging only.');
  }
  const users = JSON.parse(readFileSync(process.env.USERS_FILE, 'utf8'));
  const waves = (process.env.WAVES || '5,10,20,40').split(',').map((n) => Math.max(1, parseInt(n, 10)));
  const holdMs = parseInt(process.env.HOLD_MS || '3000', 10);
  const maxErr = Number(process.env.MAX_ERROR_RATE || 0.02);
  const maxP95 = Number(process.env.MAX_P95_MS || 1500);
  const maxPairs = Math.floor(users.length / 2);
  let lastGood = 0;
  for (const wave of waves) {
    const pairs = Math.min(wave, maxPairs);
    const jobs = [];
    for (let i = 0; i < pairs; i++) jobs.push(oneCall(base, users[2 * i], users[2 * i + 1], holdMs));
    const samples = await Promise.all(jobs);
    const s = summarize(samples);
    console.log(JSON.stringify({ wave, pairs, ...s }));
    if (s.errorRate > maxErr || (s.p95 !== null && s.p95 > maxP95)) {
      console.log(`degraded at ${pairs} concurrent calls (error rate ${s.errorRate.toFixed(3)}, p95 ${s.p95}ms). Last good wave: ${lastGood}.`);
      return;
    }
    lastGood = pairs;
    if (pairs < wave) { console.log(`only ${maxPairs} user pairs available; add more users to go higher`); return; }
  }
  console.log(`no degradation up to ${lastGood} concurrent calls on THIS staging setup (measured, not a production guarantee).`);
}

import { fileURLToPath } from 'node:url';
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
