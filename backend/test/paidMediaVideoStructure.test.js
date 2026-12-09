// The paid video path copies a rendition instead of rebuilding it, so before this the only thing
// between a seller's file and a buyer's screen was `sniffMediaType` reading four bytes of header. A
// file truncated in the middle of a box, or one whose header says mp4 and whose body is anything,
// was copied and handed over after the charge.
//
// The container walk lives in `mp4Structure.js` and both halves call it: the delivery refuses a
// broken file with its own reason code, and the route's pre-charge gate refuses the same bytes
// before any coin moves. It is deliberately structural - ftyp first, every declared box size inside
// the file, a moov present - and it says what it cannot do: it does not decode, so a file with a
// well-formed layout and no playable track passes. Pretending otherwise would need a decoder the
// server does not have.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectMp4Structure } from '../src/mp4Structure.js';
import { buildMinimalMp4 } from './helpers/paidMediaBytes.js';
import { deliverablePaidMediaBytes } from '../src/paidMediaDelivery.js';
import { createCallServer } from '../src/server.js';

const MP4 = buildMinimalMp4();

test('a well-formed container passes', () => {
  assert.deepEqual(inspectMp4Structure(MP4).ok, true);
});

test('a file cut inside a box is refused as truncated', () => {
  // Drop the tail: the last box now promises more bytes than the file holds.
  const truncated = MP4.subarray(0, MP4.length - 20);
  const verdict = inspectMp4Structure(truncated);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.code, 'MP4_TRUNCATED');
});

test('a file whose header is not mp4 is refused', () => {
  const notMp4 = Buffer.concat([Buffer.from([0, 0, 0, 16]), Buffer.from('junkjunk', 'latin1'), Buffer.alloc(32)]);
  const verdict = inspectMp4Structure(notMp4);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.code, 'MP4_NOT_MP4');
});

test('a file with no index box is refused', () => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(16, 0);
  head.write('ftyp', 4, 'latin1');
  const ftyp = Buffer.concat([head, Buffer.from('isomiso2', 'latin1')]);
  const verdict = inspectMp4Structure(Buffer.concat([ftyp, Buffer.alloc(64)]));
  assert.equal(verdict.ok, false);
  // The trailing zeros are a box header of size 0, which the walk reads as "to end of file".
  assert.ok(['MP4_NO_INDEX', 'MP4_BAD_BOX', 'MP4_TRUNCATED'].includes(verdict.code), verdict.code);
});

test('a second ftyp is refused', () => {
  const ftypHead = Buffer.alloc(8);
  ftypHead.writeUInt32BE(20, 0);
  ftypHead.write('ftyp', 4, 'latin1');
  const ftyp = Buffer.concat([ftypHead, Buffer.from('isomisomiso2', 'latin1')]);
  const verdict = inspectMp4Structure(Buffer.concat([ftyp, ftyp, buildMinimalMp4()]));
  assert.equal(verdict.ok, false);
  assert.equal(verdict.code, 'MP4_DUPLICATE_FTYP');
});

test('a box that declares a size smaller than its own header is refused', () => {
  const ftypHead = Buffer.alloc(8);
  ftypHead.writeUInt32BE(20, 0);
  ftypHead.write('ftyp', 4, 'latin1');
  const ftyp = Buffer.concat([ftypHead, Buffer.from('isomisomiso2', 'latin1')]);
  const badBox = Buffer.alloc(8);
  badBox.writeUInt32BE(4, 0);
  badBox.write('moov', 4, 'latin1');
  const verdict = inspectMp4Structure(Buffer.concat([ftyp, badBox]));
  assert.equal(verdict.ok, false);
  assert.equal(verdict.code, 'MP4_BAD_BOX');
});

test('a video document whose object is a JPEG is refused as not-a-video, never as not-an-image', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
  assert.throws(
    () => deliverablePaidMediaBytes(jpeg, { mediaKind: 'video' }),
    (err) => err.code === 'MEDIA_NOT_DELIVERABLE' && err.details?.reason === 'VIDEO_NOT_MP4'
  );
  // A short file that is neither: same answer, because the document is a video.
  assert.throws(
    () => deliverablePaidMediaBytes(Buffer.from('nope', 'utf8'), { mediaKind: 'video' }),
    (err) => err.details?.reason === 'VIDEO_NOT_MP4'
  );
  // And an image document still gets the image vocabulary, so the two do not collapse.
  assert.throws(
    () => deliverablePaidMediaBytes(Buffer.from('nope', 'utf8')),
    (err) => err.details?.reason !== 'VIDEO_NOT_MP4'
  );
});

test('the delivery refuses a broken video instead of copying it', () => {
  const truncated = MP4.subarray(0, MP4.length - 20);
  assert.throws(
    () => deliverablePaidMediaBytes(truncated),
    (err) => err.code === 'MEDIA_NOT_DELIVERABLE' && err.details?.reason === 'MP4_TRUNCATED'
  );
  const ok = deliverablePaidMediaBytes(MP4);
  assert.equal(ok.mediaType, 'mp4');
  assert.equal(ok.bytes, MP4);
});

