// Where the derivatives go, and what happens when the storage call is the thing that fails.
//
// The storage API is a fake here, not a bucket: what these cases pin is the shape of the paths (the
// two prefixes have different rules and one of them is signed before a payment), that the original
// object is never written to or deleted, and that every failure answers a code instead of throwing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DERIVATIVE_CACHE_CONTROL,
  PAID_THUMB_PREFIX,
  deriveImageDerivatives,
  derivativeObjectPath,
  variantsMetadata
} from '../src/mediaDerivatives.js';
import { FULL_QUALITY, THUMB_QUALITY } from '../src/imagePipeline.js';

const CHAT = 'uidA_uidB';
const BUCKET = 'huh-test.appspot.com';
// The original is a real 900x675 JPEG, so the type the pipeline acts on is sniffed from bytes the
// way it is in production rather than asserted by the test.
const ORIGINAL = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'photo-900x675.jpg'));

/** A fake admin bridge: a project, a bucket and an access token, and nothing that touches a network. */
function fakeBridge() {
  return {
    getProjectId: () => 'huh-test',
    getStorageBucket: () => BUCKET,
    getAccessTokenForScope: async () => 'test-token',
    getStorageSigner: () => null
  };
}

function objectPathFromUrl(url) {
  const withoutQuery = String(url).split('?')[0];
  const marker = withoutQuery.indexOf('/o/');
  if (marker < 0) return '';
  return decodeURIComponent(withoutQuery.slice(marker + 3));
}

/**
 * The four storage calls this module makes, over an in-memory map of objects.
 * Every call is recorded, which is how "the original was never touched" is checked.
 */
