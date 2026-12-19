// What the pipeline decides, before and after anything is encoded.
//
// The sizes and the qualities are pinned here on purpose: they are the whole product decision in
// this change, and a silent edit to a constant is the kind of thing that reads as a refactor in a
// diff and changes what every phone downloads. The encode cases use a fake encoder so they run on a
// machine with no image library at all; the last two use the real one and skip when it is absent,
// because `sharp` is an optional dependency and a CI runner without a prebuilt binary is a state
// this code is designed to survive rather than a failure.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DERIVATIVE_CONTENT_TYPE,
  FULL_MAX_EDGE,
  FULL_QUALITY,
  THUMB_MAX_EDGE,
  THUMB_QUALITY,
  encodeDerivatives,
  loadImageEncoder,
  planImageDerivatives,
  processImage,
  scaledDimensions
} from '../src/imagePipeline.js';
import { MAX_DELIVERED_IMAGE_BYTES, sniffMediaType } from '../src/imageNormalise.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Two fixtures, because the rule this pipeline keeps is "the full copy is only stored when it is
// smaller", and the two ends of that rule are two different pictures:
//   photo-900x675.jpg        heavy fine noise, the worst case for any encoder: a WebP at quality 80
//                            comes out LARGER than the 145 KB JPEG, so the full copy is dropped
//   photo-smooth-900x675.jpg smooth gradients, the ordinary case: the same encode is 56% smaller
const NOISY = path.join(HERE, 'fixtures', 'photo-900x675.jpg');
const SMOOTH = path.join(HERE, 'fixtures', 'photo-smooth-900x675.jpg');

test('the product decision is pinned: 512 px at 72, 1600 px at 80, WebP', () => {
  assert.equal(THUMB_MAX_EDGE, 512);
  assert.equal(THUMB_QUALITY, 72);
  assert.equal(FULL_MAX_EDGE, 1600);
  assert.equal(FULL_QUALITY, 80);
  assert.equal(DERIVATIVE_CONTENT_TYPE, 'image/webp');
});

test('a frame inside the cap is never enlarged', () => {
  assert.deepEqual(scaledDimensions({ width: 400, height: 300, maxEdge: 512 }), { width: 400, height: 300 });
  assert.deepEqual(scaledDimensions({ width: 512, height: 512, maxEdge: 512 }), { width: 512, height: 512 });
});

test('the longest edge is what is capped, so portrait and landscape land on the same edge', () => {
  assert.deepEqual(scaledDimensions({ width: 1200, height: 900, maxEdge: 512 }), { width: 512, height: 384 });
  assert.deepEqual(scaledDimensions({ width: 900, height: 1200, maxEdge: 512 }), { width: 384, height: 512 });
});

test('a very short side keeps at least one pixel instead of rounding to zero', () => {
  assert.deepEqual(scaledDimensions({ width: 4000, height: 100, maxEdge: 512 }), { width: 512, height: 13 });
});

test('a dimension that is not a positive number has no box', () => {
  assert.equal(scaledDimensions({ width: 0, height: 900, maxEdge: 512 }), null);
  assert.equal(scaledDimensions({ width: 900, height: 900, maxEdge: 0 }), null);
  assert.equal(scaledDimensions({}), null);
});

test('today\'s 720 px client upload gets a 512 px thumbnail and is not resized for the full copy', () => {
  const plan = planImageDerivatives({ kind: 'jpeg', width: 720, height: 540, bytes: 120_000 });
  assert.equal(plan.ok, true);
  assert.deepEqual({ width: plan.thumb.width, height: plan.thumb.height }, { width: 512, height: 384 });
  assert.equal(plan.thumb.quality, THUMB_QUALITY);
  // 720 is inside the 1600 px ceiling, so the full copy is the same frame in a different encoding.
  assert.deepEqual({ width: plan.full.width, height: plan.full.height }, { width: 720, height: 540 });
  assert.equal(plan.full.quality, FULL_QUALITY);
});

