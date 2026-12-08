import test from 'node:test';
import assert from 'node:assert/strict';
import { paidMediaDeliveryFailed } from '../src/paidMediaDelivery.js';
import { refundEligibility } from '../src/paidMediaRefund.js';

const CHAT = 'chat_a';
const MSG = 'm1';

/** A bridge over a fixed set of documents, the way the admin bridge answers a read. */
function bridgeWith(docs) {
  const reads = [];
  return {
    reads,
    async getDocument({ path } = {}) {
      reads.push(path);
      const fields = docs[path];
      return fields ? { exists: true, fields } : { exists: false, fields: {} };
    }
  };
}

// The moderation paths write the removal marker on the seller's protected document: the confirmed
// violation in chatMediaClearance.js and the upload block both do. The message document is only
// tombstoned when the takedown itself ran. A refund check that reads the marker on the message
// alone therefore cannot see a removal that happened through the clearance path, and sends a buyer
// whose image is gone to a human instead of paying them back.
test('a removal marked on the protected document counts as a failed delivery', async () => {
  const adminBridge = bridgeWith({
    [`private_chats/${CHAT}/messages/${MSG}`]: { hasPaidMedia: true, mediaUri: 'https://example.invalid/x.jpg' },
    [`private_chats/${CHAT}/protected/${MSG}`]: { mediaRemovedByModeration: true, mediaStoragePath: 'paid_media/x/y/m1.jpg' }
  });
  const failed = await paidMediaDeliveryFailed({ adminBridge, chatId: CHAT, messageId: MSG, buyerUid: 'buyer_1' });
  assert.equal(failed, true, 'the image was removed, so the delivery failed');
  // And that answer is what turns the request from a human decision into an on-the-spot refund.
  const verdict = refundEligibility({ paidCoins: 120, paidAtMs: 1_000, nowMs: 2_000, deliveryFailed: failed });
  assert.equal(verdict.auto, true, JSON.stringify(verdict));
  assert.equal(verdict.reason, 'DELIVERY_FAILED');
});

test('an image that is still there is still not a failed delivery', async () => {
  const adminBridge = bridgeWith({
    [`private_chats/${CHAT}/messages/${MSG}`]: { hasPaidMedia: true, mediaUri: 'https://example.invalid/x.jpg' },
    [`private_chats/${CHAT}/protected/${MSG}`]: { mediaStoragePath: 'paid_media/x/y/m1.jpg' }
  });
  const failed = await paidMediaDeliveryFailed({ adminBridge, chatId: CHAT, messageId: MSG, buyerUid: 'buyer_1' });
  assert.equal(failed, false, 'nothing was removed, so the buyer has to wait for a human');
});
