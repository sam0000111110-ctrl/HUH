/**
 * PUSH_ASYNC_SEND_ENABLED: the push leaves the request path, and a failure becomes visible.
 *
 * The defect: a push send was awaited inside the API request with a 5 s timeout and every failure was
 * swallowed, so a slow Firebase slowed the request that triggered it and a missed call notification
 * left no trace anywhere. These tests pin both halves of the fix, and pin the flag-off path to what
 * the service did before it.
 *
 * What is proven here is the mechanism, against a stubbed Google. A real FCM send is not exercised
 * (غير متحقق): that needs a device token and the Firebase Admin key.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { createMetrics } from '../src/observability.js';
import { PushService } from '../src/pushService.js';

const FCM_HOST = 'fcm.googleapis.com';
const FIRESTORE_HOST = 'firestore.googleapis.com';

/**
 * The host of a URL, parsed rather than matched as a substring: a substring test on a URL is the
 * "incomplete URL substring sanitization" pattern, and `https://example.com/?fcm.googleapis.com`
 * would satisfy it.
 */
function hostOf(url) {
  try {
    return new URL(String(url)).hostname;
  } catch {
    return '';
  }
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === undefined ? '' : JSON.stringify(body))
  };
}

function stubBridge({ configured = true, projectId = 'huh-2026' } = {}) {
  return {
    isConfigured: () => configured,
    getProjectId: () => projectId,
    getAccessTokenForScope: async (scope) => `access-token:${scope}`
  };
}

/**
 * A Google stand-in whose answers each take `delayMs`, so a test can tell whether the request that
 * caused the push waited for it. `fcmStatuses` is consumed one entry per FCM attempt; the last entry
 * repeats. `deviceToken: null` means the user has no registered phone.
 */
function stubGoogleFetch({ delayMs = 0, fcmStatuses = [200], deviceToken = 'device-token-abc' } = {}) {
  const requests = [];
  let fcmAttempts = 0;
  const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
  const fetchImpl = async (url, options = {}) => {
    requests.push({ url, method: options.method || 'GET' });
    if (delayMs > 0) await sleep(delayMs);
    if (hostOf(url) === FIRESTORE_HOST) {
      if (options.method === 'PATCH') return jsonResponse(200, { name: 'users/x/private_settings/notifications' });
      return jsonResponse(200, { fields: deviceToken ? { fcmToken: { stringValue: deviceToken } } : {} });
    }
    if (hostOf(url) === FCM_HOST) {
      const status = fcmStatuses[Math.min(fcmAttempts, fcmStatuses.length - 1)];
      fcmAttempts += 1;
      if (status !== 200) return jsonResponse(status, { error: { status: 'UNAVAILABLE' } });
      return jsonResponse(200, { name: 'projects/huh-2026/messages/0:1' });
    }
    return jsonResponse(404, {});
  };
  return { fetchImpl, requests, fcmAttempts: () => fcmAttempts };
}

function buildPush({ env = {}, fetchImpl } = {}) {
  const push = new PushService({
    env: { FIREBASE_PROJECT_ID: 'huh-2026', ...env },
    bridge: stubBridge(),
    fetchImpl
  });
  return push.attachObservability({ metrics: createMetrics() });
}

/** Captures the JSON warn lines the push service writes, so a test can assert on them. */
function captureWarn() {
  const lines = [];
  const original = console.warn;
  console.warn = (...args) => { lines.push(args.map((arg) => String(arg)).join(' ')); };
  return {
    lines,
    events: () => lines
      .map((line) => { try { return JSON.parse(line); } catch { return null; } })
      .filter(Boolean),
    restore: () => { console.warn = original; }
  };
}

function counterLines(metrics, prefix) {
  return metrics.render().split('\n').filter((line) => line.startsWith(prefix));
}

const CALL = { callId: 'call_async_1', calleeId: 'callee_1', callerId: 'caller_1', callType: 'AUDIO' };

