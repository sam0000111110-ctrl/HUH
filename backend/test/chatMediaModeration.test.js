// The chat-media gate has one rule that outranks the rest: with the flag off nothing about the
// media-url route may change. That is asserted here as the exact response body it returned before
// the gate existed, with a provider that fails the test if it is ever asked for an opinion.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createCallServer } from '../src/server.js';
import { chatMediaKind } from '../src/chatMediaModeration.js';
import { validateProductionEnv } from '../src/hardening.js';

const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const PRIVATE_PEM = privateKey.export({ type: 'pkcs8', format: 'pem' });
const BUCKET = 'huh-test.appspot.com';
const CHAT = 'uidA_uidB';
const MESSAGE_PATH = `private_chats/${CHAT}/messages/msg1`;
const OBJECT_PATH = 'private_chats/uidA_uidB/uidA/msg1.jpg';

function fakeBridge({ message } = {}) {
  const store = new Map([
    [`private_chats/${CHAT}`, { participantIds: ['uidA', 'uidB'] }],
    [MESSAGE_PATH, { senderId: 'uidA', participantIds: ['uidA', 'uidB'], mediaStoragePath: OBJECT_PATH, ...(message || {}) }]
  ]);
  const writes = [];
  return {
    store,
    writes,
    async getDocument({ path }) {
      return store.has(path) ? { exists: true, fields: { ...store.get(path) } } : { exists: false, fields: {} };
    },
    async setDocument({ path, fields = {} }) {
      writes.push({ path, fields });
      store.set(path, { ...(store.get(path) || {}), ...fields });
      return { ok: true };
    },
    getStorageBucket: () => BUCKET,
    getStorageSigner: () => ({ clientEmail: 'signer@huh-test.iam.gserviceaccount.com', privateKey: PRIVATE_PEM }),
    async getAccessTokenForScope() {
      return 'storage-token';
    }
  };
}

function fakeStorage(deleted) {
  return async (url, init) => {
    if (init && init.method === 'DELETE') {
      deleted.push(decodeURIComponent(String(url).split('/o/')[1].split('?')[0]));
      return new Response('', { status: 200 });
    }
    return new Response('{}', { status: 200 });
  };
}

/** A provider that answers with whatever this test wants, and remembers the URL it was handed. */
function providerReturning(result, { calls = [], fail = false } = {}) {
  return {
    name: 'fake_image_provider',
    estimatedCostPerSampleUsd: 0.0015,
    async inspect({ imageUrl }) {
      calls.push(imageUrl);
      if (fail) throw new Error('provider unreachable');
      return result;
    }
  };
}

async function setup({ flag = null, provider = null, message = null } = {}) {
  const bridge = fakeBridge({ message });
  const deleted = [];
  const env = {
    LIVEKIT_URL: 'wss://t.local',
    LIVEKIT_API_KEY: 'k',
    LIVEKIT_API_SECRET: 's-12345678901234567890'
  };
  if (flag !== null) env.CHAT_MEDIA_MODERATION_ENABLED = flag;
  const { server, getLedger } = createCallServer({
    env,
    tokenVerifier: async (token) => (token === 'u:uidA' ? { uid: 'uidA', name: 'A', email: 'a@huh.app', isAdmin: false } : null),
    firebaseAdminBridge: bridge,
    fetchImpl: fakeStorage(deleted),
    moderationProvider: provider
  });
  const ledger = await getLedger();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const ask = () => fetch(`${base}/api/chat/media-url`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer u:uidA' },
    body: JSON.stringify({ chatId: CHAT, messageId: 'msg1' })
  });
  const close = () => new Promise((r) => server.close(r));
  return { bridge, deleted, ledger, ask, close };
}

