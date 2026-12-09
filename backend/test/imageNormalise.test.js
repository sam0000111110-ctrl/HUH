// The delivered object is rebuilt from the bytes, not from the name it was uploaded under.
//
// These cases pin the parts that carry something besides the picture: a metadata segment, bytes
// appended after the end of the image, a frame that declares more pixels than the ceiling, and the
// types that are not a JPEG at all. The byte ceiling is the only bound that holds against a file
// that lies about its own dimensions - see the note in src/imageNormalise.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { normaliseChatImage, sniffMediaType, MAX_IMAGE_PIXELS } from '../src/imageNormalise.js';

// A real 1x1 baseline JPEG, with the JFIF APP0 segment an encoder writes.
const JPEG_1X1 = Buffer.from(
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwcJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==',
  'base64'
);

const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);

function segment(marker, payload) {
  const header = Buffer.alloc(4);
  header[0] = 0xff;
  header[1] = marker;
  header.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([header, payload]);
}

/** The fixture with one more segment between the start of the file and the tables. */
function withSegment(marker, payload) {
  return Buffer.concat([SOI, segment(marker, payload), JPEG_1X1.subarray(2)]);
}

/** The fixture with bytes after its end-of-image marker. */
function withTrailingBytes(tail) {
  return Buffer.concat([JPEG_1X1, tail]);
}

/** An EXIF APP1 payload: one orientation tag and one ASCII tag carrying `extra`. */
function exifWithOrientation(orientation, extra) {
  const ascii = Buffer.from(`${extra}\u0000`, 'latin1');
  const entries = 2;
  const ifdOffset = 8;
  const asciiAt = ifdOffset + 2 + entries * 12 + 4;
  const tiff = Buffer.alloc(asciiAt + ascii.length);
  tiff.write('MM', 0, 'latin1');
  tiff.writeUInt16BE(0x002a, 2);
  tiff.writeUInt32BE(ifdOffset, 4);
  tiff.writeUInt16BE(entries, ifdOffset);
  const first = ifdOffset + 2;
  tiff.writeUInt16BE(0x0112, first); // orientation
  tiff.writeUInt16BE(3, first + 2); // SHORT
  tiff.writeUInt32BE(1, first + 4);
  tiff.writeUInt16BE(orientation, first + 8);
  const second = first + 12;
  tiff.writeUInt16BE(0x010f, second); // Make
  tiff.writeUInt16BE(2, second + 2); // ASCII
  tiff.writeUInt32BE(ascii.length, second + 4);
  tiff.writeUInt32BE(asciiAt, second + 8);
  tiff.set(ascii, asciiAt);
  return Buffer.concat([Buffer.from('Exif\u0000\u0000', 'latin1'), tiff]);
}

/** The fixture with its declared frame size replaced. */
function withDeclaredSize(width, height) {
  const copy = Buffer.from(JPEG_1X1);
  const at = copy.indexOf(Buffer.from([0xff, 0xc0]));
  assert.notEqual(at, -1, 'the fixture carries a baseline frame header');
  copy.writeUInt16BE(height, at + 5);
  copy.writeUInt16BE(width, at + 7);
  return copy;
}

test('a clean JPEG is accepted and keeps its frame size', () => {
  const result = normaliseChatImage(JPEG_1X1);
  assert.equal(result.ok, true);
  assert.equal(result.kind, 'jpeg');
  assert.equal(result.width, 1);
  assert.equal(result.height, 1);
  // The JFIF header an encoder writes is metadata like any other, and it goes.
  assert.deepEqual(result.dropped, ['APP0']);
  assert.equal(result.bytes.subarray(0, 2).toString('hex'), 'ffd8');
  assert.equal(result.bytes.subarray(-2).toString('hex'), 'ffd9');
});

test('a metadata segment is dropped and its bytes are not in what is delivered', () => {
  const marker = 'SECRET-EXIF-PAYLOAD-0123456789';
  const dirty = withSegment(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), Buffer.from(marker, 'latin1')]));
  assert.equal(dirty.includes(Buffer.from(marker, 'latin1')), true);

  const result = normaliseChatImage(dirty);
  assert.equal(result.ok, true);
  assert.equal(result.bytes.includes(Buffer.from(marker, 'latin1')), false);
  assert.deepEqual(result.dropped.sort(), ['APP0', 'APP1']);
  assert.ok(result.bytes.length < dirty.length);
});

test('a payload appended behind a second end-of-image marker is not delivered', () => {
  // The shape that got past the first version: real end of the image, then the payload, then an
  // EOI of the attacker's own. Reading the last EOI in the file copies the payload out verbatim.
  const payload = Buffer.from('PK\u0003\u0004 a second file behind a forged end marker', 'latin1');
  const dirty = withTrailingBytes(Buffer.concat([payload, EOI]));
  const result = normaliseChatImage(dirty);
  assert.equal(result.ok, true);
  assert.equal(result.bytes.includes(payload), false, 'the appended payload is not in what is delivered');
  assert.equal(result.bytes.includes(Buffer.from('PK', 'latin1')), false);
  assert.equal(result.bytes.subarray(-2).toString('hex'), 'ffd9');
});

