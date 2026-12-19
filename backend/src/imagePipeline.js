// Server-side image derivatives: one thumbnail a bubble and a list can afford, and one re-encoded
// full image smaller than the file the client uploaded.
//
// The client already downscales every picked image to 720 px and encodes JPEG at quality 82
// (`app/src/main/java/com/example/util/MediaImageHelper.kt`), so a camera original never arrives
// here. What a list of twenty bubbles pays for is twenty 720 px JPEGs. A 512 px WebP thumbnail is
// roughly a third of those bytes, and the re-encode is the same picture at the same 720 px in WebP,
// another quarter to a third off. `docs/VETERAN_PRACTICES_AUDIT.md` section 3 priced the storage at
// about USD 0.65 a month at 1,000 users, so this was never a storage argument: the phone on a slow
// connection is what pays, and that is the point of the change.
//
// The decoder is libvips through `sharp`, declared as an OPTIONAL dependency and loaded lazily. A
// native module that builds on a laptop and fails in the container is worse than no feature, so the
// failure is designed for rather than assumed away: `loadImageEncoder()` answers null, every caller
// keeps the original bytes, and the failure is counted. The CI backend job builds the real image and
// asks it for the encoder, which is the only proof that matters for a native dependency.
//
// Everything in this file is a decision or a pure transform: no network, no storage, no Firestore.
// The bytes move in `mediaDerivatives.js` and the route in `routes/calls.js`, so the sizes and the
// qualities below can be pinned by a test that never encodes anything.
import {
  MAX_DELIVERED_IMAGE_BYTES,
  MAX_IMAGE_DIMENSION,
  MAX_IMAGE_PIXELS
} from './imageNormalise.js';

/** Bumped when a derivative's meaning changes, so a stored one can be told from a newer rule. */
export const IMAGE_PIPELINE_VERSION = 'v1';

export const THUMB_VARIANT = 'thumb';
export const FULL_VARIANT = 'full';
export const DERIVATIVE_VARIANTS = Object.freeze([THUMB_VARIANT, FULL_VARIANT]);

/**
 * A chat bubble is about 220 dp wide and the friend-list avatar about 128 dp. At 2.3x a bubble is
 * 512 px, and 512 px is 4x a 128 dp avatar, so one file serves both slots: the audit's "a 128 px
 * avatar variant" is this same object, scaled by the renderer to the slot it is in, without a third
 * object per image and without a second upload path.
 */
export const THUMB_MAX_EDGE = 512;
/** WebP at 72 is visually clean at thumbnail size and about a third of the JPEG it replaces. */
export const THUMB_QUALITY = 72;

/**
 * A ceiling for a larger upload than today's 720 px client cap, not a target: `scaledDimensions`
 * never enlarges, so a 720 px source stays 720 px and only its encoding changes.
 */
export const FULL_MAX_EDGE = 1600;
export const FULL_QUALITY = 80;

export const DERIVATIVE_CONTENT_TYPE = 'image/webp';
export const DERIVATIVE_EXTENSION = 'webp';

/** The types the pipeline decodes. A paid video rendition (mp4) never reaches it. */
const DECODABLE_KINDS = new Set(['jpeg', 'png', 'webp']);

/**
 * The box one variant is rendered into, never enlarging.
 *
 * The longest edge is what is capped, so a portrait 900x1200 and a landscape 1200x900 land on the
 * same 512 px edge. A frame whose longest edge is already inside the cap is left at its own size:
 * upscaling would cost bytes to invent detail, and the derivative exists to save bytes.
 *
 * @returns {{width:number,height:number}|null} null when either dimension is not a positive number.
 */
export function scaledDimensions({ width, height, maxEdge } = {}) {
  const w = Math.floor(Number(width));
  const h = Math.floor(Number(height));
  const edge = Math.floor(Number(maxEdge));
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1) return null;
  if (!Number.isFinite(edge) || edge < 1) return null;
  const longest = Math.max(w, h);
  if (longest <= edge) return { width: w, height: h };
  const scale = edge / longest;
  // Rounding can land on 0 for a frame with a very short side (4000x100 at 512 is 512x13); a zero
  // side is not a picture, so the short side floors at one pixel.
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

