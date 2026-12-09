// Buyer-initiated refunds for paid private media.
//
// A buyer who paid coins for a private image or video can get them back in two ways, and both end
// in the same place: the seller's host earnings pay first, and whatever the seller can no longer
// cover is absorbed by the platform (the PLATFORM_ABSORBED_REFUNDS bucket). The two ways are:
//
//   1. The platform removed the content (a moderation takedown). Nobody has to ask: every buyer is
//      refunded, and the 24-hour request window does not apply, because the purchase became
//      worthless through an act of ours and not through anything the buyer did.
//   2. The buyer asks. That request carries a 24-hour window from the purchase, because after a day
//      the content has been in the buyer's hands and a refund stops being about a failed delivery.
//      It is granted automatically when the delivery failed (the media is gone or never arrived)
//      and needs an admin decision otherwise.
//
// Both are capped at one refund per buyer per rolling 30 days, so the lever cannot be farmed by
// buying and asking again and again. The numbers live here, and a deployment moves them with an
// environment variable, never with a client claim.
export const PAID_MEDIA_REFUND_WINDOW_HOURS_DEFAULT = 24;
export const PAID_MEDIA_REFUNDS_PER_MONTH_DEFAULT = 1;
export const PAID_MEDIA_REFUND_MONTH_DAYS_DEFAULT = 30;

function readInt(value, fallback, min, max) {
  const n = Number.parseInt(String(value ?? '').trim(), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** The refund numbers in force, from the environment with the defaults above. */
export function paidMediaRefundPolicy(env = process.env) {
  return {
    windowHours: readInt(env.PAID_MEDIA_REFUND_WINDOW_HOURS, PAID_MEDIA_REFUND_WINDOW_HOURS_DEFAULT, 1, 720),
    perBuyerPerMonth: readInt(env.PAID_MEDIA_REFUNDS_PER_MONTH, PAID_MEDIA_REFUNDS_PER_MONTH_DEFAULT, 1, 10),
    monthDays: readInt(env.PAID_MEDIA_REFUND_MONTH_DAYS, PAID_MEDIA_REFUND_MONTH_DAYS_DEFAULT, 1, 365)
  };
}

/**
 * Whether one buyer may be refunded for one purchase, and whether that needs a human.
 *
 * `deliveryFailed` is the server's own answer about the content (missing, tombstoned, taken down),
 * never a claim from the client: a buyer who still has the media has to wait for an admin, and a
 * buyer whose media is gone does not.
 */
export function refundEligibility({
  paidCoins,
  paidAtMs,
  nowMs,
  refundsInWindow = 0,
  alreadyRefunded = false,
  purchaseAlreadyRefunded = false,
  windowHours = PAID_MEDIA_REFUND_WINDOW_HOURS_DEFAULT,
  perBuyerPerMonth = PAID_MEDIA_REFUNDS_PER_MONTH_DEFAULT,
  deliveryFailed = false
} = {}) {
  const paid = Number(paidCoins) || 0;
  if (alreadyRefunded) return { eligible: false, auto: false, reason: 'ALREADY_REFUNDED' };
  if (paid <= 0) return { eligible: false, auto: false, reason: 'NOTHING_TO_REFUND' };
  // The cap counts purchases, not refund instalments: a purchase already refunded this month is
  // inside the cap, and completing it with the rest of what it is owed does not take a second slot.
  // A buyer asking for money they are owed is not asking for a new refund.
  if (!purchaseAlreadyRefunded && Number(refundsInWindow) >= perBuyerPerMonth) {
    return { eligible: false, auto: false, reason: 'MONTHLY_LIMIT' };
  }
  const ageMs = Math.max(0, Number(nowMs) - Number(paidAtMs || 0));
  if (ageMs > windowHours * 3_600_000) return { eligible: false, auto: false, reason: 'WINDOW_CLOSED' };
  return { eligible: true, auto: Boolean(deliveryFailed), reason: deliveryFailed ? 'DELIVERY_FAILED' : 'NEEDS_REVIEW' };
}

/** What the buyer is told, in the app's language. One message per refusal. */
export const PAID_MEDIA_REFUND_MESSAGES = Object.freeze({
  ALREADY_REFUNDED: 'تم استرداد ثمن هذا المحتوى مسبقاً',
  NOTHING_TO_REFUND: 'لا توجد نقاط مدفوعة على هذا المحتوى',
  MONTHLY_LIMIT: 'الاسترداد متاح مرة واحدة كل 30 يوماً، وقد استُخدمت هذه المرة',
  WINDOW_CLOSED: 'مدة طلب الاسترداد انتهت (24 ساعة من الشراء)',
  NEEDS_REVIEW: 'طلبك وصل للمراجعة، وسيصلك الرد بعد المراجعة',
  DELIVERY_FAILED: 'المحتوى لم يصل، وأُعيدت نقاطك',
  // A deleted buyer cannot be refunded by anyone but a takedown. The buyer's own request cannot
  // reach this (a deleted account is refused earlier); the sentence closes the shape so a refusal
  // never leaves the route with no message to send.
  BUYER_DELETED: 'تعذر إكمال الاسترداد لأن هذا الحساب محذوف'
});
