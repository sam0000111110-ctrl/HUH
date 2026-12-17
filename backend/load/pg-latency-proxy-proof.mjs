#!/usr/bin/env node
/**
 * Proves `pg-latency-proxy.mjs` adds delay per round trip and not per byte.
 *
 * It sends the same 20 small statements sequentially through the direct connection and through the
 * proxy at 1 ms and 5 ms, and prints the measured cost of one statement at each setting. The expected
 * result is that one statement costs about delayMs more through the proxy, whatever the statement is,
 * because the delay is applied once per chunk.
 *
 * Usage: node backend/load/pg-latency-proxy-proof.mjs --url postgres://postgres@127.0.0.1:5433/postgres
 * (it starts its own proxies on 6544 and 6545, so it needs no setup beyond a database)
 */
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const url = new URL(arg('url', 'postgres://postgres@127.0.0.1:5432/postgres'));
const rounds = Number(arg('rounds', 20));

async function timeStatements(port, delayMs) {
  const client = new pg.Client({
    host: url.hostname,
    port,
    user: decodeURIComponent(url.username) || 'postgres',
    password: decodeURIComponent(url.password) || undefined,
    database: url.pathname.replace(/^\//, '') || 'postgres'
  });
  await client.connect();
  await client.query('SELECT 1'); // warm the connection, not counted
  const started = process.hrtime.bigint();
  for (let i = 0; i < rounds; i += 1) await client.query('SELECT 1');
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  await client.end();
  return { totalMs: ms, perStatementMs: ms / rounds, delayMs };
}

async function withProxy(delayMs, port) {
  const child = spawn(process.execPath, [new URL('./pg-latency-proxy.mjs', import.meta.url).pathname,
    '--listen', String(port), '--upstream', String(url.port || 5432), '--upstream-host', url.hostname,
    '--delay-ms', String(delayMs), '--quiet'], { stdio: 'ignore' });
  await sleep(250);
  return child;
}

const direct = await timeStatements(Number(url.port || 5432), 0);
const results = [direct];
for (const [delayMs, port] of [[1, 6544], [5, 6545]]) {
  const proxy = await withProxy(delayMs, port);
  try {
    results.push(await timeStatements(port, delayMs));
  } finally {
    proxy.kill();
  }
}

for (const r of results) {
  const label = r.delayMs === 0 ? 'direct' : `proxy +${r.delayMs}ms`;
  console.log(`${label.padEnd(12)} per statement ${r.perStatementMs.toFixed(3)} ms  (${rounds} statements in ${r.totalMs.toFixed(0)} ms)`);
}
for (const r of results.slice(1)) {
  console.log(`added by ${r.delayMs}ms: ${(r.perStatementMs - direct.perStatementMs).toFixed(3)} ms per statement`);
}
