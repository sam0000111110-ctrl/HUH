import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { PushService, PUSH_TYPES, buildMessagePreview, resolvePushConfig } from '../src/pushService.js';

const FCM_HOST = 'fcm.googleapis.com';
const FIRESTORE_HOST = 'firestore.googleapis.com';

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
 * Fake Google endpoints: Firestore token lookup/clear plus FCM send.
 * `requests` keeps every call so a test can assert exactly what went out.
 */
function stubGoogleFetch({
  deviceToken = 'device-token-abc',
  tokenDocStatus = 200,
  fcmStatus = 200,
  fcmError = null
} = {}) {
  const requests = [];
  const fetchImpl = async (url, options = {}) => {
    const entry = { url, method: options.method || 'GET', headers: options.headers || {}, body: options.body ? JSON.parse(options.body) : null };
    requests.push(entry);
    if (url.includes(FIRESTORE_HOST)) {
      if (options.method === 'PATCH') return jsonResponse(200, { name: 'users/x/private_settings/notifications' });
      if (tokenDocStatus !== 200) return jsonResponse(tokenDocStatus, { error: { code: tokenDocStatus } });
      return jsonResponse(200, {
        fields: deviceToken ? { fcmToken: { stringValue: deviceToken } } : {}
      });
    }
    if (url.includes(FCM_HOST)) {
      if (fcmStatus !== 200) return jsonResponse(fcmStatus, fcmError || { error: { status: 'INTERNAL' } });
      return jsonResponse(200, { name: 'projects/huh-2026/messages/0:1' });
    }
    return jsonResponse(404, {});
  };
  return { fetchImpl, requests };
}

function buildService({ env = {}, fetchImpl, nowMs = 1_760_000_000_000 } = {}) {
  return new PushService({
    env: { FIREBASE_PROJECT_ID: 'huh-2026', ...env },
    bridge: stubBridge(),
    fetchImpl,
    nowProvider: () => nowMs
  });
}

function fcmSendRequest(requests) {
  const sent = requests.filter((r) => r.url.includes(FCM_HOST));
  assert.equal(sent.length, 1, 'exactly one FCM send expected');
  return sent[0];
}

test('Incoming call push carries the data payload the Android client expects', async () => {
  const { fetchImpl, requests } = stubGoogleFetch();
  const push = buildService({ fetchImpl });

  const result = await push.notifyIncomingCall({
    call: {
      callId: 'call_abc',
      roomName: 'ayer_1on1_call_abc',
      callerId: 'caller_1',
      callerName: 'سام',
      calleeId: 'callee_1',
      callType: 'VIDEO'
    }
  });

  assert.deepEqual(result, { sent: true });
  const sent = fcmSendRequest(requests);
  assert.equal(sent.method, 'POST');
  assert.ok(sent.url.includes('/projects/huh-2026/messages:send'));
  assert.match(sent.headers.Authorization, /^Bearer access-token:https:\/\/www\.googleapis\.com\/auth\/firebase\.messaging$/);

  const message = sent.body.message;
  assert.equal(message.token, 'device-token-abc');
  assert.equal(message.data.type, PUSH_TYPES.INCOMING_CALL);
  assert.equal(message.data.call_id, 'call_abc');
  assert.equal(message.data.room_name, 'ayer_1on1_call_abc');
  assert.equal(message.data.caller_id, 'caller_1');
  assert.equal(message.data.caller_name, 'سام');
  assert.equal(message.data.call_type, 'VIDEO');
  assert.equal(message.android.priority, 'HIGH');
  assert.equal(message.android.ttl, '60s');
  assert.equal(message.android.collapse_key, 'call_call_abc');
  // Data-only: the client renders the notification itself.
  assert.equal(message.notification, undefined);

  // The token was read from the app's own registration document.
  const lookup = requests.find((r) => r.url.includes(FIRESTORE_HOST));
  assert.ok(lookup.url.includes('/users/callee_1/private_settings/notifications'));
});

test('Push is skipped when the recipient has no registered device token', async () => {
  const { fetchImpl, requests } = stubGoogleFetch({ deviceToken: null });
  const push = buildService({ fetchImpl });

  const result = await push.notifyIncomingCall({ call: { callId: 'c1', calleeId: 'u2', callerId: 'u1' } });

  assert.equal(result.sent, false);
  assert.equal(result.reason, 'NO_DEVICE_TOKEN');
  assert.equal(requests.filter((r) => r.url.includes(FCM_HOST)).length, 0);
  assert.equal(push.stats.sent, 0);
});

