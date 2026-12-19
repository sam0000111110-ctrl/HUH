// The drain, through the real server object and through a real process.
//
// The module's own tests (gracefulShutdown.test.js) prove the socket mechanics against a handler the
// test controls. These two prove the parts that only exist once this server is in the picture: that
// /ready is the endpoint that flips while /live does not, and that a money request already at the
// verification step still answers when SIGTERM arrives - in-process first, then in a spawned
// `node src/server.js`, because the signal handlers live in the entry point and nowhere else.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { seedLedgerAdminRolesSync } from './helpers/ledgerAdminRoles.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.join(here, '..', 'src', 'server.js');

const baseEnv = {
  LIVEKIT_URL: 'wss://test.livekit.local',
  LIVEKIT_API_KEY: 'lk_test_key',
  LIVEKIT_API_SECRET: 'lk-test',
  ANDROID_PACKAGE_NAME: 'com.aistudio.ayer.live'
};

const deviceId = crypto.createHash('sha256').update('ci-device:graceful').digest('hex');

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

/** A server whose Google Play verification waits until the test releases it. */
async function startPurchaseServer({ env = {}, exitCodes = [] } = {}) {
  const reached = deferred();
  const release = deferred();
  const ledger = new MemoryLedgerStore({});
  seedLedgerAdminRolesSync(ledger, { admin_1: 'SUPER_ADMIN' });
  // The money routes require an approved adult profile, so the buyer is one before the purchase.
  await ledger.submitAgeVerification({
    uid: 'uid_buyer',
    displayName: 'B',
    email: 'b@huh.app',
    dob: '1995-05-12',
    acceptedTermsAt: 1000,
    acceptedPrivacyAt: 1000
  });
  await ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: 'uid_buyer', decision: 'APPROVED' });
  const created = createCallServer({
    env: { ...baseEnv, ...env },
    ledger,
    tokenVerifier: async (token) => (token === 'tok' ? { uid: 'uid_buyer', name: 'B', email: 'b@huh.app', isAdmin: false } : null),
    playBillingVerifier: async ({ productId, expectedObfuscatedAccountId }) => {
      reached.resolve();
      await release.promise;
      return {
        orderId: 'GPA.1',
        purchaseState: 0,
        acknowledged: true,
        productId,
        obfuscatedExternalAccountId: expectedObfuscatedAccountId
      };
    },
    shutdownExit: (code) => exitCodes.push(code)
  });
  await new Promise((resolve) => created.server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${created.server.address().port}`;
  return {
    baseUrl,
    shutdown: created.shutdown,
    exitCodes,
    reached: reached.promise,
    release: release.resolve,
    port: created.server.address().port,
    close: () => new Promise((resolve) => created.server.close(resolve))
  };
}

function buy(baseUrl) {
  return fetch(`${baseUrl}/api/billing/verify-play-purchase`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok', 'X-Device-Id': deviceId },
    body: JSON.stringify({ packageName: 'com.aistudio.ayer.live', productId: 'ayer_coins_100', purchaseToken: 'pt_graceful_1' })
  });
}

test('/ready turns 503 when the signal lands, /live does not, and the purchase already verifying still answers', { timeout: 20000 }, async () => {
  const srv = await startPurchaseServer();
  try {
    const readyBefore = await fetch(`${srv.baseUrl}/ready`);
    assert.equal(readyBefore.status, 200);

    const purchase = buy(srv.baseUrl);
    await srv.reached; // the request is now inside the Google Play verification call

    const begun = srv.shutdown.begin('SIGTERM');

    // Before anything is released: readiness must already be the answer a proxy acts on.
    const readyDuring = await fetch(`${srv.baseUrl}/ready`);
    assert.equal(readyDuring.status, 503);
    const body = await readyDuring.json();
    assert.equal(body.status, 'not_ready');
    assert.equal(body.reason, 'shutting_down');
    assert.equal(readyDuring.headers.get('connection'), 'close');

    const liveDuring = await fetch(`${srv.baseUrl}/live`);
    assert.equal(liveDuring.status, 200, '/live answers for a process that is alive and finishing work');
    assert.deepEqual(await liveDuring.json(), { status: 'alive' });

    // New work is refused explicitly while that request is still running: 503 with a retry hint, not
    // a dropped connection, so the app can tell a deploy from an outage.
    const newWork = await fetch(`${srv.baseUrl}/api/wallet/summary`, { headers: { Authorization: 'Bearer tok' } });
    assert.equal(newWork.status, 503);
    assert.equal(newWork.headers.get('retry-after'), '5');
    const refusal = await newWork.json();
    assert.equal(refusal.error, 'SHUTTING_DOWN');

    srv.release();
    const res = await purchase;
    assert.equal(res.status, 200, 'the purchase that was in flight was cut off by the shutdown');
    const credited = await res.json();
    assert.equal(credited.creditedCoins, 110, 'the purchase that was in flight did not reach the ledger');

    await begun;
    assert.deepEqual(exitCodesOf(srv), [0]);
    // The listener is gone once the drain is over.
    assert.equal(await connectRefused(srv.port), true);
  } finally {
    await srv.close();
  }
});

test('a request still verifying when the grace period runs out exits non-zero and is logged', { timeout: 20000 }, async () => {
  const srv = await startPurchaseServer({ env: { SHUTDOWN_GRACE_MS: '1000' } });
  try {
    const purchase = buy(srv.baseUrl).catch((err) => err);
    await srv.reached;
    const startedAt = Date.now();
    await srv.shutdown.begin('SIGTERM');
    const elapsed = Date.now() - startedAt;
    assert.deepEqual(exitCodesOf(srv), [1], 'running out of grace must not look like a clean stop');
    assert.ok(elapsed >= 900 && elapsed < 4000, `the drain did not respect the 1 s grace (${elapsed} ms)`);
    const outcome = await purchase;
    assert.ok(outcome instanceof Error || outcome.status >= 500 || outcome.status === 0,
      'the cut request should not report success');
  } finally {
    await srv.close();
  }
});

function exitCodesOf(srv) {
  // The codes are recorded by the exit seam the server was built with.
  return srv.exitCodes;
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

// ---------------------------------------------------------------------------------------------
// The entry point itself: the signal handlers are in main(), so only a spawned process proves them.
// ---------------------------------------------------------------------------------------------

function spawnServer(extraEnv = {}) {
  const child = spawn(process.execPath, [serverPath], {
    env: {
      ...process.env,
      PORT: '0',
      NODE_ENV: 'development',
      DATA_FILE: '',
      DATABASE_URL: '',
      ALLOW_DEV_AUTH: 'true',
      ...extraEnv
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const state = { stdout: '', stderr: '', port: null, exitCode: null };
  child.stdout.on('data', (d) => {
    state.stdout += String(d);
    const match = /Listening on port (\d+)/.exec(state.stdout);
    if (match) state.port = Number(match[1]);
  });
  child.stderr.on('data', (d) => { state.stderr += String(d); });
  const exited = new Promise((resolve) => child.on('exit', (code) => { state.exitCode = code; resolve(code); }));
  return { child, state, exited };
}

async function waitForPort(spawned, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (spawned.state.exitCode !== null) assert.fail(`the server exited during boot. stderr: ${spawned.state.stderr.slice(-800)}`);
    if (spawned.state.port !== null) {
      try {
        const res = await fetch(`http://127.0.0.1:${spawned.state.port}/live`);
        if (res.ok) return;
      } catch {
        // not listening yet
      }
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`the server never answered /live. stderr: ${spawned.state.stderr.slice(-800)}`);
}

