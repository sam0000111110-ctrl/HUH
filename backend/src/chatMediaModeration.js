// Chat images are the one place a stranger can put anything in front of another stranger with no
// check at all: the client uploads to Storage and the message document points at the bytes. This
// gate sits where the server hands those bytes back - the media-url route, after the membership
// check in chatMediaAccess.js - and it is off by default, because every image it scores is a
// provider call on the owner's account.
//
// For one image it scores once, records the verdict in the moderation queue, and on a blocking
// verdict deletes the object and tombstones the message so neither party can load it. It never
// hands the image, its URL or its bytes to a human reviewer: the queue row carries the verdict and
// the labels, and the chat and message ids, nothing more.
import { MODERATION_STATUS } from './moderationService.js';
import { deleteStorageObject } from './paidMediaTakedown.js';
import { DEVSTORAGE_SCOPE } from './paidMediaDelivery.js';
import { signStorageUrl } from './signedMediaUrl.js';

/** Only these are scored. A voice note or a video is not an image and an image model cannot judge it. */
const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif', 'gif', 'bmp']);

/**
 * The URL the provider fetches the image from, minted for the score alone. It is never returned to
 * the client, and it stops resolving a minute later.
 */
export const PROVIDER_FETCH_TTL_SECONDS = 60;

// TODO(csam): a likelihood model is not CSAM detection. Vision SafeSearch, Sightengine and OpenAI
// moderation score adult and violent content; none of them match a known-abuse hash. Real CSAM
// handling needs a hash-matching provider (PhotoDNA through Microsoft/NCMEC, or Cloudflare's CSAM
// scanning tool on the bucket) with its own account and terms, and a legal escalation path that the
// moderation queue does not have. That is a decision and a budget for the owner, not code.

/** `image` when the object path names an image, `other` for anything else. */
export function chatMediaKind(objectPath) {
  const clean = String(objectPath || '').split('?')[0].toLowerCase();
  const dot = clean.lastIndexOf('.');
  const slash = clean.lastIndexOf('/');
  if (dot <= slash) return 'other';
  return IMAGE_EXTENSIONS.has(clean.slice(dot + 1)) ? 'image' : 'other';
}

/**
 * Scores one chat image and decides whether its URL may be handed out.
 *
 * @returns {Promise<{allow:boolean, scored:boolean, code?:string, status?:number, verdict?:string,
 *   sample?:object, deleted?:string[], tombstoned?:boolean, reason?:string}>}
 */