test('with the flag off the route answers exactly what it answered before, and no image is scored', async () => {
  const calls = [];
  const provider = providerReturning({ verdict: 'BLOCKED', riskScore: 0.99, labels: ['adult'], details: 'x' }, { calls });
  const s = await setup({ provider });
  try {
    const res = await s.ask();
    assert.equal(res.status, 200);
    const body = await res.json();
    // Byte for byte the same shape: the gate added nothing to the response.
    assert.deepEqual(Object.keys(body).sort(), ['expiresAt', 'expiresInSeconds', 'url']);
    assert.equal(body.expiresInSeconds, 600);
    assert.match(body.url, /^https:\/\/[^/]+\.storage\.googleapis\.com/);
    assert.equal(calls.length, 0, 'the provider must not be called with the flag off');
    assert.deepEqual(await s.ledger.listModerationSamples('ALL'), [], 'no queue row is written with the flag off');
    assert.equal(s.deleted.length, 0, 'nothing is deleted with the flag off');
    assert.deepEqual(s.bridge.writes, [], 'the message document is untouched with the flag off');
  } finally {
    await s.close();
  }
});

test('with the flag on a clean image is signed and recorded as clean', async () => {
  const calls = [];
  const s = await setup({ flag: 'true', provider: providerReturning({ verdict: 'CLEAN', riskScore: 0.05, labels: [], details: 'FAKE_CLEAN' }, { calls }) });
  try {
    const res = await s.ask();
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.match(body.url, /^https:\/\/[^/]+\.storage\.googleapis\.com/);
    assert.equal(calls.length, 1);
    // The provider scored the stored object, not a URL the client supplied.
    assert.match(decodeURIComponent(calls[0]), /private_chats\/uidA_uidB\/uidA\/msg1\.jpg/);
    assert.match(calls[0], /X-Goog-Signature/, 'the provider fetches through a signed URL of our own making');
    const samples = await s.ledger.listModerationSamples('ALL');
    assert.equal(samples.length, 1);
    assert.equal(samples[0].sampleType, 'CHAT_MEDIA');
    assert.equal(samples[0].status, 'CLEAN');
    assert.equal(samples[0].userUid, 'uidA', 'the sender is the subject of the row, not the reader');
    assert.match(samples[0].details, /chat=uidA_uidB;message=msg1/);
    assert.equal(s.deleted.length, 0);
    assert.deepEqual(s.bridge.writes, []);
  } finally {
    await s.close();
  }
});

test('a blocked image gets no URL, is deleted, is tombstoned, and lands in the queue', async () => {
  const calls = [];
  const s = await setup({ flag: 'true', provider: providerReturning({ verdict: 'BLOCKED', riskScore: 0.97, labels: ['adult:VERY_LIKELY'], details: 'FAKE_BLOCKED' }, { calls }) });
  try {
    const res = await s.ask();
    assert.equal(res.status, 403);
    const body = await res.json();
    assert.equal(body.error, 'CHAT_MEDIA_MODERATION_BLOCKED');
    assert.equal(body.url, undefined, 'no URL is handed back');
    assert.deepEqual(s.deleted, [OBJECT_PATH], 'the bytes leave Storage');
    const message = s.bridge.store.get(MESSAGE_PATH);
    assert.equal(message.mediaRemovedByModeration, true);
    assert.equal(message.mediaUri, null);
    assert.equal(message.mediaStoragePath, OBJECT_PATH, 'the path stays so a retried delete can find the object');
    const queue = await s.ledger.listModerationSamples('QUEUE');
    assert.equal(queue.length, 1, 'the admin queue shows it');
    assert.equal(queue[0].status, 'BLOCKED');
    assert.equal(queue[0].sampleType, 'CHAT_MEDIA');
    assert.match(queue[0].details, /chat=uidA_uidB;message=msg1/);
    assert.doesNotMatch(queue[0].details, /https?:|base64/i, 'the row carries no image and no URL for a human to open');
  } finally {
    await s.close();
  }
});

test('a second request for a blocked image scores nothing again and stays refused', async () => {
  const calls = [];
  const s = await setup({ flag: 'true', provider: providerReturning({ verdict: 'BLOCKED', riskScore: 0.97, labels: ['adult'], details: 'FAKE_BLOCKED' }, { calls }) });
  try {
    const first = await s.ask();
    assert.equal(first.status, 403);
    const second = await s.ask();
    assert.equal(second.status, 403);
    const body = await second.json();
    assert.equal(body.error, 'CHAT_MEDIA_REMOVED_BY_MODERATION');
    assert.equal(calls.length, 1, 'the provider is paid once per image, not once per request');
    assert.equal(s.deleted.length, 2, 'the delete is retried, which costs nothing');
    const samples = await s.ledger.listModerationSamples('ALL');
    assert.equal(samples.length, 1);
  } finally {
    await s.close();
  }
});