test('an EXIF block followed by an XMP segment keeps its orientation', () => {
  // Editors and Android's ExifInterface write EXIF and then XMP as two APP1 segments. XMP carries no
  // orientation, so reading the second one must not overwrite the first - that shipped portraits
  // sideways for the most common multi-segment file.
  const xmp = Buffer.from('http://ns.adobe.com/xap/1.0/\u0000<x:xmpmeta/>', 'latin1');
  const dirty = Buffer.concat([
    SOI,
    segment(0xe1, exifWithOrientation(6, 'GPSPAYLOAD')),
    segment(0xe1, xmp),
    JPEG_1X1.subarray(2)
  ]);
  const result = normaliseChatImage(dirty);
  assert.equal(result.ok, true);
  assert.equal(result.orientation, 6);
  assert.equal(result.bytes.includes(Buffer.from('Exif', 'latin1')), true);
  assert.equal(result.bytes.includes(Buffer.from('xmpmeta', 'latin1')), false, 'the XMP packet is gone');
  assert.equal(result.bytes.includes(Buffer.from('GPSPAYLOAD', 'latin1')), false);
});

test('a malformed EXIF block is dropped instead of throwing', () => {
  // Sixteen bytes: "Exif\0\0", a byte order and four more. Reading a directory out of that used to
  // throw a RangeError past normaliseChatImage, which the wallet answered with a 502 "try again" for
  // a file that could never succeed on a retry. One broken metadata segment is not a reason to
  // refuse a picture the buyer has been charged for, so it fails closed to no orientation.
  const short = Buffer.concat([Buffer.from('Exif\u0000\u0000II', 'latin1'), Buffer.from([0x2a, 0x00, 0x00, 0x00])]);
  const dirty = withSegment(0xe1, short);
  let result;
  assert.doesNotThrow(() => { result = normaliseChatImage(dirty); });
  assert.equal(result.ok, true);
  assert.equal(result.orientation, null);
  assert.equal(result.bytes.includes(Buffer.from('Exif', 'latin1')), false);
});

test('the orientation survives, and nothing else from the EXIF block does', () => {
  // The client decodes with BitmapFactory and never reads ExifInterface, so the tag is the only
  // thing that turns a portrait photo upright. Strip it and every paid portrait arrives sideways.
  const dirty = withSegment(0xe1, exifWithOrientation(6, 'GPSPAYLOAD'));
  const result = normaliseChatImage(dirty);
  assert.equal(result.ok, true);
  assert.equal(result.orientation, 6);
  assert.equal(result.bytes.includes(Buffer.from('Exif', 'latin1')), true, 'the tag travels with the bytes');
  assert.equal(
    result.bytes.includes(Buffer.from([0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01])),
    true,
    'the delivered segment carries the orientation entry'
  );
  assert.equal(result.bytes.includes(Buffer.from('GPSPAYLOAD', 'latin1')), false, 'the rest of the block is gone');
});

test('an upright image carries no EXIF at all', () => {
  const plain = normaliseChatImage(JPEG_1X1);
  assert.equal(plain.ok, true);
  assert.equal(plain.bytes.includes(Buffer.from('Exif', 'latin1')), false);
  assert.equal(plain.orientation, null);
});

test('bytes appended after the end of the image are dropped', () => {
  const appended = Buffer.from('PK\u0003\u0004 a second file hiding behind the picture', 'latin1');
  const dirty = withTrailingBytes(appended);
  const result = normaliseChatImage(dirty);
  assert.equal(result.ok, true);
  assert.equal(result.bytes.includes(Buffer.from('PK', 'latin1')), false);
  assert.equal(result.bytes.subarray(-2).toString('hex'), 'ffd9');
});

test('a frame that declares more pixels than the ceiling is refused', () => {
  const side = Math.ceil(Math.sqrt(MAX_IMAGE_PIXELS)) + 100;
  const result = normaliseChatImage(withDeclaredSize(side, side));
  assert.equal(result.ok, false);
  assert.equal(result.code, 'TOO_MANY_PIXELS');
});

test('a frame wider than the ceiling is refused before the pixel count is read', () => {
  const result = normaliseChatImage(withDeclaredSize(20000, 1));
  assert.equal(result.ok, false);
  assert.equal(result.code, 'DIMENSION_TOO_LARGE');
});

test('a file that is not an image is refused', () => {
  const result = normaliseChatImage(Buffer.from('%PDF-1.7 not a picture at all'));
  assert.equal(result.ok, false);
  assert.equal(result.code, 'NOT_A_JPEG');
});

test('a PNG is refused rather than delivered unexamined', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  assert.equal(sniffMediaType(png), 'png');
  const result = normaliseChatImage(png);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'NOT_A_JPEG');
  assert.equal(result.kind, 'png');
});

test('an mp4 is named by its signature, so the delivery step can copy it instead', () => {
  const mp4 = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from('ftypmp42', 'latin1'), Buffer.alloc(8)]);
  assert.equal(sniffMediaType(mp4), 'mp4');
  const result = normaliseChatImage(mp4);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'NOT_A_JPEG');
});

test('an empty file and a truncated JPEG are refused', () => {
  assert.equal(normaliseChatImage(Buffer.alloc(0)).code, 'EMPTY');
  const truncated = JPEG_1X1.subarray(0, 40);
  assert.equal(normaliseChatImage(truncated).ok, false);
});
