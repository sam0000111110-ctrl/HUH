// Where an image derivative lives, and the bytes moving in and out of storage.
//
// `imagePipeline.js` decides the sizes; this file decides the paths, reads the original, writes the
// derivatives beside it, and reports what happened. Nothing here signs a URL or decides who may
// read one: that is `chatMediaAccess.js`, and the two paths it may sign for a derivative are the
// ones this file writes.
//
// Two shapes, because the two prefixes have different rules:
//
//   private_chats/{chatId}/{uid}/{messageId}.jpg    a free chat image, readable by both participants
//     -> private_chats/{chatId}/{uid}/{messageId}.thumb.webp
//        private_chats/{chatId}/{uid}/{messageId}.full.webp
//        Same folder, same uid, same message id, a suffix and a new extension: `storage.rules` is
//        untouched, and `chatScopedMediaPath` already accepts a file that starts with the message id.
//
//   paid_media/{chatId}/{uid}/{messageId}.jpg       a paid image, readable by no client at all
//     -> paid_thumbs/{chatId}/{messageId}.webp
//        A different prefix on purpose. A paid thumbnail has to be readable by the buyer BEFORE the
//        charge - that is the point of it - and anything under `paid_media/` is not. Nothing is
//        under that prefix today, no rule grants it, and it is signed only by the backend for the
//        two participants of the chat, so the gate is the backend and not the rules.
//
// The paid original is never re-encoded and never replaced: the delivery path hands the buyer the
// bytes the seller uploaded (normalised segment by segment), a moderation score was taken on those
// bytes, and a clearance is bound to that object's generation. A second copy at a different size
// would be a second object to keep clear, refund and delete, so a paid image gets a thumbnail and
// keeps its original - which is exactly the case the audit's "keep the original where something
// needs it" names.
import { MAX_DELIVERED_IMAGE_BYTES, sniffMediaType } from './imageNormalise.js';
import {
  DERIVATIVE_CONTENT_TYPE,
  DERIVATIVE_EXTENSION,
  DERIVATIVE_VARIANTS,
  IMAGE_PIPELINE_VERSION,
  THUMB_VARIANT,
  processImage
} from './imagePipeline.js';
import { DEVSTORAGE_SCOPE } from './paidMediaDelivery.js';
import { MEDIA_OUTBOUND_TIMEOUT_MS, OUTBOUND_TIMEOUT_OPTION } from './outboundHttp.js';

export const CHAT_MEDIA_PREFIX = 'private_chats/';
export const PAID_MEDIA_PREFIX = 'paid_media/';
export const PAID_THUMB_PREFIX = 'paid_thumbs/';

const GCS_API = 'https://storage.googleapis.com/storage/v1';
const GCS_UPLOAD_API = 'https://storage.googleapis.com/upload/storage/v1';
const MESSAGE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Derivatives never change once written for a message id, so a client that keeps the URL may keep
 * the bytes. Without this the 10-minute signature expiry would make every re-signed URL a new
 * download, which is the bandwidth this whole change exists to remove.
 */
export const DERIVATIVE_CACHE_CONTROL = 'private, max-age=31536000, immutable';

/**
 * Where one variant of one message's image lives, or null when it has no derivative.
 *
 * The path is built from the chat, the message and the original's own folder - never taken from a
 * request - so a caller cannot ask for a path outside the folder the original sits in. The original
 * has to be named after the message (`{messageId}.{ext}`): a paid image's staged tiers are named
 * `{messageId}_t2.jpg`, and a tier is not the picture the thumbnail should be taken from.
 */
export function derivativeObjectPath({ chatId, messageId, objectPath, variant } = {}) {
  const chat = String(chatId || '').trim();
  const message = String(messageId || '').trim();
  const raw = String(objectPath || '').trim().replace(/^\/+/, '');
  const name = String(variant || '').trim().toLowerCase();
  if (!chat || !message || !raw) return null;
  if (!DERIVATIVE_VARIANTS.includes(name)) return null;
  if (chat.includes('/') || !MESSAGE_ID_PATTERN.test(message)) return null;
  if (raw.split('/').some((segment) => segment === '.' || segment === '..')) return null;

  const chatPrefix = `${CHAT_MEDIA_PREFIX}${chat}/`;
  if (raw.startsWith(chatPrefix)) {
    const rest = raw.slice(chatPrefix.length).split('/');
    if (rest.length !== 2) return null;
    const [uid, file] = rest;
    if (!uid || !file || !file.startsWith(`${message}.`)) return null;
    return `${chatPrefix}${uid}/${message}.${name}.${DERIVATIVE_EXTENSION}`;
  }

  // A paid image's full bytes are the object the buyer pays for. There is no derivative for them.
  if (name !== THUMB_VARIANT) return null;
  const paidPrefix = `${PAID_MEDIA_PREFIX}${chat}/`;
  if (raw.startsWith(paidPrefix)) {
    const rest = raw.slice(paidPrefix.length).split('/');
    if (rest.length !== 2) return null;
    const [uid, file] = rest;
    if (!uid || !file || !file.startsWith(`${message}.`)) return null;
    return `${PAID_THUMB_PREFIX}${chat}/${message}.${DERIVATIVE_EXTENSION}`;
  }
  return null;
}

