// Stream chat, end to end, as far as a test without the Firestore emulator can take it.
//
// The defect this file exists for (P3-1): the message rule called get() on streams/{streamId}, no
// client could create that document, and nothing in backend/src wrote it, so every comment in
// production was refused. The fix has two halves that have to agree, and this file pins both:
//
//   * the server writes the row the rules read (path, fields, and the fact that it happens before
//     the host is handed a token), and is the only writer of the block list;
//   * the rules read that row through exists() first, so a row that is not there means "nobody is
//     blocked" instead of an evaluation error that refuses everyone.
//
// The rules themselves are exercised against the emulator in firestore.test.js. What is checked
// here is the shape the rules depend on, and the server behaviour that produces it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCallServer } from '../src/server.js';

process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const env = {
  LIVEKIT_URL: 'wss://test.livekit.local',
  LIVEKIT_API_KEY: 'lk_test_key',
  LIVEKIT_API_SECRET: 'lk-test',
  FIRST_PURCHASE_BONUS_PERCENT: '0',
  RANK_GIFT_DISCOUNT_ENABLED: 'false'
};

const tokens = {
  host_tok: { uid: 'host_1', name: 'Host Token Name', email: 'h@huh.app', isAdmin: false },
  viewer_tok: { uid: 'viewer_1', name: 'Viewer', email: 'v@huh.app', isAdmin: false },
  troll_tok: { uid: 'troll_1', name: 'Troll', email: 't@huh.app', isAdmin: false },
  sender_tok: { uid: 'sender_1', name: 'Sender Token Name', email: 's@huh.app', isAdmin: false }
};

// The bridge the server writes through. Every write is kept, so a test can say what the row the
// rules read actually contains instead of trusting that a call was made.
function recordingBridge() {
  const writes = [];
  const docs = new Map();
  return {
    writes,
    docs,
    isConfigured: () => true,
    getProjectId: () => 'demo-huh',
    getStorageBucket: () => 'demo-huh.appspot.com',
    async setDocument({ path: docPath, fields = {}, merge = true } = {}) {
      writes.push({ path: docPath, fields, merge });
      docs.set(docPath, merge ? { ...(docs.get(docPath) || {}), ...fields } : { ...fields });
      return { configured: true, ok: true, updateTime: '2026-12-12T19:00:00Z' };
    },
    async getDocument({ path: docPath } = {}) {
      const fields = docs.get(docPath);
      return fields ? { exists: true, fields } : { exists: false, fields: {} };
    },
    async deleteDocument({ path: docPath } = {}) {
      docs.delete(docPath);
      return { configured: true, ok: true };
    },
    async deleteDocumentFields() {
      return { configured: true, ok: true };
    },
    async syncUserClaims() {
      return { configured: true, ok: true };
    },
    async currentUserClaims() {
      return { claims: {} };
    }
  };
}

async function startServer() {
  const bridge = recordingBridge();
  // The name the rules demand: the profile document's displayName, which is deliberately NOT the
  // name on the auth token, so a line that carried the token name would be refused.
  bridge.docs.set('users/sender_1', { displayName: 'Sender Profile Name' });
  const { server, realtimeEngine, getLedger } = createCallServer({
    env,
    tokenVerifier: async (token) => tokens[token] || null,
    firebaseAdminBridge: bridge
  });
  realtimeEngine.roomCloser = async () => ({ ok: true });
  const ledger = await getLedger();
  for (const uid of ['host_1', 'viewer_1', 'troll_1', 'sender_1']) {
    await ledger.ensureUser({ uid, displayName: uid, email: `${uid}@huh.app` });
    await ledger.submitAgeVerification({
      uid, displayName: uid, email: `${uid}@huh.app`, dob: '1999-03-15',
      acceptedTermsAt: 1000, acceptedPrivacyAt: 1000
    });
    await ledger.reviewAgeVerification({ reviewerUid: 'host_1', targetUid: uid, decision: 'APPROVED' });
  }
  await ledger.creditPlayPurchase({
    uid: 'sender_1', packageId: 'pkg_test', productId: 'ayer_coins_100', coinsCredited: 5000,
    priceUsd: 20, purchaseToken: 'pt_seed_sender_1'
  });
  const baseUrl = await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
  });
  return { baseUrl, bridge, realtimeEngine, ledger, close: () => new Promise((r) => server.close(r)) };
}