test('a flagged image is delivered and queued for a human', async () => {
  const s = await setup({ flag: 'true', provider: providerReturning({ verdict: 'FLAGGED', riskScore: 0.6, labels: ['racy:POSSIBLE'], details: 'FAKE_FLAGGED' }) });
  try {
    const res = await s.ask();
    assert.equal(res.status, 200);
    assert.match((await res.json()).url, /^https:\/\/[^/]+\.storage\.googleapis\.com/);
    const queue = await s.ledger.listModerationSamples('QUEUE');
    assert.equal(queue.length, 1);
    assert.equal(queue[0].status, 'FLAGGED');
    assert.equal(s.deleted.length, 0);
  } finally {
    await s.close();
  }
});

test('an image the provider could not score is not delivered', async () => {
  const s = await setup({ flag: 'true', provider: providerReturning(null, { fail: true }) });
  try {
    const res = await s.ask();
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.error, 'CHAT_MEDIA_MODERATION_UNAVAILABLE');
    assert.equal(body.url, undefined);
    const queue = await s.ledger.listModerationSamples('QUEUE');
    assert.equal(queue.length, 1);
    assert.equal(queue[0].status, 'PENDING_MANUAL_REVIEW');
    assert.equal(s.deleted.length, 0, 'a provider error is not a verdict, so nothing is destroyed');
  } finally {
    await s.close();
  }
});

test('a voice note is not an image and is not scored', async () => {
  const calls = [];
  const s = await setup({
    flag: 'true',
    provider: providerReturning({ verdict: 'BLOCKED', riskScore: 0.99, labels: ['x'], details: 'x' }, { calls }),
    message: { mediaStoragePath: 'private_chats/uidA_uidB/uidA/msg1.m4a' }
  });
  try {
    const res = await s.ask();
    assert.equal(res.status, 200);
    assert.equal(calls.length, 0);
    assert.deepEqual(await s.ledger.listModerationSamples('ALL'), []);
  } finally {
    await s.close();
  }
});

test('the kind of a media object is read from its path, and a paid prefix is never an image here', () => {
  assert.equal(chatMediaKind('private_chats/a_b/u/m.jpg'), 'image');
  assert.equal(chatMediaKind('private_chats/a_b/u/m.JPEG'), 'image');
  assert.equal(chatMediaKind('private_chats/a_b/u/m.m4a'), 'other');
  assert.equal(chatMediaKind('private_chats/a_b/u/m'), 'other');
  assert.equal(chatMediaKind(''), 'other');
});

test('production refuses the flag with no image provider, because every image would pass', () => {
  const base = {
    NODE_ENV: 'production',
    LIVEKIT_URL: 'wss://livekit.example.com',
    LIVEKIT_API_KEY: 'key-1234567890',
    LIVEKIT_API_SECRET: 'secret-12345678901234567890',
    FIREBASE_PROJECT_ID: 'huh-prod',
    DATABASE_URL: 'postgres://huh:real@db.internal:5432/huh',
    GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: '{"type":"service_account"}',
    MODERATION_PROVIDER: 'heuristic_local'
  };
  const withFlagNoKey = validateProductionEnv({ ...base, CHAT_MEDIA_MODERATION_ENABLED: 'true' });
  assert.ok(
    withFlagNoKey.some((p) => p.includes('CHAT_MEDIA_MODERATION_ENABLED')),
    `expected the flag to be named: ${JSON.stringify(withFlagNoKey)}`
  );
  const withFlagAndKey = validateProductionEnv({ ...base, CHAT_MEDIA_MODERATION_ENABLED: 'true', GOOGLE_VISION_API_KEY: 'vision-key' });
  assert.ok(!withFlagAndKey.some((p) => p.includes('CHAT_MEDIA_MODERATION_ENABLED')), JSON.stringify(withFlagAndKey));
  const flagOffNoKey = validateProductionEnv({ ...base });
  assert.ok(!flagOffNoKey.some((p) => p.includes('CHAT_MEDIA_MODERATION_ENABLED')));
});
