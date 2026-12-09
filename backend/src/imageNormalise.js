// What a buyer is handed, decided from the bytes rather than from the name they were uploaded under.
//
// The delivery step used to copy the seller's object to `delivered_paid/` and hand the buyer a URL to
// whatever those bytes were. Nothing on the way inspected them: `storage.rules` checks a declared
// content type and a size, the client picks both, and a file can carry a great deal besides its
// picture - an EXIF block, an XMP packet, an ICC profile, a second file appended after the end of
// the image, a declared frame size it does not have.
//
// This is a structural pass, not a decode. The backend has one dependency (`pg`) and no image codec,
// so there is nothing here that re-encodes pixels. What it does do is: sniff the type from the
// signature, walk the JPEG markers, keep only the segments a decoder needs, drop every metadata
// segment, end the file at its own EOI, and read the frame size out of the start-of-frame header.
// That removes the payload-carrying parts of the file and refuses anything that is not a
// baseline or progressive JPEG.
//
// One exception to "drop every metadata segment": the EXIF orientation tag is rebuilt into a
// segment of its own. The app decodes with BitmapFactory and never reads ExifInterface, so the
// pixels are in the camera's orientation and that tag is the only thing that turns a portrait
// upright in a viewer. Everything else the original block carried is gone.
//
// The size ceiling is a claim, not a measurement: a file can declare a small frame and decode to a
// large one, so the pixel ceiling below is advisory until a real decoder exists. What actually
// bounds the work is the byte ceiling, which is the same 5 MB `storage.rules` already enforces at
// upload. Say it that way wherever this is described: the bomb case is bounded, not closed.

/** The byte ceiling the upload rule already enforces, re-applied to the delivered object. */
export const MAX_DELIVERED_IMAGE_BYTES = 5 * 1024 * 1024;

/** A declared frame larger than this is refused before anything else looks at it. */
export const MAX_IMAGE_PIXELS = 24_000_000;

/** Neither side of a declared frame may exceed this. */
export const MAX_IMAGE_DIMENSION = 12_000;

const JPEG_SOI = Buffer.from([0xff, 0xd8]);
const JPEG_EOI = Buffer.from([0xff, 0xd9]);

/**
 * The orientation tag out of an EXIF APP1 segment, or null.
 *
 * Only tag 0x0112 in the first directory is read, and nothing else from the block is used: the
 * delivered segment is built from this one value, so GPS, device, timestamps and the thumbnail all
 * stay behind.
 */
function readExifOrientation(segment) {
  try {
    // FFE1, a two-byte length, then "Exif\0\0" and a TIFF header.
    if (segment.length < 16) return null;
    if (segment.subarray(4, 10).toString('latin1') !== 'Exif\u0000\u0000') return null;
    const tiff = segment.subarray(10);
    // The TIFF header alone is eight bytes: byte order, 0x002A and the offset of the first
    // directory. A shorter block has no directory to read, and reading one anyway throws a
    // RangeError that would escape as a 502 "try again" for a file that can never succeed.
    if (tiff.length < 8) return null;
    const order = tiff.subarray(0, 2).toString('latin1');
    const little = order === 'II';
    if (!little && order !== 'MM') return null;
    const u16 = (at) => (little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
    const u32 = (at) => (little ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at));
    if (u16(2) !== 0x002a) return null;
    const ifd = u32(4);
    if (ifd + 2 > tiff.length) return null;
    const count = u16(ifd);
    for (let i = 0; i < count; i += 1) {
      const entry = ifd + 2 + i * 12;
      if (entry + 12 > tiff.length) return null;
      if (u16(entry) === 0x0112) {
        const value = u16(entry + 8);
        return value >= 1 && value <= 8 ? value : null;
      }
    }
    return null;
  } catch {
    // A malformed block fails closed to "no orientation": the segment is dropped like any other
    // APP1 and the picture is delivered as it is. One broken metadata segment is not a reason to
    // refuse an image the buyer has already been charged for.
    return null;
  }
}

/**
 * A one-tag EXIF segment carrying nothing but the orientation.
 *
 * The app never applies the tag itself (BitmapFactory does not read it, and there is no
 * ExifInterface call in the client), so stripping it would deliver every portrait photo sideways.
 * Rebuilding it keeps the picture upright without carrying any of the original block's content.
 */
function exifOrientationSegment(orientation) {
  const payload = Buffer.alloc(32);
  payload.write('Exif', 0, 'latin1');
  // payload[4..5] are the two zero bytes that close the "Exif" signature.
  payload.write('MM', 6, 'latin1');
  payload.writeUInt16BE(0x002a, 8);
  payload.writeUInt32BE(8, 10); // first directory, relative to the TIFF header
  payload.writeUInt16BE(1, 14); // one entry
  payload.writeUInt16BE(0x0112, 16); // orientation
  payload.writeUInt16BE(3, 18); // SHORT
  payload.writeUInt32BE(1, 20); // one value
  payload.writeUInt16BE(orientation, 24); // left-justified in the four-byte value field
  payload.writeUInt32BE(0, 28); // no second directory
  const header = Buffer.alloc(4);
  header[0] = 0xff;
  header[1] = 0xe1;
  header.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([header, payload]);
}

/**
 * The type the bytes are, not the type the uploader said.
 *
 * @returns {'jpeg'|'png'|'webp'|'mp4'|null} null for anything not recognised.
 */
export function sniffMediaType(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  // ISO base media file: a size, then `ftyp`, at the head of the file. The app's paid video
  // renditions are mp4 and travel this path too, so they are named rather than refused as unknown.
  if (buf.length >= 12 && buf.subarray(4, 8).toString('latin1') === 'ftyp') return 'mp4';
  return null;
}

