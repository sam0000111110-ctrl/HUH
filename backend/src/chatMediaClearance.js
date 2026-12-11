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
import { cascadeConfirmedChatMediaViolation } from './chatMediaViolation.js';
import { DEVSTORAGE_SCOPE, PAID_MEDIA_PREFIX, paidTierObjectPath } from './paidMediaDelivery.js';
import { isVideoDoc, hasVideoRenditionTiers } from './paidVideo.js';
import { signStorageUrl } from './signedMediaUrl.js';

export const CLEARANCE_COLLECTION = 'media_cleared';
/** What the seller's screen shows when the upload cannot be sold. Codes carry the decision. */
export const CHAT_MEDIA_REFUSAL_MESSAGES = {
  CHAT_MEDIA_MODERATION_BLOCKED: 'لم يُنشر المحتوى وحُذف، لأنه لم يجتز الفحص الآلي. جرّب رفع صورة أخرى.',
  CHAT_MEDIA_MODERATION_UNAVAILABLE:
    'تعذّر فحص المحتوى الآن، فلم يُتِح للبيع. سيُراجع المحتوى، ولا حاجة لرفعه مرة أخرى.',
  CHAT_MEDIA_VIDEO_NOT_SCORED:
    'الفيديو المدفوع لا يخضع للفحص الآلي، فلا يمكن عرضه للبيع وقت تشغيل فحص المحتوى.'
};

/** The chat and message a queue row came from, as `sampleContext` wrote them at upload. */
const SAMPLE_CONTEXT_PATTERN = /chat=([^;]+);message=([^;]+)/;

export function chatMediaIdsFromDetails(details) {
  const match = SAMPLE_CONTEXT_PATTERN.exec(String(details || ''));
  if (!match) return null;
  const chatId = match[1].trim();
  const messageId = match[2].trim();
  return chatId && messageId ? { chatId, messageId } : null;
}

/**
 * What an admin's decision on a queued chat-media row does to the image.
 *
 * A queue that cannot act is theatre: before this, clearing a row wrote nothing, so the seller
 * waited for a review whose outcome could never make the image sellable. APPROVED writes the same
 * clearance document the automatic path writes; CONFIRMED removes the object, marks the seller's
 * document, and deletes any clearance so a flagged image that was sellable stops being sellable.
 *
 * @returns {Promise<{applied:boolean, cleared?:boolean, deleted?:boolean, reason?:string,
 *   chatId?:string, messageId?:string}>}
 */
