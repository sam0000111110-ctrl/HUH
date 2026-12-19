import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PRODUCT_ANALYTICS_EVENTS,
  coinsBucket,
  createProductAnalytics,
  usdCentsBucket
} from '../src/productAnalytics.js';

/** A logger that keeps every line, so a test can count what was written. */
function recordingLogger() {
  const lines = [];
  return {
    lines,
    info(event, fields) {
      lines.push({ event, fields });
    }
  };
}

test('product analytics: off writes no line at all', () => {
  const logger = recordingLogger();
  const analytics = createProductAnalytics({ logger, enabled: false });

  const wrote = analytics.record(PRODUCT_ANALYTICS_EVENTS.PURCHASE_VERIFIED, {
    product_id: 'ayer_coins_550',
    coins_bucket: '200_999'
  });

  assert.equal(wrote, false);
  assert.equal(analytics.enabled, false);
  assert.equal(logger.lines.length, 0);
});

test('product analytics: an unset flag is off, not on', () => {
  const logger = recordingLogger();
  for (const value of [undefined, null, false, 'true', 1]) {
    const analytics = createProductAnalytics({ logger, enabled: value });
    assert.equal(analytics.enabled, false, `enabled=${String(value)} must not turn it on`);
    assert.equal(analytics.record(PRODUCT_ANALYTICS_EVENTS.PURCHASE_VERIFIED, {}), false);
  }
  assert.equal(logger.lines.length, 0);
});

test('product analytics: on writes one line with the event and its fields', () => {
  const logger = recordingLogger();
  const analytics = createProductAnalytics({ logger, enabled: true, now: () => 1700000000000 });

  const wrote = analytics.record(PRODUCT_ANALYTICS_EVENTS.PURCHASE_VERIFIED, {
    product_id: 'ayer_coins_550',
    coins_bucket: '200_999'
  });

  assert.equal(wrote, true);
  assert.equal(logger.lines.length, 1);
  assert.equal(logger.lines[0].event, 'product_analytics');
  assert.deepEqual(logger.lines[0].fields, {
    event: 'purchase_verified',
    product_id: 'ayer_coins_550',
    coins_bucket: '200_999',
    atMs: 1700000000000
  });
});

test('product analytics: an event name that is not in the vocabulary is refused', () => {
  const logger = recordingLogger();
  const analytics = createProductAnalytics({ logger, enabled: true });
  assert.equal(analytics.record('purchase_verified_typo', { product_id: 'x' }), false);
  assert.equal(analytics.record('signup_completed', { product_id: 'x' }), false);
  assert.equal(logger.lines.length, 0);
});

test('product analytics: a field that is not on the event row is dropped', () => {
  const logger = recordingLogger();
  const analytics = createProductAnalytics({ logger, enabled: true });

  analytics.record(PRODUCT_ANALYTICS_EVENTS.PURCHASE_VERIFIED, {
    product_id: 'ayer_coins_550',
    coins_bucket: '200_999',
    uid: 'firebase-uid-123',
    email: 'sam@example.com',
    phone: '+201211780776',
    displayName: 'sam adam',
    iban: 'EG380019000500000000263180002',
    paymentReference: 'BANK-REF-991'
  });

  assert.deepEqual(Object.keys(logger.lines[0].fields).sort(), ['atMs', 'coins_bucket', 'event', 'product_id']);
});

test('product analytics: a value that is not shaped like a token is dropped', () => {
  const logger = recordingLogger();
  const analytics = createProductAnalytics({ logger, enabled: true });

  analytics.record(PRODUCT_ANALYTICS_EVENTS.PURCHASE_VERIFIED, {
    product_id: 'sam adam',
    coins_bucket: 'a'.repeat(41)
  });
  analytics.record(PRODUCT_ANALYTICS_EVENTS.PURCHASE_VERIFIED, {
    product_id: 'ayer_coins_550',
    coins_bucket: '٢٠٠'
  });

  assert.deepEqual(Object.keys(logger.lines[0].fields).sort(), ['atMs', 'event']);
  assert.deepEqual(Object.keys(logger.lines[1].fields).sort(), ['atMs', 'event', 'product_id']);
});

test('product analytics: a payout carries its decision and a size bucket, nothing else', () => {
  const logger = recordingLogger();
  const analytics = createProductAnalytics({ logger, enabled: true });

  analytics.record(PRODUCT_ANALYTICS_EVENTS.PAYOUT_REVIEWED, {
    decision: 'approved',
    amount_bucket: usdCentsBucket(12500),
    uid: 'someone',
    displayName: 'sam adam'
  });

  assert.deepEqual(logger.lines[0].fields.decision, 'approved');
  assert.equal(logger.lines[0].fields.amount_bucket, '50_199');
  assert.equal(logger.lines[0].fields.uid, undefined);
  assert.equal(logger.lines[0].fields.displayName, undefined);
});

test('product analytics: a logger that throws does not fail the caller', () => {
  const analytics = createProductAnalytics({
    logger: {
      info() {
        throw new Error('the log sink is broken');
      }
    },
    enabled: true
  });

  assert.equal(analytics.record(PRODUCT_ANALYTICS_EVENTS.PURCHASE_VERIFIED, { product_id: 'ayer_coins_100' }), false);
});

test('product analytics: the coin buckets match the app buckets', () => {
  assert.equal(coinsBucket(0), 'zero');
  assert.equal(coinsBucket(-5), 'zero');
  assert.equal(coinsBucket('not a number'), 'zero');
  assert.equal(coinsBucket(1), '1_9');
  assert.equal(coinsBucket(9), '1_9');
  assert.equal(coinsBucket(10), '10_49');
  assert.equal(coinsBucket(49), '10_49');
  assert.equal(coinsBucket(50), '50_199');
  assert.equal(coinsBucket(199), '50_199');
  assert.equal(coinsBucket(200), '200_999');
  assert.equal(coinsBucket(999), '200_999');
  assert.equal(coinsBucket(1000), '1000_plus');
});

test('product analytics: the payout buckets break at fifty, two hundred and a thousand dollars', () => {
  assert.equal(usdCentsBucket(0), 'zero');
  assert.equal(usdCentsBucket(4999), 'under_50');
  assert.equal(usdCentsBucket(5000), '50_199');
  assert.equal(usdCentsBucket(19999), '50_199');
  assert.equal(usdCentsBucket(20000), '200_999');
  assert.equal(usdCentsBucket(100000), '1000_plus');
});
