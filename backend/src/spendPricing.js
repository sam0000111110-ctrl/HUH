// Server-side pricing for the one endpoint where a client names a spend.
//
// `POST /api/wallet/spend` used to charge whatever integer the client sent. That is a
// zero-trust hole: a modified client could pay 1 coin for a 7-coin filtered match, or
// name any amount for a boost that has no price yet. Prices live here, in the server,
// and the client's number is only ever compared against them.
import { CallEngineError } from './callEngine.js';
import { calculateMatchCost } from './realtimeEngine.js';
import { BOOST_PRICE_COINS } from './boost.js';

/**
 * Entry types a client is allowed to spend on, and whether the server knows a price.
 * `priced: false` means the feature has no server price yet, so it cannot be paid for
 * from the app at all - refusing is safer than trusting a number the client picked.
 */
export const CLIENT_SPEND_PRICING = Object.freeze({
  MATCH_SPEND: Object.freeze({ priced: true, description: 'مطابقة عشوائية' }),
  BOOST_PROFILE: Object.freeze({
    priced: true,
    coinsCost: BOOST_PRICE_COINS,
    description: 'تعزيز الظهور في المنصة (24 ساعة)'
  })
});

/**
 * Resolve the authoritative amount for a client-initiated spend.
 *
 * @param {object} input
 * @param {string} [input.entryType]  MATCH_SPEND or BOOST_PROFILE
 * @param {string} [input.chatType]   VIDEO / VOICE / TEXT (drives the match price)
 * @param {string} [input.genderFilter]
 * @param {string} [input.countryFilter]
 * @param {number|string} [input.amount]  what the client claims it costs; verified, never trusted
 * @returns {{entryType: string, amount: number, description: string}}
 */
export function resolveClientSpendPrice({ entryType = 'MATCH_SPEND', chatType, genderFilter, countryFilter, amount } = {}) {
  const key = String(entryType || 'MATCH_SPEND').trim().toUpperCase();
  const rule = CLIENT_SPEND_PRICING[key];
  if (!rule) {
    throw new CallEngineError('INVALID_ENTRY_TYPE', 'نوع عملية الخصم غير مسموح به', 400, { entryType: key });
  }
  if (!rule.priced) {
    throw new CallEngineError(
      'ENTRY_TYPE_NOT_PRICED',
      'هذا النوع من الخصم غير مسعّر على الخادم بعد، فلا يمكن الدفع به من التطبيق.',
      400,
      { entryType: key }
    );
  }

  // A fixed-price product carries its own number; a match is priced by the cost function.
  const serverAmount = rule.coinsCost ?? calculateMatchCost({ chatType, genderFilter, countryFilter });
  const claimed = amount === undefined || amount === null || amount === '' ? null : Number(amount);
  if (claimed !== null && (!Number.isFinite(claimed) || claimed !== serverAmount)) {
    throw new CallEngineError('SPEND_PRICE_MISMATCH', 'قيمة الخصم لا تطابق السعر المعتمد على الخادم', 400, {
      expectedAmount: serverAmount,
      receivedAmount: claimed
    });
  }
  return { entryType: key, amount: serverAmount, description: rule.description };
}
