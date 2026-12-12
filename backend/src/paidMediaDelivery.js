// Paid-media delivery: the buyer gets the bytes only after the coins move.
//
// Sellers upload paid images under the `paid_media/` storage prefix, which clients can
// write but never read (storage.rules). The protected Firestore doc holds the object's
// path. When the unlock route has charged the buyer, this module copies the object into
// the ordinary chat path (`private_chats/...`, readable by signed-in clients) and returns
// a fresh download URL for the copy, which is what lands in the message document.
//
// Anything that is not on the paid prefix is left exactly as it was: inline data URIs
// (the fallback while Storage is not enabled) and legacy objects uploaded to the chat
// path before the gated prefix existed.
import crypto from 'node:crypto';
import { CallEngineError } from './callEngine.js';
import { normaliseChatImage, sniffMediaType } from './imageNormalise.js';
import { inspectMp4Structure, inspectMp4StructureRanged } from './mp4Structure.js';
import { MEDIA_OUTBOUND_TIMEOUT_MS, OUTBOUND_TIMEOUT_OPTION } from './outboundHttp.js';

export const DEVSTORAGE_SCOPE = 'https://www.googleapis.com/auth/devstorage.read_write';
export const PAID_MEDIA_PREFIX = 'paid_media/';
export const CHAT_MEDIA_PREFIX = 'private_chats/';
// Backend-owned destination for delivered tiers: clients read, only the backend writes,
// so a seller cannot delete the content out from under a paying buyer.
export const DELIVERED_MEDIA_PREFIX = 'delivered_paid/';
const GCS_API = 'https://storage.googleapis.com/storage/v1';
const GCS_UPLOAD_API = 'https://storage.googleapis.com/upload/storage/v1';

/** Parses a Firebase Storage download URL into { bucket, objectPath }, or null. */
/**
 * Whether one path names a tier object this seller owns for this message.
 *
 * `mediaTierPaths` is written by the client, and the server used to trust it: a new account could
 * name someone else's paid object in its own protected document and have the account-deletion sweep
 * delete that object. The shape is the only thing that makes a path safe to act on, so it is checked
 * at every site that deletes or delivers what the list names.
 */
function ownedUnderPrefix({ prefix, chatId, senderUid, messageId, objectPath } = {}) {
  const chat = String(chatId || '').trim();
  const sender = String(senderUid || '').trim();
  const message = String(messageId || '').trim();
  const raw = String(objectPath || '').trim().replace(/^\/+/, '');
  if (!chat || !sender || !message || !raw.startsWith(prefix)) return false;
  // The folder rule below already refuses a walk-out, because the chat and the seller have to be
  // exact segments and the file has to start with the message id. Say it out loud anyway: a path
  // that means to leave the folder it names is refused on sight, not by arithmetic that happens to
  // come out right.
  if (raw.split('/').some((segment) => segment === '.' || segment === '..')) return false;
  const rest = raw.slice(prefix.length).split('/');
  if (rest.length !== 3) return false;
  const [chatPart, senderPart, file] = rest;
  if (chatPart !== chat || senderPart !== sender) return false;
  if (!file.startsWith(message)) return false;
  const suffix = file.slice(message.length);
  return suffix === '' || /^[._-][^/]*$/.test(suffix);
}

export function paidTierObjectPath({ chatId, senderUid, messageId, objectPath } = {}) {
  return ownedUnderPrefix({ prefix: PAID_MEDIA_PREFIX, chatId, senderUid, messageId, objectPath });
}

/**
 * Is this object one this seller owns for this message, under either prefix the app has written?
 *
 * `paid_media/` is what a staged rendition lives under; `private_chats/` is what a document written
 * before renditions shipped names as its `mediaStoragePath`. The unlock route charged against
 * `mediaStoragePath` without checking it at all, so a legacy document could name an object in
 * another seller's folder for another message: existence passed, the buyer paid, the copy then
 * refused and the coins sat with the seller.
 */
export function sellerMediaObjectPath({ chatId, senderUid, messageId, objectPath } = {}) {
  return (
    ownedUnderPrefix({ prefix: PAID_MEDIA_PREFIX, chatId, senderUid, messageId, objectPath }) ||
    ownedUnderPrefix({ prefix: CHAT_MEDIA_PREFIX, chatId, senderUid, messageId, objectPath })
  );
}

export function parseStorageDownloadUrl(value) {
  const raw = String(value || '').trim();
  const m = raw.match(/^https?:\/\/firebasestorage\.googleapis\.com\/v0\/b\/([^/]+)\/o\/([^?]+)/i);
  if (!m) return null;
  try {
    return { bucket: decodeURIComponent(m[1]), objectPath: decodeURIComponent(m[2]) };
  } catch {
    return null;
  }
}