// --- the route: a video the delivery cannot hand over is refused before the charge ---

const CHAT = 'buyerA_seller';
const BUCKET = 'bucket-1';
const MSG = 'm1';
const videoTier = (stage) => `paid_media/${CHAT}/seller/${MSG}_v${stage}.mp4`;

function fakeBridge(docs) {
  const store = new Map(Object.entries(docs));
  return {
    store,
    async getDocument({ path }) {
      return store.has(path)
        ? { configured: true, exists: true, fields: { ...store.get(path) } }
        : { configured: true, exists: false, fields: {} };
    },
    async setDocument({ path, fields = {}, merge = true } = {}) {
      store.set(path, { ...(merge ? store.get(path) || {} : {}), ...fields });
      return { configured: true, ok: true };
    },
    getProjectId: () => 'demo-proj',
    async getAccessTokenForScope() {
      return 'storage-token';
    }
  };
}

async function setup({ objectBytes }) {
  const docs = {
    [`private_chats/${CHAT}/protected/${MSG}`]: {
      senderId: 'seller',
      recipientId: 'buyerA',
      participantIds: ['buyerA', 'seller'],
      mediaKind: 'video',
      mediaUri: `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(videoTier(4))}?alt=media`,
      mediaStoragePath: videoTier(4),
      mediaTierPaths: [1, 2, 3, 4].map(videoTier),
      mediaDurationMs: 8000,
      mediaPriceCoins: 100
    },
    [`private_chats/${CHAT}/messages/${MSG}`]: {
      senderId: 'seller',
      recipientId: 'buyerA',
      participantIds: ['buyerA', 'seller'],
      hasPaidMedia: true,
      isUnlocked: false
    }
  };
  const bridge = fakeBridge(docs);
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    const href = String(url);
    calls.push({ href, method: opts.method || 'GET', body: opts.body });
    if (href.includes('/copyTo/')) return new Response('', { status: 200 });
    if (href.includes('uploadType=media')) return new Response('{}', { status: 200 });
    if (href.includes('alt=media')) return new Response(objectBytes, { status: 200 });
    if (href.includes('/storage/v1/b/')) {
      const objectPath = decodeURIComponent(href.split('/o/')[1].split('?')[0]);
      return new Response(JSON.stringify({
        size: String(1000 + Number(objectPath.match(/_v(\d)\.mp4$/)?.[1] || 1) * 100),
        contentType: 'video/mp4'
      }), { status: 200 });
    }
    return new Response('', { status: 200 });
  };
  const { server, getLedger } = createCallServer({
    env: {
      LIVEKIT_URL: 'wss://t.local',
      LIVEKIT_API_KEY: 'k',
      LIVEKIT_API_SECRET: 's-12345678901234567890',
      PAID_MEDIA_ENABLED: 'true',
      PAID_VIDEO_ENABLED: 'true'
    },
    tokenVerifier: async (t) => ({
      'u:buyerA': { uid: 'buyerA', name: 'B', email: 'b@huh.app', isAdmin: false },
      'u:seller': { uid: 'seller', name: 'S', email: 's@huh.app', isAdmin: false }
    }[t] || null),
    firebaseAdminBridge: bridge,
    fetchImpl
  });
  const ledger = await getLedger();
  for (const uid of ['seller', 'buyerA']) {
    await ledger.submitAgeVerification({ uid, displayName: uid, email: `${uid}@e.com`, dob: '1994-06-15', acceptedTermsAt: 10, acceptedPrivacyAt: 10 });
    await ledger.reviewAgeVerification({ reviewerUid: 'admin_a', targetUid: uid, decision: 'APPROVED' });
  }
  await ledger.creditPlayPurchase({
    uid: 'buyerA', packageId: 'pkg', productId: 'ayer_coins_100', coinsCredited: 500, priceUsd: 1, purchaseToken: 'pt_buyerA'
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const unlock = (extra = {}) => fetch(`${base}/api/paid-media/unlock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer u:buyerA' },
    body: JSON.stringify({ chatId: CHAT, messageId: MSG, ...extra })
  });
  const balance = async (uid) => (await ledger.ensureUser({ uid })).wallet.pointsBalance;
  const close = () => new Promise((r) => server.close(r));
  return { bridge, calls, unlock, balance, close };
}

test('a video whose container is broken is refused before the charge', async () => {
  const s = await setup({ objectBytes: MP4.subarray(0, MP4.length - 20) });
  try {
    const start = await s.balance('buyerA');
    const res = await s.unlock({ stage: 1 });
    const body = await res.json();
    assert.equal(res.status, 422, JSON.stringify(body));
    assert.equal(body.error, 'MEDIA_NOT_DELIVERABLE');
    assert.equal(body.reason, 'MP4_TRUNCATED');
    assert.equal(await s.balance('buyerA'), start, 'nothing was charged for a video nobody can play');
    assert.equal(s.calls.filter((c) => c.href.includes('uploadType=media')).length, 0, 'nothing was uploaded');
    assert.notEqual(s.bridge.store.get(`private_chats/${CHAT}/messages/${MSG}`)?.isUnlocked, true);
  } finally {
    await s.close();
  }
});
