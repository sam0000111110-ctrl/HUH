// A confirmed moderation violation on a paid chat image is the same event as an admin removal:
// the content goes and every buyer is paid back. The review path used to delete the gated object and
// stop there, so buyers kept their coins with the seller and the delivered copies stayed readable.
import { takedownPaidMedia } from './paidMediaTakedown.js';

/**
 * Runs the takedown sweep and the refund sweep for a confirmed violation.
 *
 * The removal runs first and a failure stops everything: refunding while the seller's copy is still
 * live is the state this exists to prevent, so a failed takedown leaves the money and the content
 * where they were and the admin retries.
 */
export async function cascadeConfirmedChatMediaViolation({
  adminBridge,
  fetchImpl = globalThis.fetch,
  ledger,
  chatId,
  messageId,
  actorUid = 'system'
} = {}) {
  const chat = String(chatId || '').trim();
  const message = String(messageId || '').trim();
  if (!adminBridge || !ledger || !chat || !message) return { removed: false, reason: 'MISSING_CONTEXT' };

  let removed = null;
  try {
    removed = await takedownPaidMedia({ adminBridge, fetchImpl, chatId: chat, messageId: message });
  } catch (err) {
    if (err && err.code === 'MEDIA_NOT_FOUND') {
      removed = { alreadyRemoved: true, sellerUid: '', removedObjects: [] };
    } else {
      return { removed: false, reason: 'TAKEDOWN_FAILED', error: String(err?.message || err) };
    }
  }

  const swept = await ledger.refundTakenDownPaidMedia({
    messageId: message,
    sellerUid: removed?.sellerUid || null,
    actorUid
  });
  return {
    removed: true,
    alreadyRemoved: Boolean(removed?.alreadyRemoved),
    removedObjects: removed?.removedObjects || [],
    refundedBuyers: swept.refunds.length,
    refundedCoins: swept.refunds.reduce((total, row) => total + (Number(row.refundedCoins) || 0), 0),
    owedBuyers: swept.owed.length,
    sweep: swept
  };
}