/**
 * Walks a JPEG from SOI to EOI and rebuilds it from the segments a decoder needs.
 *
 * Dropped: every APPn segment (EXIF, XMP, ICC, JFIF, Photoshop, MPF) and every comment segment, and
 * anything after the end of the image. Kept: the quantisation and Huffman tables, the frame header,
 * the restart interval, the scan header and the entropy-coded data, byte for byte. Rebuilt: a
 * one-tag EXIF segment carrying only the orientation, when the original had one that is not 1.
 */
function rebuildJpeg(buf) {
  const out = [JPEG_SOI];
  const dropped = [];
  let width = 0;
  let height = 0;
  let sawFrame = false;
  let sawQuantisation = false;
  let orientation = null;
  let pos = 2;
  while (pos < buf.length) {
    if (buf[pos] !== 0xff) return { error: 'BAD_MARKER' };
    // Fill bytes are legal between segments.
    while (pos < buf.length && buf[pos] === 0xff) pos += 1;
    if (pos >= buf.length) return { error: 'TRUNCATED' };
    const marker = buf[pos];
    pos += 1;
    // A second start-of-image inside the stream is how one file is made to read as two.
    if (marker === 0xd8) return { error: 'NESTED_SOI' };
    if (marker === 0xd9) return { error: 'NO_SCAN' };
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (pos + 2 > buf.length) return { error: 'TRUNCATED' };
    const length = buf.readUInt16BE(pos);
    if (length < 2 || pos + length > buf.length) return { error: 'TRUNCATED' };
    const segmentStart = pos - 2;
    const segmentEnd = pos + length;
    if (marker >= 0xe0 && marker <= 0xef) {
      // The first APP1 that yields an orientation wins. Editors and Android's ExifInterface write
      // EXIF and then XMP as two APP1 segments, and XMP carries no orientation: assigning from every
      // APP1 let the second one overwrite the value and ship the portrait sideways again.
      if (marker === 0xe1 && !orientation) {
        orientation = readExifOrientation(buf.subarray(segmentStart, segmentEnd));
      }
      dropped.push(`APP${marker - 0xe0}`);
      pos = segmentEnd;
      continue;
    }
    if (marker === 0xfe) {
      dropped.push('COM');
      pos = segmentEnd;
      continue;
    }
    // Baseline (C0) and progressive (C2) are the two the app's encoder produces. Lossless,
    // arithmetic-coded and hierarchical frames are refused rather than delivered unexamined.
    if (marker === 0xc0 || marker === 0xc2) {
      if (segmentEnd - (pos + 2) < 5) return { error: 'BAD_FRAME_HEADER' };
      if (sawFrame) return { error: 'TWO_FRAMES' };
      height = buf.readUInt16BE(pos + 3);
      width = buf.readUInt16BE(pos + 5);
      sawFrame = true;
      out.push(buf.subarray(segmentStart, segmentEnd));
      pos = segmentEnd;
      continue;
    }
    if (marker >= 0xc1 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { error: 'UNSUPPORTED_FRAME' };
    }
    if (marker === 0xdb) sawQuantisation = true;
    if (marker === 0xda) {
      if (!sawFrame) return { error: 'SCAN_BEFORE_FRAME' };
      // The scan header, then entropy-coded data to the FIRST EOI after it. The first one is the end
      // of the image: byte stuffing keeps FFD9 out of entropy-coded data, so a second EOI can only
      // belong to something appended behind the picture. Reading the last EOI instead let an
      // attacker append a payload and their own FFD9, and the payload was copied out verbatim.
      const eoi = buf.indexOf(JPEG_EOI, segmentEnd);
      if (eoi < 0) return { error: 'NO_EOI' };
      out.push(buf.subarray(segmentStart, segmentEnd));
      out.push(buf.subarray(segmentEnd, eoi));
      out.push(JPEG_EOI);
      if (!sawQuantisation) return { error: 'NO_QUANTISATION' };
      if (orientation && orientation > 1) out.splice(1, 0, exifOrientationSegment(orientation));
      return { width, height, dropped, orientation, bytes: Buffer.concat(out) };
    }
    out.push(buf.subarray(segmentStart, segmentEnd));
    pos = segmentEnd;
  }
  return { error: 'NO_SCAN' };
}

/**
 * The bytes a buyer may be handed, or the reason there are none.
 *
 * @returns {{ok:true, kind:'jpeg', bytes:Buffer, width:number, height:number, dropped:string[], originalBytes:number}
 *   | {ok:false, code:string, kind?:string}}
 */
export function normaliseChatImage(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  if (buf.length === 0) return { ok: false, code: 'EMPTY' };
  if (buf.length > MAX_DELIVERED_IMAGE_BYTES) return { ok: false, code: 'TOO_LARGE' };
  const kind = sniffMediaType(buf);
  if (kind !== 'jpeg') return { ok: false, code: 'NOT_A_JPEG', kind };
  const rebuilt = rebuildJpeg(buf);
  if (rebuilt.error) return { ok: false, code: rebuilt.error, kind };
  const { width, height } = rebuilt;
  if (!width || !height) return { ok: false, code: 'BAD_FRAME_HEADER', kind };
  if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
    return { ok: false, code: 'DIMENSION_TOO_LARGE', kind, width, height };
  }
  if (width * height > MAX_IMAGE_PIXELS) return { ok: false, code: 'TOO_MANY_PIXELS', kind, width, height };
  if (rebuilt.bytes.length > MAX_DELIVERED_IMAGE_BYTES) return { ok: false, code: 'TOO_LARGE', kind };
  return {
    ok: true,
    kind,
    bytes: rebuilt.bytes,
    width,
    height,
    dropped: rebuilt.dropped,
    orientation: rebuilt.orientation || null,
    originalBytes: buf.length
  };
}
