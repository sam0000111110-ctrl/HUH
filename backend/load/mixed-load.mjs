#!/usr/bin/env node
/**
 * Mixed HTTP load test against a running HUH backend.
 *
 * The 6 December test (docs/LOAD_TEST_2026-12-06.md) lived in /tmp and could not be run again. This
 * one lives in the repository, so the number it prints can be reproduced by anyone with the same
 * database and the same command.
 *
 * Two things it does differently from that test, both on purpose:
 *
 * 1. The mix comes from what the app calls, not from a list of endpoints that answer fast. Every
 *    entry in MIX below names the client call site it stands for and the cadence that call runs at.
 *    The money writes are in it: a load test that skips the writes tests the easy half.
 *
 * 2. Correctness is reported separately from throughput, and a run that fails requests cannot pass
 *    however fast it went. 1,000 rps with 5% failures is worse than 600 clean, and the report says
 *    so in the first line it prints.
 *
 * It is a closed-loop test: N workers, each issuing one request at a time. That measures what one
 * instance serves at N concurrent users, which is the question. It does not measure a fixed arrival
 * rate (open loop), so a stalled server shows up as falling rps, not as a growing queue.
 *
 * Usage:
 *   BASE_URL=http://127.0.0.1:8480 LEVELS=50 DURATION_S=10 node load/mixed-load.mjs
 *   BASE_URLS=http://127.0.0.1:8480,http://127.0.0.1:8481 LEVELS=50 ...   (several processes)
 *   BASE_URL=... LEVELS=50,100,200 DURATION_S=30 node load/mixed-load.mjs --out /tmp/load.json
 *
 * Env:
 *   LEVELS        comma-separated concurrency levels (default 50)
 *   DURATION_S    seconds per level (default 10)
 *   WARMUP_S      seconds of warmup at the first level (default 3)
 *   LOAD_ACCOUNTS accounts in the pool (default 2000; must exist in the database)
 *   LOAD_STREAMS  broadcast rooms opened for the heartbeat path (default min(level, 25))
 *   REQUEST_TIMEOUT_MS per-request timeout (default 10000)
 */
import { performance } from 'node:perf_hooks';
import { writeFileSync } from 'node:fs';
import { seedUid, seededRandom } from './ids.mjs';

/**
 * The pass line, in numbers, with where each number comes from.
 *
 * The product target is 1,000 concurrent users, each issuing a request about every 2 seconds
 * (the match queue polls at 2s, the app's own screens refresh on open). Little's law: 1,000 / 2 =
 * 500 requests per second. 600 is that with 20% headroom, so a healthy instance is not running at
 * its own ceiling the day it ships. Not a round number for its own sake: 500 is the requirement and
 * 600 is the requirement plus the margin.
 *
 * p95 400ms is 20% of the 2s poll period. A poll slower than that has spent enough of its own
 * interval that the next one is late, so the loop stops keeping time before it stops answering.
 * p99 1000ms is half the poll period: the point at which one request in a hundred is visibly late
 * to a person watching the queue screen.
 *
 * Correctness is not a rate. One 5xx is a failure: a request the server accepted and could not
 * answer is a user who saw an error, and averaging that against fast requests is how a broken
 * endpoint passes a load test.
 */
export const PASS_LINE = Object.freeze({
  minRps: 600,
  maxP95Ms: 400,
  maxP99Ms: 1000,
  maxServerErrors: 0,
  maxUnexpectedClientErrors: 0,
  targetConcurrentUsers: 1000
});

/**
 * The mode: which mix to drive, and the pass line that belongs to it.
 *
 * `mixed` is the app's own traffic and the capacity target, and its pass line is the one above.
 *
 * `gift-ramp` drives one money write and nothing else, to find where that write stops: its throughput
 * ceiling and the rate at which it starts failing. The full mix's pass line does not apply to it - 600
 * rps is a whole-app number - so it has its own, and the number that matters in this mode is failures
 * first and latency second. The ceiling itself is a measurement to read off the table, not a pass or
 * fail: a ramp that fails at 40 concurrent has told you something useful.
 */