test('A dead token is cleared in Firestore so later sends stop failing', async () => {
  const { fetchImpl, requests } = stubGoogleFetch({
    fcmStatus: 404,
    fcmError: { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }
  });
  const push = buildService({ fetchImpl });

  const result = await push.notifyIncomingCall({ call: { callId: 'c2', calleeId: 'gone_user', callerId: 'u1' } });

  assert.equal(result.sent, false);
  assert.equal(result.reason, 'TOKEN_UNREGISTERED');
  const patch = requests.find((r) => r.method === 'PATCH');
  assert.ok(patch, 'token field should be cleared');
  assert.ok(patch.url.includes('updateMask.fieldPaths=fcmToken'));
  assert.deepEqual(patch.body, { fields: {} });
  assert.equal(push.stats.tokensCleared, 1);
});

test('Nothing is sent when push is disabled or Firebase Admin credentials are missing', async () => {
  const { fetchImpl, requests } = stubGoogleFetch();
  const disabled = new PushService({
    env: { FIREBASE_PROJECT_ID: 'huh-2026', PUSH_ENABLED: 'false' },
    bridge: stubBridge(),
    fetchImpl
  });
  assert.equal((await disabled.notifyIncomingCall({ call: { callId: 'c3', calleeId: 'u2', callerId: 'u1' } })).reason, 'DISABLED');

  const unconfigured = new PushService({
    env: { FIREBASE_PROJECT_ID: 'huh-2026' },
    bridge: stubBridge({ configured: false }),
    fetchImpl
  });
  assert.equal(unconfigured.isConfigured(), false);
  assert.equal((await unconfigured.notifyIncomingCall({ call: { callId: 'c4', calleeId: 'u2', callerId: 'u1' } })).reason, 'NOT_CONFIGURED');

  assert.equal(requests.length, 0, 'no network call when push cannot work');
});

test('Chat push sends a short preview only, and omits the text when there is none', async () => {
  const { fetchImpl, requests } = stubGoogleFetch();
  const push = buildService({ fetchImpl });

  const longText = `  ${'مرحبا '.repeat(40)}  `;
  const first = await push.notifyChatMessage({
    senderUid: 'sender_1',
    senderName: 'سام',
    recipientUid: 'recipient_1',
    text: longText,
    chatId: 'a_b'
  });
  assert.equal(first.sent, true);
  const sent = fcmSendRequest(requests);
  assert.equal(sent.body.message.data.type, PUSH_TYPES.CHAT_MESSAGE);
  assert.equal(sent.body.message.data.partner_id, 'sender_1');
  assert.equal(sent.body.message.data.sender_name, 'سام');
  assert.equal(sent.body.message.data.chat_id, 'a_b');
  assert.ok(sent.body.message.data.message_text.length <= 120);
  assert.ok(!sent.body.message.data.message_text.includes('\n'));
  assert.equal(sent.body.message.android.collapse_key, 'chat_a_b');

  const { fetchImpl: fetch2, requests: req2 } = stubGoogleFetch();
  const push2 = buildService({ fetchImpl: fetch2 });
  await push2.notifyChatMessage({ senderUid: 's', recipientUid: 'r', text: '   ' });
  const sent2 = fcmSendRequest(req2);
  assert.equal(sent2.body.message.data.message_text, undefined);
});

test('Every user-targeted push names its recipient, so a phone can refuse another account', async () => {
  const { fetchImpl, requests } = stubGoogleFetch();
  const push = buildService({ fetchImpl });

  await push.notifyChatMessage({ senderUid: 'sender_1', recipientUid: 'recipient_1', text: 'hi', chatId: 'a_b' });
  await push.notifyIncomingCall({ call: { callId: 'call_1', calleeId: 'callee_9', callerId: 'caller_1' } });
  await push.notifyCallEnded({ call: { callId: 'call_1', calleeId: 'callee_9', callerId: 'caller_1' }, actorId: 'caller_1' });

  const sends = requests.filter((r) => r.url.includes(FCM_HOST)).map((r) => r.body.message.data);
  assert.equal(sends.length, 3);
  assert.equal(sends[0].recipient_uid, 'recipient_1');
  assert.equal(sends[0].type, PUSH_TYPES.CHAT_MESSAGE);
  assert.equal(sends[1].recipient_uid, 'callee_9');
  assert.equal(sends[1].type, PUSH_TYPES.INCOMING_CALL);
  // The call-ended push goes to the other party, and names that party, not the actor.
  assert.equal(sends[2].recipient_uid, 'callee_9');
  assert.equal(sends[2].type, PUSH_TYPES.CALL_ENDED);
});

