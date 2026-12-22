// The route as it is wired, over real HTTP: what it answers with the flag off, what it writes with
// the flag on, and what a processing failure leaves behind.
//
// The encoder is the real one (the optional `sharp` dependency), so this is the only place where
// the whole path - sniff, decode, resize, encode, upload, document write - runs end to end. On a
// platform without the prebuilt binary the case skips, and `mediaDerivatives.test.js` covers the
// same logic with a fake encoder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCallServer } from '../src/server.js';
import { loadImageEncoder } from '../src/imagePipeline.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ORIGINAL = fs.readFileSync(path.join(HERE, 'fixtures', 'photo-900x675.jpg'));
// The smooth picture is the ordinary case: its WebP full copy is smaller, so both derivatives are
// written. The noisy one above is the worst case, where the full copy is dropped and only the
// thumbnail is stored - the drop rule is exercised end to end by the case below.
const SMOOTH = fs.readFileSync(path.join(HERE, 'fixtures', 'photo-smooth-900x675.jpg'));
const CHAT = 'uidA_uidB';
const SOURCE_PATH = `private_chats/${CHAT}/uidA/msg1.jpg`;
const BUCKET = 'huh-test.appspot.com';

/** The bridge the route reads: one chat, one message, one write to capture. */
function fakeBridge({ message = {}, failWrite = false } = {}) {
  const writes = [];
  return {
    writes,
    isConfigured: () => false,
    getProjectId: () => 'huh-test',
    getStorageBucket: () => BUCKET,
    getStorageSigner: () => null,
    getAccessTokenForScope: async () => 'test-token',
    async getDocument({ path: documentPath }) {
      if (documentPath === `private_chats/${CHAT}`) return { exists: true, fields: { participantIds: ['uidA', 'uidB'] } };
      if (documentPath === `private_chats/${CHAT}/messages/msg1`) return { exists: true, fields: message };
      return { exists: false, fields: {} };
    },
    async setDocument({ path: documentPath, fields, merge }) {
      if (failWrite) throw new Error('write failed');
      writes.push({ path: documentPath, fields, merge });
      return { ok: true };
    }
  };
}

/** Storage over an in-memory map; every call is recorded. */
function fakeStorage({ objects = {}, failUpload = false } = {}) {
  const store = new Map(Object.entries(objects));
  const calls = [];
  const respond = ({ ok = true, status = 200, body = Buffer.alloc(0) }) => ({
    ok,
    status,
    headers: { get: () => null },
    async arrayBuffer() {
      return body;
    },
    async json() {
      return JSON.parse(body.toString('utf8') || '{}');
    }
  });
  const fetchImpl = async (url, init = {}) => {
    const method = init.method || 'GET';
    const target = String(url);
    const name = new URL(target).searchParams.get('name');
    const marker = target.split('?')[0].indexOf('/o/');
    const path = name ? decodeURIComponent(name) : marker >= 0 ? decodeURIComponent(target.split('?')[0].slice(marker + 3)) : '';
    calls.push({ method, path, contentType: init.headers?.['Content-Type'] || '', body: init.body });
    if (method === 'POST' && target.includes('/upload/')) {
      if (failUpload) return respond({ ok: false, status: 500 });
      store.set(path, Buffer.from(init.body));
      return respond({ body: Buffer.from('{}') });
    }
    if (method === 'PATCH') return respond({ body: Buffer.from('{}') });
    const stored = store.get(path);
    if (!stored) return respond({ ok: false, status: 404 });
    if (target.includes('alt=media')) return respond({ body: stored });
    return respond({ body: Buffer.from(JSON.stringify({ size: stored.length })) });
  };
  return { fetchImpl, calls, store };
}