export const MODES = Object.freeze({
  mixed: {
    mix: null, // the MIX below
    passLine: PASS_LINE
  },
  'gift-ramp': {
    mix: null, // set below, once GIFT_RAMP_MIX exists
    passLine: Object.freeze({
      minRps: 0,
      maxP95Ms: 1500,
      maxP99Ms: 3000,
      maxServerErrors: 0,
      maxUnexpectedClientErrors: 0,
      targetConcurrentUsers: 0
    })
  }
});

export const MODE = String(process.env.MODE || 'mixed').trim().toLowerCase();

/**
 * The server flags that change what this run measures.
 *
 * A table of numbers without the configuration behind it is a rumour: the same mix on the same box
 * gave 584 rps with the money flags off and a different answer with them on, and the two diagnostic
 * flags differ from each other by more than the money flags gain. Every flag the register lists as
 * one to turn on is here, including the boot-time one, because a result file that leaves any of them
 * out cannot be reproduced from itself. These are read from the
 * client's own environment, which is the environment `run.sh` starts the server with; if you start
 * the server by hand, export the same values here or the result file will name a configuration that
 * was not the one measured.
 */
export const TRACKED_FLAGS = Object.freeze([
  'LEADERBOARD_SNAPSHOT_ENABLED',
  'LEADERBOARD_SNAPSHOT_INTERVAL_MS',
  'MONEY_ACCOUNT_READONLY',
  'MONEY_BATCHED_GIFT_READS',
  'TREASURY_CREDIT_LAST',
  'PLATFORM_REVENUE_SNAPSHOT_ENABLED',
  'LEDGER_RETRY_LOCK_TIMEOUT',
  'MONEY_READ_NO_LOCK',
  'PG_INSTRUMENTATION_ENABLED',
  'OBSERVABILITY_EXTRAS_ENABLED',
  'BOOT_EXIT_ON_STORE_FAILURE',
  'MATCH_POLL_BACKOFF_ENABLED',
  // Registered on the launch page on 19 December: matching quality changes who the queue pairs, so a
  // run that does not record it cannot say which matching rules produced the mix it measured.
  'MATCH_QUALITY_ENABLED',
  'MATCH_AGING_RELAX_AFTER_MS',
  'PG_POOL_MAX',
  'PG_STATEMENT_TIMEOUT_MS',
  'PG_LOCK_TIMEOUT_MS',
  'GATE_CACHE_TTL_MS',
  'RATE_LIMIT_PER_IP_AUTH_PER_MINUTE',
  // Registered on the launch page on 19 December; a run that does not record it cannot say whether
  // the pushes it triggered were sent inside the request or behind it.
  'PUSH_ASYNC_SEND_ENABLED'
]);

/** The tracked flags as they stand in `env`, with anything unset named as unset rather than dropped. */
export function readFlagConfig(env = process.env) {
  const out = {};
  for (const name of TRACKED_FLAGS) {
    const raw = env?.[name];
    out[name] = raw === undefined || String(raw).trim() === '' ? null : String(raw).trim();
  }
  if (env?.LOAD_FLAG_CONFIG) out.NOTE = String(env.LOAD_FLAG_CONFIG);
  return out;
}

/** One line, so every table printed in this run sits under the configuration it was measured with. */
export function formatFlagConfig(config) {
  const parts = Object.entries(config || {}).map(([k, v]) => `${k}=${v === null ? '(unset)' : v}`);
  return `configuration: ${parts.join(' ')}`;
}

/**
 * The mix.
 *
 * Weights are shares of requests, derived from how often the app makes each call:
 *
 * - wallet summary 30%: every wallet screen open, and again after each spend (AyerRepositoryWallet).
 * - match poll 20%: GET /api/match/poll every 2s while a user is queued (AyerViewModel.kt:1434),
 *   the most frequent call in the app while it runs.
 * - leaderboard 10%: GET /api/ranks/leaderboard on the leaderboard screen (page size 20). The
 *   December test called /api/ranks/me instead and never this one - the endpoint the audit found
 *   answering 500 under load. This is the correction that matters most.
 * - gift feed 10%: GET /api/gifts/feed, public, on the home and stream screens.
 * - gift catalog 5%: GET /api/gifts, public, on the gift sheet.
 * - badges 5%: GET /api/badges/me, on the profile screen.
 * - public profile 5%: GET /api/users/{uid}/public, every time someone opens another user's card.
 * - config flags 3%: GET /api/config/flags, cached on the server; kept small because it is cheap
 *   and a heavier weight would flatter the rps number.
 * - gift send 5%: POST /api/wallet/gift, the money path. Charged, not simulated.
 * - boost purchase 2%: POST /api/wallet/spend with BOOST_PROFILE, the second money path.
 * - stream heartbeat 5%: POST /api/streams/{id}/heartbeat every 3s while a host is live
 *   (StreamHeartbeatPolicy.INTERVAL_MS).
 *
 * Sums to 100.
 */
