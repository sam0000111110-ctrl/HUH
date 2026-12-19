import { derivativeObjectPath } from './mediaDerivatives.js';
import {
  chatIdIncludesUid,
  chatScopedMediaPath,
  isSignableMediaPath,
  objectPathFromDownloadUrl,
  signStorageUrl,
  SIGNED_URL_DEFAULT_TTL_SECONDS
} from './signedMediaUrl.js';

/**
 * Who may fetch a chat's media, and for how long.
 *
 * The decision is separate from the HTTP route so it can be tested without a server: given a
 * caller, a chat id and a message id, it answers with either a signed URL or a refusal code.
 * Every refusal is a code the route logs, because a silent refusal in this path is
 * indistinguishable from a broken client.
 */

export const CHAT_MEDIA_TTL_SECONDS = SIGNED_URL_DEFAULT_TTL_SECONDS;

const MESSAGE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

function refusal(code, status, detail = {}) {
  return { ok: false, code, status, detail };
}

/**
 * @returns {Promise<{ok:true,url:string,expiresAtMs:number,objectPath:string,ttlSeconds:number}
 *   | {ok:false,code:string,status:number,detail?:object}>}
 */
/**
 * Who is in this chat, decided from the chat document and not from the id alone.
 *
 * Shared by both routes that read a chat's media - the signed URL and the derivative pass - so
 * "participant" means one thing in this backend instead of two readings that can drift.
 *
 * @returns {Promise<{ok:true, chatId:string, participants:string[], other:string}
 *   | {ok:false, code:string, status:number, detail?:object}>}
 */
export async function resolveChatMembership({ adminBridge, uid, chatId, isBlocked = null } = {}) {
  const caller = String(uid || '').trim();
  const id = String(chatId || '').trim();

  if (!caller) return refusal('CHAT_MEDIA_NO_CALLER', 401);
  // Same derivation as isChatParticipant in storage.rules: two uids sorted and joined, so the
  // caller is a participant when the id starts or ends with their uid. A malformed id is not a
  // chat id and never becomes one here.
  if (!chatIdIncludesUid(id, caller)) {
    return refusal('CHAT_MEDIA_NOT_A_PARTICIPANT', 403, { chatId: id });
  }
  if (!adminBridge || typeof adminBridge.getDocument !== 'function') {
    return refusal('CHAT_MEDIA_BRIDGE_UNAVAILABLE', 503);
  }

  // The id alone says who the chat is between; the document says who is actually in it. When
  // the two disagree the document wins as a refusal, because a chat document that names
  // someone the id does not is exactly the case worth stopping on.
  let chatDoc;
  try {
    chatDoc = await adminBridge.getDocument({ path: `private_chats/${id}` });
  } catch (err) {
    return refusal('CHAT_MEDIA_CHAT_LOOKUP_FAILED', 503, { error: String(err?.message || err) });
  }
  const participants = Array.isArray(chatDoc?.fields?.participantIds)
    ? chatDoc.fields.participantIds.map((value) => String(value))
    : null;
  if (!participants || participants.length !== 2) {
    return refusal('CHAT_MEDIA_MEMBERSHIP_UNKNOWN', 403, { chatId: id, participants: participants?.length ?? 0 });
  }
  const derivedKey = id.split('_').sort().join('_');
  const documentKey = [...participants].sort().join('_');
  if (derivedKey !== documentKey) {
    return refusal('CHAT_MEDIA_MEMBERSHIP_MISMATCH', 403, {
      chatId: id,
      derived: derivedKey,
      document: documentKey
    });
  }
  if (!participants.includes(caller)) {
    return refusal('CHAT_MEDIA_NOT_A_PARTICIPANT', 403, { chatId: id, uid: caller });
  }

  // A block has to reach the media too. The chat id and its participant list do not change when
  // somebody blocks the other, so without this the blocked person kept minting fresh signed URLs
  // for every image in the conversation by calling this route again.
  const other = participants.find((p) => p !== caller) || '';
  if (typeof isBlocked === 'function' && other) {
    let blocked;
    try {
      blocked = Boolean(await isBlocked(caller, other));
    } catch (err) {
      return refusal('CHAT_MEDIA_BLOCK_LOOKUP_FAILED', 503, { error: String(err?.message || err) });
    }
    if (blocked) return refusal('CHAT_MEDIA_BLOCKED', 403, { chatId: id, uid: caller });
  }
  return { ok: true, chatId: id, participants, other };
}

