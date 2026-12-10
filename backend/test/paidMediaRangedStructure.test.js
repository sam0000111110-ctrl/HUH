// The container walk reads box headers and nothing else, so it does not need the file. The
// pre-charge gate used to download a rendition once per stage to run it, which moved the whole
// rendition four times for a staged unlock; the ranged entry point reads the object's length from
// the metadata call the tier inspection already makes and then one header per top-level box.
//
// Two entry points into one decision is a place two implementations drift apart, so the walk itself
// is shared and these tests hold the two drivers to the same answers: every code the buffer path can
// produce is produced by the ranged path from the same object, and each bound the walker puts on the
// numbers it is told is pinned here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectMp4Structure, inspectMp4StructureRanged } from '../src/mp4Structure.js';
import { buildMinimalMp4, JPEG_1X1 } from './helpers/paidMediaBytes.js';

const MP4 = buildMinimalMp4();

/** A reader over bytes in hand: one range per call, and a record of what it was asked for. */
function rangedOver(bytes, { size = bytes.length } = {}) {
  const requests = [];
  const served = { bytes: 0 };
  const read = async (at, len) => {
    requests.push({ at, len });
    const slice = Buffer.from(bytes.subarray(at, Math.min(bytes.length, at + len)));
    served.bytes += slice.length;
    return slice;
  };
  return { size, read, requests, served };
}

function box(type, payload) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + payload.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, payload]);
}

const NOT_MP4 = Buffer.concat([box('junk', Buffer.alloc(8)), Buffer.alloc(32)]);
const NO_INDEX = Buffer.concat([box('ftyp', Buffer.from('isomisomiso2', 'latin1')), Buffer.alloc(64)]);
const BAD_BOX = Buffer.concat([
  box('ftyp', Buffer.from('isomisomiso2', 'latin1')),
  // A box that declares four bytes: fewer than its own header.
  Buffer.from([0, 0, 0, 4, 0x6d, 0x64, 0x61, 0x74]),
  box('moov', Buffer.alloc(16))
]);
const DUPLICATE_FTYP = Buffer.concat([
  box('ftyp', Buffer.from('isomisomiso2', 'latin1')),
  box('ftyp', Buffer.from('isomisomiso2', 'latin1')),
  box('moov', Buffer.alloc(16))
]);

// --- the same object, the same code, whichever way it was read ---

test('every code the buffer path gives, the ranged path gives from the same object', async () => {
  const objects = [
    ['a well-formed container', MP4, null],
    ['a file cut inside a box', MP4.subarray(0, MP4.length - 20), 'MP4_TRUNCATED'],
    ['a file whose header is not mp4', NOT_MP4, 'MP4_NOT_MP4'],
    ['a file with no index box', NO_INDEX, 'MP4_NO_INDEX'],
    ['a box smaller than its own header', BAD_BOX, 'MP4_BAD_BOX'],
    ['a second ftyp', DUPLICATE_FTYP, 'MP4_DUPLICATE_FTYP'],
    // The name and the bytes disagreeing is the case the gate exists for: a JPEG under a video name
    // reaches the ranged path as an object whose head is not a container.
    ['a JPEG under a video name', JPEG_1X1, 'MP4_NOT_MP4']
  ];
  for (const [label, bytes, expected] of objects) {
    const fromBytes = inspectMp4Structure(bytes);
    const fromRanges = await inspectMp4StructureRanged(rangedOver(bytes));
    assert.equal(fromRanges.ok, fromBytes.ok, `${label}: ok differs between the two readers`);
    assert.equal(fromRanges.code, fromBytes.code, `${label}: code differs between the two readers`);
    if (expected === null) {
      assert.equal(fromBytes.ok, true, `${label} should pass: ${JSON.stringify(fromBytes)}`);
    } else {
      assert.equal(fromBytes.code, expected, label);
      assert.equal(fromRanges.code, expected, label);
    }
  }
});

test('a rendition is inspected from a few dozen bytes of header, not from its body', async () => {
  // One megabyte of media data between the header and the index, which is the shape a real rendition
  // has: the walk must never ask for any of it.
  const big = buildMinimalMp4({ mdatBytes: 1024 * 1024 });
  const source = rangedOver(big);
  const verdict = await inspectMp4StructureRanged(source);
  assert.equal(verdict.ok, true);
  assert.equal(verdict.boxes, 3);
  assert.ok(verdict.bytesRead <= 64, `read ${verdict.bytesRead} bytes of a ${big.length}-byte object`);
  assert.equal(source.requests.length, 3, 'one header per top-level box');
  // And no request reaches inside the media data.
  assert.deepEqual(source.requests.map((r) => r.at), [0, 20, 20 + 8 + 1024 * 1024]);
});