export const MIX = Object.freeze([
  { id: 'wallet-summary', weight: 30, method: 'GET', auth: 'user', path: () => '/api/wallet/summary?limit=50' },
  { id: 'match-poll', weight: 20, method: 'GET', auth: 'user', path: () => '/api/match/poll' },
  { id: 'ranks-leaderboard', weight: 10, method: 'GET', auth: 'user', path: () => '/api/ranks/leaderboard?limit=20' },
  { id: 'gifts-feed', weight: 10, method: 'GET', auth: 'user', path: () => '/api/gifts/feed?limit=20' },
  { id: 'gifts-catalog', weight: 5, method: 'GET', auth: 'public', path: () => '/api/gifts' },
  { id: 'badges-me', weight: 5, method: 'GET', auth: 'user', path: () => '/api/badges/me' },
  { id: 'public-profile', weight: 5, method: 'GET', auth: 'user', path: (ctx) => `/api/users/${ctx.otherUid()}/public` },
  { id: 'config-flags', weight: 3, method: 'GET', auth: 'user', path: () => '/api/config/flags' },
  { id: 'gift-send', weight: 5, method: 'POST', auth: 'user', money: true, path: () => '/api/wallet/gift' },
  { id: 'boost-purchase', weight: 2, method: 'POST', auth: 'user', money: true, path: () => '/api/wallet/spend' },
  { id: 'stream-heartbeat', weight: 5, method: 'POST', auth: 'host', path: (ctx) => `/api/streams/${ctx.streamId()}/heartbeat` }
]);

/**
 * One money write, to find its ceiling.
 *
 * Gift send is the heaviest charge the app makes: it takes the sender's and the recipient's wallets, the
 * platform treasury row and a ledger entry. The heartbeat stays in because a gift needs a live stream to
 * be attributed to, and without it every gift would be refused as STREAM_NOT_LIVE.
 */
export const GIFT_RAMP_MIX = Object.freeze([
  { id: 'gift-send', weight: 100, method: 'POST', auth: 'user', money: true, path: () => '/api/wallet/gift' },
  { id: 'stream-heartbeat', weight: 10, method: 'POST', auth: 'host', path: (ctx) => `/api/streams/${ctx.streamId()}/heartbeat` }
]);

/**
 * What this run actually drives. Resolved once, after both mixes exist, so `MODE=gift-ramp` selects the
 * gift mix and the gift pass line together and there is no way to get one without the other.
 */
export const ACTIVE_MODE = MODES[MODE] ? MODE : 'mixed';
export const ACTIVE_MIX = ACTIVE_MODE === 'gift-ramp' ? GIFT_RAMP_MIX : MIX;
export const ACTIVE_PASS_LINE = MODES[ACTIVE_MODE].passLine;

/** The two money writes, by their ledger entry type, so the verifier can count what was charged. */
export const MONEY_ENTRY_TYPES = Object.freeze({
  'gift-send': 'GIFT_SENT',
  'boost-purchase': 'BOOST_PROFILE'
});

export function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

/**
 * Turn raw samples into the two things that must not be mixed: what worked, and how fast.
 *
 * `ok` and `expected_refusal` are both correct answers - a boost bought twice is a 409 with
 * BOOST_ALREADY_ACTIVE, and that is the server working. Everything else is a failure and is counted
 * by class, because "5% errors" hides whether they were 500s (the server broke) or 401s (the harness
 * is pointed at the wrong thing).
 */