test('a frame larger than the full ceiling is brought down to it', () => {
  const plan = planImageDerivatives({ kind: 'jpeg', width: 4000, height: 3000, bytes: 900_000 });
  assert.deepEqual({ width: plan.full.width, height: plan.full.height }, { width: 1600, height: 1200 });
  assert.deepEqual({ width: plan.thumb.width, height: plan.thumb.height }, { width: 512, height: 384 });
});

test('a paid video rendition is not a picture and is refused before anything is read', () => {
  const plan = planImageDerivatives({ kind: 'mp4', width: 720, height: 1280, bytes: 4_000_000 });
  assert.deepEqual(plan, { ok: false, code: 'NOT_A_DECODABLE_IMAGE' });
});

test('the ceilings the delivery path already applies are applied here too', () => {
  assert.equal(planImageDerivatives({ kind: 'jpeg', width: 100, height: 100, bytes: 0 }).code, 'EMPTY');
  assert.equal(
    planImageDerivatives({ kind: 'jpeg', width: 100, height: 100, bytes: MAX_DELIVERED_IMAGE_BYTES + 1 }).code,
    'SOURCE_TOO_LARGE'
  );
  assert.equal(planImageDerivatives({ kind: 'jpeg', width: 12_001, height: 100, bytes: 1000 }).code, 'SOURCE_DIMENSION_TOO_LARGE');
  assert.equal(planImageDerivatives({ kind: 'jpeg', width: 6000, height: 5000, bytes: 1000 }).code, 'SOURCE_TOO_MANY_PIXELS');
  assert.equal(planImageDerivatives({ kind: 'jpeg', width: 0, height: 500, bytes: 1000 }).code, 'NO_DIMENSIONS');
});

/** An encoder that answers the same box it was asked for, without decoding anything. */
function fakeEncoder({ thumbBytes = 4_000, fullBytes = 20_000, failOn = null } = {}) {
  const calls = [];
  return {
    calls,
    async inspect() {
      return { format: 'jpeg', width: 900, height: 675 };
    },
    async encode({ width, height, quality }) {
      calls.push({ width, height, quality });
      if (failOn === 'thumb') throw new Error('decode failed');
      if (failOn === 'full' && quality === FULL_QUALITY) throw new Error('encode failed');
      const size = quality === THUMB_QUALITY ? thumbBytes : fullBytes;
      return { bytes: Buffer.alloc(size, 7), width, height };
    }
  };
}

test('both derivatives are produced, and the full one only when it is smaller than the source', async () => {
  const plan = planImageDerivatives({ kind: 'jpeg', width: 900, height: 675, bytes: 100_000 });
  const out = await encodeDerivatives({ bytes: Buffer.alloc(100_000), plan, encoder: fakeEncoder() });
  assert.equal(out.ok, true);
  assert.equal(out.thumb.bytes.length, 4_000);
  assert.equal(out.thumb.contentType, 'image/webp');
  assert.equal(out.thumb.quality, THUMB_QUALITY);
  assert.equal(out.full.bytes.length, 20_000);
  assert.deepEqual(out.skipped, []);
});

test('a full copy that comes out no smaller is dropped rather than stored and served', async () => {
  const plan = planImageDerivatives({ kind: 'jpeg', width: 900, height: 675, bytes: 10_000 });
  const out = await encodeDerivatives({ bytes: Buffer.alloc(10_000), plan, encoder: fakeEncoder({ fullBytes: 10_000 }) });
  assert.equal(out.ok, true);
  assert.equal(out.full, null);
  assert.deepEqual(out.skipped, ['FULL_NOT_SMALLER']);
});

test('a thumbnail that cannot be encoded is a failure, and nothing is written for it', async () => {
  const plan = planImageDerivatives({ kind: 'jpeg', width: 900, height: 675, bytes: 100_000 });
  const out = await encodeDerivatives({ bytes: Buffer.alloc(100_000), plan, encoder: fakeEncoder({ failOn: 'thumb' }) });
  assert.equal(out.ok, false);
  assert.equal(out.code, 'ENCODE_FAILED');
});