export async function moderateChatMedia({
  modService,
  ledger,
  adminBridge = null,
  fetchImpl = globalThis.fetch,
  chatId,
  messageId,
  fields = {},
  objectPath,
  bucket = '',
  signer = null,
  requesterUid = null,
  nowMs = Date.now()
} = {}) {
  const id = String(chatId || '');
  const msg = String(messageId || '');
  const path = String(objectPath || '');
  const base = { chatId: id, messageId: msg };

  if (!modService || typeof modService.evaluateAndRecordSample !== 'function' || !ledger) {
    // No gate at all is not a pass: an image the flag promised to score was not scored.
    return { allow: false, scored: false, code: 'CHAT_MEDIA_MODERATION_UNAVAILABLE', status: 503, ...base, reason: 'NO_SERVICE' };
  }

  const alreadyRemoved = fields.mediaRemovedByModeration === true;

  if (chatMediaKind(path) !== 'image') {
    return { allow: true, scored: false, ...base, reason: 'NOT_AN_IMAGE' };
  }

  const deletion = { deleted: [], tombstoned: false, reason: null };

  // A message moderation already took down stays down, and the object is retried here rather than
  // scored again: the delete can fail on a network error, and a second provider call would bill for
  // an answer we already have.
  if (alreadyRemoved) {
    await takeDown({ adminBridge, fetchImpl, bucket, objectPath: path, chatId: id, messageId: msg, tombstone: false, into: deletion });
    return { allow: false, scored: false, code: 'CHAT_MEDIA_REMOVED_BY_MODERATION', status: 403, ...base, ...deletion };
  }

  if (!signer || !bucket) {
    return { allow: false, scored: false, code: 'CHAT_MEDIA_SIGNER_UNAVAILABLE', status: 503, ...base, reason: 'NO_SIGNER' };
  }

  let providerUrl;
  try {
    providerUrl = signStorageUrl({
      bucket,
      objectPath: path,
      clientEmail: signer.clientEmail,
      privateKey: signer.privateKey,
      ttlSeconds: PROVIDER_FETCH_TTL_SECONDS,
      nowMs
    }).url;
  } catch (err) {
    return { allow: false, scored: false, code: 'CHAT_MEDIA_MODERATION_SIGN_FAILED', status: 503, ...base, reason: String(err?.message || err) };
  }

  const senderUid = String(fields.senderId || requesterUid || '');
  // The existing service, not a second moderation path: it owns the provider choice, the daily
  // budget and the sample row the admin queue reads. The context it records is ids and verdicts.
  const evaluated = await modService.evaluateAndRecordSample({
    ledger,
    userUid: senderUid,
    streamId: null,
    sampleType: 'CHAT_MEDIA',
    imageUrl: providerUrl,
    allowTermination: false,
    sampleContext: `chat=${id};message=${msg}`
  });
  const sample = evaluated?.sample || null;
  const verdict = String(sample?.status || '');

  if (verdict === MODERATION_STATUS.CLEAN) {
    return { allow: true, scored: true, verdict, sample, ...base };
  }
  if (verdict === MODERATION_STATUS.FLAGGED) {
    // Delivered and queued. At this score the model is unsure, and refusing every uncertain photo
    // would stop ordinary pictures in a private chat; a human sees the row.
    return { allow: true, scored: true, verdict, sample, ...base };
  }
  if (verdict !== MODERATION_STATUS.BLOCKED) {
    // The budget cap or a provider error: the image was never scored, and a gate that lets an
    // unscored image through is the same as no gate. Fail closed, and leave the row for the owner.
    return {
      allow: false,
      scored: true,
      verdict,
      code: 'CHAT_MEDIA_MODERATION_UNAVAILABLE',
      status: 503,
      sample,
      ...base,
      reason: evaluated?.fallbackReason || verdict
    };
  }

  await takeDown({ adminBridge, fetchImpl, bucket, objectPath: path, chatId: id, messageId: msg, tombstone: true, into: deletion });
  return {
    allow: false,
    scored: true,
    verdict,
    code: 'CHAT_MEDIA_MODERATION_BLOCKED',
    status: 403,
    sample,
    ...base,
    ...deletion
  };
}

/**
 * Removes the bytes and, for a blocking verdict, tombstones the message so both parties see the
 * moderation notice instead of a dead image. Never throws: the caller has already refused the URL,
 * and a Storage error must not turn a refusal into a 500 that reads like a broken client.
 */
async function takeDown({ adminBridge, fetchImpl, bucket, objectPath, chatId, messageId, tombstone, into }) {
  if (!adminBridge || typeof adminBridge.getAccessTokenForScope !== 'function') {
    into.reason = 'NO_BRIDGE';
  } else {
    try {
      const accessToken = await adminBridge.getAccessTokenForScope(DEVSTORAGE_SCOPE);
      const ok = await deleteStorageObject({ fetchImpl, accessToken, bucket, objectPath });
      if (ok) into.deleted.push(objectPath);
      else into.reason = 'DELETE_REFUSED';
    } catch (err) {
      into.reason = `DELETE_FAILED:${String(err?.message || err)}`;
    }
  }
  if (!tombstone) return;
  if (typeof adminBridge?.setDocument !== 'function') {
    into.reason = into.reason || 'NO_TOMBSTONE';
    return;
  }
  try {
    // mediaStoragePath stays: it is what a retried delete and the retention purge need to find the
    // object. mediaUri goes, and the flag is what the chat bubble renders.
    await adminBridge.setDocument({
      path: `private_chats/${chatId}/messages/${messageId}`,
      fields: { mediaUri: null, mediaRemovedByModeration: true }
    });
    into.tombstoned = true;
  } catch (err) {
    into.reason = into.reason || `TOMBSTONE_FAILED:${String(err?.message || err)}`;
  }
}