export function summarize(samples) {
  const byEndpoint = new Map();
  const overall = {
    requests: samples.length,
    ok: 0,
    expectedRefusals: 0,
    serverErrors: 0,
    unexpectedClientErrors: 0,
    timeouts: 0,
    latencies: [],
    refusalCodes: {}
  };
  for (const s of samples) {
    let bucket = byEndpoint.get(s.endpoint);
    if (!bucket) {
      bucket = {
        endpoint: s.endpoint,
        requests: 0,
        ok: 0,
        expectedRefusals: 0,
        serverErrors: 0,
        unexpectedClientErrors: 0,
        timeouts: 0,
        latencies: [],
        sampleErrors: []
      };
      byEndpoint.set(s.endpoint, bucket);
    }
    bucket.requests += 1;
    if (s.kind === 'ok') {
      bucket.ok += 1;
      overall.ok += 1;
      bucket.latencies.push(s.ms);
      overall.latencies.push(s.ms);
    } else if (s.kind === 'expected_refusal') {
      bucket.expectedRefusals += 1;
      overall.expectedRefusals += 1;
      overall.refusalCodes[s.code || String(s.status)] = (overall.refusalCodes[s.code || String(s.status)] || 0) + 1;
      bucket.latencies.push(s.ms);
      overall.latencies.push(s.ms);
    } else if (s.kind === 'timeout') {
      bucket.timeouts += 1;
      overall.timeouts += 1;
    } else if (s.kind === 'server_error') {
      bucket.serverErrors += 1;
      overall.serverErrors += 1;
      if (bucket.sampleErrors.length < 3) bucket.sampleErrors.push({ status: s.status, body: s.body });
    } else {
      bucket.unexpectedClientErrors += 1;
      overall.unexpectedClientErrors += 1;
      if (bucket.sampleErrors.length < 3) bucket.sampleErrors.push({ status: s.status, body: s.body });
    }
  }
  const endpoints = [...byEndpoint.values()].map((b) => {
    const sorted = b.latencies.slice().sort((a, b2) => a - b2);
    return {
      endpoint: b.endpoint,
      requests: b.requests,
      ok: b.ok,
      expectedRefusals: b.expectedRefusals,
      serverErrors: b.serverErrors,
      unexpectedClientErrors: b.unexpectedClientErrors,
      timeouts: b.timeouts,
      p50: percentile(sorted, 50),
      p95: percentile(sorted, 95),
      p99: percentile(sorted, 99),
      max: sorted.length ? sorted[sorted.length - 1] : null,
      sampleErrors: b.sampleErrors
    };
  });
  const sortedOverall = overall.latencies.slice().sort((a, b) => a - b);
  return {
    requests: samples.length,
    ok: overall.ok,
    expectedRefusals: overall.expectedRefusals,
    serverErrors: overall.serverErrors,
    unexpectedClientErrors: overall.unexpectedClientErrors,
    timeouts: overall.timeouts,
    refusalCodes: overall.refusalCodes,
    p50: percentile(sortedOverall, 50),
    p95: percentile(sortedOverall, 95),
    p99: percentile(sortedOverall, 99),
    max: sortedOverall.length ? sortedOverall[sortedOverall.length - 1] : null,
    endpoints
  };
}

/**
 * The verdict. Correctness first: a run with failures is a failed run whatever its rps, and the
 * caller prints the failures before the throughput so the two cannot be read apart.
 */
export function verdictFor({ summary, rps, passLine = PASS_LINE }) {
  const failures = [];
  if (summary.serverErrors > passLine.maxServerErrors) {
    failures.push(`${summary.serverErrors} server errors (5xx)`);
  }
  if (summary.unexpectedClientErrors > passLine.maxUnexpectedClientErrors) {
    failures.push(`${summary.unexpectedClientErrors} unexpected client errors (4xx)`);
  }
  if (summary.timeouts > 0) {
    failures.push(`${summary.timeouts} requests timed out`);
  }
  if (failures.length > 0) {
    return { pass: false, class: 'correctness', failures, rpsIsCapacity: false };
  }
  const capacity = [];
  if (rps < passLine.minRps) capacity.push(`throughput ${rps.toFixed(1)} rps is below ${passLine.minRps}`);
  if (summary.p95 !== null && summary.p95 > passLine.maxP95Ms) {
    capacity.push(`p95 ${Math.round(summary.p95)}ms is above ${passLine.maxP95Ms}ms`);
  }
  if (summary.p99 !== null && summary.p99 > passLine.maxP99Ms) {
    capacity.push(`p99 ${Math.round(summary.p99)}ms is above ${passLine.maxP99Ms}ms`);
  }
  if (capacity.length > 0) {
    return { pass: false, class: 'capacity', failures: capacity, rpsIsCapacity: true };
  }
  return { pass: true, class: 'pass', failures: [], rpsIsCapacity: true };
}