/**
 * Every derivative object one message's image could have, from the parts its documents record.
 *
 * A takedown deletes what the documents name, and a derivative is named by nothing: it is derived
 * from the original's folder and the message id, which is why removing an image left its thumbnail
 * behind. Three shapes are possible for one message - the free image's two derivatives in the
 * sender's folder, a paid image's thumbnail on the paid prefix, and the same two chat derivatives
 * for a paid object that was delivered onto the chat path before the gated prefix existed - so all
 * three are returned. Deleting one that was never written is a 404 the storage call already reads
 * as gone, which makes the list safe to use as a takedown's to-do rather than a survey.
 *
 * `objectPath` is whatever the message records as its original, and only its folder and message id
 * are used; the uid segment comes from that path, never from a request.
 */
export function derivativePathsForMessage({ chatId, messageId, objectPath = '', senderUid = '' } = {}) {
  const chat = String(chatId || '').trim();
  const message = String(messageId || '').trim();
  if (!chat || chat.includes('/') || !MESSAGE_ID_PATTERN.test(message)) return [];
  const paths = new Set();
  for (const variant of DERIVATIVE_VARIANTS) {
    const derived = derivativeObjectPath({ chatId: chat, messageId: message, objectPath, variant });
    if (derived) paths.add(derived);
  }
  // A paid image's thumbnail is on its own prefix, so it is named from the message id rather than
  // from the original's folder - and only when the image is a paid one.
  if (String(objectPath || '').trim().replace(/^\/+/, '').startsWith(`${PAID_MEDIA_PREFIX}${chat}/`)) {
    paths.add(`${PAID_THUMB_PREFIX}${chat}/${message}.${DERIVATIVE_EXTENSION}`);
  }
  const sender = String(senderUid || '').trim();
  if (sender && !sender.includes('/')) {
    const chatCopy = `${CHAT_MEDIA_PREFIX}${chat}/${sender}/${message}.jpg`;
    for (const variant of DERIVATIVE_VARIANTS) {
      const derived = derivativeObjectPath({ chatId: chat, messageId: message, objectPath: chatCopy, variant });
      if (derived) paths.add(derived);
    }
  }
  return [...paths];
}

/** The bucket the app's objects live in: the configured one, or the project's default. */
export function resolveMediaBucket({ adminBridge, bucket = '' } = {}) {
  if (bucket) return String(bucket);
  const projectId = typeof adminBridge?.getProjectId === 'function' ? adminBridge.getProjectId() : '';
  return projectId ? `${projectId}.appspot.com` : '';
}

async function storageToken(adminBridge) {
  if (!adminBridge || typeof adminBridge.getAccessTokenForScope !== 'function') return '';
  try {
    return await adminBridge.getAccessTokenForScope(DEVSTORAGE_SCOPE);
  } catch {
    return '';
  }
}

/**
 * One object's bytes, with the byte ceiling applied to what actually arrived rather than to a
 * header: `storage.rules` caps a client upload at 5 MB, and this is the same ceiling re-applied to
 * what the backend is about to decode.
 */
