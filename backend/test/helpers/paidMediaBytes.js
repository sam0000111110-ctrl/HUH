// A real 1x1 baseline JPEG, and a fetch that serves it where the paid-media path reads bytes.
//
// The unlock route now reads the seller's object before it charges, so a fixture that answers every
// fetch with an empty body is answering "this object is not a deliverable image" - which is the
// refusal the route is supposed to give. These helpers keep the fixtures honest: the object exists
// and is a JPEG, and only the test's own delivery or read failures make the route refuse.
export const JPEG_1X1 = Buffer.from(
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwcJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==',
  'base64'
);

/** A JPEG the normaliser refuses: the start-of-image marker with nothing after it. */
export const TRUNCATED_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

/**
 * A fetch that answers the bytes read with `body`, and every other call (the existence probe, the
 * copy, the upload, the token patch) with an empty 200.
 */
export function fetchServingBytes(body = JPEG_1X1, { status = 200 } = {}) {
  return async (url) => {
    const href = String(url);
    if (href.includes('alt=media')) return new Response(body, { status });
    return new Response('', { status: 200 });
  };
}

/**
 * A minimal, structurally valid mp4: `ftyp`, then `mdat`, then `moov`. It lives here rather than in
 * `src/` because nothing in production builds an mp4; a builder in the shipped tree is a thing a
 * reader would take for a capability the server has.
 */
export function buildMinimalMp4({ mdatBytes = 64, moovBytes = 16 } = {}) {
  const box = (type, payload) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(8 + payload.length, 0);
    head.write(type, 4, 'latin1');
    return Buffer.concat([head, payload]);
  };
  const ftyp = box('ftyp', Buffer.from('isomisomiso2', 'latin1'));
  const mdat = box('mdat', Buffer.alloc(mdatBytes));
  const moov = box('moov', Buffer.alloc(moovBytes));
  return Buffer.concat([ftyp, mdat, moov]);
}
