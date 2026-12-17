#!/usr/bin/env node
/**
 * A latency simulator for measurement, not part of the server.
 *
 * The production database is on its own host, so every round trip a request makes costs a network
 * round trip that a same-machine test never pays. This proxy sits between the backend and Postgres and
 * holds each chunk it receives from the client for a fixed number of milliseconds before forwarding it,
 * so one statement costs one delay and a request that makes 32 statements costs 32 delays. It delays
 * per chunk, never per byte, so it models latency and not bandwidth.
 *
 * Usage:
 *   node backend/load/pg-latency-proxy.mjs --listen 6543 --upstream 5433 --delay-ms 5
 *   DATABASE_URL=postgres://postgres@127.0.0.1:6543/postgres backend/load/run.sh
 *
 * Prove it before trusting it: the same statement repeated N times should cost N x delay-ms more
 * through the proxy than without it (backend/load/pg-latency-proxy-proof.mjs does exactly that).
 *
 * Not in the server's path, not imported by anything under src/, and it never runs in CI.
 */
import net from 'node:net';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const listenPort = Number(arg('listen', 6543));
const upstreamPort = Number(arg('upstream', 5432));
const upstreamHost = arg('upstream-host', '127.0.0.1');
const delayMs = Math.max(0, Number(arg('delay-ms', 0)));
const quiet = process.argv.includes('--quiet');

const server = net.createServer((client) => {
  client.setNoDelay(true);
  const upstream = net.connect({ host: upstreamHost, port: upstreamPort }, () => {
    upstream.setNoDelay(true);
  });

  // One delay per chunk the client sends: a query waits delayMs before it reaches Postgres, and its
  // answer comes straight back. That is one added round trip per statement, which is the thing being
  // modelled. Responses are not delayed a second time, or every statement would cost 2 x delay.
  client.on('data', (chunk) => {
    if (delayMs === 0) {
      upstream.write(chunk);
      return;
    }
    setTimeout(() => {
      if (!upstream.destroyed) upstream.write(chunk);
    }, delayMs);
  });
  upstream.on('data', (chunk) => {
    if (!client.destroyed) client.write(chunk);
  });

  const shutdown = () => {
    client.destroy();
    upstream.destroy();
  };
  client.on('error', shutdown);
  upstream.on('error', shutdown);
  client.on('close', shutdown);
  upstream.on('close', shutdown);
});

server.listen(listenPort, '127.0.0.1', () => {
  if (!quiet) {
    console.log(JSON.stringify({ msg: 'pg_latency_proxy', listen: listenPort, upstream: `${upstreamHost}:${upstreamPort}`, delayMs }));
  }
});