test('a full copy that cannot be encoded still leaves the thumbnail, which is the half that saves bytes', async () => {
  const plan = planImageDerivatives({ kind: 'jpeg', width: 900, height: 675, bytes: 100_000 });
  const out = await encodeDerivatives({ bytes: Buffer.alloc(100_000), plan, encoder: fakeEncoder({ failOn: 'full' }) });
  assert.equal(out.ok, true);
  assert.equal(out.thumb.bytes.length, 4_000);
  assert.equal(out.full, null);
  assert.deepEqual(out.skipped, ['FULL_ENCODE_FAILED']);
});

test('no encoder is a counted, answered state and not a crash', async () => {
  const plan = planImageDerivatives({ kind: 'jpeg', width: 900, height: 675, bytes: 100_000 });
  const out = await encodeDerivatives({ bytes: Buffer.alloc(100_000), plan, encoder: null });
  assert.equal(out.ok, false);
  assert.equal(out.code, 'ENCODER_UNAVAILABLE');
  const sniffed = await processImage({ bytes: Buffer.alloc(10), encoder: null, sniff: () => 'jpeg' });
  assert.equal(sniffed.ok, false);
  assert.equal(sniffed.code, 'UNDECODABLE');
});

test('the real encoder decodes the fixture, writes WebP, and the thumbnail is the small one', async (t) => {
  const encoder = await loadImageEncoder();
  if (!encoder) {
    // The optional dependency is absent on this platform. The production path for that state is
    // covered by the case above; there is nothing to encode with here.
    t.skip('sharp is not installed on this platform');
    return;
  }
  const source = fs.readFileSync(NOISY);
  const out = await processImage({ bytes: source, encoder, sniff: sniffMediaType });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.width, 900);
  assert.equal(out.height, 675);
  assert.equal(out.thumb.contentType, 'image/webp');
  assert.ok(Math.max(out.thumb.width, out.thumb.height) <= THUMB_MAX_EDGE, `thumb is ${out.thumb.width}x${out.thumb.height}`);
  assert.ok(out.thumb.bytes.length < source.length / 4, `thumb is ${out.thumb.bytes.length} of ${source.length} bytes`);
  // Noise is the worst case for any encoder and the reason the drop rule exists: this JPEG is
  // already the smallest the picture gets, so no full copy is stored and the client keeps it.
  assert.equal(out.full, null);
  assert.deepEqual(out.skipped, ['FULL_NOT_SMALLER']);

  // The derivative really is WebP, and it carries no EXIF at all - which is a second reason to
  // re-encode: a chat photo's device, timestamps and GPS do not travel with the thumbnail.
  const sharp = (await import('sharp')).default;
  const meta = await sharp(out.thumb.bytes).metadata();
  assert.equal(meta.format, 'webp');
  assert.equal(meta.exif, undefined);
  assert.equal(meta.width, out.thumb.width);
});

test('on an ordinary picture the re-encoded full copy is stored and is smaller', async (t) => {
  const encoder = await loadImageEncoder();
  if (!encoder) {
    t.skip('sharp is not installed on this platform');
    return;
  }
  const source = fs.readFileSync(SMOOTH);
  const out = await processImage({ bytes: source, encoder, sniff: sniffMediaType });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.ok(out.full, 'a smooth photo should have a full copy');
  assert.ok(out.full.bytes.length < source.length, `full is ${out.full.bytes.length} of ${source.length} bytes`);
  assert.equal(out.thumb.width, 512);
  assert.ok(out.thumb.bytes.length < out.full.bytes.length);
});

test('the real encoder keeps a portrait photo portrait', async (t) => {
  const encoder = await loadImageEncoder();
  if (!encoder) {
    t.skip('sharp is not installed on this platform');
    return;
  }
  const sharp = (await import('sharp')).default;
  const portrait = await sharp({
    create: { width: 600, height: 1200, channels: 3, background: { r: 10, g: 90, b: 200 } }
  }).jpeg().toBuffer();
  const out = await processImage({ bytes: portrait, encoder, sniff: sniffMediaType });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.ok(out.thumb.height > out.thumb.width, `thumb is ${out.thumb.width}x${out.thumb.height}`);
  assert.deepEqual({ width: out.thumb.width, height: out.thumb.height }, { width: 256, height: 512 });
});
