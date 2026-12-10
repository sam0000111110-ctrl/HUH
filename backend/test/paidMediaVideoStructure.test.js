// The paid video path copies a rendition instead of rebuilding it, so before this the only thing
// between a seller's file and a buyer's screen was `sniffMediaType` reading four bytes of header. A
// file truncated in the middle of a box, or one whose header says mp4 and whose body is anything,
// was copied and handed over after the charge.
//
// The kind the document declares and the kind the bytes are have to agree in both directions, so a
// video document whose object is not a container and an image document whose object is one are both
// refused before the charge.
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
import { buildMinimalMp4, JPEG_1X1 } from './helpers/paidMediaBytes.js';
import { deliverablePaidMediaBytes, assertVideoDeliverableByRange } from '../src/paidMediaDelivery.js';
import { createCallServer } from '../src/server.js';
import { hasVideoRenditionTiers } from '../src/paidVideo.js';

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
  // And an image document still gets the image vocabulary, so the two do not collapse. The reason is
  // named rather than excluded: `!== 'VIDEO_NOT_MP4'` passed for any other answer at all, including
  // none, so it could not tell the image path's own refusal from a path that stopped giving one.
  // The image path throws with `reason: normalised.code`, and `normaliseChatImage` answers
  // NOT_A_JPEG for these bytes.
  assert.throws(
    () => deliverablePaidMediaBytes(Buffer.from('nope', 'utf8')),
    (err) => err.details?.reason === 'NOT_A_JPEG'
  );
});

test('a name alone does not make a document a video', () => {
  // `mediaKind` is absent on every paid image and the rules allow it to be absent, so a document
  // that declares nothing is an image. The object's name used to promote it: mp4 bytes uploaded as
  // `<msgId>.mp4` were copied as a rendition and sold at the photo price, past the video price
  // band, the duration cap and the four-tier structure. The name is checked against the tier list a
  // real rendition carries, and against nothing else.
  const tiers = [1, 2, 3, 4].map((k) => `paid_media/c1/u1/m1_v${k}.mp4`);
  const where = { chatId: 'c1', sellerUid: 'u1', messageId: 'm1' };
  // The tier fact comes from `paidVideo.js`, which owns what a video is; the delivery is told the
  // answer rather than counting tiers itself.
  assert.equal(hasVideoRenditionTiers({ tiers, ...where }), true);
  assert.equal(hasVideoRenditionTiers({ tiers: [tiers[0]], ...where }), false);
  assert.equal(hasVideoRenditionTiers({ tiers: null, ...where }), false);
  // Four tiers is not the shape: a staged image reveal has four as well, and naming its last tier
  // `.mp4` used to be enough to be classified as a video and sold as a rendition.
  const imageReveal = [1, 2, 3].map((k) => `paid_media/c1/u1/m1_t${k}.jpg`).concat('paid_media/c1/u1/m1_t4.mp4');
  assert.equal(hasVideoRenditionTiers({ tiers: imageReveal, ...where }), false);
  // Nor is the right name in the wrong folder, or the right paths for another message.
  assert.equal(hasVideoRenditionTiers({ tiers, ...where, messageId: 'm2' }), false);
  assert.equal(hasVideoRenditionTiers({ tiers, ...where, sellerUid: 'u2' }), false);
  // Undeclared, named as a video, no tier list: an image document, and its bytes are a container.
  assert.throws(
    () => deliverablePaidMediaBytes(MP4, { mediaPath: 'paid_media/c1/u1/m1.mp4' }),
    (err) => err.code === 'MEDIA_NOT_DELIVERABLE' && err.details?.reason === 'IMAGE_NOT_IMAGE'
  );
  // A real photo that happens to be named `.mp4` is still a photo: it is delivered, not refused
  // with the video's vocabulary.
  const photo = deliverablePaidMediaBytes(JPEG_1X1, { mediaPath: 'paid_media/c1/u1/m1.mp4' });
  assert.equal(photo.mediaType, 'image/jpeg');
  // With the four tiers, the same name and the same bytes are a video rendition.
  const rendition = deliverablePaidMediaBytes(MP4, { mediaPath: 'paid_media/c1/u1/m1_v4.mp4', hasRenditionTiers: hasVideoRenditionTiers({ tiers, ...where }) });
  assert.equal(rendition.mediaType, 'mp4');
  // A declared video is a video whatever the name and the tiers say, and a JPEG under it is refused
  // as not-a-video rather than as not-an-image.
  assert.throws(
    () => deliverablePaidMediaBytes(JPEG_1X1, { mediaKind: 'video' }),
    (err) => err.details?.reason === 'VIDEO_NOT_MP4'
  );
});

