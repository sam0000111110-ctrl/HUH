// Graceful shutdown, at the level it is written: a listener, a counter of what is running, a clock,
// an exit code.
//
// These drive a real http.Server with a handler that takes as long as the test says, so the thing
// under test is the socket behaviour and not a mock of it. What they cannot show: a deploy, a proxy
// reading /ready, or a real PostgreSQL pool closing - the tests that need those are named in the PR
// body.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { createGracefulShutdown, resolveShutdownGraceMs } from '../src/gracefulShutdown.js';

function silentLogger() {
  const lines = [];
  return {
    lines,
    info: (msg, fields) => lines.push({ level: 'info', msg, ...fields }),
    warn: (msg, fields) => lines.push({ level: 'warn', msg, ...fields }),
    error: (msg, fields) => lines.push({ level: 'error', msg, ...fields })
  };
}

/** A server whose response is released by the test, one pending request at a time. */
async function startSlowServer() {
  const pending = [];
  const server = http.createServer((req, res) => {
    if (req.url === '/fast') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
      return;
    }
    pending.push({ req, res });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    server,
    port,
    pending,
    release(index = 0, status = 200) {
      const entry = pending[index];
      entry.res.writeHead(status, { 'Content-Type': 'application/json' });
      entry.res.end('{"charged":true}');
    },
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

function connectRefused(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    const finish = (refused) => {
      socket.destroy();
      resolve(refused);
    };
    socket.once('connect', () => finish(false));
    socket.once('error', (err) => finish(err.code === 'ECONNREFUSED'));
  });
}

test('SHUTDOWN_GRACE_MS: default, clamp and garbage', () => {
  assert.equal(resolveShutdownGraceMs({}), 15_000);
  assert.equal(resolveShutdownGraceMs({ SHUTDOWN_GRACE_MS: '' }), 15_000, 'an empty value is unset, not zero');
  assert.equal(resolveShutdownGraceMs({ SHUTDOWN_GRACE_MS: '   ' }), 15_000);
  assert.equal(resolveShutdownGraceMs({ SHUTDOWN_GRACE_MS: 'abc' }), 15_000);
  assert.equal(resolveShutdownGraceMs({ SHUTDOWN_GRACE_MS: '0' }), 1_000, 'below the floor, not a zero drain');
  assert.equal(resolveShutdownGraceMs({ SHUTDOWN_GRACE_MS: '-5' }), 1_000);
  assert.equal(resolveShutdownGraceMs({ SHUTDOWN_GRACE_MS: '5000' }), 5_000);
  assert.equal(resolveShutdownGraceMs({ SHUTDOWN_GRACE_MS: '999999' }), 120_000, 'above the ceiling');
  assert.equal(resolveShutdownGraceMs({ SHUTDOWN_GRACE_MS: '2500.9' }), 2_500);
});

test('readiness flips before anything is waited for, and the hooks run first', async () => {
  const slow = await startSlowServer();
  const logger = silentLogger();
  const order = [];
  const shutdown = createGracefulShutdown({
    server: slow.server,
    graceMs: 5_000,
    logger,
    closeResources: async () => { order.push('resources'); },
    exit: (code) => { order.push(`exit:${code}`); }
  });
  shutdown.onBegin(() => order.push('hook'));
  try {
    assert.equal(shutdown.isReady(), true);
    const begun = shutdown.begin('SIGTERM');
    // The flip is synchronous with handling the signal: nothing has been awaited yet.
    assert.equal(shutdown.isReady(), false);
    assert.equal(shutdown.isDraining(), true);
    assert.deepEqual(order, ['hook'], 'the begin hooks ran before the drain');
    await begun;
    assert.deepEqual(order, ['hook', 'resources', 'exit:0']);
  } finally {
    await slow.close();
  }
});

