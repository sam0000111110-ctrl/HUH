// Is this file an mp4 the delivery step can hand over?
//
// The paid video path copies a rendition rather than rebuilding it, so before this there was no
// check on the bytes at all: `sniffMediaType` recognised the `ftyp` header and everything after it
// was copied, which meant a file truncated in the middle of a box, or one whose header says mp4 and
// whose body is anything, reached the buyer as a broken video they had paid for.
//
// This walks the box structure. It answers one question - is the container intact - and it says so
// plainly: it does not decode, so a file with a well-formed box layout and no playable track passes.
// The app's own encoder is the only writer of the `paid_media` video prefix, and its output always
// carries `ftyp`, then `mdat`, then `moov`, so a structural check catches the failures that actually
// happen here: a truncated upload, a wrong file under a video name, and a file whose index never
// landed.
//
// The codes are the reason a buyer reads, so they live in the same vocabulary as the image
// normaliser's: MP4_NOT_MP4, MP4_TRUNCATED, MP4_NO_INDEX, MP4_BAD_BOX.
//
// The walk reads box headers and nothing else, so it does not need the file: `inspectMp4Structure`
// runs it over bytes already in hand, and `inspectMp4StructureRanged` runs the same walk over a
// reader that fetches the header of one box at a time. A twenty megabyte rendition costs a few dozen
// bytes of header either way, which is what lets the pre-charge gate inspect every stage of a
// staged unlock without downloading the rendition once per stage. The two entry points share one
// implementation rather than two that agree today: `mp4Steps` decides, and the drivers only answer
// its reads.

const FTYP = 'ftyp';
const MOOV = 'moov';

// The smallest possible box header: a 32-bit size and a four-character type.
const MIN_HEADER = 8;

// A box header is at most 16 bytes: 32-bit size, type, and the 64-bit size a `size === 1` box
// carries instead of its real length.
const MAX_HEADER = 16;

// An mp4 has a handful of top-level boxes. This is not a limit on real files, it is the ceiling on
// how much work one object may ask for: with the per-box bound below a well-formed object cannot
// exceed it, and an object that does is refused instead of walked.
const MAX_BOXES = 100000;

function fourcc(buf, at) {
  return buf.subarray(at, at + 4).toString('latin1');
}

/**
 * The walk, as steps: it yields `{ at, len }` and is resumed with the bytes at that offset, so the
 * buffer path and the ranged path run the same decisions.
 *
 * It is defensive about what it is told. Every number it reasons about comes from outside - the
 * object's length from a metadata call, each box's length from the object itself - so each one is
 * bounded before it is used: an object shorter than a header, a box that declares less than its own
 * header, a box that declares more than the object holds, and a box count larger than the object
 * could hold at the smallest legal box size are each a refusal with a code, never a walk that trusts
 * them.
 */