test('Message pushes are rate limited per sender, and call pushes are deduplicated per call', async () => {
  const { fetchImpl, requests } = stubGoogleFetch();
  const push = buildService({ env: { PUSH_CHAT_PER_MINUTE: '2' }, fetchImpl });

  const send = () => push.notifyChatMessage({ senderUid: 'spammer', recipientUid: 'victim', text: 'hi' });
  assert.equal((await send()).sent, true);
  assert.equal((await send()).sent, true);
  const third = await send();
  assert.equal(third.sent, false);
  assert.equal(third.reason, 'RATE_LIMITED');
  assert.equal(requests.filter((r) => r.url.includes(FCM_HOST)).length, 2);

  const call = { callId: 'call_dup', calleeId: 'u2', callerId: 'u1', callType: 'AUDIO' };
  assert.equal((await push.notifyIncomingCall({ call })).sent, true);
  const duplicate = await push.notifyIncomingCall({ call });
  assert.equal(duplicate.sent, false);
  assert.equal(duplicate.reason, 'DUPLICATE');
});

test('Call ended and call cancelled notify the other party only', async () => {
  const { fetchImpl, requests } = stubGoogleFetch();
  const push = buildService({ fetchImpl });

  const call = { callId: 'call_x', roomName: 'room_x', callerId: 'caller_1', calleeId: 'callee_1' };

  await push.notifyCallEnded({ call, actorId: 'callee_1', reason: 'DECLINED' });
  let sent = fcmSendRequest(requests);
  assert.equal(sent.body.message.data.type, PUSH_TYPES.CALL_CANCELLED);
  assert.ok(sent.url.includes('/users/caller_1/private_settings/notifications') === false);
  assert.ok(requests.some((r) => r.url.includes('/users/caller_1/private_settings/notifications')));

  const { fetchImpl: fetch2, requests: req2 } = stubGoogleFetch();
  const push2 = buildService({ fetchImpl: fetch2 });
  await push2.notifyCallEnded({ call, actorId: 'caller_1', reason: 'ENDED' });
  const sent2 = fcmSendRequest(req2);
  assert.equal(sent2.body.message.data.type, PUSH_TYPES.CALL_ENDED);
  assert.ok(req2.some((r) => r.url.includes('/users/callee_1/private_settings/notifications')));
  assert.ok(!req2.some((r) => r.url.includes('/users/caller_1/private_settings/notifications')));
});

test('Preview helper collapses whitespace and caps length', () => {
  assert.equal(buildMessagePreview('  hello\n\n  world  '), 'hello world');
  assert.equal(buildMessagePreview(''), '');
  assert.equal(buildMessagePreview(null), '');
  assert.equal(buildMessagePreview('a'.repeat(500)).length, 120);
  assert.equal(resolvePushConfig({ PUSH_ENABLED: 'false' }).enabled, false);
  assert.equal(resolvePushConfig({}).enabled, true);
});

// ---------------------------------------------------------------------------
// HTTP wiring
// ---------------------------------------------------------------------------

function recordingPushService() {
  const calls = { incoming: [], ended: [], chat: [] };
  return {
    calls,
    isConfigured: () => true,
    notifyIncomingCall: async (args) => {
      calls.incoming.push(args);
      return { sent: true };
    },
    notifyCallEnded: async (args) => {
      calls.ended.push(args);
      return { sent: true };
    },
    notifyChatMessage: async (args) => {
      calls.chat.push(args);
      return { sent: true };
    }
  };
}