test('the delivery refuses a broken video instead of copying it', () => {
  const truncated = MP4.subarray(0, MP4.length - 20);
  assert.throws(
    () => deliverablePaidMediaBytes(truncated, { mediaKind: 'video' }),
    (err) => err.code === 'MEDIA_NOT_DELIVERABLE' && err.details?.reason === 'MP4_TRUNCATED'
  );
  const ok = deliverablePaidMediaBytes(MP4, { mediaKind: 'video' });
  assert.equal(ok.mediaType, 'mp4');
  assert.equal(ok.bytes, MP4);
});

test('an image document whose object is a container is refused as not-an-image', () => {
  // The direction that was open, and it was open because this file asserted it closed: the document
  // says image, the bytes are a video, and the delivery copied them to the buyer's delivered path
  // as an mp4 rendition under a photo the buyer had paid for. The refusal names the mismatch rather
  // than the file, so a buyer of a photo that turned out to be a video is not told their file is
  // broken.
  assert.throws(
    () => deliverablePaidMediaBytes(MP4),
    (err) => err.code === 'MEDIA_NOT_DELIVERABLE' && err.details?.reason === 'IMAGE_NOT_IMAGE'
  );
  // Broken or whole, the mismatch is what is refused, so the reason does not depend on the walk.
  const truncated = MP4.subarray(0, MP4.length - 20);
  assert.throws(
    () => deliverablePaidMediaBytes(truncated),
    (err) => err.details?.reason === 'IMAGE_NOT_IMAGE'
  );
  // The same bytes pass when the document declares itself a video: the check is the declaration
  // against the bytes, not the file on its own.
  const ok = deliverablePaidMediaBytes(MP4, { mediaKind: 'video' });
  assert.equal(ok.mediaType, 'mp4');
});

// --- the route: a video the delivery cannot hand over is refused before the charge ---
//
// The gate reads a rendition's headers by range rather than downloading it, so the fake below serves
// ranges and reports each object's real length: a fake that answered a made-up size, or only whole
// objects, would be answering requests the route no longer makes.

const CHAT = 'buyerA_seller';
const BUCKET = 'bucket-1';
const MSG = 'm1';
const videoTier = (stage) => `paid_media/${CHAT}/seller/${MSG}_v${stage}.mp4`;

/** One tier's rendition: the tiers have to grow, which is what the tier inspection checks. */
const rendition = (stage) => buildMinimalMp4({ mdatBytes: 64 + stage * 100 });
const cutTail = (bytes) => bytes.subarray(0, bytes.length - 20);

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