/**
 * A request the server has accepted and is still waiting on: the headers and part of the body are
 * sent, the rest is held until the test says so. That is a real in-flight request - the handler is
 * inside readRawBody - and it is the shape a deploy used to cut.
 */
function openSlowRequest(port, { path: requestPath = '/api/webhooks/livekit' } = {}) {
  const payload = '{"event":"room_finished","room":{"name":"r1"}}';
  const padding = ' '.repeat(120 - payload.length);
  const body = payload + padding;
  const socket = net.connect({ port, host: '127.0.0.1' });
  const chunks = [];
  socket.on('data', (d) => chunks.push(String(d)));
  const connected = new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });
  return {
    socket,
    connected,
    head: `POST ${requestPath} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n`,
    partial: body.slice(0, 10),
    rest: body.slice(10),
    response: () => chunks.join('')
  };
}

test('SIGTERM: /ready is 503 at once, the in-flight request answers, the process exits 0', { timeout: 40000 }, async () => {
  const spawned = spawnServer({ SHUTDOWN_GRACE_MS: '8000' });
  try {
    await waitForPort(spawned);
    const port = spawned.state.port;

    const slow = openSlowRequest(port);
    await slow.connected;
    slow.socket.write(slow.head + slow.partial);
    await new Promise((r) => setTimeout(r, 250)); // the server is now waiting on the body

    const signalledAt = Date.now();
    spawned.child.kill('SIGTERM');

    // Poll readiness the way a proxy would: the answer has to be 503 before the drain finishes.
    let readyStatus = null;
    const readyDeadline = Date.now() + 3000;
    while (Date.now() < readyDeadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/ready`);
        readyStatus = res.status;
        if (readyStatus === 503) break;
      } catch {
        break; // the listener closed before the probe landed, which is the same answer
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(readyStatus, 503, `/ready answered ${readyStatus} after SIGTERM`);
    assert.ok(Date.now() - signalledAt < 2000, 'readiness flipped only after the drain had run');

    const live = await fetch(`http://127.0.0.1:${port}/live`).catch(() => null);
    assert.ok(live && live.status === 200, '/live stopped answering during the drain');

    // Finish the body: the request was accepted before the signal and must still be answered.
    slow.socket.write(slow.rest);
    await new Promise((resolve) => {
      const deadline = Date.now() + 5000;
      const tick = () => {
        if (/^HTTP\/1\.1 \d{3}/.test(slow.response()) || Date.now() > deadline) resolve();
        else setTimeout(tick, 20);
      };
      tick();
    });
    const answer = slow.response();
    assert.match(answer, /^HTTP\/1\.1 503/, `the in-flight request was cut instead of answered: ${JSON.stringify(answer.slice(0, 120))}`);

    const code = await spawned.exited;
    assert.equal(code, 0, `the process exited ${code} after a clean drain. stderr: ${spawned.state.stderr.slice(-500)}`);
    assert.ok(Date.now() - signalledAt < 8000, 'the drain used the whole grace period for one request');
    assert.match(spawned.state.stdout, /"msg":"shutdown_drained"/);
  } finally {
    if (spawned.state.exitCode === null) spawned.child.kill('SIGKILL');
  }
});

test('SIGTERM with a request that never finishes: exit non-zero, and the log names it', { timeout: 40000 }, async () => {
  const spawned = spawnServer({ SHUTDOWN_GRACE_MS: '1000' });
  try {
    await waitForPort(spawned);
    const port = spawned.state.port;
    const slow = openSlowRequest(port);
    await slow.connected;
    slow.socket.write(slow.head + slow.partial);
    await new Promise((r) => setTimeout(r, 250));

    const signalledAt = Date.now();
    spawned.child.kill('SIGTERM');
    const code = await spawned.exited;
    const elapsed = Date.now() - signalledAt;
    assert.equal(code, 1, `a drain that ran out of time exited ${code}`);
    assert.ok(elapsed >= 900 && elapsed < 6000, `the process left after ${elapsed} ms with a 1 s grace`);
    assert.match(spawned.state.stderr, /"msg":"shutdown_grace_expired"/);
    assert.match(spawned.state.stderr, /\/api\/webhooks\/livekit/, 'the log did not name the request that was cut');
    slow.socket.destroy();
  } finally {
    if (spawned.state.exitCode === null) spawned.child.kill('SIGKILL');
  }
});