// --- the numbers the walker is told, bounded before they are used ---

test('a size below the shortest header is refused before anything is read', async () => {
  let reads = 0;
  const verdict = await inspectMp4StructureRanged({ size: 0, read: async () => { reads += 1; return Buffer.alloc(0); } });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.code, 'MP4_TRUNCATED');
  assert.equal(reads, 0, 'nothing was read for an object that cannot hold a header');
});

test('a box that declares more than the object holds is refused at the box, not after it', async () => {
  // The object is a hundred bytes and its second box's header promises two hundred. The refusal has
  // to land at that box: a walk that stepped over it would end past the object and call the file
  // truncated for the wrong reason, and the buyer-facing reason is the only thing anyone reads.
  const overrunHead = Buffer.alloc(8);
  overrunHead.writeUInt32BE(200, 0);
  overrunHead.write('mdat', 4, 'latin1');
  const overrun = Buffer.concat([box('ftyp', Buffer.from('isomisomiso2', 'latin1')), overrunHead, Buffer.alloc(72)]);
  assert.equal(overrun.length, 100);

  const fromBytes = inspectMp4Structure(overrun);
  assert.equal(fromBytes.ok, false);
  assert.equal(fromBytes.code, 'MP4_TRUNCATED');
  assert.match(fromBytes.detail, /mdat at 20 declares 200, 80 left/);

  const source = rangedOver(overrun);
  const fromRanges = await inspectMp4StructureRanged(source);
  assert.equal(fromRanges.code, fromBytes.code);
  assert.equal(fromRanges.detail, fromBytes.detail, 'the two readers refuse at the same box for the same reason');
  // Refused at the box: nothing was read at or past the end of the object.
  assert.ok(source.requests.every((r) => r.at < overrun.length), `read at ${JSON.stringify(source.requests)}`);
});

test('an object shorter than its announced length is refused as truncated', async () => {
  // The other direction of a length that does not match the object: the announcement is smaller than
  // the bytes, so the walk stops inside a box.
  const source = rangedOver(MP4, { size: 40 });
  const verdict = await inspectMp4StructureRanged(source);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.code, 'MP4_TRUNCATED');
});

test('a reader that cannot fill a header is refused as truncated', async () => {
  const verdict = await inspectMp4StructureRanged({
    size: 4096,
    read: async (at) => Buffer.from(MP4.subarray(at, Math.min(at + 4, MP4.length)))
  });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.code, 'MP4_TRUNCATED');
});

test('more top-level boxes than any rendition has is refused instead of walked', async () => {
  // Every header answers a legal eight-byte box, so a walk with no cap would step through as many as
  // the announced length allows - here 400,000 of them, each one a round trip on the unlock path. The
  // cap is a count, not a number derived from the length, because `floor(size / 8)` boxes of eight
  // bytes is exactly every byte and could never fire; it has to be a cap that can fire to be a cap at
  // all, and it bounds time as much as work.
  const ftyp = box('ftyp', Buffer.from('isomisomiso2', 'latin1'));
  const source = {
    size: 8 * 400000,
    read: async (at, len) => {
      if (at === 0) return ftyp.subarray(0, len);
      const head = Buffer.alloc(Math.min(len, 8));
      head.writeUInt32BE(8, 0);
      head.write('free', 4, 'latin1');
      return head;
    }
  };
  const verdict = await inspectMp4StructureRanged(source);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.code, 'MP4_BAD_BOX');
  assert.match(verdict.detail, /more than \d+ top-level boxes/);
  // It stopped at the cap rather than walking the 400,000 boxes the length allowed, and the cap is
  // far above anything a real file has: three boxes pass, and so does a fragmented file's few hundred.
  // One request per box, so the cap is also the cost: the walk stopped after exactly the cap's worth
  // of round trips rather than the 400,000 the length allowed.
  assert.equal(verdict.requests, 1024, `the cap fired after ${verdict.requests} boxes`);
});
