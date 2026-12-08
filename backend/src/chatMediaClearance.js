// Scoring a paid image at upload, before it can be sold.
//
// The only image that enters a private chat is a paid one: the seller uploads it to the gated
// `paid_media/` prefix, the client writes the `protected` document that prices it, and the buyer
// pays to receive a copy. Nothing scores that image today, and the media-url route is the wrong
// place to: by the time a URL is minted the buyer has already paid, so a blocked verdict there
// would delete something someone was charged for. That is a refund decision, not a moderation one.
//
// So the gate sits at upload completion instead: the seller's client asks the server to verify the
// object it just uploaded, the server scores it through the existing ModerationService, and only a
// cleared image gets a document that `POST /api/paid-media/unlock` will accept. Blocked means the
// object is deleted, the clearance is never written, and nobody has paid anything.
//
// The clearance lives in its own subcollection because the `protected` document is written by the
// seller: a field on it would be a field the seller can set. This document is written only through
// the admin SDK, and `firestore.rules` refuses every client write to it.
import { MODERATION_STATUS } from './moderationService.js';
import { deleteStorageObject } from './paidMediaTakedown.js';
import { DEVSTORAGE_SCOPE, PAID_MEDIA_PREFIX } from './paidMediaDelivery.js';
import { signStorageUrl } from './signedMediaUrl.js';

export const CLEARANCE_COLLECTION = 'media_cleared';
/** The URL the provider fetches the upload from: for the score alone, never returned to a client. */
export const PROVIDER_FETCH_TTL_SECONDS = 60;

export function clearancePath(chatId, messageId) {
  return `private_chats/${chatId}/${CLEARANCE_COLLECTION}/${messageId}`;
}

/**
 * Whether one paid image may be sold. Absent, unreadable, or anything but `cleared: true` is a no:
 * the caller refuses the purchase, and the buyer keeps their coins.
 */
export async function isChatMediaCleared({ adminBridge, chatId, messageId } = {}) {
  if (!adminBridge || typeof adminBridge.getDocument !== 'function') return false;
  try {
    const res = await adminBridge.getDocument({ path: clearancePath(chatId, messageId) });
    return Boolean(res?.exists && res.fields?.cleared === true);
  } catch {
    return false;
  }
}

/**
 * Scores one seller upload and, when it may be sold, writes the clearance document.
 *
 * @returns {Promise<{cleared:boolean, verdict?:string, code?:string, status?:number,
 *   sample?:object, deleted?:boolean, reason?:string}>}
 */
export async function verifyChatMediaUpload({
  modService,
  ledger,
  adminBridge,
  fetchImpl = globalThis.fetch,
  chatId,
  messageId,
  fields = {},
  bucket = '',
  signer = null,
  sellerUid = '',
  nowMs = Date.now()
} = {}) {
  const id = String(chatId || '');
  const msg = String(messageId || '');
  const base = { chatId: id, messageId: msg };

  if (!modService || typeof modService.evaluateAndRecordSample !== 'function' || !ledger) {
    return { cleared: false, code: 'CHAT_MEDIA_MODERATION_UNAVAILABLE', status: 503, ...base, reason: 'NO_SERVICE' };
  }

  const objectPath = String(fields.mediaStoragePath || '').trim();
  if (!objectPath.startsWith(PAID_MEDIA_PREFIX)) {
    // Only the gated prefix is this gate's business. An inline payload or a legacy download URL is
    // not an object the seller uploaded to be sold, and there is nothing here to score.
    return { cleared: false, code: 'CHAT_MEDIA_NOT_A_PAID_UPLOAD', status: 400, ...base, reason: 'NOT_PAID_MEDIA' };
  }
  if (!signer || !bucket) {
    return { cleared: false, code: 'CHAT_MEDIA_SIGNER_UNAVAILABLE', status: 503, ...base, reason: 'NO_SIGNER' };
  }

  let providerUrl;
  try {
    providerUrl = signStorageUrl({
      bucket,
      objectPath,
      clientEmail: signer.clientEmail,
      privateKey: signer.privateKey,
      ttlSeconds: PROVIDER_FETCH_TTL_SECONDS,
      nowMs
    }).url;
  } catch (err) {
    return { cleared: false, code: 'CHAT_MEDIA_MODERATION_SIGN_FAILED', status: 503, ...base, reason: String(err?.message || err) };
  }

  const evaluated = await modService.evaluateAndRecordSample({
    ledger,
    userUid: String(sellerUid || fields.senderId || ''),
    streamId: null,
    sampleType: 'CHAT_MEDIA',
    imageUrl: providerUrl,
    allowTermination: false,
    sampleContext: `chat=${id};message=${msg};stage=UPLOAD`
  });
  const sample = evaluated?.sample || null;
  const verdict = String(sample?.status || '');

  if (verdict === MODERATION_STATUS.BLOCKED) {
    const deleted = await removeUpload({ adminBridge, fetchImpl, bucket, objectPath });
    // The seller's own document is the one their screen reads, so the block is written there: the
    // image is gone and the message cannot be sold. No clearance document is written.
    if (typeof adminBridge?.setDocument === 'function') {
      await adminBridge.setDocument({
        path: `private_chats/${id}/protected/${msg}`,
        fields: { mediaRemovedByModeration: true }
      }).catch(() => {});
    }
    return { cleared: false, verdict, code: 'CHAT_MEDIA_MODERATION_BLOCKED', status: 403, sample, deleted, ...base };
  }

  if (verdict !== MODERATION_STATUS.CLEAN && verdict !== MODERATION_STATUS.FLAGGED) {
    // Budget cap or a provider error: nothing was scored, so nothing may be sold. Fail closed and
    // leave the row in the queue for the owner.
    return {
      cleared: false,
      verdict,
      code: 'CHAT_MEDIA_MODERATION_UNAVAILABLE',
      status: 503,
      sample,
      ...base,
      reason: evaluated?.fallbackReason || verdict
    };
  }

  try {
    await adminBridge.setDocument({
      path: clearancePath(id, msg),
      fields: {
        cleared: true,
        verdict,
        sellerUid: String(sellerUid || fields.senderId || ''),
        objectPath,
        clearedAtMs: nowMs
      }
    });
  } catch (err) {
    // Without the document the image cannot be sold, so a write failure is a refusal, not a pass.
    return { cleared: false, verdict, code: 'CHAT_MEDIA_CLEARANCE_WRITE_FAILED', status: 503, sample, ...base, reason: String(err?.message || err) };
  }
  // FLAGGED is cleared to sell and queued for a human: at that score the model is unsure, and the
  // image is one stranger's paid content rather than a broadcast.
  return { cleared: true, verdict, sample, ...base };
}

async function removeUpload({ adminBridge, fetchImpl, bucket, objectPath }) {
  if (!adminBridge || typeof adminBridge.getAccessTokenForScope !== 'function') return false;
  try {
    const accessToken = await adminBridge.getAccessTokenForScope(DEVSTORAGE_SCOPE);
    return await deleteStorageObject({ fetchImpl, accessToken, bucket, objectPath });
  } catch {
    return false;
  }
}
