// These tests exercise payout flow, not the settlement hold (covered in paymentsSettlementHold.test.js).
process.env.PAYOUT_SETTLEMENT_HOLD_HOURS = '0';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createLogger,
  createMetrics,
  isMetricsAuthorized,
  redactValue,
  resolveLogLevel,
  routeLabel
} from '../src/observability.js';

function captureSink() {
  const lines = [];
  const push = (line) => lines.push(JSON.parse(line));
  return { lines, sink: { log: push, warn: push, error: push } };
}

test('log level defaults to info in production and debug elsewhere', () => {
  assert.equal(resolveLogLevel({ NODE_ENV: 'production' }), 'info');
  assert.equal(resolveLogLevel({}), 'debug');
  assert.equal(resolveLogLevel({ LOG_LEVEL: 'warn' }), 'warn');
  assert.equal(resolveLogLevel({ LOG_LEVEL: 'nonsense' }), 'debug');
});

test('log lines are JSON with ts, level and msg', () => {
  const { lines, sink } = captureSink();
  const logger = createLogger({ env: { LOG_LEVEL: 'debug' }, sink, now: () => new Date('2026-01-02T03:04:05.000Z') });
  logger.info('hello', { requestId: 'r1', status: 200 });
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0], { ts: '2026-01-02T03:04:05.000Z', level: 'info', msg: 'hello', requestId: 'r1', status: 200 });
});

test('debug lines are dropped below the threshold', () => {
  const { lines, sink } = captureSink();
  const logger = createLogger({ env: { LOG_LEVEL: 'warn' }, sink });
  logger.debug('noisy');
  logger.info('also noisy');
  logger.warn('kept');
  assert.deepEqual(lines.map((l) => l.msg), ['kept']);
});

test('sensitive fields are redacted, including nested ones', () => {
  const redacted = redactValue({
    authorization: 'Bearer abc',
    password: 'p',
    email: 'a@b.test',
    phone: '+201000000000',
    apiKey: 'k',
    nested: { token: 't', keep: 1 },
    list: [{ secret: 's' }],
    fine: 'visible'
  });
  assert.equal(redacted.authorization, '[redacted]');
  assert.equal(redacted.password, '[redacted]');
  assert.equal(redacted.email, '[redacted]');
  assert.equal(redacted.phone, '[redacted]');
  assert.equal(redacted.apiKey, '[redacted]');
  assert.equal(redacted.nested.token, '[redacted]');
  assert.equal(redacted.nested.keep, 1);
  assert.equal(redacted.list[0].secret, '[redacted]');
  assert.equal(redacted.fine, 'visible');
});

test('very long strings are truncated instead of flooding the log', () => {
  const out = redactValue({ body: 'x'.repeat(2000) });
  assert.ok(out.body.length < 200);
});

test('counters and histograms render as Prometheus text', () => {
  const metrics = createMetrics({ buckets: [100, 500] });
  metrics.inc('http_requests_total', { method: 'GET', route: '/api/wallet/summary', status: '200' });
  metrics.inc('http_requests_total', { method: 'GET', route: '/api/wallet/summary', status: '200' });
  metrics.observe('http_request_duration_ms', 40, { route: '/api/wallet/summary' });
  metrics.observe('http_request_duration_ms', 700, { route: '/api/wallet/summary' });
  const text = metrics.render();
  assert.match(text, /# TYPE http_requests_total counter/);
  assert.match(text, /http_requests_total\{method="GET",route="\/api\/wallet\/summary",status="200"\} 2/);
  assert.match(text, /http_request_duration_ms_bucket\{route="\/api\/wallet\/summary",le="100"\} 1/);
  assert.match(text, /http_request_duration_ms_bucket\{route="\/api\/wallet\/summary",le="500"\} 1/);
  assert.match(text, /http_request_duration_ms_bucket\{route="\/api\/wallet\/summary",le="\+Inf"\} 2/);
  assert.match(text, /http_request_duration_ms_count\{route="\/api\/wallet\/summary"\} 2/);
});

test('counter helpers are stable handles', () => {
  const metrics = createMetrics();
  const hits = metrics.counter('app_check_rejections_total', { reason: 'EXPIRED' });
  hits();
  hits(2);
  assert.match(metrics.render(), /app_check_rejections_total\{reason="EXPIRED"\} 3/);
});

test('label values are escaped so the exposition stays parseable', () => {
  const metrics = createMetrics();
  metrics.inc('weird_total', { route: '/a"b' });
  assert.match(metrics.render(), /route="\/a\\"b"/);
});

test('/metrics is open outside production and needs a token in production', () => {
  assert.equal(isMetricsAuthorized({ NODE_ENV: 'development' }, {}), true);
  assert.equal(isMetricsAuthorized({ NODE_ENV: 'production' }, {}), false);
  assert.equal(isMetricsAuthorized({ NODE_ENV: 'production', METRICS_PUBLIC: 'true' }, {}), true);
  assert.equal(isMetricsAuthorized({ NODE_ENV: 'production', METRICS_TOKEN: 't' }, { 'x-metrics-token': 'nope' }), false);
  assert.equal(isMetricsAuthorized({ NODE_ENV: 'production', METRICS_TOKEN: 't' }, { 'x-metrics-token': 't' }), true);
});

test('route labels collapse ids so cardinality stays bounded', () => {
  assert.equal(routeLabel('/api/wallet/summary'), '/api/wallet/summary');
  assert.equal(routeLabel('/api/admin/payouts/12345/review'), '/api/admin/payouts/:id');
  assert.equal(routeLabel('/api/calls/abcDEF1234567890xyz'), '/api/calls/:id');
});