// ---------------------------------------------------------------------------
// The request path
// ---------------------------------------------------------------------------

function stubAdminBridge(documents = {}) {
  return {
    getDocument: async ({ path }) => (documents[path]
      ? { configured: true, exists: true, fields: documents[path] }
      : { configured: true, exists: false, fields: {} }),
    queryRecentChatMessages: async ({ chatId, senderUid, limit = 1 }) => {
      const prefix = `private_chats/${chatId}/messages/`;
      const rows = Object.entries(documents)
        .filter(([path, fields]) => path.startsWith(prefix) && String(fields.senderId || '') === String(senderUid))
        .map(([path, fields]) => ({ path, fields }))
        .sort((left, right) => Number(right.fields.timestamp || 0) - Number(left.fields.timestamp || 0))
        .slice(0, limit);
      return { configured: true, documents: rows };
    },
    setDocument: async () => ({ configured: true, ok: true }),
    deleteDocumentFields: async () => ({ configured: true, ok: true }),
    syncUserClaims: async () => ({ configured: true, ok: true }),
    disableAndRevokeUser: async () => ({ configured: true, ok: true })
  };
}

async function startServer({ pushService, documents = {} }) {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000 });
  const env = {
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_test_' + 's'.repeat(32),
    FIREBASE_PROJECT_ID: 'huh-2026',
    ANDROID_PACKAGE_NAME: 'com.aistudio.ayer.live',
    ADMIN_UIDS: 'admin_1'
  };
  const tokenVerifier = async (token) => {
    if (token.startsWith('u:')) {
      const uid = token.slice(2);
      return { uid, name: uid, email: `${uid}@example.com`, isAdmin: uid === 'admin_1' };
    }
    return null;
  };
  const created = createCallServer({
    env,
    ledger,
    tokenVerifier,
    pushService,
    firebaseAdminBridge: stubAdminBridge(documents)
  });
  await new Promise((resolve) => created.server.listen(0, '127.0.0.1', resolve));
  const { port } = created.server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    ledger,
    pushService,
    close: () => new Promise((resolve) => created.server.close(resolve))
  };
}

async function api(baseUrl, method, path, token, body = null) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {})
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

async function approveAdult(ledger, uid) {
  await ledger.submitAgeVerification({
    uid,
    displayName: uid,
    email: `${uid}@example.com`,
    dob: '1995-05-12',
    acceptedTermsAt: 1000,
    acceptedPrivacyAt: 1000
  });
  await ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: uid, decision: 'APPROVED' });
}

async function fundedCaller(ledger) {
  await approveAdult(ledger, 'caller_1');
  await ledger.creditPlayPurchase({
    uid: 'caller_1',
    packageId: 'pkg_100',
    productId: 'ayer_coins_100',
    coinsCredited: 110,
    priceUsd: 0.99,
    purchaseToken: 'pt_push_async_caller_1'
  });
}

test('flag on: a slow provider does not hold the request that triggered the call push', async () => {
  const stub = stubGoogleFetch({ delayMs: 150 });
  const push = buildPush({ env: { PUSH_ASYNC_SEND_ENABLED: 'true' }, fetchImpl: stub.fetchImpl });
  const srv = await startServer({ pushService: push });
  try {
    await fundedCaller(srv.ledger);
    const startedAt = Date.now();
    const res = await api(srv.baseUrl, 'POST', '/api/calls/initiate', 'u:caller_1', {
      calleeId: 'callee_1',
      calleeName: 'callee_1',
      callType: 'AUDIO'
    });
    const elapsedMs = Date.now() - startedAt;
    assert.equal(res.status, 201);
    // The provider alone takes 150 ms for the token lookup and 150 ms more for the send.
    assert.ok(elapsedMs < 100, `the request waited ${elapsedMs} ms for a provider that takes 300 ms`);
    await push.drain();
    assert.equal(stub.fcmAttempts(), 1, 'the push was still sent, just not inside the request');
  } finally {
    await push.drain();
    await srv.close();
  }
});