export async function resolveChatMediaUrl({
  adminBridge,
  uid,
  chatId,
  messageId,
  ttlSeconds = CHAT_MEDIA_TTL_SECONDS,
  nowMs = Date.now(),
  isBlocked = null,
  // A derivative the caller would rather have than the original: `thumb` or `full`. Empty - the
  // only value that reaches here with the image pipeline off - is exactly the behaviour that
  // existed before derivatives did.
  variant = '',
  // Whether a derivative object is there, injected so this module stays free of storage calls and
  // a test can answer without a bucket.
  objectExists = null
} = {}) {
  const caller = String(uid || '').trim();
  const id = String(chatId || '').trim();
  const msgId = String(messageId || '').trim();

  if (!caller) return refusal('CHAT_MEDIA_NO_CALLER', 401);
  if (!chatIdIncludesUid(id, caller)) {
    return refusal('CHAT_MEDIA_NOT_A_PARTICIPANT', 403, { chatId: id });
  }
  if (!MESSAGE_ID_PATTERN.test(msgId)) {
    return refusal('CHAT_MEDIA_BAD_MESSAGE_ID', 400, { chatId: id, messageId: msgId });
  }
  const membership = await resolveChatMembership({ adminBridge, uid: caller, chatId: id, isBlocked });
  if (!membership.ok) return membership;

  let messageDoc;
  try {
    messageDoc = await adminBridge.getDocument({ path: `private_chats/${id}/messages/${msgId}` });
  } catch (err) {
    return refusal('CHAT_MEDIA_MESSAGE_LOOKUP_FAILED', 503, { error: String(err?.message || err) });
  }
  if (!messageDoc?.exists) {
    return refusal('CHAT_MEDIA_MESSAGE_NOT_FOUND', 404, { chatId: id, messageId: msgId });
  }

  const fields = messageDoc.fields || {};
  // An admin takedown writes mediaRemovedByModeration on the message document and the delivery
  // path already refuses to hand out bytes for it, but this route kept signing them, so a taken
  // down image stayed fetchable by any participant for as long as they asked again.
  if (fields.mediaRemovedByModeration === true || fields.deleted === true) {
    return refusal('CHAT_MEDIA_REMOVED', 410, { chatId: id, messageId: msgId });
  }
  const bucket = typeof adminBridge.getStorageBucket === 'function' ? adminBridge.getStorageBucket() : '';
  const storedPath = String(fields.mediaStoragePath || '').trim();
  // New messages keep the object path. Old ones only have a download URL, and its object path
  // is what gets signed - the token in that URL is not reused.
  const objectPath = storedPath || objectPathFromDownloadUrl(fields.mediaUri, bucket);

  // A derivative of this message's own image, when the caller named one and it is there.
  //
  // This comes before the original's own rules because a paid image's thumbnail lives under
  // `paid_thumbs/` on purpose: the buyer sees a 512 px preview before the charge, while the object
  // it was made from stays unreadable until the unlock. The path is built from this chat, this
  // message id and the original's folder - never from the request - so nothing outside the folder
  // the message already owns can be signed, and a missing derivative falls through to the original
  // rather than failing: an image with no thumbnail is still an image.
  const wantedVariant = String(variant || '').trim().toLowerCase();
  if (wantedVariant) {
    const derivedPath = derivativeObjectPath({ chatId: id, messageId: msgId, objectPath, variant: wantedVariant });
    const present = derivedPath && typeof objectExists === 'function' ? await objectExists(derivedPath) : false;
    if (derivedPath && present) {
      const variantSigner = typeof adminBridge.getStorageSigner === 'function' ? adminBridge.getStorageSigner() : null;
      if (!variantSigner || !bucket) {
        return refusal('CHAT_MEDIA_SIGNER_UNAVAILABLE', 503, { hasSigner: Boolean(variantSigner), hasBucket: Boolean(bucket) });
      }
      try {
        const signed = signStorageUrl({
          bucket,
          objectPath: derivedPath,
          clientEmail: variantSigner.clientEmail,
          privateKey: variantSigner.privateKey,
          ttlSeconds,
          nowMs
        });
        return { ok: true, ...signed, variant: wantedVariant };
      } catch (err) {
        return refusal('CHAT_MEDIA_SIGNING_FAILED', 503, { error: String(err?.message || err) });
      }
    }
  }

  if (!isSignableMediaPath(objectPath)) {
    // Includes the paid_media/ prefix: those bytes are released by the paid flow after a
    // charge, and a signed URL here would hand them out for free.
    return refusal('CHAT_MEDIA_NOT_SIGNABLE', 404, { chatId: id, messageId: msgId, objectPath });
  }

  // The path is only trusted as far as its shape: it has to belong to this chat and this message.
  // Without this a sender names another chat's object in their own message and the route signs it,
  // which reads straight past storage.rules.
  if (!chatScopedMediaPath({ chatId: id, messageId: msgId, objectPath })) {
    return refusal('CHAT_MEDIA_PATH_NOT_IN_CHAT', 403, { chatId: id, messageId: msgId, objectPath });
  }

  const signer = typeof adminBridge.getStorageSigner === 'function' ? adminBridge.getStorageSigner() : null;
  if (!signer || !bucket) {
    return refusal('CHAT_MEDIA_SIGNER_UNAVAILABLE', 503, { hasSigner: Boolean(signer), hasBucket: Boolean(bucket) });
  }

  try {
    const signed = signStorageUrl({
      bucket,
      objectPath,
      clientEmail: signer.clientEmail,
      privateKey: signer.privateKey,
      ttlSeconds,
      nowMs
    });
    return { ok: true, ...signed };
  } catch (err) {
    return refusal('CHAT_MEDIA_SIGNING_FAILED', 503, { error: String(err?.message || err) });
  }
}