function fakeStorage({ objects = {}, failRead = false, failWrite = false } = {}) {
  const store = new Map(Object.entries(objects));
  const calls = [];
  const respond = ({ ok = true, status = 200, body = Buffer.alloc(0), headers = {} }) => ({
    ok,
    status,
    headers: { get: (name) => headers[String(name).toLowerCase()] ?? null },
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
    const name = new URL(target).searchParams.get('name') ? decodeURIComponent(new URL(target).searchParams.get('name')) : '';
    const path = name || objectPathFromUrl(target);
    calls.push({ method, url: target, path, contentType: init.headers?.['Content-Type'] || '', body: init.body, hasBody: Boolean(init.body) });
    if (method === 'POST' && target.includes('/upload/')) {
      if (failWrite) return respond({ ok: false, status: 500 });
      store.set(path, Buffer.from(init.body));
      return respond({ status: 200, body: Buffer.from('{}') });
    }
    if (method === 'PATCH') return respond({ status: 200, body: Buffer.from('{}') });
    if (method === 'DELETE') {
      store.delete(path);
      return respond({ status: 204 });
    }
    // A metadata read (`?fields=size`) or the bytes (`?alt=media`).
    const stored = store.get(path);
    if (!stored) return respond({ ok: false, status: 404 });
    if (target.includes('alt=media')) {
      if (failRead) return respond({ ok: false, status: 503 });
      return respond({ status: 200, body: stored, headers: { 'content-length': String(stored.length) } });
    }
    return respond({ status: 200, body: Buffer.from(JSON.stringify({ size: stored.length })) });
  };
  return { fetchImpl, calls, store };
}

/** Answers the box it was asked for, so the sizes below are the ones the plan decided. */
function fakeEncoder({ inspectWidth = 900, inspectHeight = 675, thumbBytes = 15_318, fullBytes = 60_000 } = {}) {
  return {
    async inspect() {
      return { format: 'jpeg', width: inspectWidth, height: inspectHeight };
    },
    async encode({ width, height, quality }) {
      const size = quality === THUMB_QUALITY ? thumbBytes : fullBytes;
      return { bytes: Buffer.alloc(size, 3), width, height };
    }
  };
}

test('a chat image\'s derivatives sit beside it, under the same chat, the same uid and the same message id', () => {
  const source = `private_chats/${CHAT}/uidA/msg1.jpg`;
  assert.equal(derivativeObjectPath({ chatId: CHAT, messageId: 'msg1', objectPath: source, variant: 'thumb' }), `private_chats/${CHAT}/uidA/msg1.thumb.webp`);
  assert.equal(derivativeObjectPath({ chatId: CHAT, messageId: 'msg1', objectPath: source, variant: 'full' }), `private_chats/${CHAT}/uidA/msg1.full.webp`);
});

test('a paid image\'s thumbnail is on its own prefix, because the buyer reads it before paying', () => {
  const source = `paid_media/${CHAT}/uidB/msg1.jpg`;
  assert.equal(derivativeObjectPath({ chatId: CHAT, messageId: 'msg1', objectPath: source, variant: 'thumb' }), `${PAID_THUMB_PREFIX}${CHAT}/msg1.webp`);
  // The full bytes of a paid image are the object the buyer pays for. There is no derivative of them.
  assert.equal(derivativeObjectPath({ chatId: CHAT, messageId: 'msg1', objectPath: source, variant: 'full' }), null);
});

test('a path outside this chat, or named for another message, has no derivative', () => {
  assert.equal(derivativeObjectPath({ chatId: CHAT, messageId: 'msg1', objectPath: 'private_chats/other_chat/uidA/msg1.jpg', variant: 'thumb' }), null);
  assert.equal(derivativeObjectPath({ chatId: CHAT, messageId: 'msg1', objectPath: `private_chats/${CHAT}/uidA/msg2.jpg`, variant: 'thumb' }), null);
  assert.equal(derivativeObjectPath({ chatId: CHAT, messageId: 'msg1', objectPath: `private_chats/${CHAT}/uidA/msg10.jpg`, variant: 'thumb' }), null);
  // A staged paid tier is not the picture: the thumbnail comes from the object named for the message.
  assert.equal(derivativeObjectPath({ chatId: CHAT, messageId: 'msg1', objectPath: `paid_media/${CHAT}/uidB/msg1_t2.jpg`, variant: 'thumb' }), null);
});

test('a path that means to leave its folder is refused on sight', () => {
  assert.equal(derivativeObjectPath({ chatId: CHAT, messageId: 'msg1', objectPath: `private_chats/${CHAT}/uidA/../msg1.jpg`, variant: 'thumb' }), null);
  assert.equal(derivativeObjectPath({ chatId: 'uidA_uidB/../../x', messageId: 'msg1', objectPath: `private_chats/${CHAT}/uidA/msg1.jpg`, variant: 'thumb' }), null);
  assert.equal(derivativeObjectPath({ chatId: CHAT, messageId: 'msg1', objectPath: `private_chats/${CHAT}/uidA/msg1.jpg`, variant: 'huge' }), null);
});

test('the metadata a client chooses from carries a path and a size, never a signed URL', () => {
  const meta = variantsMetadata({
    variants: { thumb: { path: 'private_chats/c/u/m.thumb.webp', width: 512, height: 384, bytes: 15_318, contentType: 'image/webp' } },
    width: 900,
    height: 675,
    sourceBytes: 145_496,
    nowMs: 1_700_000_000_000
  });
  assert.equal(meta.pipeline, 'v1');
  assert.equal(meta.thumb.path, 'private_chats/c/u/m.thumb.webp');
  assert.equal(meta.thumb.bytes, 15_318);
  assert.equal(meta.sourceBytes, 145_496);
  assert.equal(meta.derivedAtMs, 1_700_000_000_000);
  assert.equal(meta.thumb.url, undefined);
});

test('a chat image gets both derivatives, written as WebP with a year of cache, and the original is untouched', async () => {
  const source = `private_chats/${CHAT}/uidA/msg1.jpg`;
  const storage = fakeStorage({ objects: { [source]: ORIGINAL } });
  const outcomes = [];
  const out = await deriveImageDerivatives({
    adminBridge: fakeBridge(),
    fetchImpl: storage.fetchImpl,
    encoder: fakeEncoder(),
    chatId: CHAT,
    messageId: 'msg1',
    objectPath: source,
    scope: 'chat',
    count: (labels) => outcomes.push(labels.outcome)
  });
  assert.equal(out.ok, true, JSON.stringify(out));
  const writes = storage.calls.filter((call) => call.method === 'POST');
  assert.deepEqual(writes.map((call) => call.path).sort(), [
    `private_chats/${CHAT}/uidA/msg1.full.webp`,
    `private_chats/${CHAT}/uidA/msg1.thumb.webp`
  ]);
  for (const write of writes) assert.equal(write.contentType, 'image/webp');
  // The cache header is what stops a re-signed URL being a re-download.
  const patches = storage.calls.filter((call) => call.method === 'PATCH');
  assert.equal(patches.length, 2);
  for (const patch of patches) assert.equal(JSON.parse(patch.body).cacheControl, DERIVATIVE_CACHE_CONTROL);
  // Nothing wrote, replaced or deleted the original.
  const touchedOriginal = storage.calls.filter((call) => call.path === source && call.method !== 'GET');
  assert.deepEqual(touchedOriginal, []);
  assert.equal(storage.store.get(source).length, ORIGINAL.length);
  assert.deepEqual(outcomes, ['derived']);
  assert.equal(out.variants.thumb.bytes, 15_318);
  assert.equal(out.variants.full.bytes, 60_000);
});

test('a paid image gets a thumbnail only, and its original is not re-encoded', async () => {
  const source = `paid_media/${CHAT}/uidB/msg1.jpg`;
  const storage = fakeStorage({ objects: { [source]: ORIGINAL } });
  const out = await deriveImageDerivatives({
    adminBridge: fakeBridge(),
    fetchImpl: storage.fetchImpl,
    encoder: fakeEncoder(),
    chatId: CHAT,
    messageId: 'msg1',
    objectPath: source,
    scope: 'paid'
  });
  assert.equal(out.ok, true, JSON.stringify(out));
  const writes = storage.calls.filter((call) => call.method === 'POST');
  assert.deepEqual(writes.map((call) => call.path), [`${PAID_THUMB_PREFIX}${CHAT}/msg1.webp`]);
  assert.equal(out.variants.full, undefined);
  assert.deepEqual(storage.calls.filter((call) => call.path === source && call.method !== 'GET'), []);
});

test('with no encoder nothing is read and nothing is written, and the state is counted', async () => {
  const source = `private_chats/${CHAT}/uidA/msg1.jpg`;
  const storage = fakeStorage({ objects: { [source]: ORIGINAL } });
  const outcomes = [];
  const out = await deriveImageDerivatives({
    adminBridge: fakeBridge(),
    fetchImpl: storage.fetchImpl,
    encoder: null,
    chatId: CHAT,
    messageId: 'msg1',
    objectPath: source,
    count: (labels) => outcomes.push(labels.outcome)
  });
  assert.equal(out.ok, false);
  assert.equal(out.code, 'ENCODER_UNAVAILABLE');
  assert.deepEqual(storage.calls, []);
  assert.deepEqual(outcomes, ['encoder_unavailable']);
});

test('a source that is gone is a code, not an exception', async () => {
  const source = `private_chats/${CHAT}/uidA/msg1.jpg`;
  const storage = fakeStorage({ objects: {} });
  const outcomes = [];
  const out = await deriveImageDerivatives({
    adminBridge: fakeBridge(),
    fetchImpl: storage.fetchImpl,
    encoder: fakeEncoder(),
    chatId: CHAT,
    messageId: 'msg1',
    objectPath: source,
    count: (labels) => outcomes.push(labels.outcome)
  });
  assert.equal(out.ok, false);
  assert.equal(out.code, 'SOURCE_MISSING');
  assert.deepEqual(outcomes, ['source_missing']);
  assert.deepEqual(storage.calls.filter((call) => call.method !== 'GET'), []);
});

test('a write that fails leaves the original as the only copy, and says so', async () => {
  const source = `private_chats/${CHAT}/uidA/msg1.jpg`;
  const storage = fakeStorage({ objects: { [source]: ORIGINAL }, failWrite: true });
  const outcomes = [];
  const out = await deriveImageDerivatives({
    adminBridge: fakeBridge(),
    fetchImpl: storage.fetchImpl,
    encoder: fakeEncoder(),
    chatId: CHAT,
    messageId: 'msg1',
    objectPath: source,
    count: (labels) => outcomes.push(labels.outcome)
  });
  assert.equal(out.ok, false);
  assert.equal(out.code, 'STORAGE_WRITE_FAILED');
  assert.equal(storage.store.get(source).length, ORIGINAL.length);
  assert.deepEqual(outcomes, ['write_failed']);
});

test('a path this module cannot place is refused before anything is read', async () => {
  const storage = fakeStorage({ objects: {} });
  const out = await deriveImageDerivatives({
    adminBridge: fakeBridge(),
    fetchImpl: storage.fetchImpl,
    encoder: fakeEncoder(),
    chatId: CHAT,
    messageId: 'msg1',
    objectPath: 'elsewhere/msg1.jpg'
  });
  assert.equal(out.ok, false);
  assert.equal(out.code, 'INVALID_PATH');
  assert.deepEqual(storage.calls, []);
});

test('an undecodable source is counted as such and no object is written', async () => {
  const source = `private_chats/${CHAT}/uidA/msg1.jpg`;
  const storage = fakeStorage({ objects: { [source]: Buffer.from('not an image') } });
  const outcomes = [];
  const out = await deriveImageDerivatives({
    adminBridge: fakeBridge(),
    fetchImpl: storage.fetchImpl,
    encoder: { inspect: async () => null, encode: async () => ({ bytes: Buffer.alloc(1), width: 1, height: 1 }) },
    chatId: CHAT,
    messageId: 'msg1',
    objectPath: source,
    count: (labels) => outcomes.push(labels.outcome)
  });
  assert.equal(out.ok, false);
  assert.equal(out.code, 'UNDECODABLE');
  assert.deepEqual(outcomes, ['not_decodable']);
  assert.deepEqual(storage.calls.filter((call) => call.method === 'POST'), []);
});

test('the full copy is not written when the encoder could not make it smaller', async () => {
  const source = `private_chats/${CHAT}/uidA/msg1.jpg`;
  const storage = fakeStorage({ objects: { [source]: ORIGINAL } });
  const out = await deriveImageDerivatives({
    adminBridge: fakeBridge(),
    fetchImpl: storage.fetchImpl,
    encoder: fakeEncoder({ fullBytes: 200_000 }),
    chatId: CHAT,
    messageId: 'msg1',
    objectPath: source
  });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(out.variants.full, undefined);
  assert.deepEqual(out.skipped, ['FULL_NOT_SMALLER']);
  assert.deepEqual(storage.calls.filter((call) => call.method === 'POST').map((call) => call.path), [`private_chats/${CHAT}/uidA/msg1.thumb.webp`]);
});

test('the quality in the plan is the quality the encoder is asked for', async () => {
  const source = `private_chats/${CHAT}/uidA/msg1.jpg`;
  const storage = fakeStorage({ objects: { [source]: ORIGINAL } });
  const asked = [];
  const encoder = {
    inspect: async () => ({ format: 'jpeg', width: 900, height: 675 }),
    async encode({ width, height, quality }) {
      asked.push({ width, height, quality });
      return { bytes: Buffer.alloc(quality === THUMB_QUALITY ? 4000 : 60_000, 1), width, height };
    }
  };
  await deriveImageDerivatives({ adminBridge: fakeBridge(), fetchImpl: storage.fetchImpl, encoder, chatId: CHAT, messageId: 'msg1', objectPath: source });
  assert.deepEqual(asked, [
    { width: 512, height: 384, quality: THUMB_QUALITY },
    { width: 900, height: 675, quality: FULL_QUALITY }
  ]);
});