test('flag off: the same slow provider delays the request, which is what it does today', async () => {
  const stub = stubGoogleFetch({ delayMs: 150 });
  const push = buildPush({ fetchImpl: stub.fetchImpl });
  const srv = await startServer({ pushService: push });
  try {
    await fundedCaller(srv.ledger);
    const startedAt = Date.now();
    const res = await api(srv.baseUrl, 'POST', '/api/calls/initiate', 'u:caller_1', {
      calleeId: 'callee_1',
      calleeName: 'callee_1',
      callType: 'AUDIO'
    });
    const elapsedMs = Date.now() - startedAt;
    assert.equal(res.status, 201);
    assert.ok(elapsedMs >= 250, `expected the request to wait for the provider, it took ${elapsedMs} ms`);
    assert.equal(stub.fcmAttempts(), 1);
  } finally {
    await srv.close();
  }
});

test('flag on: chat notify answers at once and sends in the background', async () => {
  const stub = stubGoogleFetch();
  const push = buildPush({ env: { PUSH_ASYNC_SEND_ENABLED: 'true' }, fetchImpl: stub.fetchImpl });
  const srv = await startServer({
    pushService: push,
    documents: {
      'private_chats/alice_bob/messages/m1': { senderId: 'alice', recipientId: 'bob', text: 'hello', timestamp: Date.now() }
    }
  });
  try {
    const res = await api(srv.baseUrl, 'POST', '/api/push/chat-notify', 'u:alice', {
      recipientUid: 'bob',
      chatId: 'alice_bob',
      messageId: 'm1'
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.notified, true);
    assert.equal(res.json.reason, 'QUEUED');
    await push.drain();
    assert.equal(stub.fcmAttempts(), 1);
  } finally {
    await push.drain();
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// The background send
// ---------------------------------------------------------------------------

test('flag on: a provider that keeps failing is retried once, counted and logged with kind and reason', async () => {
  const stub = stubGoogleFetch({ fcmStatuses: [503, 503] });
  const push = buildPush({
    env: { PUSH_ASYNC_SEND_ENABLED: 'true', PUSH_RETRY_DELAY_MS: '0' },
    fetchImpl: stub.fetchImpl
  });
  const warn = captureWarn();
  try {
    const queued = await push.notifyIncomingCall({ call: CALL });
    assert.deepEqual(queued, { sent: false, queued: true, reason: 'QUEUED' });
    await push.drain();

    assert.equal(stub.fcmAttempts(), 2, 'one send and one retry, and no more');
    assert.deepEqual(counterLines(push.metrics, 'push_notification_failed_total'), [
      'push_notification_failed_total{type="incoming_call",reason="SEND_FAILED_UNAVAILABLE"} 1'
    ]);
    const failures = warn.events().filter((event) => event.event === 'push_notification_failed');
    assert.equal(failures.length, 1, 'the final failure is logged once');
    assert.equal(failures[0].type, 'incoming_call');
    assert.equal(failures[0].reason, 'SEND_FAILED_UNAVAILABLE');
    assert.equal(failures[0].attempts, 2);
    assert.equal(push.stats.sent, 0);
  } finally {
    warn.restore();
    await push.drain();
  }
});

test('flag on: a retry that succeeds delivers the notification and does not count a failure', async () => {
  const stub = stubGoogleFetch({ fcmStatuses: [503, 200] });
  const push = buildPush({
    env: { PUSH_ASYNC_SEND_ENABLED: 'true', PUSH_RETRY_DELAY_MS: '0' },
    fetchImpl: stub.fetchImpl
  });
  try {
    await push.notifyIncomingCall({ call: CALL });
    await push.drain();
    assert.equal(stub.fcmAttempts(), 2);
    assert.equal(push.stats.sent, 1);
    assert.deepEqual(counterLines(push.metrics, 'push_notification_retried_total'), [
      'push_notification_retried_total{type="incoming_call",reason="SEND_FAILED_UNAVAILABLE"} 1'
    ]);
    assert.deepEqual(counterLines(push.metrics, 'push_notification_failed_total'), []);
  } finally {
    await push.drain();
  }
});

test('flag on: a Firestore lookup that throws is retried and then counted, not swallowed', async () => {
  const requests = [];
  const fetchImpl = async (url) => {
    requests.push(url);
    throw new Error('fetch failed');
  };
  const push = buildPush({
    env: { PUSH_ASYNC_SEND_ENABLED: 'true', PUSH_RETRY_DELAY_MS: '0' },
    fetchImpl
  });
  try {
    await push.notifyIncomingCall({ call: CALL });
    await push.drain();
    assert.equal(requests.length, 2, 'the lookup is tried twice and no FCM call is attempted');
    assert.deepEqual(counterLines(push.metrics, 'push_notification_failed_total'), [
      'push_notification_failed_total{type="incoming_call",reason="TOKEN_LOOKUP_FAILED"} 1'
    ]);
  } finally {
    await push.drain();
  }
});

test('flag on: a recipient with no registered device is counted, not silently skipped', async () => {
  const stub = stubGoogleFetch({ deviceToken: null });
  const push = buildPush({ env: { PUSH_ASYNC_SEND_ENABLED: 'true' }, fetchImpl: stub.fetchImpl });
  try {
    await push.notifyIncomingCall({ call: CALL });
    await push.drain();
    assert.deepEqual(counterLines(push.metrics, 'push_notification_skipped_total'), [
      'push_notification_skipped_total{type="incoming_call",reason="NO_DEVICE_TOKEN"} 1'
    ]);
  } finally {
    await push.drain();
  }
});

test('flag on: a full queue is counted and dropped, never waited on', async () => {
  const stub = stubGoogleFetch({ delayMs: 20 });
  const push = buildPush({
    env: { PUSH_ASYNC_SEND_ENABLED: 'true', PUSH_ASYNC_CONCURRENCY: '1', PUSH_ASYNC_QUEUE_MAX: '1' },
    fetchImpl: stub.fetchImpl
  });
  try {
    const results = [];
    for (let index = 0; index < 4; index += 1) {
      results.push(await push.notifyChatMessage({
        senderUid: 'alice',
        recipientUid: 'bob',
        text: `message ${index}`,
        chatId: 'alice_bob'
      }));
    }
    assert.equal(results.filter((result) => result.reason === 'QUEUE_FULL').length, 2);
    assert.deepEqual(counterLines(push.metrics, 'push_notification_dropped_total'), [
      'push_notification_dropped_total{type="chat_message"} 2'
    ]);
    await push.drain();
    assert.equal(stub.fcmAttempts(), 2);
  } finally {
    await push.drain();
  }
});

// ---------------------------------------------------------------------------
// Flag off is what the service did before this change
// ---------------------------------------------------------------------------

test('flag off: one attempt, today\'s result shape, today\'s log line, and no new counters', async () => {
  const stub = stubGoogleFetch({ fcmStatuses: [503] });
  const push = buildPush({ fetchImpl: stub.fetchImpl });
  const warn = captureWarn();
  try {
    const result = await push.notifyIncomingCall({ call: CALL });
    assert.deepEqual(result, { sent: false, failed: true, reason: 'SEND_FAILED' });
    assert.equal(stub.fcmAttempts(), 1, 'no retry with the flag off');
    assert.deepEqual(counterLines(push.metrics, 'push_notification_'), []);
    const events = warn.events().map((event) => event.event);
    assert.deepEqual(events, ['push_send_failed']);
    assert.equal(warn.events()[0].type, 'incoming_call');
    assert.equal(warn.events()[0].code, 'UNAVAILABLE');
    // Nothing is queued, so drain resolves immediately: the send already finished inside the call.
    await push.drain();
  } finally {
    warn.restore();
  }
});