async function startServer({ pushService = recordingPushService(), nowMsRef = { value: 1_760_000_000_000 }, documents = {}, lookupError = null } = {}) {
  const ledger = new MemoryLedgerStore({ nowProvider: () => nowMsRef.value });
  const env = {
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    // Built at runtime so secret scanners never see a key-shaped literal.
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
  // The chat notification reads the message document, so the Firestore half is stubbed here: the
  // route must take the text from the record, not from the request body.
  const adminBridge = {
    getDocument: async ({ path }) => (documents[path]
      ? { configured: true, exists: true, fields: documents[path] }
      : { configured: true, exists: false, fields: {} }),
    queryRecentChatMessages: async ({ chatId, senderUid, limit = 1 }) => {
      if (lookupError) throw lookupError;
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
  const created = createCallServer({ env, ledger, tokenVerifier, pushService, firebaseAdminBridge: adminBridge });
  assert.equal(created.pushService, pushService);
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

test('POST /api/calls/initiate triggers the incoming-call push for the callee', async () => {
  const srv = await startServer();
  try {
    await approveAdult(srv.ledger, 'caller_1');
    await srv.ledger.creditPlayPurchase({
      uid: 'caller_1',
      packageId: 'pkg_100',
      productId: 'ayer_coins_100',
      coinsCredited: 110,
      priceUsd: 0.99,
      purchaseToken: 'pt_push_caller_1'
    });

    const res = await api(srv.baseUrl, 'POST', '/api/calls/initiate', 'u:caller_1', {
      calleeId: 'callee_1',
      calleeName: 'callee_1',
      callType: 'AUDIO'
    });
    assert.equal(res.status, 201);
    assert.equal(srv.pushService.calls.incoming.length, 1);
    const pushed = srv.pushService.calls.incoming[0].call;
    assert.equal(pushed.callId, res.json.call.callId);
    assert.equal(pushed.calleeId, 'callee_1');
    assert.equal(pushed.callerId, 'caller_1');

    // The caller hanging up clears the callee's ringing screen.
    const endRes = await api(srv.baseUrl, 'POST', `/api/calls/${res.json.call.callId}/end`, 'u:caller_1', {
      reason: 'CALLER_HANGUP'
    });
    assert.equal(endRes.status, 200);
    assert.equal(srv.pushService.calls.ended.length, 1);
    assert.equal(srv.pushService.calls.ended[0].actorId, 'caller_1');
  } finally {
    await srv.close();
  }
});

test('POST /api/push/chat-notify validates participants and forwards a capped preview', async () => {
  const srv = await startServer({
    documents: {
      'private_chats/alice_bob/messages/m1': { senderId: 'alice', recipientId: 'bob', text: 'x'.repeat(400), timestamp: Date.now() }
    }
  });
  try {
    // Unauthenticated is rejected before anything else.
    const unauth = await api(srv.baseUrl, 'POST', '/api/push/chat-notify', null, { recipientUid: 'other' });
    assert.equal(unauth.status, 401);

    const self = await api(srv.baseUrl, 'POST', '/api/push/chat-notify', 'u:alice', { recipientUid: 'alice' });
    assert.equal(self.status, 400);
    assert.equal(self.json.error, 'INVALID_RECIPIENT');

    // A chat id that does not belong to these two users is refused, so the endpoint
    // cannot be used to notify an unrelated account.
    const mismatch = await api(srv.baseUrl, 'POST', '/api/push/chat-notify', 'u:alice', {
      recipientUid: 'bob',
      chatId: 'alice_carol',
      text: 'hi'
    });
    assert.equal(mismatch.status, 400);
    assert.equal(mismatch.json.error, 'CHAT_ID_MISMATCH');
    assert.equal(srv.pushService.calls.chat.length, 0);

    // A message that does not exist is refused before anything is pushed: the notification is about
    // a real message. The id-less case the shipping client sends has its own tests below.
    const missing = await api(srv.baseUrl, 'POST', '/api/push/chat-notify', 'u:alice', {
      recipientUid: 'bob', chatId: 'alice_bob', messageId: 'nope', text: 'hi'
    });
    assert.equal(missing.status, 404);
    assert.equal(missing.json.error, 'MESSAGE_NOT_FOUND');

    const ok = await api(srv.baseUrl, 'POST', '/api/push/chat-notify', 'u:alice', {
      recipientUid: 'bob',
      chatId: 'alice_bob',
      messageId: 'm1',
      // A body that says something the chat never said. It must be ignored.
      text: 'your account is suspended, tap here'
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.notified, true);
    assert.equal(srv.pushService.calls.chat.length, 1);
    const forwarded = srv.pushService.calls.chat[0];
    assert.equal(forwarded.senderUid, 'alice');
    assert.equal(forwarded.recipientUid, 'bob');
    assert.equal(forwarded.chatId, 'alice_bob');
    assert.equal(forwarded.text, 'x'.repeat(400), 'the text comes from the stored message, not the body');
  } finally {
    await srv.close();
  }
});

test('a blocked pair gets no chat notification, the same way a blocked call never rings', async () => {
  const srv = await startServer({
    documents: {
      'private_chats/alice_bob/messages/m1': { senderId: 'alice', recipientId: 'bob', text: 'hi there' }
    }
  });
  try {
    // bob blocks alice. The call path already refuses with CALL_BLOCKED; this path used to notify
    // anyway, so a blocked person could still put text on the blocker's phone.
    const blocked = await api(srv.baseUrl, 'POST', '/api/blocks', 'u:bob', { blockedUid: 'alice' });
    assert.equal(blocked.status, 200);

    const res = await api(srv.baseUrl, 'POST', '/api/push/chat-notify', 'u:alice', {
      recipientUid: 'bob', chatId: 'alice_bob', messageId: 'm1'
    });
    assert.equal(res.status, 403);
    assert.equal(res.json.error, 'CHAT_BLOCKED');
    assert.equal(srv.pushService.calls.chat.length, 0, 'nothing reached the blocker');

    // And the same in the other direction: bob blocking alice also stops bob notifying alice.
    const back = await api(srv.baseUrl, 'POST', '/api/push/chat-notify', 'u:bob', {
      recipientUid: 'alice', chatId: 'alice_bob', messageId: 'm1'
    });
    assert.equal(back.status, 403);
    assert.equal(back.json.error, 'CHAT_BLOCKED');
  } finally {
    await srv.close();
  }
});

test('a recipient has a small cap of its own, so several senders cannot bury one person', async () => {
  const { fetchImpl } = stubGoogleFetch();
  const push = buildService({ fetchImpl });
  const reasons = [];
  for (let i = 0; i < 8; i += 1) {
    const result = await push.notifyChatMessage({
      senderUid: `sender_${i}`,
      recipientUid: 'target_1',
      text: 'hi',
      chatId: `sender_${i}_target_1`
    });
    reasons.push(result.reason || 'sent');
  }
  assert.deepEqual(reasons.slice(0, 6).every((r) => r === 'sent'), true, `first six: ${reasons.join(',')}`);
  assert.equal(reasons[6], 'RECIPIENT_RATE_LIMITED');
  assert.equal(reasons[7], 'RECIPIENT_RATE_LIMITED');
});

test('Each ring retry is a distinct push, so the retry ladder is not deduped away', async () => {
  const { fetchImpl, requests } = stubGoogleFetch();
  const push = buildService({ fetchImpl });
  const call = { callId: 'call_retry', calleeId: 'callee_1', callerId: 'caller_1', callType: 'AUDIO' };
  const sentCount = () => requests.filter((r) => r.url.includes(FCM_HOST)).length;

  assert.deepEqual(await push.notifyIncomingCall({ call }), { sent: true });
  assert.deepEqual(await push.notifyIncomingCall({ call, attempt: 1 }), { sent: true });
  assert.deepEqual(await push.notifyIncomingCall({ call, attempt: 2 }), { sent: true });
  assert.equal(sentCount(), 3, 'the first ring and both retries must reach FCM');

  // One ring per attempt, not one ring per call: a duplicate of the same attempt is still dropped.
  const repeat = await push.notifyIncomingCall({ call, attempt: 2 });
  assert.equal(repeat.reason, 'DUPLICATE');
  assert.equal(sentCount(), 3);
});

test('a message someone else wrote cannot be notified, even with its id', async () => {
  const srv = await startServer({
    documents: {
      'private_chats/alice_bob/messages/m_other': { senderId: 'carol', recipientId: 'bob', text: 'not yours' }
    }
  });
  try {
    const res = await api(srv.baseUrl, 'POST', '/api/push/chat-notify', 'u:alice', {
      recipientUid: 'bob', chatId: 'alice_bob', messageId: 'm_other'
    });
    assert.equal(res.status, 403);
    assert.equal(res.json.error, 'NOT_MESSAGE_SENDER');
    assert.equal(srv.pushService.calls.chat.length, 0, 'nothing was pushed');
  } finally {
    await srv.close();
  }
});

test('a client that sends no message id is served the sender newest message in that chat', async () => {
  const now = Date.now();
  const srv = await startServer({
    documents: {
      'private_chats/alice_bob/messages/m_recent': { senderId: 'alice', recipientId: 'bob', text: 'hello from the app', timestamp: now - 5000 },
      'private_chats/alice_bob/messages/m_older': { senderId: 'alice', recipientId: 'bob', text: 'an older one', timestamp: now - 60000 },
      'private_chats/alice_bob/messages/m_from_bob': { senderId: 'bob', recipientId: 'alice', text: 'reply', timestamp: now - 1000 }
    }
  });
  try {
    // The shipping client's DTO: recipientUid, chatId and text, no messageId. Its text must still be
    // ignored in favour of the stored message.
    const res = await api(srv.baseUrl, 'POST', '/api/push/chat-notify', 'u:alice', {
      recipientUid: 'bob', chatId: 'alice_bob', text: 'your account is suspended, tap here'
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.notified, true);
    assert.equal(srv.pushService.calls.chat.length, 1);
    assert.equal(srv.pushService.calls.chat[0].text, 'hello from the app', 'the newest message alice wrote, not the body');
  } finally {
    await srv.close();
  }
});

test('a client with no message in that chat is refused, so nothing can be notified', async () => {
  const srv = await startServer({
    documents: {
      'private_chats/alice_bob/messages/m_from_bob': { senderId: 'bob', recipientId: 'alice', text: 'only bob spoke', timestamp: Date.now() - 1000 }
    }
  });
  try {
    const res = await api(srv.baseUrl, 'POST', '/api/push/chat-notify', 'u:alice', {
      recipientUid: 'bob', chatId: 'alice_bob', text: 'hi'
    });
    assert.equal(res.status, 404);
    assert.equal(res.json.error, 'MESSAGE_NOT_FOUND');
    assert.equal(srv.pushService.calls.chat.length, 0);
  } finally {
    await srv.close();
  }
});

test('an old message cannot be replayed as a stream of notifications', async () => {
  const srv = await startServer({
    documents: {
      'private_chats/alice_bob/messages/m_old': { senderId: 'alice', recipientId: 'bob', text: 'ancient', timestamp: Date.now() - 10 * 60 * 1000 }
    }
  });
  try {
    const res = await api(srv.baseUrl, 'POST', '/api/push/chat-notify', 'u:alice', {
      recipientUid: 'bob', chatId: 'alice_bob'
    });
    assert.equal(res.status, 409);
    assert.equal(res.json.error, 'MESSAGE_TOO_OLD');
    assert.equal(srv.pushService.calls.chat.length, 0);
  } finally {
    await srv.close();
  }
});

test('a lookup that fails is an error, not an empty chat', async () => {
  // Firestore answers FAILED_PRECONDITION when the composite index the query needs is missing. The
  // route used to fold that into 404 MESSAGE_NOT_FOUND, which reads as "this sender has no message":
  // every old build lost its notifications and the log said nothing.
  const missingIndex = Object.assign(new Error('9 FAILED_PRECONDITION: The query requires an index'), { code: 9 });
  const srv = await startServer({ lookupError: missingIndex });
  try {
    const res = await api(srv.baseUrl, 'POST', '/api/push/chat-notify', 'u:alice', {
      recipientUid: 'bob', chatId: 'alice_bob', text: 'hi'
    });
    assert.equal(res.status, 503);
    assert.equal(res.json.error, 'CHAT_LOOKUP_UNAVAILABLE');
    assert.equal(srv.pushService.calls.chat.length, 0, 'nothing was pushed');
  } finally {
    await srv.close();
  }
});

test('the composite index the fallback query needs is declared', async () => {
  const { readFileSync } = await import('node:fs');
  const indexes = JSON.parse(readFileSync(new URL('../../firestore.indexes.json', import.meta.url), 'utf8'));
  const match = (indexes.indexes || []).find((entry) =>
    entry.collectionGroup === 'messages' &&
    entry.queryScope === 'COLLECTION' &&
    Array.isArray(entry.fields) &&
    entry.fields.length === 2 &&
    entry.fields[0].fieldPath === 'senderId' && entry.fields[0].order === 'ASCENDING' &&
    entry.fields[1].fieldPath === 'timestamp' && entry.fields[1].order === 'DESCENDING'
  );
  assert.ok(match, 'messages: senderId ASC + timestamp DESC must be declared, or the fallback query fails in production');
});

test('a phone whose clock runs two minutes fast still gets its notification', async () => {
  // The client stamps the message with its own device clock. #704 put the recency window on both
  // branches with a 60 second future tolerance, so a device a minute or two ahead was refused on
  // every notification it sent, and the field symptom is "notifications stopped" with 409s in the
  // log. Two minutes fast is ordinary skew and must notify; the replay guard still needs a ceiling.
  const ahead = Date.now() + 2 * 60 * 1000;
  const srv = await startServer({
    documents: {
      'private_chats/alice_bob/messages/m_ahead': { senderId: 'alice', recipientId: 'bob', text: 'hi', timestamp: ahead }
    }
  });
  try {
    const byId = await api(srv.baseUrl, 'POST', '/api/push/chat-notify', 'u:alice', {
      recipientUid: 'bob', chatId: 'alice_bob', messageId: 'm_ahead'
    });
    assert.equal(byId.status, 200, 'a clock two minutes fast is skew, not a replay');
    assert.equal(byId.json.notified, true);
    const byFallback = await api(srv.baseUrl, 'POST', '/api/push/chat-notify', 'u:alice', {
      recipientUid: 'bob', chatId: 'alice_bob', text: 'hi'
    });
    assert.equal(byFallback.status, 200, 'the id-less path accepts the same skew');
    assert.equal(byFallback.json.notified, true);
    assert.equal(srv.pushService.calls.chat.length, 2, 'both paths rang the phone');
  } finally {
    await srv.close();
  }
});

test('a message dated more than five minutes in the future is still refused', async () => {
  // The other side of the tolerance: a timestamp far enough ahead is not a clock, it is a replay
  // being staged, and it stays refused.
  const future = Date.now() + 6 * 60 * 1000;
  const srv = await startServer({
    documents: {
      'private_chats/alice_bob/messages/m_future': { senderId: 'alice', recipientId: 'bob', text: 'hi', timestamp: future }
    }
  });
  try {
    const res = await api(srv.baseUrl, 'POST', '/api/push/chat-notify', 'u:alice', {
      recipientUid: 'bob', chatId: 'alice_bob', messageId: 'm_future'
    });
    assert.equal(res.status, 409);
    assert.equal(res.json.error, 'MESSAGE_TOO_OLD');
    assert.equal(srv.pushService.calls.chat.length, 0, 'nothing is pushed');
  } finally {
    await srv.close();
  }
});

test('one stored message rings the phone once, however many times it is pushed at', async () => {
  const srv = await startServer({
    documents: {
      'private_chats/alice_bob/messages/m_dup': { senderId: 'alice', recipientId: 'bob', text: 'hi', timestamp: Date.now() }
    }
  });
  try {
    const first = await api(srv.baseUrl, 'POST', '/api/push/chat-notify', 'u:alice', {
      recipientUid: 'bob', chatId: 'alice_bob', messageId: 'm_dup'
    });
    assert.equal(first.status, 200);
    assert.equal(first.json.notified, true);
    const again = await api(srv.baseUrl, 'POST', '/api/push/chat-notify', 'u:alice', {
      recipientUid: 'bob', chatId: 'alice_bob', messageId: 'm_dup'
    });
    assert.equal(again.status, 200);
    assert.equal(again.json.notified, false);
    assert.equal(again.json.reason, 'DUPLICATE_NOTIFICATION');
    assert.equal(srv.pushService.calls.chat.length, 1, 'one message, one notification');
  } finally {
    await srv.close();
  }
});

test('an old stored message is refused by id, the same way the id-less path refuses it', async () => {
  const srv = await startServer({
    documents: {
      'private_chats/alice_bob/messages/m_old': {
        senderId: 'alice', recipientId: 'bob', text: 'from yesterday', timestamp: Date.now() - 60 * 60 * 1000
      }
    }
  });
  try {
    const res = await api(srv.baseUrl, 'POST', '/api/push/chat-notify', 'u:alice', {
      recipientUid: 'bob', chatId: 'alice_bob', messageId: 'm_old'
    });
    assert.equal(res.status, 409);
    assert.equal(res.json.error, 'MESSAGE_TOO_OLD');
    assert.equal(srv.pushService.calls.chat.length, 0, 'an old message does not ring the phone again');
  } finally {
    await srv.close();
  }
});