export function buildStorageDownloadUrl(bucket, objectPath, token) {
  return `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(objectPath)}?alt=media&token=${encodeURIComponent(token)}`;
}

/** True when the gated object still exists (a seller can delete their own upload). */
export async function paidMediaObjectExists({ adminBridge, fetchImpl = globalThis.fetch, mediaUri, mediaStoragePath = '' }) {
  let objectPath = String(mediaStoragePath || '').trim();
  let bucket = '';
  if (objectPath) {
    bucket = parseStorageDownloadUrl(mediaUri)?.bucket || '';
  } else {
    const parsed = parseStorageDownloadUrl(mediaUri);
    if (parsed) {
      bucket = parsed.bucket;
      objectPath = parsed.objectPath;
    }
  }
  // Inline data URIs live inside the document: nothing to check.
  if (!objectPath || !objectPath.startsWith(PAID_MEDIA_PREFIX)) return true;
  if (!bucket) {
    const projectId = typeof adminBridge.getProjectId === 'function' ? adminBridge.getProjectId() : '';
    if (!projectId) return true;
    bucket = `${projectId}.appspot.com`;
  }
  const accessToken = await adminBridge.getAccessTokenForScope(DEVSTORAGE_SCOPE);
  const res = await fetchImpl(
    `${GCS_API}/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(objectPath)}`,
    { method: 'GET', headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (res.status === 404) return false;
  return res.ok;
}


/**
 * The seller object a delivery is about, resolved from the document the one way both the delivery
 * and the pre-charge check resolve it: `{ objectPath, bucket }`, or null when there is no object to
 * move (an inline data URI, or a legacy path already on the client-readable prefix).
 */
export function resolvePaidMediaObject({ mediaUri, mediaStoragePath = '' }) {
  const raw = String(mediaUri || '').trim();
  let objectPath = String(mediaStoragePath || '').trim();
  let bucket = '';
  if (objectPath) {
    bucket = parseStorageDownloadUrl(raw)?.bucket || '';
  } else {
    const parsed = parseStorageDownloadUrl(raw);
    if (parsed) {
      bucket = parsed.bucket;
      objectPath = parsed.objectPath;
    }
  }
  if (!objectPath || !objectPath.startsWith(PAID_MEDIA_PREFIX)) return null;
  return { objectPath, bucket };
}

/**
 * The bytes of one seller object, fetched the one way both the delivery and the pre-charge check
 * fetch them, with the download token and the bucket the rest of the delivery needs.
 *
 * A failed read is `MEDIA_DELIVERY_FAILED`: before a charge that means nothing was taken and the
 * buyer can retry, after one it is the retryable delivery failure the route already answers.
 */
export async function readPaidMediaSource({ adminBridge, fetchImpl = globalThis.fetch, bucket = '', objectPath }) {
  const resolvedBucket = await resolvePaidMediaBucket({ adminBridge, bucket });
  const accessToken = await adminBridge.getAccessTokenForScope(DEVSTORAGE_SCOPE);
  const res = await fetchImpl(
    `${GCS_API}/b/${encodeURIComponent(resolvedBucket)}/o/${encodeURIComponent(objectPath)}?alt=media`,
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
      // A paid video is up to 25MB: this is a transfer, not a credential read, so it gets the media
      // budget rather than the process default.
      [OUTBOUND_TIMEOUT_OPTION]: MEDIA_OUTBOUND_TIMEOUT_MS
    }
  );
  if (!res.ok) {
    throw new CallEngineError('MEDIA_DELIVERY_FAILED', 'تعذر قراءة المحتوى المدفوع.', 502, { status: res.status });
  }
  return { bucket: resolvedBucket, accessToken, bytes: Buffer.from(await res.arrayBuffer()) };
}

/**
 * The bucket a seller object lives in: the one its URL names, or the app's default bucket.
 */
async function resolvePaidMediaBucket({ adminBridge, bucket = '' }) {
  if (bucket) return bucket;
  const projectId = typeof adminBridge.getProjectId === 'function' ? adminBridge.getProjectId() : '';
  if (!projectId) {
    throw new CallEngineError('MEDIA_DELIVERY_FAILED', 'تعذر قراءة المحتوى المدفوع.', 502);
  }
  return `${projectId}.appspot.com`;
}

/**
 * The object's length and content type, from the metadata call the video tier inspection already
 * makes.
 *
 * The container walk needs the object's length before it reads a header: a box that declares more
 * bytes than the object holds is what a truncated upload looks like, and that cannot be recognised
 * without knowing how many bytes there were. `?alt=media` would answer it too, by downloading the
 * rendition, which is the cost this removes.
 */
export async function readPaidMediaObjectInfo({ adminBridge, fetchImpl = globalThis.fetch, bucket = '', objectPath }) {
  const resolvedBucket = await resolvePaidMediaBucket({ adminBridge, bucket });
  const accessToken = await adminBridge.getAccessTokenForScope(DEVSTORAGE_SCOPE);
  const res = await fetchImpl(
    `${GCS_API}/b/${encodeURIComponent(resolvedBucket)}/o/${encodeURIComponent(objectPath)}`,
    { method: 'GET', headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!res.ok) {
    throw new CallEngineError('MEDIA_DELIVERY_FAILED', 'تعذر قراءة المحتوى المدفوع.', 502, { status: res.status });
  }
  const body = await res.json().catch(() => null);
  const size = Number(body?.size);
  // A metadata answer without a usable length is a failed read, not a length of zero: zero would
  // call every rendition truncated and refuse a video that is fine.
  if (!Number.isFinite(size) || size < 0) {
    throw new CallEngineError('MEDIA_DELIVERY_FAILED', 'تعذر قراءة المحتوى المدفوع.', 502, { status: 502 });
  }
  // The object's generation, which is what makes "the object the gate walked is the object the buyer
  // is handed" a fact rather than a hope: a rendition is delivered by a server-side copy, and the
  // copy reads the path again, so the generation read here travels with the verdict and becomes the
  // copy's precondition. A metadata answer without one cannot be pinned, and an unpinned copy is the
  // delivery this exists to stop, so it is a failed read for the same reason a missing length is:
  // the check would be answering about an object it cannot name again afterwards.
  const generation = String(body?.generation || '');
  if (!generation) {
    throw new CallEngineError('MEDIA_DELIVERY_FAILED', 'تعذر قراءة المحتوى المدفوع.', 502, { status: 502 });
  }
  return { bucket: resolvedBucket, accessToken, size, contentType: String(body?.contentType || ''), generation };
}

/**
 * Where a `Content-Range` answer starts, or null when the header does not say.
 */
function contentRangeStart(header) {
  const match = /^\s*bytes\s+(\d+)-(\d+)\/(\d+|\*)\s*$/i.exec(String(header || ''));
  return match ? Number(match[1]) : null;
}

/**
 * One range of the object. GCS answers a satisfiable range with 206 and those bytes; a server that
 * ignores `Range` answers 200 with the whole object, which is correct but not cheaper, so the bytes
 * at the offset are taken from it rather than the head of it.
 *
 * What comes back is only the bytes at `at` if the answer says so. Asking for a range and then
 * believing the body starts where the request did is how a walk ends up reasoning about bytes from
 * somewhere else - a proxy, a stale generation, a server with its own idea of the range - and then
 * reporting a verdict about an object nobody read. So a 206 has to name the start it answered and
 * has to be as long as the object allows, and a 200 has to be the whole object; anything else is a
 * failed read, which the route answers as retryable with nothing charged.
 */
async function readPaidMediaRange({ fetchImpl = globalThis.fetch, bucket, objectPath, accessToken, at, len, size }) {
  const res = await fetchImpl(
    `${GCS_API}/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(objectPath)}?alt=media`,
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}`, Range: `bytes=${at}-${at + len - 1}` },
      [OUTBOUND_TIMEOUT_OPTION]: MEDIA_OUTBOUND_TIMEOUT_MS
    }
  );
  if (!res.ok) {
    // The status travels on the error. A 416 means the range starts past the end of the object - the
    // object is shorter than the length the metadata call reported, which is a truncated or replaced
    // upload - and the caller reads that status to say so, rather than the buyer being given a retry
    // that would fail for ever.
    throw new CallEngineError('MEDIA_DELIVERY_FAILED', 'تعذر قراءة المحتوى المدفوع.', 502, { status: res.status });
  }
  const body = Buffer.from(await res.arrayBuffer());
  if (res.status === 206) {
    const start = contentRangeStart(typeof res.headers?.get === 'function' ? res.headers.get('content-range') : '');
    const expected = Math.max(0, Math.min(len, size - at));
    if (start !== at || body.length !== expected) {
      throw new CallEngineError('MEDIA_DELIVERY_FAILED', 'تعذر قراءة المحتوى المدفوع.', 502, {
        status: 502,
        range: { at, len, start, got: body.length, expected }
      });
    }
    return body;
  }
  // No range support: the whole object, and only a whole object is usable here, because without a
  // Content-Range there is nothing to say where `at` falls inside it.
  if (body.length !== size) {
    throw new CallEngineError('MEDIA_DELIVERY_FAILED', 'تعذر قراءة المحتوى المدفوع.', 502, {
      status: 502,
      range: { at, len, got: body.length, expected: size }
    });
  }
  return body.subarray(at, at + len);
}

/**
 * The pre-charge check for a video document, by range instead of by download.
 *
 * A rendition runs to `PAID_VIDEO_MAX_BYTES` and a staged unlock inspects one object per stage, so
 * checking each stage by downloading it moved the whole rendition once per stage. The walk needs
 * box headers and nothing else, so this reads the object's length from metadata and then one header
 * per top-level box.
 *
 * The two decisions are the ones `deliverablePaidMediaBytes` makes from the bytes, in the same
 * order and with the same codes: is this a container at all, and is the container intact.
 */
export async function assertVideoDeliverableByRange({ adminBridge, fetchImpl, bucket, objectPath }) {
  let info;
  try {
    info = await readPaidMediaObjectInfo({ adminBridge, fetchImpl, bucket, objectPath });
  } catch (err) {
    // A missing object is not this check's answer: the route's own existence check refuses it with
    // its own code and its own sentence.
    if (err?.details?.status === 404) return { checked: false, missing: true };
    throw err;
  }
  const read = (at, len) => readPaidMediaRange({ fetchImpl, bucket: info.bucket, objectPath, accessToken: info.accessToken, at, len, size: info.size });
  // A range refused because it starts past the end of the object means the object is shorter than the
  // length it was announced with: a truncated or replaced upload. Every read can meet it, so it is one
  // refusal rather than one per call site - the head read included, which is the case an object that
  // shrank to empty between the metadata call and the first header arrives as.
  const refuseShorterThanAnnounced = () => {
    throw new CallEngineError(
      'MEDIA_NOT_DELIVERABLE',
      'تعذر تسليم المحتوى لأن ملف الفيديو غير صالح. لم تُخصم نقاط إضافية، ويمكنك طلب استرداد.',
      422,
      { reason: 'MP4_TRUNCATED', rangeStatus: 416 }
    );
  };
  let head = Buffer.alloc(0);
  if (info.size > 0) {
    try {
      head = await read(0, Math.min(16, info.size));
    } catch (err) {
      if (err?.details?.status === 416) refuseShorterThanAnnounced();
      if (err?.details?.status === 404) return { checked: false, missing: true };
      throw err;
    }
  }
  if (sniffMediaType(head) !== 'mp4') {
    // The refusal the bytes path gives a video document whose object is not a container, so the
    // buyer's reason does not depend on which path inspected the object.
    throw new CallEngineError(
      'MEDIA_NOT_DELIVERABLE',
      'تعذر تسليم المحتوى لأن ملف الفيديو ليس فيديو صالحًا. لم تُخصم نقاط إضافية، ويمكنك طلب استرداد.',
      422,
      { reason: 'VIDEO_NOT_MP4' }
    );
  }
  let structure;
  try {
    structure = await inspectMp4StructureRanged({ size: info.size, read });
  } catch (err) {
    // The walk asked for a header past the end of the object: same short object, same refusal, and the
    // status stays on it so a log can tell this from a proxy mangling the Range header.
    if (err?.details?.status === 416) refuseShorterThanAnnounced();
    throw err;
  }
  if (!structure.ok) {
    throw new CallEngineError(
      'MEDIA_NOT_DELIVERABLE',
      'تعذر تسليم المحتوى لأن ملف الفيديو غير صالح. لم تُخصم نقاط إضافية، ويمكنك طلب استرداد.',
      422,
      { reason: structure.code }
    );
  }
  // No bytes come back: a rendition is copied server-side, so what the delivery needs from this
  // check is the verdict, not the object. `structureOnly` says the verdict was reached by range, and
  // `generation` says which version of the object it was reached about - the copy is made conditional
  // on that, so a replaced rendition fails the copy instead of being delivered unexamined.
  return { checked: true, mediaType: 'mp4', structureOnly: true, objectPath, objectSize: info.size, generation: info.generation };
}

/**
 * Whether this document is a video, decided from what it declares and the shape a rendition has.
 *
 * It lives here rather than inside the check on the bytes because the pre-charge gate needs the
 * same answer before it reads anything: a video document is inspected by range, an image document
 * is downloaded. Two copies of this rule would let one path inspect a document the other delivers.
 */
export function isVideoPaidMediaDocument({ mediaKind = '', mediaPath = '', hasRenditionTiers = false } = {}) {
  const declared = String(mediaKind || '').toLowerCase();
  const namedAsVideo = /\.(mp4|m4v|mov)$/i.test(String(mediaPath || ''));
  return declared === 'video' || (declared === '' && namedAsVideo && hasRenditionTiers === true);
}

/**
 * What the buyer may be handed, decided from the bytes rather than from the name they were uploaded
 * under: a video rendition is copied as it is, an image is rebuilt from the segments a decoder
 * needs, and anything else is refused with the normaliser's own reason.
 *
 * This is the single implementation: the delivery step and the pre-charge check both call it, so
 * the check cannot say yes to bytes the delivery then refuses.
 */
export function deliverablePaidMediaBytes(bytes, { mediaKind = '', mediaPath = '', hasRenditionTiers = false } = {}) {
  // A document either declares its kind or declares nothing, and nothing means an image: every paid
  // image leaves `mediaKind` absent and `firestore.rules` allows absent or exactly 'video'. So the
  // object's name cannot promote a document that declared nothing - a modified client names mp4
  // bytes `<msgId>.mp4` and sells them at the photo price, past the video price band, the duration
  // cap and the four-tier structure. The name is checked against the one other thing a real
  // rendition has, and that fact is the caller's: `hasRenditionTiers` is `paidVideo.js` answering
  // whether the document carries the `_v1.._v4.mp4` paths a rendition must have. It is a shape and
  // not a count, because a staged image reveal also has four tier paths.
  const videoDocument = isVideoPaidMediaDocument({ mediaKind, mediaPath, hasRenditionTiers });
  const mediaType = sniffMediaType(bytes);
  if (videoDocument && mediaType !== 'mp4') {
    // A video document whose object is not a container at all. Falling through to the image branch
    // told the buyer their video "is not a valid image", which is a true sentence about the wrong
    // thing: the document is a video, and what is wrong is that the file is not one.
    throw new CallEngineError(
      'MEDIA_NOT_DELIVERABLE',
      'تعذر تسليم المحتوى لأن ملف الفيديو ليس فيديو صالحًا. لم تُخصم نقاط إضافية، ويمكنك طلب استرداد.',
      422,
      { reason: 'VIDEO_NOT_MP4' }
    );
  }
  if (!videoDocument && mediaType === 'mp4') {
    // The mirror of the refusal above, and the direction that was open: a document the app calls an
    // image whose object is a container was copied to the buyer's delivered path as an mp4
    // rendition, so the buyer paid for a photo and got a video, and the app renders it from the
    // kind the document declares. The promise runs both ways - what the document says it is, the
    // bytes have to be - so an image document gets the image vocabulary here, before the container
    // walk, whether or not the container it found is well formed.
    throw new CallEngineError(
      'MEDIA_NOT_DELIVERABLE',
      'تعذر تسليم المحتوى لأن الملف ليس صورة صالحة كما يعلن المستند. لم تُخصم نقاط إضافية، ويمكنك طلب استرداد.',
      422,
      { reason: 'IMAGE_NOT_IMAGE' }
    );
  }
  if (mediaType === 'mp4') {
    // A video rendition is copied rather than rebuilt, so the container is the only thing that can
    // be checked: a file cut in the middle of a box, or one whose header says mp4 and whose body is
    // something else, used to be copied and handed to a buyer who had paid for it. This is the same
    // decision the pre-charge check makes, because it is the same function.
    const structure = inspectMp4Structure(bytes);
    if (!structure.ok) {
      throw new CallEngineError(
        'MEDIA_NOT_DELIVERABLE',
        'تعذر تسليم المحتوى لأن ملف الفيديو غير صالح. لم تُخصم نقاط إضافية، ويمكنك طلب استرداد.',
        422,
        { reason: structure.code }
      );
    }
    return { mediaType, bytes };
  }
  const normalised = normaliseChatImage(bytes);
  if (!normalised.ok) {
    throw new CallEngineError(
      'MEDIA_NOT_DELIVERABLE',
      'تعذر تسليم المحتوى لأنه ليس صورة صالحة. لم تُخصم نقاط إضافية، ويمكنك طلب استرداد.',
      422,
      // The normaliser's own code, so the buyer-facing reason and the log speak the same language as
      // the delivery refusal rather than a second vocabulary invented for the check.
      { reason: normalised.code || null }
    );
  }
  return { mediaType: 'image/jpeg', bytes: normalised.bytes };
}

/**
 * Whether the delivery step would hand this object over, asked before any coin moves.
 *
 * Same resolver, same fetch, same normaliser as the delivery, and it returns the bytes it approved
 * so the delivery can hand those over instead of reading the object a second time. It holds no lock
 * and takes no price: the caller runs it immediately before the charge, because the fetch is the
 * slowest thing in the route and a lock held across it would let one slow object stall other buyers.
 */
export async function assertPaidMediaDeliverable({ adminBridge, fetchImpl = globalThis.fetch, mediaUri, mediaStoragePath = '', chatId, sellerUid, mediaKind = '', hasRenditionTiers = false }) {
  const resolved = resolvePaidMediaObject({ mediaUri, mediaStoragePath });
  if (!resolved) return { checked: false };
  // The caller has already refused a path outside the seller's own folder for this chat with the
  // same rule the delivery enforces; this is the second half of that guard, on the bytes.
  if (!chatId || !sellerUid || !resolved.objectPath.startsWith(`${PAID_MEDIA_PREFIX}${chatId}/${sellerUid}/`)) {
    return { checked: false };
  }
  let source;
  const videoDocument = isVideoPaidMediaDocument({ mediaKind, mediaPath: resolved.objectPath, hasRenditionTiers });
  if (videoDocument) {
    // A rendition is copied as it is, so the only thing to check is its container, and a container
    // is headers: read the headers rather than the object.
    return assertVideoDeliverableByRange({ adminBridge, fetchImpl, bucket: resolved.bucket, objectPath: resolved.objectPath });
  }
  try {
    source = await readPaidMediaSource({ adminBridge, fetchImpl, bucket: resolved.bucket, objectPath: resolved.objectPath });
  } catch (err) {
    // A missing object is not this check's answer: the route's own existence check refuses it with
    // its own code and its own sentence, and answering for it here would change that.
    if (err?.details?.status === 404) return { checked: false, missing: true };
    throw err;
  }
  const { mediaType, bytes } = deliverablePaidMediaBytes(source.bytes, { mediaKind, mediaPath: resolved.objectPath, hasRenditionTiers });
  // The approved bytes go back with the answer, and the caller hands them to the delivery that
  // follows this charge. Reading the object twice would let a seller overwrite it in between
  // (`storage.rules` lets them update their own path at any time), so the buyer would be charged
  // for one object and handed another - and it costs a second download on every unlock.
  return { checked: true, mediaType, bytes, objectPath: resolved.objectPath };
}

/**
 * Delivers one paid image to its buyer.
 *
 * @returns {{ delivered: boolean, mediaUri: string }} the URI the message document should
 * carry. `delivered: false` means the original URI is returned untouched (inline data or
 * legacy path), `true` means a copy was made and the URI is its fresh download URL.
 */
export async function deliverPaidMediaToChat({
  adminBridge,
  fetchImpl = globalThis.fetch,
  mediaUri,
  mediaStoragePath = '',
  chatId,
  sellerUid,
  messageId,
  objectSuffix = '',
  // What the document claims to be, and the tier list a real rendition carries. Both decide which
  // kind of document this is and therefore which words a refusal uses and which checks run: a video
  // document is never told its file "is not a valid image", and an undeclared document is an image
  // unless the name and the tiers together say otherwise.
  mediaKind = '',
  hasRenditionTiers = false,
  // The bytes the pre-charge check approved for this very charge. Present on every unlock the route
  // charges for: the gate checks a video document's container by range and hands back that verdict,
  // an image's bytes by download and hands back those bytes, so neither is read a second time here.
  // Absent only for a caller that has not validated the object, which falls back to reading it here.
  prefetched = null
}) {
  const raw = String(mediaUri || '').trim();
  const resolved = resolvePaidMediaObject({ mediaUri: raw, mediaStoragePath });
  // Inline data URI: the bytes travel inside the document, there is no object to move. A legacy
  // object already on the client-readable chat path predates the gated prefix, so copying gains
  // nothing. Both answer with the URI untouched.
  if (!resolved) return { delivered: false, mediaUri: raw };
  const { objectPath } = resolved;
  let bucket = resolved.bucket;
  // The seller writes this path, so it is only trusted as far as its shape: the object has to sit
  // in the seller's own folder of this chat. Without the check a seller names another chat's paid
  // object here and the backend copies it to their own buyer, who then reads someone else's image.
  const sellerPrefix = `${PAID_MEDIA_PREFIX}${chatId}/${sellerUid}/`;
  // Fail closed: with an empty chat or seller the folder cannot be derived, so the path was never
  // checked, and an unchecked copy is exactly what this guard exists to stop.
  if (!chatId || !sellerUid || !objectPath.startsWith(sellerPrefix)) {
    throw new CallEngineError('MEDIA_PATH_NOT_IN_CHAT', 'مسار المحتوى لا يخص هذه المحادثة', 400);
  }
  if (!bucket) {
    const projectId = typeof adminBridge.getProjectId === 'function' ? adminBridge.getProjectId() : '';
    if (!projectId) {
      // Without a bucket the object cannot be addressed; keep it gated rather than leak.
      return { delivered: false, mediaUri: raw };
    }
    bucket = `${projectId}.appspot.com`;
  }

  const ext = objectPath.includes('.') ? objectPath.slice(objectPath.lastIndexOf('.')) : '';
  const toPath = `${DELIVERED_MEDIA_PREFIX}${chatId}/${messageId}${objectSuffix}${ext}`;
  // What the buyer is handed is decided from the bytes, not from the name the seller uploaded them
  // under, and both halves come from the helpers the pre-charge check also calls: an image is
  // rebuilt from the segments a decoder needs before it is stored on the delivered path - no EXIF,
  // no XMP, no ICC, nothing appended after the end of the file - a video rendition is copied, and
  // anything that is neither is refused rather than handed over unexamined.
  let accessToken;
  let mediaType;
  let deliverableBytes;
  // The object version the pre-charge check approved, when it approved one. Empty on the bytes path
  // below, which reads the object itself and so has no version to name.
  let sourceGeneration = '';
  // The prefetched branch is taken only when it carries bytes. `assertPaidMediaDeliverable` answers
  // `{ checked: false }` when there is nothing for it to check - a video document, an object whose
  // path is not this seller's, an object that vanished between the existence probe and the check -
  // and that answer is truthy but empty. Taking the branch on truthiness uploaded an undefined body
  // as image/jpeg and reported a delivery that never happened: a charged unlock pointing at an empty
  // object. Anything without bytes falls back to reading the object here, which is the path that
  // worked before the check existed.
  if (prefetched?.bytes) {
    // Already fetched and normalised before the charge: the same bytes, not a second read of an
    // object the seller may have replaced since.
    accessToken = await adminBridge.getAccessTokenForScope(DEVSTORAGE_SCOPE);
    ({ mediaType, bytes: deliverableBytes } = prefetched);
  } else if (prefetched?.structureOnly === true && prefetched.mediaType === 'mp4') {
    // The gate walked this rendition's container by range instead of downloading it, so there are no
    // bytes to hand on and none are needed: a rendition is copied server-side, and the copy is the
    // object the walk just approved.
    accessToken = await adminBridge.getAccessTokenForScope(DEVSTORAGE_SCOPE);
    mediaType = 'mp4';
    deliverableBytes = null;
    sourceGeneration = String(prefetched.generation || '');
  } else {
    const source = await readPaidMediaSource({ adminBridge, fetchImpl, bucket, objectPath });
    bucket = source.bucket;
    accessToken = source.accessToken;
    ({ mediaType, bytes: deliverableBytes } = deliverablePaidMediaBytes(source.bytes, { mediaKind, mediaPath: objectPath, hasRenditionTiers }));
  }

  if (mediaType === 'mp4') {
    // The copy is the delivery, and it is the one place a buyer could be handed an object nobody
    // inspected: `copyTo` reads the path again, so between the gate's walk and this line the seller's
    // own write to `paid_media/...` (which `storage.rules` allows at any time) can replace the bytes
    // that were approved. The generation the gate read travels with its verdict and is the copy's
    // precondition, so a replaced object fails the copy rather than being delivered, and the route
    // records the stage as undelivered and answers retryable, exactly as it does for any other copy
    // failure. A rendition with no generation to pin is refused instead of copied unpinned: that is
    // the bytes path, which read the object itself and cannot name the version it read.
    if (!sourceGeneration) {
      throw new CallEngineError('MEDIA_DELIVERY_FAILED', 'تعذر تسليم المحتوى بعد الدفع. حاول الفتح مرة أخرى، لن تُخصم نقاط إضافية.', 502);
    }
    const copyRes = await fetchImpl(
      `${GCS_API}/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(objectPath)}/copyTo/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(toPath)}?ifSourceGenerationMatch=${encodeURIComponent(sourceGeneration)}`,
      { method: 'POST', headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (!copyRes.ok) {
      throw new CallEngineError('MEDIA_DELIVERY_FAILED', 'تعذر تسليم المحتوى بعد الدفع. حاول الفتح مرة أخرى، لن تُخصم نقاط إضافية.', 502);
    }
  } else {
    const uploadRes = await fetchImpl(
      `${GCS_UPLOAD_API}/b/${encodeURIComponent(bucket)}/o?uploadType=media&name=${encodeURIComponent(toPath)}`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'image/jpeg' },
        body: deliverableBytes
      }
    );
    if (!uploadRes.ok) {
      throw new CallEngineError('MEDIA_DELIVERY_FAILED', 'تعذر تسليم المحتوى بعد الدفع. حاول الفتح مرة أخرى، لن تُخصم نقاط إضافية.', 502);
    }
  }

  // A fresh download token on the copy; the original object's token never leaves the
  // seller's protected document.
  const downloadToken = crypto.randomUUID();
  const patchRes = await fetchImpl(
    `${GCS_API}/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(toPath)}`,
    {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ metadata: { firebaseStorageDownloadTokens: downloadToken } })
    }
  );
  if (!patchRes.ok) {
    throw new CallEngineError('MEDIA_DELIVERY_FAILED', 'تعذر تسليم المحتوى بعد الدفع. حاول الفتح مرة أخرى، لن تُخصم نقاط إضافية.', 502);
  }
  return { delivered: true, mediaUri: buildStorageDownloadUrl(bucket, toPath, downloadToken) };
}

/**
 * What the unlock route recorded as charged and never delivered, in coins.
 *
 * 0 means nothing is owed: every stage arrived, or no delivery was ever charged. The refund pays
 * this figure rather than the whole purchase, because a stage the buyer already holds is not a
 * failed delivery and its coins are not owed back.
 */
export async function paidMediaUndeliveredCoins({ adminBridge, chatId, messageId, buyerUid }) {
  const buyer = String(buyerUid || '').trim();
  if (!buyer || !adminBridge || typeof adminBridge.getDocument !== 'function') return 0;
  // Two reads, not one. A single failed read used to come back as zero owed, which told the refund
  // path the buyer was owed nothing: the wrong number, delivered with confidence. The retry is what
  // a transient failure needs; if it also fails the answer is null, and the caller tells the buyer
  // to try again rather than paying, or queueing an admin decision on, a figure nobody has.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await adminBridge.getDocument({ path: `private_chats/${chatId}/unlocks/${messageId}_${buyer}` });
      const coins = Number(res?.fields?.undeliveredCoins || 0);
      return Number.isFinite(coins) && coins > 0 ? coins : 0;
    } catch {
      // Fall through to the second read.
    }
  }
  return null;
}

/**
 * Whether the buyer got nothing for their coins: the chat message is gone or was tombstoned by
 * moderation, or the protected payload is gone with it. This is the server's own answer, never a
 * claim from the client, and it is what turns a refund request from "an admin decides" into
 * "granted on the spot". If the check itself fails, the answer is `false`: the request then waits
 * for a human instead of paying automatically on a guess.
 */
export async function paidMediaDeliveryFailed({ adminBridge, chatId, messageId, buyerUid = null }) {
  if (!adminBridge || typeof adminBridge.getDocument !== 'function') return false;
  const buyer = String(buyerUid || '').trim();
  // Two reads, then null, for the same reason the owed figure gets two reads: a failed read used to
  // answer "the delivery is fine", which queued a request for the whole purchase in front of an
  // admin instead of telling the buyer to retry. Nothing is paid or queued on a read nobody has.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const [messageRes, protectedRes] = await Promise.all([
        adminBridge.getDocument({ path: `private_chats/${chatId}/messages/${messageId}` }),
        adminBridge.getDocument({ path: `private_chats/${chatId}/protected/${messageId}` })
      ]);
      const fields = messageRes?.fields || {};
      if (messageRes?.exists && (fields.mediaRemovedByModeration === true || fields.deleted === true)) return true;
      // The moderation paths that never run a takedown (a confirmed violation, an upload blocked at
      // sample time) mark the removal on the seller's protected document, which is the one their
      // screen reads. Reading the marker only on the message would make a removal through those
      // paths invisible here, and the buyer whose image is gone would wait for a human.
      const protectedFields = protectedRes?.fields || {};
      if (protectedRes?.exists && (protectedFields.mediaRemovedByModeration === true || protectedFields.deleted === true)) return true;
      if (!messageRes?.exists && !protectedRes?.exists) return true;
      // Nothing else says the delivery failed, so the answer is the stage record, and this read is
      // the one that must not fail quietly: it is the only place a charged-but-undelivered stage is
      // recorded, and a buyer paid for nothing is the case this whole path exists for.
      if (!buyer) return false;
      const unlockRes = await adminBridge.getDocument({ path: `private_chats/${chatId}/unlocks/${messageId}_${buyer}` });
      const undeliveredCoins = Number(unlockRes?.fields?.undeliveredCoins || 0);
      return Boolean(unlockRes?.exists && undeliveredCoins > 0);
    } catch {
      // Fall through to the second read.
    }
  }
  return null;
}