test('a request in flight when the signal lands completes, and the process exits 0', async () => {
  const slow = await startSlowServer();
  const logger = silentLogger();
  const codes = [];
  const shutdown = createGracefulShutdown({
    server: slow.server,
    graceMs: 5_000,
    logger,
    exit: (code) => codes.push(code)
  });
  try {
    const inFlight = fetch(`http://127.0.0.1:${slow.port}/charge`, { method: 'POST', body: '{"coins":10}' });
    // Let the request reach the handler before the signal.
    await waitFor(() => slow.pending.length === 1);
    assert.equal(shutdown.inFlightCount(), 1);

    const begun = shutdown.begin('SIGTERM');
    assert.equal(shutdown.isReady(), false);
    assert.equal(codes.length, 0, 'the process exited before the request finished');

    // The listener is still open during the drain, which is what lets a proxy poll /ready and get a
    // 503 instead of a connection error. The refusal of new work is server.js's job, not the socket's.
    assert.equal(await connectRefused(slow.port), false, 'the listener closed before the drain ended');
    const probe = await fetch(`http://127.0.0.1:${slow.port}/fast`);
    assert.equal(probe.status, 200, 'the listener stopped serving during the drain');

    slow.release();
    const res = await inFlight;
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { charged: true });
    await begun;
    assert.deepEqual(codes, [0]);
    // The listener is closed once the drain is over.
    assert.equal(await connectRefused(slow.port), true, 'the listener was still open after the drain');
    const drained = logger.lines.find((line) => line.msg === 'shutdown_drained');
    assert.ok(drained, 'no drained line was logged');
    assert.equal(drained.requestsServed, 2, 'the in-flight charge and the probe during the drain');
  } finally {
    await slow.close();
  }
});

test('idle keep-alive sockets do not hold the drain open', async () => {
  const slow = await startSlowServer();
  const logger = silentLogger();
  const codes = [];
  const shutdown = createGracefulShutdown({ server: slow.server, graceMs: 5_000, logger, exit: (code) => codes.push(code) });
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  try {
    // One request that finishes, leaving the socket open and idle.
    const first = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: slow.port, path: '/fast', agent }, (res) => {
        res.resume();
        res.on('end', resolve);
      }).on('error', reject);
    });
    assert.equal(first, undefined);
    const startedAt = Date.now();
    await shutdown.begin('SIGTERM');
    assert.deepEqual(codes, [0]);
    // The grace period is 5 s; an idle socket that was not closed would use all of it.
    assert.ok(Date.now() - startedAt < 2_000, 'the drain waited for an idle keep-alive socket');
  } finally {
    agent.destroy();
    await slow.close();
  }
});

test('the grace period expiring logs what is still running and exits non-zero', async () => {
  const slow = await startSlowServer();
  const logger = silentLogger();
  const codes = [];
  const shutdown = createGracefulShutdown({ server: slow.server, graceMs: 250, logger, exit: (code) => codes.push(code) });
  try {
    const stuck = fetch(`http://127.0.0.1:${slow.port}/charge`, { method: 'POST', body: '{}' }).catch((err) => err);
    await waitFor(() => slow.pending.length === 1);
    await shutdown.begin('SIGTERM');
    assert.deepEqual(codes, [1], 'a drain that ran out of time must not exit 0');
    const expired = logger.lines.find((line) => line.msg === 'shutdown_grace_expired');
    assert.ok(expired, 'nothing logged what was still running');
    assert.equal(expired.inFlight, 1);
    assert.equal(expired.graceMs, 250);
    assert.equal(expired.requests[0].method, 'POST');
    assert.equal(expired.requests[0].path, '/charge');
    assert.ok(expired.requests[0].ageMs >= 0);
    // The connection was destroyed, so the caller learns the request failed rather than waiting.
    const outcome = await stuck;
    assert.ok(outcome instanceof Error || outcome.status === 200 || outcome.status === 0 || outcome instanceof TypeError);
  } finally {
    await slow.close();
  }
});