export async function resolveChatMediaReview({
  adminBridge,
  fetchImpl = globalThis.fetch,
  bucket = '',
  details = '',
  decision = '',
  sellerUid = '',
  ledger = null,
  sampleId = '',
  actorUid = 'system',
  refundAllowed = true,
  refundSkipReason = 'PAYOUTS_REVIEW_REQUIRED',
  nowMs = Date.now()
} = {}) {
  const ids = chatMediaIdsFromDetails(details);
  if (!ids) return { applied: false, reason: 'NO_CHAT_CONTEXT' };
  const norm = String(decision || '').trim().toUpperCase();
  if (norm !== 'APPROVED' && norm !== 'CONFIRMED') return { applied: false, reason: 'NOT_A_DECISION', ...ids };
  if (!adminBridge || typeof adminBridge.getDocument !== 'function') {
    return { applied: false, reason: 'NO_BRIDGE', ...ids };
  }

  const protectedPath = `private_chats/${ids.chatId}/protected/${ids.messageId}`;
  const protectedDoc = await adminBridge.getDocument({ path: protectedPath }).catch(() => null);
  const declaredPath = String(protectedDoc?.fields?.mediaStoragePath || '').trim();
  const reviewSeller = String(protectedDoc?.fields?.senderId || sellerUid || '').trim();
  // A client-written path, so it is only deleted when it is this seller's own object for this
  // message: the review is an admin's decision on a row, and the row must not be able to name
  // somebody else's object.
  const objectPath = declaredPath &&
    paidTierObjectPath({ chatId: ids.chatId, senderUid: reviewSeller, messageId: ids.messageId, objectPath: declaredPath })
    ? declaredPath
    : '';

  if (norm === 'CONFIRMED') {
    // The confirmation is the whole event: takedown of the gated object and the delivered copies,
    // the tombstone, every buyer refunded, and the audit row the removal writes. A caller with no
    // ledger cannot have any of that, so it does not get a removal either - the same refusal
    // takedownPaidMedia makes, one level up, instead of deleting the object and stopping there.
    if (!ledger) return { applied: false, reason: 'LEDGER_REQUIRED', ...ids };
    let cascade = null;
    {
      cascade = await cascadeConfirmedChatMediaViolation({
        adminBridge, fetchImpl, ledger, chatId: ids.chatId, messageId: ids.messageId, actorUid,
        refundAllowed, refundSkipReason,
        // The source string is the lever; the sample id is what tells one confirmed sample apart
        // from another in the moderation report.
        extraDetails: sampleId ? { sampleId: String(sampleId) } : {}
      }).catch((err) => ({ removed: false, reason: 'CASCADE_FAILED', error: String(err?.message || err) }));
      // The removal carries the audit row now, so a cascade that did not complete means the image
      // may be gone with nothing written about it. Deleting the object and tombstoning the message
      // here would finish a removal nobody recorded, so the review stops and the admin retries.
      if (!cascade.removed) return { applied: false, reason: cascade.reason || 'TAKEDOWN_FAILED', ...ids, cascade };
    }
    const deleted = objectPath ? await removeUpload({ adminBridge, fetchImpl, bucket, objectPath }) : false;
    if (typeof adminBridge.setDocument === 'function') {
      await adminBridge
        .setDocument({ path: protectedPath, fields: { mediaRemovedByModeration: true } })
        .catch(() => {});
    }
    // A FLAGGED image was cleared to sell while it waited. A confirmed violation takes that back.
    if (typeof adminBridge.deleteDocument === 'function') {
      await adminBridge.deleteDocument({ path: clearancePath(ids.chatId, ids.messageId) }).catch(() => {});
    }
    return { applied: true, cleared: false, deleted, ...(cascade ? { cascade } : {}), ...ids };
  }

  if (typeof adminBridge.setDocument !== 'function') return { applied: false, reason: 'NO_WRITE', ...ids };
  // The admin's approval has to name the bytes too, or the unlock refuses it for having no identity.
  const identity = await objectIdentity({ adminBridge, fetchImpl, bucket, objectPath });
  if (!identity) return { applied: false, reason: 'NO_IDENTITY', ...ids };
  await adminBridge.setDocument({
    path: clearancePath(ids.chatId, ids.messageId),
    fields: {
      cleared: true,
      verdict: 'ADMIN_APPROVED',
      sellerUid: String(sellerUid || ''),
      objectPath,
      objectGeneration: identity.generation,
      objectMd5: identity.md5,
      objectSize: identity.size,
      clearedAtMs: nowMs
    }
  });
  return { applied: true, cleared: true, ...ids };
}

/** The URL the provider fetches the upload from: for the score alone, never returned to a client. */
export const PROVIDER_FETCH_TTL_SECONDS = 60;

export function clearancePath(chatId, messageId) {
  return `private_chats/${chatId}/${CLEARANCE_COLLECTION}/${messageId}`;
}

/**
 * Whether one paid image may be sold. Absent, unreadable, or anything but `cleared: true` is a no:
 * the caller refuses the purchase, and the buyer keeps their coins.
 */
/**
 * The identity of one stored object: what makes it the bytes that were scored.
 *
 * A clearance that names only a path vouches for whatever sits at that path now. The seller owns the
 * path in storage.rules and can overwrite it after the score, so the clearance is bound to the
 * generation (and the md5 Google reports for it) and the unlock compares the two.
 */