async function setup({ makeBytes, ignoreRange = false, shiftRange = 0, omitContentRange = false, shortRange = false, shortFallback = false, metaPad = 0, allRangesStatus = 0, copyStatus = 0, metaGeneration = '17', objectGeneration = '17' }) {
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
  const served = { bytes: 0 };
  const fetchImpl = async (url, opts = {}) => {
    const href = String(url);
    const range = (opts.headers || {}).Range || null;
    calls.push({ href, method: opts.method || 'GET', range });
    if (href.includes('/copyTo/')) {
      // What the storage API does with a precondition, modelled rather than assumed: a copy that
      // names a generation the object no longer has is refused, and a copy that names none takes
      // whatever is at the path now - which is the hole the pin closes, so a fake that ignored the
      // parameter would make the replaced-object test pass without the fix.
      const asked = /[?&]ifSourceGenerationMatch=([^&]+)/.exec(href)?.[1] || null;
      if (asked && asked !== objectGeneration) return new Response('', { status: 412 });
      return new Response('', { status: copyStatus || 200 });
    }
    if (href.includes('uploadType=media')) return new Response('{}', { status: 200 });
    const objectPath = decodeURIComponent(href.split('/o/')[1].split('?')[0]);
    const bytes = makeBytes(Number(objectPath.match(/_v(\d)\.mp4$/)?.[1] || 1));
    if (href.includes('alt=media')) {
      // An object that refuses every range, which is what one that shrank to nothing after the
      // metadata call looks like from here.
      if (allRangesStatus) return new Response('', { status: allRangesStatus });
      const asked = /^bytes=(\d+)-(\d+)$/.exec(String(range || ''));
      if (asked && !ignoreRange) {
        // A range server answers with the bytes it is sending and says where they start, which is
        // what the reader checks before it treats them as the header at the offset it asked for.
        const at = Number(asked[1]) + shiftRange;
        if (at >= bytes.length) return new Response('', { status: 416 });
        let body = bytes.subarray(at, at + (Number(asked[2]) - Number(asked[1])) + 1);
        // A range server that answers short while still naming the right start: the body is not the
        // bytes at `at` for as long as the request asked, so it is not usable either.
        if (shortRange) body = body.subarray(0, Math.max(0, body.length - 1));
        served.bytes += body.length;
        const headers = omitContentRange ? {} : { 'Content-Range': `bytes ${at}-${at + body.length - 1}/${bytes.length}` };
        return new Response(body, { status: 206, headers });
      }
      // No range support. The whole object, unless the case is about a server that answers with
      // something that is not the whole object, which is unplaceable and therefore unusable.
      const whole = shortFallback ? bytes.subarray(0, Math.max(0, bytes.length - 4)) : bytes;
      served.bytes += whole.length;
      return new Response(whole, { status: 200 });
    }
    if (href.includes('/storage/v1/b/')) {
      // A length the object does not have, which is what a replaced upload looks like between the
      // metadata call and the reads.
      return new Response(JSON.stringify({ size: String(bytes.length + metaPad), contentType: 'video/mp4', generation: metaGeneration }), { status: 200 });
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
  return { bridge, calls, served, unlock, balance, close };
}

test('a video whose container is broken is refused before the charge', async () => {
  const s = await setup({ makeBytes: (stage) => cutTail(rendition(stage)) });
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

test('a video document whose object is a JPEG is refused as not-a-video before the charge', async () => {
  // The gate decides this from the first bytes it reads rather than from the bytes it downloaded, so
  // the refusal has to keep the delivery's own vocabulary: a buyer whose video file is a photo is
  // told the video is not a video, not that some container is malformed.
  const s = await setup({ makeBytes: (stage) => Buffer.concat([JPEG_1X1, Buffer.alloc(stage * 100)]) });
  try {
    const start = await s.balance('buyerA');
    const res = await s.unlock({ stage: 1 });
    const body = await res.json();
    assert.equal(res.status, 422, JSON.stringify(body));
    assert.equal(body.error, 'MEDIA_NOT_DELIVERABLE');
    assert.equal(body.reason, 'VIDEO_NOT_MP4');
    assert.equal(await s.balance('buyerA'), start, 'nothing was charged');
    assert.equal(s.calls.filter((c) => c.href.includes('/copyTo/')).length, 0, 'nothing was copied');
  } finally {
    await s.close();
  }
});

test('a staged video unlock reads the rendition header by header instead of downloading it', async () => {
  // A megabyte of media data in every tier: the object the gate used to download once per stage.
  const s = await setup({ makeBytes: (stage) => buildMinimalMp4({ mdatBytes: 1024 * 1024 + stage * 100 }) });
  try {
    const start = await s.balance('buyerA');
    const res = await s.unlock({ stage: 1 });
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(await s.balance('buyerA'), start - 25, 'the stage was charged');
    // The rendition is copied server-side, so nothing is uploaded and nothing is read to deliver it.
    assert.equal(s.calls.filter((c) => c.href.includes('/copyTo/')).length, 1);
    assert.equal(s.calls.filter((c) => c.href.includes('uploadType=media')).length, 0);
    // Every read of the object asked for a range, and the whole check cost a few dozen bytes of a
    // megabyte: this is the cost the row is about.
    const reads = s.calls.filter((c) => c.href.includes('alt=media'));
    assert.ok(reads.length > 0, 'the gate did read the object');
    assert.ok(reads.every((c) => c.range), `a read of the object downloaded it whole: ${JSON.stringify(reads.map((c) => c.range))}`);
    assert.ok(s.served.bytes < 256, `read ${s.served.bytes} bytes of a megabyte rendition`);
  } finally {
    await s.close();
  }
});

test('an object that refuses every range is refused as truncated, not retried', async () => {
  // The reachable case: metadata reports a length, then the object is gone or replaced, so even the
  // first header read meets a 416. The head read is its own call, and it has to reach the same
  // refusal as every other read - a retry-forever answer here is the thing the mapping exists to
  // avoid, and it is one line away from the read it was written for.
  const s = await setup({ makeBytes: (stage) => rendition(stage), allRangesStatus: 416 });
  try {
    const start = await s.balance('buyerA');
    const res = await s.unlock({ stage: 1 });
    const body = await res.json();
    assert.equal(res.status, 422, JSON.stringify(body));
    assert.equal(body.error, 'MEDIA_NOT_DELIVERABLE');
    assert.equal(body.reason, 'MP4_TRUNCATED');
    assert.equal(await s.balance('buyerA'), start, 'nothing was charged');
    assert.equal(s.calls.filter((c) => c.href.includes('/copyTo/')).length, 0, 'nothing was copied');
  } finally {
    await s.close();
  }
});

test('and the head read keeps the status on the refusal too', async () => {
  const bytes = rendition(1);
  const fetchImpl = async (url) => {
    const href = String(url);
    if (href.includes('alt=media')) return new Response('', { status: 416 });
    return new Response(JSON.stringify({ size: String(bytes.length), contentType: 'video/mp4', generation: '17' }), { status: 200 });
  };
  const err = await assertVideoDeliverableByRange({
    adminBridge: fakeBridge({}),
    fetchImpl,
    bucket: BUCKET,
    objectPath: videoTier(1)
  }).then(() => null, (e) => e);
  assert.equal(err?.code, 'MEDIA_NOT_DELIVERABLE');
  assert.equal(err?.details?.reason, 'MP4_TRUNCATED');
  assert.equal(err?.details?.rangeStatus, 416);
});

test('a 416 is kept on the refusal, so a log can tell it from a mangled range', async () => {
  // The object is shorter than its metadata claims, so the walk asks for a header past its end and the
  // range server answers 416. The buyer's sentence is the truncated one either way; the status rides
  // on the error so an operator can tell a short object from a proxy mangling the Range header.
  const bytes = rendition(1);
  const fetchImpl = async (url, opts = {}) => {
    const href = String(url);
    if (href.includes('alt=media')) {
      const asked = /^bytes=(\d+)-(\d+)$/.exec(String((opts.headers || {}).Range || ''));
      const at = Number(asked?.[1] ?? 0);
      if (at >= bytes.length) return new Response('', { status: 416 });
      const body = bytes.subarray(at, Number(asked[2]) + 1);
      return new Response(body, {
        status: 206,
        headers: { 'Content-Range': `bytes ${at}-${at + body.length - 1}/${bytes.length}` }
      });
    }
    return new Response(JSON.stringify({ size: String(bytes.length + 4096), contentType: 'video/mp4', generation: '17' }), { status: 200 });
  };
  const err = await assertVideoDeliverableByRange({
    adminBridge: fakeBridge({}),
    fetchImpl,
    bucket: BUCKET,
    objectPath: videoTier(1)
  }).then(() => null, (e) => e);
  assert.equal(err?.code, 'MEDIA_NOT_DELIVERABLE');
  assert.equal(err?.details?.reason, 'MP4_TRUNCATED');
  assert.equal(err?.details?.rangeStatus, 416);
});

test('an object shorter than the length it was announced with is refused as truncated', async () => {
  // The metadata said 4 KB more than the object holds, so the walk asks for a header past its end and
  // the range server answers 416. That is a truncated upload, and the buyer is told so, rather than
  // being given a retryable failure that would fail for ever.
  const s = await setup({ makeBytes: (stage) => rendition(stage), metaPad: 4096 });
  try {
    const start = await s.balance('buyerA');
    const res = await s.unlock({ stage: 1 });
    const body = await res.json();
    assert.equal(res.status, 422, JSON.stringify(body));
    assert.equal(body.error, 'MEDIA_NOT_DELIVERABLE');
    assert.equal(body.reason, 'MP4_TRUNCATED');
    assert.equal(await s.balance('buyerA'), start, 'nothing was charged');
  } finally {
    await s.close();
  }
});

test('a 206 that starts somewhere else is a failed read, not a verdict about the wrong bytes', async () => {
  // The body is a real, self-consistent range - it just is not the range that was asked for, which is
  // what a proxy or a stale generation answers with. Reading it as the header at `at` would have the
  // walk reason about bytes nobody asked for, so it is a failed read: retryable, nothing charged.
  const s = await setup({ makeBytes: (stage) => rendition(stage), shiftRange: 4 });
  try {
    const start = await s.balance('buyerA');
    const res = await s.unlock({ stage: 1 });
    const body = await res.json();
    assert.equal(res.status, 502, JSON.stringify(body));
    assert.equal(body.error, 'MEDIA_DELIVERY_UNAVAILABLE');
    assert.equal(await s.balance('buyerA'), start, 'nothing was charged for bytes nobody could place');
    assert.equal(s.calls.filter((c) => c.href.includes('/copyTo/')).length, 0, 'nothing was copied');
  } finally {
    await s.close();
  }
});

test('a 206 shorter than the object allows is a failed read', async () => {
  const s = await setup({ makeBytes: (stage) => rendition(stage), shortRange: true });
  try {
    const start = await s.balance('buyerA');
    const res = await s.unlock({ stage: 1 });
    const body = await res.json();
    assert.equal(res.status, 502, JSON.stringify(body));
    assert.equal(body.error, 'MEDIA_DELIVERY_UNAVAILABLE');
    assert.equal(await s.balance('buyerA'), start);
  } finally {
    await s.close();
  }
});

test('a 200 that is not the whole object is a failed read', async () => {
  // Without a Content-Range there is nothing to say where the offset falls inside the body, so the
  // fallback is only usable when the body is the whole object. Anything else cannot be placed.
  const s = await setup({ makeBytes: (stage) => rendition(stage), ignoreRange: true, shortFallback: true });
  try {
    const start = await s.balance('buyerA');
    const res = await s.unlock({ stage: 1 });
    const body = await res.json();
    assert.equal(res.status, 502, JSON.stringify(body));
    assert.equal(body.error, 'MEDIA_DELIVERY_UNAVAILABLE');
    assert.equal(await s.balance('buyerA'), start);
  } finally {
    await s.close();
  }
});

test('a 206 that does not say where it starts is a failed read', async () => {
  const s = await setup({ makeBytes: (stage) => rendition(stage), omitContentRange: true });
  try {
    const start = await s.balance('buyerA');
    const res = await s.unlock({ stage: 1 });
    const body = await res.json();
    assert.equal(res.status, 502, JSON.stringify(body));
    assert.equal(body.error, 'MEDIA_DELIVERY_UNAVAILABLE');
    assert.equal(await s.balance('buyerA'), start);
  } finally {
    await s.close();
  }
});

test('a corrupt container is still refused when the server ignores Range', async () => {
  // The 200 fallback slices the whole body at the offset, so it is the buffer path again. That is an
  // argument, and an argument is not a run: this is the run.
  const s = await setup({ makeBytes: (stage) => cutTail(rendition(stage)), ignoreRange: true });
  try {
    const start = await s.balance('buyerA');
    const res = await s.unlock({ stage: 1 });
    const body = await res.json();
    assert.equal(res.status, 422, JSON.stringify(body));
    assert.equal(body.error, 'MEDIA_NOT_DELIVERABLE');
    assert.equal(body.reason, 'MP4_TRUNCATED');
    assert.equal(await s.balance('buyerA'), start, 'nothing was charged');
  } finally {
    await s.close();
  }
});

test('and the fallback still delivers a rendition that is fine', async () => {
  const s = await setup({ makeBytes: (stage) => rendition(stage), ignoreRange: true });
  try {
    const start = await s.balance('buyerA');
    const res = await s.unlock({ stage: 1 });
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(await s.balance('buyerA'), start - 25);
    assert.equal(s.calls.filter((c) => c.href.includes('/copyTo/')).length, 1);
  } finally {
    await s.close();
  }
});

// --- the copy is pinned to the object the walk approved ---
//
// The gate reads headers and the delivery copies the object, so between the two the seller's own
// write to `paid_media/...` can replace the bytes. The copy names the generation the metadata call
// reported, and these are the three things that has to be true of it: it is pinned, a replaced
// object fails the copy and lands on the existing recording path, and the seller's count moves once
// per stage rather than once per attempt.

test('a rendition replaced after the walk fails the copy, is recorded as owed, and counts once', async () => {
  // 412 is the storage API's answer when the source is no longer the generation named, which is what
  // a replaced object looks like at copy time.
  const s = await setup({ makeBytes: (stage) => rendition(stage), metaGeneration: '17', objectGeneration: '18' });
  try {
    const start = await s.balance('buyerA');
    const res = await s.unlock({ stage: 1 });
    const body = await res.json();
    assert.equal(res.status, 502, JSON.stringify(body));
    // The buyer's sentence is the existing one: this head adds no new words for a failure they can
    // already meet by any other copy failure.
    assert.equal(body.error, 'MEDIA_DELIVERY_FAILED');
    // Charged, and the stage is recorded as owed - the path a refund pays.
    assert.equal(await s.balance('buyerA'), start - 25, 'the stage was charged');
    const unlockDoc = s.bridge.store.get(`private_chats/${CHAT}/unlocks/${MSG}_buyerA`);
    assert.deepEqual(unlockDoc?.undeliveredStages, [1], 'the stage is recorded as charged and not delivered');
    // Nothing was handed over: the message never became unlocked, and no delivered copy exists.
    const message = s.bridge.store.get(`private_chats/${CHAT}/messages/${MSG}`);
    assert.notEqual(message?.isUnlocked, true);
    assert.equal(s.calls.filter((c) => c.href.includes('uploadType=media')).length, 0);
    // The seller's record: a count and a clock, nothing per buyer.
    const protectedDoc = s.bridge.store.get(`private_chats/${CHAT}/protected/${MSG}`);
    assert.equal(protectedDoc.deliveryFailureCount, 1);
    assert.equal(typeof protectedDoc.lastDeliveryFailureAtMs, 'number');
    // The rest of the seller's payload is untouched by the counter write.
    assert.equal(protectedDoc.mediaTierPaths.length, 4);
    assert.equal(protectedDoc.mediaPriceCoins, 100);
  } finally {
    await s.close();
  }
});

test('a retry of the same failed stage does not move the seller count again', async () => {
  // The write is buyer-triggered, so the bound is the stage: a buyer who keeps retrying a broken
  // rendition moves the count once, not once per tap.
  const s = await setup({ makeBytes: (stage) => rendition(stage), metaGeneration: '17', objectGeneration: '18' });
  try {
    const first = await s.unlock({ stage: 1 });
    assert.equal(first.status, 502);
    const second = await s.unlock({ stage: 1 });
    assert.equal(second.status, 502);
    const protectedDoc = s.bridge.store.get(`private_chats/${CHAT}/protected/${MSG}`);
    assert.equal(protectedDoc.deliveryFailureCount, 1, 'the same stage retried is the same failure');
  } finally {
    await s.close();
  }
});

test('a delivered stage leaves the seller count alone', async () => {
  const s = await setup({ makeBytes: (stage) => rendition(stage) });
  try {
    const res = await s.unlock({ stage: 1 });
    assert.equal(res.status, 200);
    const protectedDoc = s.bridge.store.get(`private_chats/${CHAT}/protected/${MSG}`);
    assert.equal(protectedDoc.deliveryFailureCount, undefined);
    assert.equal(protectedDoc.lastDeliveryFailureAtMs, undefined);
  } finally {
    await s.close();
  }
});

test('a metadata answer with no generation refuses before the charge, so nothing is owed', async () => {
  // The pin's whole value is that the copy names the object the walk approved. A metadata answer
  // that carries no generation cannot be pinned, so the gate refuses and the buyer is never charged:
  // the alternative is a charge, a copy of whatever is at the path now, and a stage recorded as owed.
  const s = await setup({ makeBytes: (stage) => rendition(stage), metaGeneration: '' });
  try {
    const start = await s.balance('buyerA');
    const res = await s.unlock({ stage: 1 });
    const body = await res.json();
    assert.equal(res.status, 502, JSON.stringify(body));
    // The gate's pre-charge answer: the same retryable refusal any unreadable object gets, because
    // nothing was charged and the buyer can simply try again.
    assert.equal(body.error, 'MEDIA_DELIVERY_UNAVAILABLE');
    assert.equal(body.retryable, true);
    assert.equal(await s.balance('buyerA'), start, 'nothing was charged');
    assert.equal(s.calls.filter((c) => c.href.includes('/copyTo/')).length, 0, 'nothing was copied');
    const unlockDoc = s.bridge.store.get(`private_chats/${CHAT}/unlocks/${MSG}_buyerA`);
    assert.equal(unlockDoc?.undeliveredStages, undefined, 'no stage is owed, because none was charged');
    assert.equal(s.bridge.store.get(`private_chats/${CHAT}/protected/${MSG}`).deliveryFailureCount, undefined,
      'the seller count does not move for a failure before the charge');
  } finally {
    await s.close();
  }
});