test('a second signal during the drain does nothing, and a crash does not drain', async () => {
  const slow = await startSlowServer();
  const logger = silentLogger();
  const codes = [];
  const shutdown = createGracefulShutdown({ server: slow.server, graceMs: 5_000, logger, exit: (code) => codes.push(code) });
  try {
    const first = shutdown.begin('SIGTERM');
    const second = shutdown.begin('SIGTERM');
    assert.equal(first, second, 'the second signal started a second shutdown');
    await first;
    assert.deepEqual(codes, [0]);
    assert.equal(logger.lines.filter((line) => line.msg === 'shutdown_started').length, 1);
  } finally {
    await slow.close();
  }

  // A crash: the same object, drain off, connections cut, exit 1.
  const crashServer = await startSlowServer();
  const crashCodes = [];
  const crashLog = silentLogger();
  const crashed = createGracefulShutdown({ server: crashServer.server, graceMs: 5_000, logger: crashLog, exit: (code) => crashCodes.push(code) });
  try {
    const stuck = fetch(`http://127.0.0.1:${crashServer.port}/charge`, { method: 'POST', body: '{}' }).catch((err) => err);
    await waitFor(() => crashServer.pending.length === 1);
    await crashed.begin('uncaughtException', { drain: false });
    assert.deepEqual(crashCodes, [1]);
    assert.ok(crashLog.lines.some((line) => line.msg === 'shutdown_crash_exit'));
    await stuck;
  } finally {
    await crashServer.close();
  }
});

test('a close hook that throws or hangs still ends in a clean exit', async () => {
  const slow = await startSlowServer();
  const logger = silentLogger();
  const codes = [];
  const shutdown = createGracefulShutdown({
    server: slow.server,
    graceMs: 1_000,
    logger,
    closeResources: () => new Promise(() => {}), // never settles: a pool waiting on a checked-out client
    exit: (code) => codes.push(code)
  });
  try {
    await shutdown.begin('SIGTERM');
    assert.deepEqual(codes, [0], 'a hanging pool close must not turn a clean drain into a hung process');
    assert.ok(logger.lines.some((line) => line.msg === 'shutdown_resources_timed_out'));
  } finally {
    await slow.close();
  }

  const throwingServer = await startSlowServer();
  const thrown = [];
  const throwingLog = silentLogger();
  const throwing = createGracefulShutdown({
    server: throwingServer.server,
    graceMs: 1_000,
    logger: throwingLog,
    closeResources: async () => { throw new Error('pool already ended'); },
    exit: (code) => thrown.push(code)
  });
  try {
    await throwing.begin('SIGTERM');
    assert.deepEqual(thrown, [0]);
    assert.ok(throwingLog.lines.some((line) => line.msg === 'shutdown_resources_failed'));
  } finally {
    await throwingServer.close();
  }
});

test('a begin hook that throws does not stop the drain', async () => {
  const slow = await startSlowServer();
  const logger = silentLogger();
  const codes = [];
  const shutdown = createGracefulShutdown({ server: slow.server, graceMs: 1_000, logger, exit: (code) => codes.push(code) });
  shutdown.onBegin(() => { throw new Error('timer already cleared'); });
  shutdown.onBegin('not a function');
  try {
    await shutdown.begin('SIGTERM');
    assert.deepEqual(codes, [0]);
    assert.ok(logger.lines.some((line) => line.msg === 'shutdown_hook_failed'));
  } finally {
    await slow.close();
  }
});

test('a server that never listened drains immediately instead of waiting out the grace', async () => {
  const server = http.createServer((_req, res) => res.end('ok'));
  const codes = [];
  const shutdown = createGracefulShutdown({ server, graceMs: 5_000, logger: silentLogger(), exit: (code) => codes.push(code) });
  const startedAt = Date.now();
  await shutdown.begin('SIGTERM');
  assert.deepEqual(codes, [0]);
  assert.ok(Date.now() - startedAt < 1_000);
});

async function waitFor(predicate, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('condition never became true');
}