function pickWeighted(mix, r) {
  const total = mix.reduce((sum, e) => sum + e.weight, 0);
  let target = r * total;
  for (const entry of mix) {
    target -= entry.weight;
    if (target <= 0) return entry;
  }
  return mix[mix.length - 1];
}

async function apiRequest({ baseUrl, spec, path, token, body, timeoutMs }) {
  const started = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}${path}`, {
      method: spec.method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'content-type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal
    });
    const text = await res.text();
    const ms = performance.now() - started;
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, json, text, ms };
  } catch (err) {
    const ms = performance.now() - started;
    const aborted = err?.name === 'AbortError';
    return { status: 0, json: null, text: aborted ? 'request timed out' : String(err?.message || err), ms, aborted };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What a response means.
 *
 * A status is not enough: 409 on the boost path is the server refusing to sell a second boost, and
 * 402 is a real answer too. Each is named here rather than waved through, so a new refusal that
 * nobody expected shows up as an unexpected client error instead of hiding in the error rate.
 */
export function classify(result, spec) {
  if (result.status === 0) return { kind: 'timeout', code: 'TIMEOUT' };
  const code = result.json?.error || result.json?.code || null;
  if (result.status >= 500) return { kind: 'server_error', code };
  if (spec.id === 'boost-purchase' && result.status === 409 && code === 'BOOST_ALREADY_ACTIVE') {
    return { kind: 'expected_refusal', code };
  }
  if (result.status === 200 || result.status === 201) return { kind: 'ok', code };
  return { kind: 'unexpected_client_error', code };
}

/**
 * Where the requests go. `BASE_URLS` is a comma-separated list of server processes; `BASE_URL` is the
 * single-process form, and it is what every run before this one used. With `BASE_URLS` unset there is
 * exactly one URL in the list, so a run without it dispatches every request to one server, which is
 * what it has always done.
 */
export function resolveBaseUrls(env = process.env) {
  return String(env?.BASE_URLS || env?.BASE_URL || 'http://127.0.0.1:8480')
    .split(',')
    .map((u) => u.trim().replace(/\/$/, ''))
    .filter(Boolean);
}

/**
 * How many requests each base URL answered. A multi-process run is only a multi-process run if both
 * processes served something, so the number is recorded rather than assumed.
 */
const baseHits = new Map();

async function openStreams({ baseUrls, count, accounts }) {
  const streams = [];
  for (let i = 0; i < count; i += 1) {
    const hostUid = accounts[i % accounts.length];
    const res = await apiRequest({
      baseUrl: baseUrls[i % baseUrls.length],
      spec: { method: 'POST' },
      path: '/api/streams',
      token: `dev:${hostUid}`,
      body: { title: `load room ${i}`, category: 'تعارف وسوالف', hostName: `Load User ${hostUid.slice(-6)}` },
      timeoutMs: 10000
    });
    const streamId = res.json?.stream?.id || res.json?.id || null;
    if (res.status === 201 && streamId) {
      // The room lives in the process that created it: the realtime engine keeps it in memory, so a
      // beat sent to another process answers STREAM_NOT_FOUND. Pin each room to its own process, and
      // say so plainly - a deployment with more than one process needs shared room state, and this
      // pinning is the harness working around that rather than hiding it.
      streams.push({ streamId, hostUid, baseUrl: baseUrls[i % baseUrls.length] });
    } else {
      console.error(
        `could not open a broadcast for ${hostUid}: ${res.status} ${String(res.text).slice(0, 200)}`
      );
    }
  }
  return streams;
}

async function runLevel({ baseUrls, level, durationMs, accounts, streams, timeoutMs, money }) {
  const samples = [];
  // Round-robin per request, not per worker: each worker's requests land on every process, so a
  // process that stalls shows up as latency on its share of every worker's requests instead of
  // hiding behind the one worker that happens to own it.
  let baseCursor = 0;
  const nextBase = () => baseUrls[baseCursor++ % baseUrls.length];
  const endsAt = Date.now() + durationMs;
  let accountCursor = 0;
  const nextAccount = () => {
    accountCursor = (accountCursor + 1) % accounts.length;
    return accounts[accountCursor];
  };
  const otherUid = () => {
    const uid = accounts[(accountCursor + 7) % accounts.length];
    return uid === accounts[accountCursor] ? accounts[(accountCursor + 11) % accounts.length] : uid;
  };

  const worker = async (workerIndex) => {
    const rand = seededRandom(0x5eed + workerIndex * 7919);
    let boostKeys = 0;
    while (Date.now() < endsAt) {
      const spec = pickWeighted(ACTIVE_MIX, rand());
      const uid = nextAccount();
      let path;
      let body;
      let token = `dev:${uid}`;
      let pinned = null;
      if (spec.auth === 'host') {
        if (streams.length === 0) continue;
        const room = streams[Math.floor(rand() * streams.length)];
        path = `/api/streams/${room.streamId}/heartbeat`;
        token = `dev:${room.hostUid}`;
        pinned = room.baseUrl; // the room's own process, not round-robin; see openStreams
      } else {
        path = spec.path({ otherUid, streamId: () => streams[0]?.streamId || '' });
      }
      if (spec.id === 'gift-send') {
        body = {
          recipientUid: otherUid(),
          giftId: 'gift_rose',
          giftName: 'Red Rose',
          coinsCost: 5,
          // Unique per request on purpose: a repeated key is a replay, and a load test that replays
          // measures idempotency, not the write path.
          idempotencyKey: `load-${workerIndex}-${boostKeys++}-${Date.now().toString(36)}`
        };
      } else if (spec.id === 'boost-purchase') {
        body = {
          entryType: 'BOOST_PROFILE',
          amount: 100,
          idempotencyKey: `load-boost-${workerIndex}-${boostKeys++}-${Date.now().toString(36)}`
        };
      }
      const target = pinned || nextBase();
      baseHits.set(target, (baseHits.get(target) || 0) + 1);
      const result = await apiRequest({ baseUrl: target, spec, path, token, body, timeoutMs });
      const { kind, code } = classify(result, spec);
      // A charge is counted from the response that said it happened, and the ledger is checked
      // against this number afterwards. Counting here rather than in the level summary means the
      // warmup is included: a warmup charge is a real row in the ledger, and leaving it out would
      // make every run look like it had charged one more time than it did.
      if (kind === 'ok' && spec.money) {
        const entryType = MONEY_ENTRY_TYPES[spec.id];
        if (entryType) money[entryType] = (money[entryType] || 0) + 1;
      }
      samples.push({
        endpoint: spec.id,
        status: result.status,
        kind,
        code,
        ms: result.ms,
        body: kind === 'server_error' || kind === 'unexpected_client_error' ? String(result.text).slice(0, 300) : null
      });
    }
  };

  await Promise.all(Array.from({ length: level }, (_, i) => worker(i)));
  return samples;
}

function printLevel({ level, durationS, summary, rps, verdict, passLine }) {
  const lines = [];
  lines.push('');
  lines.push(`==== ${level} concurrent, ${durationS}s ====`);
  lines.push('');
  lines.push('CORRECTNESS');
  lines.push(`  server errors (5xx)        ${summary.serverErrors}`);
  lines.push(`  unexpected client errors   ${summary.unexpectedClientErrors}`);
  lines.push(`  timeouts                   ${summary.timeouts}`);
  lines.push(`  expected refusals          ${summary.expectedRefusals}${Object.keys(summary.refusalCodes).length ? ` (${Object.entries(summary.refusalCodes).map(([k, v]) => `${k}: ${v}`).join(', ')})` : ''}`);
  lines.push(`  requests answered correctly ${summary.ok + summary.expectedRefusals} of ${summary.requests}`);
  const failing = summary.endpoints.filter((e) => e.serverErrors + e.unexpectedClientErrors + e.timeouts > 0);
  if (failing.length > 0) {
    lines.push('');
    lines.push('  FAILING ENDPOINTS');
    for (const e of failing.sort((a, b) => b.serverErrors + b.unexpectedClientErrors + b.timeouts - (a.serverErrors + a.unexpectedClientErrors + a.timeouts))) {
      lines.push(`    ${e.endpoint}: ${e.serverErrors} x 5xx, ${e.unexpectedClientErrors} x unexpected 4xx, ${e.timeouts} x timeout, of ${e.requests}`);
      for (const sample of e.sampleErrors) {
        lines.push(`      sample ${sample.status}: ${String(sample.body).replace(/\s+/g, ' ').slice(0, 220)}`);
      }
    }
  }
  lines.push('');
  lines.push('THROUGHPUT');
  lines.push(`  ${rps.toFixed(1)} rps   p50 ${summary.p50 === null ? '-' : Math.round(summary.p50) + 'ms'}   p95 ${summary.p95 === null ? '-' : Math.round(summary.p95) + 'ms'}   p99 ${summary.p99 === null ? '-' : Math.round(summary.p99) + 'ms'}   max ${summary.max === null ? '-' : Math.round(summary.max) + 'ms'}`);
  lines.push('');
  lines.push('PER ENDPOINT (slowest p95 first)');
  const sorted = summary.endpoints.slice().sort((a, b) => (b.p95 || 0) - (a.p95 || 0));
  for (const e of sorted) {
    const bad = e.serverErrors + e.unexpectedClientErrors + e.timeouts;
    lines.push(
      `  ${e.endpoint.padEnd(18)} n=${String(e.requests).padStart(6)}  p50=${String(e.p50 === null ? '-' : Math.round(e.p50)).padStart(5)}ms  p95=${String(e.p95 === null ? '-' : Math.round(e.p95)).padStart(5)}ms  p99=${String(e.p99 === null ? '-' : Math.round(e.p99)).padStart(5)}ms  ${bad > 0 ? `FAILED ${bad}` : 'ok'}`
    );
  }
  lines.push('');
  if (verdict.pass) {
    lines.push(`VERDICT: PASS at ${level} concurrent (rps >= ${passLine.minRps}, p95 <= ${passLine.maxP95Ms}ms, p99 <= ${passLine.maxP99Ms}ms, no failed requests)`);
  } else if (verdict.class === 'correctness') {
    lines.push(`VERDICT: FAIL (correctness) - ${verdict.failures.join('; ')}`);
    lines.push('The throughput line above is NOT a capacity number. A run that fails requests measures how');
    lines.push('fast the server says no; it says nothing about how much it can serve.');
  } else {
    lines.push(`VERDICT: FAIL (capacity) - ${verdict.failures.join('; ')}`);
    lines.push('Every request was answered correctly, so this is a ceiling, not a defect: read the level and');
    lines.push('the percentiles together before quoting either.');
  }
  if (level < passLine.targetConcurrentUsers) {
    lines.push('');
    lines.push(`NOTE: this level is below the ${passLine.targetConcurrentUsers}-user target. A pass here does not cover that target.`);
  }
  lines.push('');
  console.log(lines.join('\n'));
}

async function main() {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf('--out');
  const outPath = outIndex >= 0 ? args[outIndex + 1] : null;

  // One URL measures one process. A comma-separated list spreads the same workers across several
  // server processes, which is the only way to ask whether a second process adds throughput: the
  // client stays one process, so its own CPU is the same as in the single-process run it is
  // compared against.
  const baseUrls = resolveBaseUrls();
  const baseUrl = baseUrls.join(',');
  const levels = (process.env.LEVELS || '50')
    .split(',')
    .map((n) => Math.max(1, parseInt(n, 10)))
    .filter((n) => Number.isFinite(n));
  const durationS = Math.max(1, parseInt(process.env.DURATION_S || '10', 10));
  const warmupS = Math.max(0, parseInt(process.env.WARMUP_S || '3', 10));
  const accountCount = Math.max(1, parseInt(process.env.LOAD_ACCOUNTS || '2000', 10));
  const timeoutMs = Math.max(1000, parseInt(process.env.REQUEST_TIMEOUT_MS || '10000', 10));

  // A loopback load test sends every request from one IP, so the per-IP limiter would answer 429 for
  // almost everything and the run would measure the limiter. run.sh raises that one limiter and says
  // so; if it is still low, say it here too rather than reporting a mystery 429 rate.
  for (const url of baseUrls) {
    const health = await apiRequest({ baseUrl: url, spec: { method: 'GET' }, path: '/live', timeoutMs: 5000 });
    if (health.status !== 200) {
      console.error(`No server at ${url}/live (status ${health.status}). Start it first (run.sh does).`);
      process.exitCode = 2;
      return;
    }
  }

  const accounts = Array.from({ length: accountCount }, (_, i) => seedUid(i + 1));
  const streamCount = Math.max(1, Math.min(parseInt(process.env.LOAD_STREAMS || String(Math.min(levels[0], 25)), 10), accounts.length));
  const streams = await openStreams({ baseUrls, count: streamCount, accounts });
  if (streams.length === 0) {
    console.error('Could not open any broadcast room, so the heartbeat path would be skipped.');
    process.exitCode = 2;
    return;
  }
  const flagConfig = readFlagConfig();
  console.log(formatFlagConfig(flagConfig));
  console.log(`${streams.length} broadcast rooms open for the heartbeat path`);

  const levelsOut = [];
  // The verifier's window covers the warmup too, because the warmup writes to the same ledger. What
  // the warmup does not do is appear in the reported levels.
  const runStartedAtMs = Date.now();
  const money = {};
  for (const [index, level] of levels.entries()) {
    if (index === 0 && warmupS > 0) {
      console.log(`warmup: ${warmupS}s at ${level} concurrent (not reported)`);
      await runLevel({ baseUrls, level, durationMs: warmupS * 1000, accounts, streams, timeoutMs, money });
    }
    const started = Date.now();
    const samples = await runLevel({ baseUrls, level, durationMs: durationS * 1000, accounts, streams, timeoutMs, money });
    const elapsedS = (Date.now() - started) / 1000;
    const summary = summarize(samples);
    // Every request that came back counts, including the ones that came back wrong: rps is a measure
    // of what the server did, and hiding failures from it would make a broken endpoint look fast.
    const rps = (summary.ok + summary.expectedRefusals + summary.serverErrors + summary.unexpectedClientErrors) / elapsedS;
    const verdict = verdictFor({ summary, rps, passLine: ACTIVE_PASS_LINE });
    printLevel({ level, durationS, summary, rps, verdict, passLine: ACTIVE_PASS_LINE });
    levelsOut.push({ level, durationS: elapsedS, rps, summary, verdict });
  }
  const runEndedAtMs = Date.now();

  // A multi-process run is only multi-process if every process served something. Printed rather than
  // left in the result file, because the reader of the table is the person who needs to see it.
  if (baseUrls.length > 1) {
    const served = baseUrls.map((u) => `${u}=${baseHits.get(u) || 0}`).join('  ');
    console.log(`requests per process: ${served}`);
    const cold = baseUrls.filter((u) => !baseHits.get(u));
    if (cold.length) console.log(`WARNING: these processes answered nothing: ${cold.join(', ')}`);
  }

  const result = {
    baseUrl,
    baseUrls,
    baseRequests: Object.fromEntries(baseHits),
    // The configuration the numbers belong to. Read from this process's environment, which run.sh
    // sets for the server as well; see TRACKED_FLAGS.
    serverFlags: flagConfig,
    passLine: ACTIVE_PASS_LINE,
    mode: ACTIVE_MODE,
    mix: ACTIVE_MIX.map((m) => ({ id: m.id, weight: m.weight, method: m.method, path: m.path({ otherUid: () => ':uid', streamId: () => ':streamId' }) })),
    accounts: accountCount,
    streams: streams.length,
    runStartedAtMs,
    runEndedAtMs,
    moneyCharges: money,
    levels: levelsOut
  };
  if (outPath) {
    writeFileSync(outPath, JSON.stringify(result, null, 2));
    console.log(`result written to ${outPath}`);
  }
  const anyFail = levelsOut.some((l) => !l.verdict.pass);
  process.exitCode = anyFail ? 1 : 0;
}

if (process.argv[1] && process.argv[1].endsWith('mixed-load.mjs')) {
  main().catch((err) => {
    console.error(err?.stack || err?.message || String(err));
    process.exitCode = 1;
  });
}