export async function readStorageObject({
  adminBridge,
  fetchImpl = globalThis.fetch,
  bucket = '',
  objectPath,
  maxBytes = MAX_DELIVERED_IMAGE_BYTES
} = {}) {
  const resolvedBucket = resolveMediaBucket({ adminBridge, bucket });
  const path = String(objectPath || '').trim();
  if (!resolvedBucket || !path) return { ok: false, code: 'STORAGE_UNAVAILABLE' };
  const accessToken = await storageToken(adminBridge);
  if (!accessToken) return { ok: false, code: 'STORAGE_UNAVAILABLE' };
  let res;
  try {
    res = await fetchImpl(
      `${GCS_API}/b/${encodeURIComponent(resolvedBucket)}/o/${encodeURIComponent(path)}?alt=media`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` },
        [OUTBOUND_TIMEOUT_OPTION]: MEDIA_OUTBOUND_TIMEOUT_MS
      }
    );
  } catch (err) {
    return { ok: false, code: 'STORAGE_UNAVAILABLE', detail: String(err?.message || err) };
  }
  if (res.status === 404) return { ok: false, code: 'SOURCE_MISSING' };
  if (!res.ok) return { ok: false, code: 'STORAGE_UNAVAILABLE', detail: `status ${res.status}` };
  const declared = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, code: 'SOURCE_TOO_LARGE' };
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > maxBytes) return { ok: false, code: 'SOURCE_TOO_LARGE' };
  return { ok: true, bucket: resolvedBucket, bytes };
}

/** Whether one object exists, as a metadata read: the cheapest question the JSON API answers. */
export async function storageObjectExists({ adminBridge, fetchImpl = globalThis.fetch, bucket = '', objectPath } = {}) {
  const resolvedBucket = resolveMediaBucket({ adminBridge, bucket });
  const path = String(objectPath || '').trim();
  if (!resolvedBucket || !path) return false;
  const accessToken = await storageToken(adminBridge);
  if (!accessToken) return false;
  try {
    const res = await fetchImpl(
      `${GCS_API}/b/${encodeURIComponent(resolvedBucket)}/o/${encodeURIComponent(path)}?fields=size`,
      { method: 'GET', headers: { Authorization: `Bearer ${accessToken}` } }
    );
    return Boolean(res.ok);
  } catch {
    return false;
  }
}

/** One derivative object. The metadata patch carries the cache header; the upload carries the bytes. */
export async function writeStorageObject({
  adminBridge,
  fetchImpl = globalThis.fetch,
  bucket = '',
  objectPath,
  bytes,
  contentType = DERIVATIVE_CONTENT_TYPE,
  cacheControl = DERIVATIVE_CACHE_CONTROL
} = {}) {
  const resolvedBucket = resolveMediaBucket({ adminBridge, bucket });
  const path = String(objectPath || '').trim();
  if (!resolvedBucket || !path) return { ok: false, code: 'STORAGE_UNAVAILABLE' };
  const accessToken = await storageToken(adminBridge);
  if (!accessToken) return { ok: false, code: 'STORAGE_UNAVAILABLE' };
  let res;
  try {
    res = await fetchImpl(
      `${GCS_UPLOAD_API}/b/${encodeURIComponent(resolvedBucket)}/o?uploadType=media&name=${encodeURIComponent(path)}`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': contentType },
        body: bytes,
        [OUTBOUND_TIMEOUT_OPTION]: MEDIA_OUTBOUND_TIMEOUT_MS
      }
    );
  } catch (err) {
    return { ok: false, code: 'STORAGE_WRITE_FAILED', detail: String(err?.message || err) };
  }
  if (!res.ok) return { ok: false, code: 'STORAGE_WRITE_FAILED', detail: `status ${res.status}` };
  if (cacheControl) {
    // Best effort: a derivative with no cache header is still a correct derivative, it is only
    // downloaded again when the signature is renewed. Losing the image over it would be worse.
    await fetchImpl(
      `${GCS_API}/b/${encodeURIComponent(resolvedBucket)}/o/${encodeURIComponent(path)}`,
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ cacheControl }),
        [OUTBOUND_TIMEOUT_OPTION]: MEDIA_OUTBOUND_TIMEOUT_MS
      }
    ).catch(() => null);
  }
  return { ok: true, objectPath: path };
}

/**
 * The map written onto the message document: what the client needs to choose a variant.
 *
 * The path is stored, not a URL: a signed URL is a 10-minute credential and a document outlives it
 * by years. The client asks `POST /api/chat/media-url` for a URL and names the variant it wants.
 */
export function variantsMetadata({ variants = {}, width = 0, height = 0, sourceBytes = 0, nowMs = Date.now() } = {}) {
  const out = {
    pipeline: IMAGE_PIPELINE_VERSION,
    derivedAtMs: nowMs,
    sourceBytes,
    width,
    height
  };
  for (const [name, variant] of Object.entries(variants)) {
    out[name] = {
      path: variant.path,
      width: variant.width,
      height: variant.height,
      bytes: variant.bytes,
      contentType: variant.contentType
    };
  }
  return out;
}

/**
 * Read one stored image, render what the pipeline can, write the derivatives beside it.
 *
 * Never throws and never touches the original: every failure is a code the caller reports and
 * counts, and the client keeps using the bytes it already has. `scope` decides which variants are
 * produced - a chat image gets both, a paid image gets the thumbnail and keeps its original.
 *
 * @returns {Promise<{ok:true, variants:object, skipped:string[], width:number, height:number,
 *   sourceBytes:number, metadata:object}
 *   | {ok:false, code:string, detail?:string}>}
 */
export async function deriveImageDerivatives({
  adminBridge,
  fetchImpl = globalThis.fetch,
  encoder,
  chatId,
  messageId,
  objectPath,
  scope = 'chat',
  bucket = '',
  sniff = sniffMediaType,
  count = null,
  logger = null,
  nowMs = Date.now()
} = {}) {
  const countOutcome = (outcome) => {
    if (typeof count === 'function') {
      try {
        count({ outcome });
      } catch {
        // A metrics handle that throws is not a reason to lose an image.
      }
    }
  };
  const chat = String(chatId || '').trim();
  const message = String(messageId || '').trim();
  const source = String(objectPath || '').trim();
  const wanted = scope === 'paid' ? [THUMB_VARIANT] : [...DERIVATIVE_VARIANTS];

  const paths = {};
  for (const variant of wanted) {
    const path = derivativeObjectPath({ chatId: chat, messageId: message, objectPath: source, variant });
    if (!path) {
      countOutcome('path_refused');
      return { ok: false, code: 'INVALID_PATH' };
    }
    paths[variant] = path;
  }

  if (!encoder) {
    countOutcome('encoder_unavailable');
    return { ok: false, code: 'ENCODER_UNAVAILABLE' };
  }

  const read = await readStorageObject({ adminBridge, fetchImpl, bucket, objectPath: source });
  if (!read.ok) {
    countOutcome(read.code === 'SOURCE_MISSING' ? 'source_missing' : 'read_failed');
    return { ok: false, code: read.code, detail: read.detail };
  }

  const processed = await processImage({ bytes: read.bytes, encoder, sniff });
  if (!processed.ok) {
    countOutcome(processed.code === 'ENCODER_UNAVAILABLE' ? 'encoder_unavailable' : 'not_decodable');
    return { ok: false, code: processed.code, detail: processed.detail };
  }

  const written = {};
  for (const [name, variant] of Object.entries({ thumb: processed.thumb, full: processed.full })) {
    if (!variant || !paths[name]) continue;
    const put = await writeStorageObject({
      adminBridge,
      fetchImpl,
      bucket: read.bucket,
      objectPath: paths[name],
      bytes: variant.bytes
    });
    if (!put.ok) {
      // A thumbnail that would not store leaves nothing behind to mislead a client: the caller
      // reports no derivatives and the original stays the answer.
      countOutcome('write_failed');
      if (logger && typeof logger.warn === 'function') {
        logger.warn('media_derivative_write_failed', { chatId: chat, messageId: message, variant: name, code: put.code });
      }
      return { ok: false, code: put.code, detail: put.detail };
    }
    written[name] = { path: paths[name], width: variant.width, height: variant.height, bytes: variant.bytes.length, contentType: variant.contentType };
  }

  const skipped = Array.isArray(processed.skipped) ? processed.skipped : [];
  const saved = processed.sourceBytes - Object.values(written).reduce((sum, v) => sum + v.bytes, 0);
  countOutcome(skipped.includes('FULL_NOT_SMALLER') ? 'derived_thumb_only' : 'derived');
  if (logger && typeof logger.info === 'function') {
    logger.info('media_derivatives_written', {
      chatId: chat,
      messageId: message,
      scope,
      sourceBytes: processed.sourceBytes,
      thumbBytes: written.thumb?.bytes ?? 0,
      fullBytes: written.full?.bytes ?? null,
      savedBytes: saved,
      skipped
    });
  }
  return {
    ok: true,
    variants: written,
    skipped,
    width: processed.width,
    height: processed.height,
    sourceBytes: processed.sourceBytes,
    metadata: variantsMetadata({
      variants: written,
      width: processed.width,
      height: processed.height,
      sourceBytes: processed.sourceBytes,
      nowMs
    })
  };
}