async function withServer({ env = {}, bridge, storage }, fn) {
  const { server } = createCallServer({
    env: {
      LIVEKIT_URL: 'wss://t.local',
      LIVEKIT_API_KEY: 'k',
      LIVEKIT_API_SECRET: 's-12345678901234567890',
      ...env
    },
    tokenVerifier: async (t) => ({
      'u:uidA': { uid: 'uidA', name: 'A', email: 'a@huh.app', isAdmin: false }
    }[t] || null),
    firebaseAdminBridge: bridge,
    fetchImpl: storage.fetchImpl
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (requestPath, body) => fetch(`${base}${requestPath}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer u:uidA' },
    body: JSON.stringify(body)
  });
  try {
    return await fn({ post });
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('with the image pipeline off the route refuses instead of half-working', async () => {
  const bridge = fakeBridge({ message: { mediaStoragePath: SOURCE_PATH } });
  const storage = fakeStorage({ objects: { [SOURCE_PATH]: ORIGINAL } });
  // Explicitly off: the default is on since 2026-12-22, and this case is about what false does.
  const res = await withServer({ env: { IMAGE_PIPELINE_ENABLED: 'false' }, bridge, storage }, ({ post }) => post('/api/chat/media-finalize', { chatId: CHAT, messageId: 'msg1' }));
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error, 'FEATURE_DISABLED');
  // Nothing was read from storage either: off is off.
  assert.deepEqual(storage.calls, []);
});

test('with the image pipeline off, a variant request is answered exactly as before: the original', async () => {
  const bridge = fakeBridge({ message: { mediaStoragePath: SOURCE_PATH } });
  const storage = fakeStorage({ objects: { [SOURCE_PATH]: ORIGINAL } });
  const res = await withServer({ env: { IMAGE_PIPELINE_ENABLED: 'false' }, bridge, storage }, ({ post }) => post('/api/chat/media-url', { chatId: CHAT, messageId: 'msg1', variant: 'thumb' }));
  const body = await res.json();
  // No signer in this fake bridge, so the route says so - the point is that the variant never
  // reached the storage layer, which is what makes the flag-off answer identical to today's.
  assert.equal(res.status, 503);
  assert.equal(body.error, 'CHAT_MEDIA_SIGNER_UNAVAILABLE');
  assert.deepEqual(storage.calls, []);
});

test('with no environment at all the pipeline runs: the default is on', async (t) => {
  const encoder = await loadImageEncoder();
  if (!encoder) {
    t.skip('sharp is not installed on this platform');
    return;
  }
  const bridge = fakeBridge({ message: { mediaStoragePath: SOURCE_PATH, senderId: 'uidA' } });
  const storage = fakeStorage({ objects: { [SOURCE_PATH]: SMOOTH } });
  // No IMAGE_PIPELINE_ENABLED anywhere: this is what a deployment that sets nothing gets.
  const res = await withServer({ bridge, storage }, ({ post }) => post('/api/chat/media-finalize', { chatId: CHAT, messageId: 'msg1' }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.derived, true, JSON.stringify(body));
  const uploads = storage.calls.filter((call) => call.method === 'POST');
  assert.ok(
    uploads.some((call) => call.path.endsWith('.thumb.webp')),
    `a thumbnail is written with no flag set: ${uploads.map((c) => c.path).join(', ')}`
  );
});

test('with the flag on, the route writes a thumbnail and a full copy beside the upload and records them', async (t) => {
  const encoder = await loadImageEncoder();
  if (!encoder) {
    t.skip('sharp is not installed on this platform');
    return;
  }
  const bridge = fakeBridge({ message: { mediaStoragePath: SOURCE_PATH, senderId: 'uidA' } });
  const storage = fakeStorage({ objects: { [SOURCE_PATH]: SMOOTH } });
  const res = await withServer({ env: { IMAGE_PIPELINE_ENABLED: 'true' }, bridge, storage }, ({ post }) => post('/api/chat/media-finalize', { chatId: CHAT, messageId: 'msg1' }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.derived, true, JSON.stringify(body));
  assert.equal(body.metadataStored, true);
  const uploads = storage.calls.filter((call) => call.method === 'POST');
  assert.deepEqual(uploads.map((call) => call.path).sort(), [
    `private_chats/${CHAT}/uidA/msg1.full.webp`,
    `private_chats/${CHAT}/uidA/msg1.thumb.webp`
  ]);
  for (const upload of uploads) assert.equal(upload.contentType, 'image/webp');
  // The message document carries what the client chooses from, and the original is untouched.
  assert.equal(bridge.writes.length, 1);
  assert.equal(bridge.writes[0].path, `private_chats/${CHAT}/messages/msg1`);
  assert.equal(bridge.writes[0].fields.mediaVariants.thumb.path, `private_chats/${CHAT}/uidA/msg1.thumb.webp`);
  assert.equal(bridge.writes[0].fields.mediaVariants.pipeline, 'v1');
  assert.deepEqual(storage.calls.filter((call) => call.path === SOURCE_PATH && call.method !== 'GET'), []);
  assert.equal(storage.store.get(SOURCE_PATH).length, SMOOTH.length);
});

test('a picture whose full copy would not be smaller keeps only the thumbnail, and still answers derived', async (t) => {
  const encoder = await loadImageEncoder();
  if (!encoder) {
    t.skip('sharp is not installed on this platform');
    return;
  }
  const bridge = fakeBridge({ message: { mediaStoragePath: SOURCE_PATH } });
  const storage = fakeStorage({ objects: { [SOURCE_PATH]: ORIGINAL } });
  const res = await withServer({ env: { IMAGE_PIPELINE_ENABLED: 'true' }, bridge, storage }, ({ post }) => post('/api/chat/media-finalize', { chatId: CHAT, messageId: 'msg1' }));
  const body = await res.json();
  assert.equal(body.derived, true, JSON.stringify(body));
  assert.deepEqual(storage.calls.filter((call) => call.method === 'POST').map((call) => call.path), [
    `private_chats/${CHAT}/uidA/msg1.thumb.webp`
  ]);
  assert.equal(body.variants.full, undefined);
  assert.equal(body.variants.thumb.path, `private_chats/${CHAT}/uidA/msg1.thumb.webp`);
});

test('a processing failure answers 200 with no derivatives and leaves the original as the only copy', async (t) => {
  const encoder = await loadImageEncoder();
  if (!encoder) {
    t.skip('sharp is not installed on this platform');
    return;
  }
  const bridge = fakeBridge({ message: { mediaStoragePath: SOURCE_PATH } });
  // The object the message names is not there any more.
  const storage = fakeStorage({ objects: {} });
  const res = await withServer({ env: { IMAGE_PIPELINE_ENABLED: 'true' }, bridge, storage }, ({ post }) => post('/api/chat/media-finalize', { chatId: CHAT, messageId: 'msg1' }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.derived, false);
  assert.equal(body.code, 'SOURCE_MISSING');
  assert.deepEqual(storage.calls.filter((call) => call.method === 'POST'), []);
  assert.deepEqual(bridge.writes, []);
});

test('a storage write that fails leaves no metadata pointing at nothing', async (t) => {
  const encoder = await loadImageEncoder();
  if (!encoder) {
    t.skip('sharp is not installed on this platform');
    return;
  }
  const bridge = fakeBridge({ message: { mediaStoragePath: SOURCE_PATH } });
  const storage = fakeStorage({ objects: { [SOURCE_PATH]: ORIGINAL }, failUpload: true });
  const res = await withServer({ env: { IMAGE_PIPELINE_ENABLED: 'true' }, bridge, storage }, ({ post }) => post('/api/chat/media-finalize', { chatId: CHAT, messageId: 'msg1' }));
  const body = await res.json();
  assert.equal(body.derived, false);
  assert.equal(body.code, 'STORAGE_WRITE_FAILED');
  assert.deepEqual(bridge.writes, []);
  assert.equal(storage.store.get(SOURCE_PATH).length, ORIGINAL.length);
});

test('a message whose media an admin took down is not processed', async () => {
  const bridge = fakeBridge({ message: { mediaStoragePath: SOURCE_PATH, mediaRemovedByModeration: true } });
  const storage = fakeStorage({ objects: { [SOURCE_PATH]: ORIGINAL } });
  const res = await withServer({ env: { IMAGE_PIPELINE_ENABLED: 'true' }, bridge, storage }, ({ post }) => post('/api/chat/media-finalize', { chatId: CHAT, messageId: 'msg1' }));
  assert.equal(res.status, 410);
  assert.deepEqual(storage.calls, []);
});

test('a caller outside the chat is refused before any object is named', async () => {
  const bridge = fakeBridge({ message: { mediaStoragePath: SOURCE_PATH } });
  const storage = fakeStorage({ objects: { [SOURCE_PATH]: ORIGINAL } });
  const res = await withServer({ env: { IMAGE_PIPELINE_ENABLED: 'true' }, bridge, storage }, ({ post }) => post('/api/chat/media-finalize', { chatId: 'uidB_uidC', messageId: 'msg1' }));
  assert.equal(res.status, 403);
  assert.deepEqual(storage.calls, []);
});