/**
 * What to render from a source frame, or why nothing will be.
 *
 * The refusals are the ceilings `imageNormalise.js` already applies to a delivered paid image, used
 * here before a decode rather than after: the decoder is the expensive part and the bomb case is a
 * file that declares a small frame and decodes to a large one, so the byte ceiling is what actually
 * bounds the work. A refusal is never a lost image - the original stays where it is.
 *
 * @returns {{ok:true, width:number, height:number, sourceBytes:number,
 *   thumb:{variant:string,width:number,height:number,maxEdge:number,quality:number},
 *   full:{variant:string,width:number,height:number,maxEdge:number,quality:number}}
 *   | {ok:false, code:string}}
 */
export function planImageDerivatives({ kind, width, height, bytes } = {}) {
  const size = Number.isFinite(Number(bytes)) ? Number(bytes) : 0;
  if (!DECODABLE_KINDS.has(String(kind || ''))) return { ok: false, code: 'NOT_A_DECODABLE_IMAGE' };
  if (size <= 0) return { ok: false, code: 'EMPTY' };
  if (size > MAX_DELIVERED_IMAGE_BYTES) return { ok: false, code: 'SOURCE_TOO_LARGE' };
  const w = Math.floor(Number(width));
  const h = Math.floor(Number(height));
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1) return { ok: false, code: 'NO_DIMENSIONS' };
  if (w > MAX_IMAGE_DIMENSION || h > MAX_IMAGE_DIMENSION) return { ok: false, code: 'SOURCE_DIMENSION_TOO_LARGE' };
  if (w * h > MAX_IMAGE_PIXELS) return { ok: false, code: 'SOURCE_TOO_MANY_PIXELS' };

  const thumb = scaledDimensions({ width: w, height: h, maxEdge: THUMB_MAX_EDGE });
  const full = scaledDimensions({ width: w, height: h, maxEdge: FULL_MAX_EDGE });
  return {
    ok: true,
    width: w,
    height: h,
    sourceBytes: size,
    thumb: { variant: THUMB_VARIANT, ...thumb, maxEdge: THUMB_MAX_EDGE, quality: THUMB_QUALITY },
    full: { variant: FULL_VARIANT, ...full, maxEdge: FULL_MAX_EDGE, quality: FULL_QUALITY }
  };
}

/**
 * The adapter over `sharp`, kept in one place so the rest of the module never imports it.
 *
 * `rotate()` with no argument applies the EXIF orientation and then drops the tag with the rest of
 * the metadata: the client uploads pixels in the camera's orientation with an orientation tag
 * beside them (`imageNormalise.js` says why), and every viewer that reads the tag - Coil included -
 * shows the original upright, so the derivative has to be upright in its pixels to match. The
 * bonus is that a WebP derivative carries no EXIF, no GPS and no device string at all.
 */
export function createSharpEncoder(sharp) {
  if (typeof sharp !== 'function') return null;
  return {
    /** @returns {Promise<{format:string,width:number,height:number}|null>} */
    async inspect(bytes) {
      const meta = await sharp(bytes, { failOn: 'error' }).metadata();
      return { format: String(meta.format || ''), width: Number(meta.width) || 0, height: Number(meta.height) || 0 };
    },
    async encode({ bytes, width, height, quality }) {
      const { data, info } = await sharp(bytes, { failOn: 'error' })
        .rotate()
        .resize({ width, height, fit: 'inside', withoutEnlargement: true })
        .webp({ quality, effort: 4 })
        .toBuffer({ resolveWithObject: true });
      return { bytes: data, width: info.width, height: info.height };
    }
  };
}

let encoderPromise = null;

/**
 * The encoder, or null when this build cannot decode pixels.
 *
 * Cached because a failed import is the normal state on a platform with no prebuilt binary, and
 * retrying it per request would pay the module resolution cost every time. `sharp` is an optional
 * dependency, so a platform without a prebuild installs nothing and this answers null instead of
 * failing the process.
 */
