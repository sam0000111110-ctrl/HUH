/**
 * Server-side product events, for the two facts the app cannot report honestly.
 *
 * Everything the app knows about itself - a launch, a match, a call, a gift - is reported by the
 * app, through Google Analytics for Firebase, behind the flag described in docs/PRODUCT_ANALYTICS.md.
 * Two things do not belong there:
 *
 *  - a Play purchase the server verified. The client learns the answer, so it can report it, but a
 *    client whose analytics is off reports nothing, and the number the owner wants for revenue is
 *    the one that does not depend on the client at all. The ledger holds the money; this line is
 *    how a sale becomes a countable event.
 *  - a payout decision. It happens in the admin panel, on a screen the host never sees, so no
 *    client of the host's could report it.
 *
 * Where it goes: one structured log line per event, through the same logger the rest of the backend
 * uses, so it lands in the deploy's stdout next to the request log and becomes countable the moment
 * logs are shipped (docs/VETERAN_PRACTICES_AUDIT.md section 7 lists log shipping as after-launch
 * work). There is no dashboard for these today and this file does not pretend otherwise.
 *
 * What it will not do: it writes nothing to the database, sends nothing to a third party, and
 * carries no account identifier. A product event here is a count, not a record about a person -
 * that is the difference between this and the ledger, which is where the person is.
 */

/** The events the server may record. Anything else is refused rather than logged. */
export const PRODUCT_ANALYTICS_EVENTS = Object.freeze({
  PURCHASE_VERIFIED: 'purchase_verified',
  PAYOUT_REVIEWED: 'payout_reviewed'
});

/**
 * The parameters each event may carry. Same rule as the client's vocabulary: a field that is not on
 * this row is dropped, so a later call site cannot add an account id, a name or a bank reference to
 * a product event by passing one.
 */
const PARAMS_BY_EVENT = Object.freeze({
  [PRODUCT_ANALYTICS_EVENTS.PURCHASE_VERIFIED]: new Set(['product_id', 'coins_bucket']),
  [PRODUCT_ANALYTICS_EVENTS.PAYOUT_REVIEWED]: new Set(['decision', 'amount_bucket'])
});

/** A value that can be sent: a token, never prose, never an identifier with punctuation in it. */
const SAFE_VALUE = /^[A-Za-z0-9_]{1,40}$/;

/** Coin amounts, bucketed the same way the app buckets them (AnalyticsBuckets.kt). */
export function coinsBucket(coins) {
  const value = Number(coins);
  if (!Number.isFinite(value) || value <= 0) return 'zero';
  if (value < 10) return '1_9';
  if (value < 50) return '10_49';
  if (value < 200) return '50_199';
  if (value < 1000) return '200_999';
  return '1000_plus';
}

/** Payout sizes in US cents, bucketed so an exact amount does not leave the server. */
export function usdCentsBucket(cents) {
  const value = Number(cents);
  if (!Number.isFinite(value) || value <= 0) return 'zero';
  if (value < 5000) return 'under_50';
  if (value < 20000) return '50_199';
  if (value < 100000) return '200_999';
  return '1000_plus';
}

/**
 * Builds the recorder. Off is the shipped state and off writes no line at all, so a deploy that has
 * not turned the flag on produces exactly the log it produced before this file existed.
 *
 * @param {object} options
 * @param {{ info: Function }} options.logger the backend logger
 * @param {boolean} options.enabled the resolved PRODUCT_ANALYTICS_ENABLED flag
 * @param {number} [options.now] clock, injectable so a test can pin the timestamp
 */
export function createProductAnalytics({ logger, enabled, now = () => Date.now() }) {
  const on = enabled === true;

  return {
    enabled: on,

    /**
     * Records one event. Returns true when a line was written.
     *
     * Never throws: an analytics line is not worth failing a purchase for, so a logger that is
     * missing or a field of an unexpected type drops the field rather than the request.
     */
    record(event, fields = {}) {
      if (!on) return false;
      const allowed = PARAMS_BY_EVENT[event];
      if (!allowed) return false;
      const params = {};
      for (const [name, value] of Object.entries(fields || {})) {
        if (!allowed.has(name)) continue;
        if (typeof value === 'boolean') {
          params[name] = value;
        } else if (typeof value === 'number' && Number.isFinite(value)) {
          params[name] = value;
        } else if (typeof value === 'string' && SAFE_VALUE.test(value)) {
          params[name] = value;
        }
      }
      try {
        logger.info('product_analytics', { event, ...params, atMs: now() });
        return true;
      } catch {
        return false;
      }
    }
  };
}
