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
  actorUid = 'system',
  refundAllowed = true,
  refundSkipReason = 'PAYOUTS_REVIEW_REQUIRED',
  extraDetails = {}
} = {}) {
  const chat = String(chatId || '').trim();
  const message = String(messageId || '').trim();
  if (!adminBridge || !ledger || !chat || !message) return { removed: false, reason: 'MISSING_CONTEXT' };

  let removed = null;
  try {
    removed = await takedownPaidMedia({
      adminBridge,
      fetchImpl,
      chatId: chat,
      messageId: message,
      ledger,
      actorUid,
      source: 'CHAT_MEDIA_VIOLATION_CASCADE',
      extraDetails
    });
  } catch (err) {
    if (err && err.code === 'MEDIA_NOT_FOUND') {
      removed = { alreadyRemoved: true, sellerUid: '', removedObjects: [], removedDerivatives: [] };
    } else {
      return { removed: false, reason: 'TAKEDOWN_FAILED', error: String(err?.message || err) };
    }
  }

  const removal = {
    removed: true,
    alreadyRemoved: Boolean(removed?.alreadyRemoved),
    removedObjects: removed?.removedObjects || [],
    removedDerivatives: removed?.removedDerivatives || []
  };

  // Removing the content is moderation's call; moving the money is not. A caller without the refund
  // permission still removes the image, and the answer carries the money it did not move: the buyer
  // count and the coins that a confirmation would refund, read from the same rows the sweep reads.
  if (!refundAllowed) {
    const refundPreview = typeof ledger.previewTakenDownPaidMedia === 'function'
      ? await ledger.previewTakenDownPaidMedia({ messageId: message, sellerUid: removed?.sellerUid || null })
        .catch(() => null)
      : null;
    // The response is not a record. What the caller was not allowed to pay goes in the refund queue
    // a human already reads, so approving it later is a queue item and the reason travels with it.
    const queued = typeof ledger.queueTakedownRefundRequests === 'function'
      ? await ledger.queueTakedownRefundRequests({
        messageId: message,
        sellerUid: removed?.sellerUid || null,
        note: refundSkipReason
      }).catch(() => null)
      : null;
    return {
      ...removal,
      refundSkipped: refundSkipReason,
      refundPreview,
      refundedBuyers: 0,
      refundedCoins: 0,
      // The buyers in the preview are exactly the ones this confirmation did not pay, so they are
      // owed, not zero: answering 0 next to a preview that names them would contradict itself.
      owedBuyers: refundPreview ? refundPreview.wouldRefundBuyers : 0,
      owedCoins: refundPreview ? refundPreview.wouldRefundCoins : 0,
      refundQueued: queued ? queued.createdCount : 0,
      refundRequestIds: queued ? queued.created.map((row) => row.id) : [],
      sweep: null
    };
  }

  const swept = await ledger.refundTakenDownPaidMedia({
    messageId: message,
    sellerUid: removed?.sellerUid || null,
    actorUid
  });
  return {
    ...removal,
    refundedBuyers: swept.refunds.length,
    refundedCoins: swept.refunds.reduce((total, row) => total + (Number(row.refundedCoins) || 0), 0),
    owedBuyers: swept.owed.length,
    sweep: swept
  };
}