export async function objectIdentity({ adminBridge, fetchImpl = globalThis.fetch, bucket, objectPath }) {
  const path = String(objectPath || '').trim();
  const b = String(bucket || '').trim();
  if (!path || !b || !adminBridge || typeof adminBridge.getAccessTokenForScope !== 'function') return null;
  try {
    const accessToken = await adminBridge.getAccessTokenForScope(DEVSTORAGE_SCOPE);
    const res = await fetchImpl(
      `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(b)}/o/${encodeURIComponent(path)}?fields=generation,md5Hash,size`,
      { method: 'GET', headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (!res.ok) return null;
    const meta = await res.json();
    const generation = String(meta.generation || '');
    if (!generation) return null;
    return { generation, md5: String(meta.md5Hash || ''), size: Number(meta.size) || 0 };
  } catch {
    return null;
  }
}

/**
 * Whether the clearance for this message still describes the object that is there now.
 *
 * @returns {{cleared:boolean, reason?:string}} cleared false with reason NO_CLEARANCE, NO_IDENTITY or
 *   MEDIA_CHANGED; the route turns MEDIA_CHANGED into its own refusal so the buyer is told why.
 */
export async function verifyChatMediaClearance({ adminBridge, fetchImpl = globalThis.fetch, chatId, messageId, bucket = '', objectPath = '' } = {}) {
  if (!adminBridge || typeof adminBridge.getDocument !== 'function') return { cleared: false, reason: 'NO_CLEARANCE' };
  let doc;
  try {
    doc = await adminBridge.getDocument({ path: clearancePath(chatId, messageId) });
  } catch {
    return { cleared: false, reason: 'NO_CLEARANCE' };
  }
  if (!doc?.exists || doc.fields?.cleared !== true) return { cleared: false, reason: 'NO_CLEARANCE' };
  const clearedGeneration = String(doc.fields.objectGeneration || '');
  // A clearance written before the identity existed cannot vouch for the bytes: fail closed.
  if (!clearedGeneration) return { cleared: false, reason: 'NO_IDENTITY' };
  const now = await objectIdentity({ adminBridge, fetchImpl, bucket, objectPath: objectPath || doc.fields.objectPath || '' });
  if (!now) return { cleared: false, reason: 'MEDIA_GONE' };
  if (now.generation !== clearedGeneration) return { cleared: false, reason: 'MEDIA_CHANGED' };
  const clearedMd5 = String(doc.fields.objectMd5 || '');
  if (clearedMd5 && now.md5 && clearedMd5 !== now.md5) return { cleared: false, reason: 'MEDIA_CHANGED' };
  return { cleared: true };
}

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
  // The prefix alone says nothing about whose object this is. This gate signs the object and, on a
  // blocked verdict, deletes it, so it has to be the seller's own object for this message first.
  if (!paidTierObjectPath({ chatId: id, senderUid: String(sellerUid || fields.senderId || ''), messageId: msg, objectPath })) {
    return { cleared: false, code: 'CHAT_MEDIA_INVALID_PATH', status: 400, ...base, reason: 'BAD_SHAPE' };
  }
  // A video is never scored, and nothing used to say so. The provider scores one image; a client that
  // asked anyway had an mp4 fetched as a picture, got a verdict on bytes it could not interpret, and
  // was handed a clearance document that then made the video sellable. A clearance has to mean "these
  // bytes were scored", so a video cannot have one: refused here, before a URL is signed or a sample
  // is billed. The unlock refuses a video before it ever looks for a clearance, so this is the second
  // of the two places that would have to agree, and they do.
  if (isVideoDoc(fields) ||
    hasVideoRenditionTiers({ tiers: fields.mediaTierPaths, chatId: id, sellerUid: String(sellerUid || fields.senderId || ''), messageId: msg })) {
    return { cleared: false, code: 'CHAT_MEDIA_VIDEO_NOT_SCORED', status: 409, ...base, reason: 'VIDEO_NOT_SCORED' };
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
    // The signed URL above was built for this bucket; the sample gate checks the URL against it.
    imageBucket: bucket,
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

  // The clearance has to name the bytes it vouches for, or a seller can overwrite the object after
  // the score and sell whatever they like under a cleared path.
  const identity = await objectIdentity({ adminBridge, fetchImpl, bucket, objectPath });
  if (!identity) {
    return { cleared: false, verdict, code: 'CHAT_MEDIA_IDENTITY_UNAVAILABLE', status: 503, sample, ...base, reason: 'NO_IDENTITY' };
  }
  try {
    await adminBridge.setDocument({
      path: clearancePath(id, msg),
      fields: {
        cleared: true,
        verdict,
        sellerUid: String(sellerUid || fields.senderId || ''),
        objectPath,
        objectGeneration: identity.generation,
        objectMd5: identity.md5,
        objectSize: identity.size,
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