async function api(baseUrl, requestPath, { method = 'GET', token = null, body = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${requestPath}`, {
    method, headers, body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

async function startStream(srv) {
  const started = await api(srv.baseUrl, '/api/streams', {
    method: 'POST', token: 'host_tok', body: { title: 'بث', category: 'تعارف وسوالف' }
  });
  assert.equal(started.status, 201, JSON.stringify(started.json));
  return started.json.stream.id;
}

const streamWrites = (bridge) => bridge.writes.filter((w) => w.path.startsWith('streams/'));

test('starting a stream writes the chat row the rules read, before the host gets a token', async () => {
  const srv = await startServer();
  try {
    const streamId = await startStream(srv);
    const rows = streamWrites(srv.bridge).filter((w) => w.path === `streams/${streamId}`);
    assert.equal(rows.length, 1, 'the stream row is written once, on start');
    const row = rows[0].fields;
    // hostUid is the field the engine's own record carries; the rules used to read `hostId`, which
    // nothing has ever written, so every host-only rule was refused for the host as well.
    assert.equal(row.hostUid, 'host_1');
    // The host's name comes off the engine's own record, so the row and the room cannot disagree.
    assert.equal(row.hostName, srv.realtimeEngine.streams.get(streamId).hostName);
    assert.equal(row.status, 'LIVE');
    assert.deepEqual(row.blockedViewerUids, []);
    assert.equal(row.roomName, srv.realtimeEngine.streams.get(streamId).roomName);
  } finally {
    await srv.close();
  }
});

test('only the host blocks, and the block reaches the room and the row the rules read', async () => {
  const srv = await startServer();
  try {
    const streamId = await startStream(srv);

    // A viewer cannot block anyone: the block list decides who may speak in the room.
    const refused = await api(srv.baseUrl, `/api/streams/${streamId}/block`, {
      method: 'POST', token: 'viewer_tok', body: { viewerUid: 'troll_1', blocked: true }
    });
    assert.equal(refused.status, 403, JSON.stringify(refused.json));

    const blocked = await api(srv.baseUrl, `/api/streams/${streamId}/block`, {
      method: 'POST', token: 'host_tok', body: { viewerUid: 'troll_1', blocked: true }
    });
    assert.equal(blocked.status, 200, JSON.stringify(blocked.json));
    assert.deepEqual(blocked.json.blockedViewerUids, ['troll_1']);
    assert.equal(blocked.json.chatRowWritten, true);

    // The row the message rule reads now carries the block.
    assert.deepEqual(srv.bridge.docs.get(`streams/${streamId}`).blockedViewerUids, ['troll_1']);

    // And the room itself refuses the blocked viewer a token. Nothing wrote this set before, so the
    // refusal never fired even when the host believed the viewer was blocked.
    const joinBlocked = await api(srv.baseUrl, `/api/streams/${streamId}/join`, {
      method: 'POST', token: 'troll_tok'
    });
    assert.equal(joinBlocked.status, 403, JSON.stringify(joinBlocked.json));
    const joinOther = await api(srv.baseUrl, `/api/streams/${streamId}/join`, {
      method: 'POST', token: 'viewer_tok'
    });
    assert.equal(joinOther.status, 200, JSON.stringify(joinOther.json));

    const unblocked = await api(srv.baseUrl, `/api/streams/${streamId}/block`, {
      method: 'POST', token: 'host_tok', body: { viewerUid: 'troll_1', blocked: false }
    });
    assert.equal(unblocked.status, 200, JSON.stringify(unblocked.json));
    assert.deepEqual(srv.bridge.docs.get(`streams/${streamId}`).blockedViewerUids, []);
    const joinAgain = await api(srv.baseUrl, `/api/streams/${streamId}/join`, {
      method: 'POST', token: 'troll_tok'
    });
    assert.equal(joinAgain.status, 200, JSON.stringify(joinAgain.json));
  } finally {
    await srv.close();
  }
});

test('a gift writes its own line, under the profile name, so no client has to stamp one', async () => {
  const srv = await startServer();
  try {
    const streamId = await startStream(srv);
    const sent = await api(srv.baseUrl, '/api/wallet/gift', {
      method: 'POST',
      token: 'sender_tok',
      body: {
        giftId: 'gift_rose',
        giftName: 'وردة حمراء',
        idempotencyKey: `k_${Math.random().toString(36).slice(2)}`,
        streamId,
        lineText: 'أرسل وردة حمراء 🌹 للمضيف',
        giftEmoji: '🌹'
      }
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.json));
    assert.equal(sent.json.linePosted, true);

    const lines = streamWrites(srv.bridge).filter((w) => w.path.startsWith(`streams/${streamId}/messages/`));
    assert.equal(lines.length, 1, 'one gift, one line');
    const line = lines[0].fields;
    assert.equal(line.isGift, true);
    assert.equal(line.giftEmoji, '🌹');
    assert.equal(line.senderId, 'sender_1');
    // The rule demands the profile document's displayName, and the server is the one writing this
    // line, so it must be that value and not the token's.
    assert.equal(line.senderName, 'Sender Profile Name');
    assert.equal(line.originalText, 'أرسل وردة حمراء 🌹 للمضيف');
    assert.ok(Number.isFinite(line.timestamp));
  } finally {
    await srv.close();
  }
});

// ---- The rules' half of the same agreement ------------------------------------------------

const rulesText = fs.readFileSync(path.join(repo, 'firestore.rules'), 'utf8');

function functionBody(name) {
  const m = rulesText.match(new RegExp(`function ${name}\\([^)]*\\)\\s*\\{([\\s\\S]*?)\\n    \\}`));
  assert.ok(m, `firestore.rules has no ${name}`);
  return m[1];
}

test('the stream block list is read through exists(), so a missing row cannot refuse everyone', () => {
  const blocked = functionBody('streamViewerIsBlocked');
  assert.match(blocked, /exists\(streamDoc\(streamId\)\)/);
  assert.ok(
    blocked.indexOf('exists(streamDoc(streamId))') < blocked.indexOf('get(streamDoc(streamId))'),
    'exists() is checked before get(): get() on a document that is not there is an evaluation error'
  );
  const host = functionBody('streamHostUid');
  assert.ok(
    host.indexOf('exists(streamDoc(streamId))') < host.indexOf('get(streamDoc(streamId))'),
    'the host read is guarded the same way'
  );
  // The message rule uses the guarded read, not a bare get().
  assert.match(rulesText, /!streamViewerIsBlocked\(streamId, request\.auth\.uid\)/);
  assert.doesNotMatch(rulesText, /documents\/streams\/\$\(streamId\)\)\.data\.hostId/);
  assert.doesNotMatch(rulesText, /data\.hostId == request\.auth\.uid/);
});

test('the rules keep the block list and the gift fields out of a client write', () => {
  // The stream update rule is an allowlist now, so the block list and the host id are kept out by
  // not being on the list rather than by being named in a denylist. That is the stronger shape and
  // the one to pin: `hasOnly(['title'])` refuses every other field on the row, including the two this
  // test was written for and every field the server starts writing later.
  assert.match(rulesText, /affectedKeys\(\)\.hasOnly\(\['title'\]\)/);
  assert.match(rulesText, /!\(\s*'isGift' in request\.resource\.data\) \|\| request\.resource\.data\.isGift == false/);
  assert.match(rulesText, /!\(\s*'giftEmoji' in request\.resource\.data\)/);
});

test('the app reads the trusted name, the newest comments, and blocks through the server', () => {
  const chatService = fs.readFileSync(
    path.join(repo, 'app/src/main/java/com/example/data/remote/FirestoreChatService.kt'), 'utf8'
  );
  const viewModel = fs.readFileSync(
    path.join(repo, 'app/src/main/java/com/example/ui/AyerViewModel.kt'), 'utf8'
  );
  // The repository is more than one file since the restructure: the class, the session slice and
  // the stream slice. A call can live in any of them, so this reads all of them.
  const repositoryFiles = [
    'AyerRepository.kt',
    'AyerRepositoryAuthSession.kt',
    'AyerRepositoryStreams.kt'
  ].map((name) => fs.readFileSync(
    path.join(repo, 'app/src/main/java/com/example/data/repository/' + name), 'utf8'
  ));
  const api = fs.readFileSync(
    path.join(repo, 'app/src/main/java/com/example/data/remote/BackendPlatformApi.kt'), 'utf8'
  );

  // P4-7: the newest 300, then reversed for the screen. Ascending + limit kept the room's first 300
  // comments forever, so after 300 nobody received a new one.
  const listener = chatService.slice(chatService.indexOf('fun observeStreamMessages'));
  const listenerBody = listener.slice(0, listener.indexOf('awaitClose { registration.remove() }'));
  assert.match(listenerBody, /orderBy\("timestamp", Query\.Direction\.DESCENDING\)/);
  assert.match(listenerBody, /\.reversed\(\)/);

  // P4-8: the comment path reads the name the rule compares against, as the gift path already did.
  const sendComment = viewModel.slice(viewModel.indexOf('fun sendStreamMessage(text: String)'));
  const sendCommentBody = sendComment.slice(0, sendComment.indexOf('recordChatMessageSent()'));
  assert.match(sendCommentBody, /repository\.ownDisplayNameForPublish\(\)/);
  assert.doesNotMatch(sendCommentBody, /userProfile\.value\?\.name/);

  // The block is a server call, not a Firestore update on a document nothing creates. Two claims,
  // both of them kept from the original single-file version: the call is inside the block function
  // (the same 900-character window, counted from the declaration), and it is made exactly once
  // across the repository files, so a copy left behind in the class file fails here.
  const callSites = repositoryFiles
    .map((src) => ({ src, call: src.search(/api\.setStreamViewerBlocked\(/) }))
    .filter((found) => found.call >= 0);
  assert.equal(callSites.length, 1, 'the viewer block makes exactly one server call across the repository files');
  const declarationAt = callSites[0].src.lastIndexOf('setStreamViewerBlocked', callSites[0].call);
  assert.ok(declarationAt >= 0, 'the server call sits in a file with no setStreamViewerBlocked declaration');
  assert.ok(
    callSites[0].call - declarationAt < 900,
    'the server call is inside the setStreamViewerBlocked function, not somewhere else in the file'
  );
  assert.doesNotMatch(chatService, /FieldValue\.arrayUnion\(viewerUid\)/);
  assert.match(api, /@POST\("api\/streams\/\{id\}\/block"\)/);

  // P3-2: the app no longer stamps a gift line; the server writes it.
  assert.doesNotMatch(viewModel, /isGift = true/);
});
