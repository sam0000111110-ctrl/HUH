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

const FTYP = 'ftyp';
const MOOV = 'moov';

function fourcc(buf, at) {
  return buf.subarray(at, at + 4).toString('latin1');
}

/**
 * @returns {{ ok: true } | { ok: false, code: string, detail: string }}
 */
export function inspectMp4Structure(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  // The smallest possible box header, and the shortest file that can hold `ftyp`.
  if (buf.length < 16) return { ok: false, code: 'MP4_TRUNCATED', detail: 'shorter than one box header' };
  if (fourcc(buf, 4) !== FTYP) return { ok: false, code: 'MP4_NOT_MP4', detail: 'no ftyp box at the head' };

  let offset = 0;
  let sawMoov = false;
  let sawFtyp = false;
  let boxes = 0;
  while (offset < buf.length) {
    const remaining = buf.length - offset;
    if (remaining < 8) {
      // A tail too short to be a header: the file was cut inside a box, not at a boundary.
      return { ok: false, code: 'MP4_TRUNCATED', detail: `${remaining} bytes left over at ${offset}` };
    }
    let size = buf.readUInt32BE(offset);
    const type = fourcc(buf, offset + 4);
    let headerSize = 8;
    if (size === 1) {
      // 64-bit size follows the type.
      if (remaining < 16) return { ok: false, code: 'MP4_TRUNCATED', detail: 'cut inside a large box header' };
      const high = buf.readUInt32BE(offset + 8);
      const low = buf.readUInt32BE(offset + 12);
      size = high * 2 ** 32 + low;
      headerSize = 16;
    } else if (size === 0) {
      // "To the end of the file", which is only legal for the last box.
      size = remaining;
    }
    if (size < headerSize) return { ok: false, code: 'MP4_BAD_BOX', detail: `${type} at ${offset} declares ${size} bytes` };
    if (size > remaining) {
      // The header promises more than the file holds: this is what a truncated upload looks like.
      return { ok: false, code: 'MP4_TRUNCATED', detail: `${type} at ${offset} declares ${size}, ${remaining} left` };
    }
    // `ftyp` describes the whole file, so a second one is not a file this can reason about: the
    // first says what the rest of the boxes are, and a later one would contradict it.
    if (type === FTYP) {
      if (sawFtyp) return { ok: false, code: 'MP4_DUPLICATE_FTYP', detail: `second ftyp at ${offset}` };
      sawFtyp = true;
    }
    if (type === MOOV) sawMoov = true;
    boxes += 1;
    offset += size;
  }
  if (offset !== buf.length) return { ok: false, code: 'MP4_TRUNCATED', detail: `boxes end at ${offset} of ${buf.length}` };
  if (!sawMoov) return { ok: false, code: 'MP4_NO_INDEX', detail: 'no moov box' };
  return { ok: true, boxes };
}