function* mp4Steps(size) {
  if (!Number.isFinite(size) || size < MIN_HEADER * 2) {
    return { ok: false, code: 'MP4_TRUNCATED', detail: 'shorter than one box header' };
  }
  // The most boxes this object could hold, each taking the smallest header there is. A walk that
  // reached this many would have consumed every byte it was promised, so a box beyond it means the
  // numbers disagree and the file cannot be reasoned about.
  const boxCap = Math.min(Math.floor(size / MIN_HEADER), MAX_BOXES);

  const first = yield { at: 0, len: Math.min(MAX_HEADER, size) };
  if (!first || first.length < Math.min(MAX_HEADER, size)) {
    return { ok: false, code: 'MP4_TRUNCATED', detail: 'object shorter than the header it promised' };
  }
  if (fourcc(first, 4) !== FTYP) return { ok: false, code: 'MP4_NOT_MP4', detail: 'no ftyp box at the head' };

  let offset = 0;
  let sawMoov = false;
  let sawFtyp = false;
  let boxes = 0;
  while (offset < size) {
    const remaining = size - offset;
    if (remaining < MIN_HEADER) {
      // A tail too short to be a header: the file was cut inside a box, not at a boundary.
      return { ok: false, code: 'MP4_TRUNCATED', detail: `${remaining} bytes left over at ${offset}` };
    }
    if (boxes >= boxCap) {
      return { ok: false, code: 'MP4_BAD_BOX', detail: `more than ${boxCap} boxes in ${size} bytes` };
    }
    const head = offset === 0 ? first : yield { at: offset, len: Math.min(MAX_HEADER, remaining) };
    const want = Math.min(MAX_HEADER, remaining);
    if (!head || head.length < Math.min(MIN_HEADER, want)) {
      // The reader could not give back even a full header: the object ended before the size that
      // was promised for it did.
      return { ok: false, code: 'MP4_TRUNCATED', detail: `header at ${offset} is ${head ? head.length : 0} bytes` };
    }
    let boxSize = head.readUInt32BE(0);
    const type = fourcc(head, 4);
    let headerSize = MIN_HEADER;
    if (boxSize === 1) {
      // 64-bit size follows the type.
      if (head.length < MAX_HEADER) return { ok: false, code: 'MP4_TRUNCATED', detail: 'cut inside a large box header' };
      const high = head.readUInt32BE(8);
      const low = head.readUInt32BE(12);
      boxSize = high * 2 ** 32 + low;
      headerSize = MAX_HEADER;
    } else if (boxSize === 0) {
      // "To the end of the file", which is only legal for the last box.
      boxSize = remaining;
    }
    if (boxSize < headerSize) {
      return { ok: false, code: 'MP4_BAD_BOX', detail: `${type} at ${offset} declares ${boxSize} bytes` };
    }
    if (boxSize > remaining) {
      // The header promises more than the object holds: this is what a truncated upload looks like.
      return { ok: false, code: 'MP4_TRUNCATED', detail: `${type} at ${offset} declares ${boxSize}, ${remaining} left` };
    }
    // `ftyp` describes the whole file, so a second one is not a file this can reason about: the
    // first says what the rest of the boxes are, and a later one would contradict it.
    if (type === FTYP) {
      if (sawFtyp) return { ok: false, code: 'MP4_DUPLICATE_FTYP', detail: `second ftyp at ${offset}` };
      sawFtyp = true;
    }
    if (type === MOOV) sawMoov = true;
    boxes += 1;
    // `boxSize >= headerSize >= MIN_HEADER`, so every step moves forward and the cap above is the
    // only thing the loop count depends on.
    offset += boxSize;
  }
  if (offset !== size) return { ok: false, code: 'MP4_TRUNCATED', detail: `boxes end at ${offset} of ${size}` };
  if (!sawMoov) return { ok: false, code: 'MP4_NO_INDEX', detail: 'no moov box' };
  return { ok: true, boxes };
}

/**
 * @returns {{ ok: true, boxes: number } | { ok: false, code: string, detail: string }}
 */
export function inspectMp4Structure(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  const steps = mp4Steps(buf.length);
  let step = steps.next();
  while (!step.done) {
    const { at, len } = step.value;
    step = steps.next(buf.subarray(at, Math.min(buf.length, at + len)));
  }
  return step.value;
}

/**
 * The same walk over an object that is not in hand: `size` is its length, and `read(at, len)`
 * resolves to the bytes at that offset (fewer only at the end of the object).
 *
 * `bytesRead` and `requests` come back with the verdict so a caller can see what the check cost.
 *
 * @param {{ size: number, read: (at: number, len: number) => Promise<Buffer> }} source
 * @returns {Promise<{ ok: true, boxes: number, bytesRead: number, requests: number } | { ok: false, code: string, detail: string, bytesRead: number, requests: number }>}
 */
export async function inspectMp4StructureRanged({ size, read }) {
  const steps = mp4Steps(size);
  let step = steps.next();
  let bytesRead = 0;
  let requests = 0;
  while (!step.done) {
    const { at, len } = step.value;
    const block = await read(at, len);
    requests += 1;
    bytesRead += block ? block.length : 0;
    step = steps.next(Buffer.isBuffer(block) ? block : Buffer.from(block || []));
  }
  return { ...step.value, bytesRead, requests };
}