export async function loadImageEncoder() {
  if (!encoderPromise) {
    encoderPromise = (async () => {
      try {
        const mod = await import('sharp');
        return createSharpEncoder(mod?.default ?? mod);
      } catch {
        return null;
      }
    })();
  }
  return encoderPromise;
}

/** Test seam: forget the cached encoder so a case can exercise the unavailable path. */
export function resetImageEncoderCache() {
  encoderPromise = null;
}

/**
 * Renders the derivatives a plan asks for.
 *
 * The full image is kept only when re-encoding actually made it smaller. A source that is already
 * a small WebP, or a picture whose WebP comes out larger than the JPEG it was decoded from, would
 * otherwise be stored twice and served a file that is no cheaper - the caller drops the variant and
 * the client keeps the original, which is the honest answer for an image this pipeline cannot help.
 *
 * @returns {Promise<{ok:true, thumb:{bytes:Buffer,width:number,height:number,contentType:string,quality:number},
 *   full:({bytes:Buffer,width:number,height:number,contentType:string,quality:number}|null),
 *   width:number, height:number, sourceBytes:number, skipped:string[]}
 *   | {ok:false, code:string, detail?:string}>}
 */
export async function encodeDerivatives({ bytes, plan, encoder } = {}) {
  if (!plan?.ok) return { ok: false, code: plan?.code || 'NO_PLAN' };
  if (!encoder || typeof encoder.encode !== 'function') return { ok: false, code: 'ENCODER_UNAVAILABLE' };
  const source = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  const skipped = [];
  let thumb;
  try {
    thumb = await encoder.encode({
      bytes: source,
      width: plan.thumb.width,
      height: plan.thumb.height,
      quality: plan.thumb.quality
    });
  } catch (err) {
    return { ok: false, code: 'ENCODE_FAILED', detail: String(err?.message || err) };
  }
  let full;
  try {
    full = await encoder.encode({
      bytes: source,
      width: plan.full.width,
      height: plan.full.height,
      quality: plan.full.quality
    });
  } catch {
    // The thumbnail is the half that saves the most bytes and it is already in hand; a full-image
    // encode that fails costs the client its sharper copy, not the feature.
    skipped.push('FULL_ENCODE_FAILED');
    return {
      ok: true,
      thumb: { ...thumb, contentType: DERIVATIVE_CONTENT_TYPE, quality: plan.thumb.quality },
      full: null,
      width: plan.width,
      height: plan.height,
      sourceBytes: plan.sourceBytes,
      skipped
    };
  }
  if (!full || !full.bytes || full.bytes.length >= plan.sourceBytes) {
    skipped.push('FULL_NOT_SMALLER');
    full = null;
  }
  return {
    ok: true,
    thumb: { ...thumb, contentType: DERIVATIVE_CONTENT_TYPE, quality: plan.thumb.quality },
    full: full ? { ...full, contentType: DERIVATIVE_CONTENT_TYPE, quality: plan.full.quality } : null,
    width: plan.width,
    height: plan.height,
    sourceBytes: plan.sourceBytes,
    skipped
  };
}

/**
 * Sniff, plan, encode - the whole decision for one stored image.
 *
 * The kind comes from the bytes, never from the name the client uploaded them under, which is the
 * rule `imageNormalise.js` already applies on the delivery path.
 *
 * @returns {Promise<{ok:true, ...}|{ok:false, code:string, detail?:string}>}
 */
export async function processImage({ bytes, encoder, sniff } = {}) {
  const source = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  const kind = typeof sniff === 'function' ? sniff(source) : null;
  const meta = encoder && typeof encoder.inspect === 'function' ? await encoder.inspect(source).catch(() => null) : null;
  if (!meta) return { ok: false, code: 'UNDECODABLE' };
  const plan = planImageDerivatives({ kind, width: meta.width, height: meta.height, bytes: source.length });
  if (!plan.ok) return { ok: false, code: plan.code };
  return encodeDerivatives({ bytes: source, plan, encoder });
}
