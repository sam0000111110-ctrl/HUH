import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeAlerts,
  selectUnsent,
  deliverAlerts,
  buildWebhookPayload,
  parseSeenState,
  nextSeenState,
  resolveAlertDeliveryConfig
} from '../src/alertDelivery.js';

const NOW = 1_790_000_000_000;

function monitoring(alerts) {
  return { alerts };
}

test('both alert sources come out in one shape, and an acknowledged engine alert is not sent', () => {
  const alerts = normalizeAlerts({
    monitoring: monitoring([
      { id: 'a1', code: 'BUDGET_100_STOP', severity: 'CRITICAL', title: 'الميزانية', message: 'توقفت', dedupKey: 'budget_100_2026-12', createdAt: NOW - 1000 },
      { id: 'a2', code: 'HIGH_CONCURRENCY', severity: 'HIGH', title: 'ضغط', message: 'كثافة', dedupKey: 'conc_1', createdAt: NOW - 2000, acknowledged: true }
    ]),
    telemetry: {
      generatedAtMs: NOW,
      alerts: [{ code: 'CALL_ONE_WAY_AUDIO', severity: 'warning', message: '3 مكالمات', value: 3 }]
    },
    nowMs: NOW
  });
  assert.equal(alerts.length, 2);
  const budget = alerts.find((a) => a.code === 'BUDGET_100_STOP');
  assert.equal(budget.key, 'engine:budget_100_2026-12');
  assert.equal(budget.severity, 'CRITICAL');
  const oneWay = alerts.find((a) => a.code === 'CALL_ONE_WAY_AUDIO');
  assert.equal(oneWay.source, 'call_telemetry');
  assert.match(oneWay.key, /^telemetry:CALL_ONE_WAY_AUDIO:\d+$/);
});

test('a telemetry alert that persists is one message an hour, not one per poll', () => {
  const telemetry = { generatedAtMs: NOW, alerts: [{ code: 'CALL_QUALITY_POOR_RATE', severity: 'warning', message: 'سيء' }] };
  const first = normalizeAlerts({ telemetry, nowMs: NOW });
  const sameHour = normalizeAlerts({ telemetry, nowMs: NOW + 20 * 60_000 });
  const nextHour = normalizeAlerts({ telemetry, nowMs: NOW + 61 * 60_000 });
  assert.equal(first[0].key, sameHour[0].key);
  assert.notEqual(first[0].key, nextHour[0].key);
});

test('already sent alerts and stale ones are not sent again', () => {
  const alerts = normalizeAlerts({
    monitoring: monitoring([
      { id: 'a1', code: 'BUDGET_THRESHOLD_1', severity: 'WARNING', title: 't', message: 'm', dedupKey: 'k1', createdAt: NOW - 1000 },
      { id: 'a2', code: 'BUDGET_THRESHOLD_2', severity: 'HIGH', title: 't', message: 'm', dedupKey: 'k2', createdAt: NOW - 1000 },
      { id: 'a3', code: 'OLD', severity: 'HIGH', title: 't', message: 'm', dedupKey: 'k3', createdAt: NOW - 3 * 86_400_000 }
    ]),
    nowMs: NOW
  });
  const fresh = selectUnsent(alerts, ['engine:k1'], { maxAgeMs: 24 * 3_600_000, nowMs: NOW });
  assert.deepEqual(fresh.map((a) => a.key), ['engine:k2']);
});

test('with no webhook configured nothing is sent and nothing throws', async () => {
  let called = false;
  const res = await deliverAlerts({
    alerts: [{ key: 'engine:k1', severity: 'HIGH', title: 't', message: 'm', raisedAtMs: NOW }],
    webhookUrl: '',
    fetchImpl: async () => { called = true; return { ok: true, status: 200 }; }
  });
  assert.equal(called, false);
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'NOT_CONFIGURED');
  assert.equal(res.sent, 0);
});

test('a delivered alert is posted once, with its severity and message', async () => {
  const posted = [];
  const res = await deliverAlerts({
    alerts: [{ key: 'engine:k1', source: 'call_engine', code: 'BUDGET_100_STOP', severity: 'CRITICAL', title: 'الميزانية', message: 'توقفت المكالمات', raisedAtMs: NOW }],
    webhookUrl: 'https://hooks.example.invalid/abc',
    fetchImpl: async (url, init) => { posted.push({ url, body: JSON.parse(init.body) }); return { ok: true, status: 204 }; },
    nowMs: NOW
  });
  assert.equal(res.ok, true);
  assert.equal(res.sent, 1);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].body.alerts[0].code, 'BUDGET_100_STOP');
  assert.match(posted[0].body.text, /CRITICAL/);
});

test('a refused webhook leaves the alerts unsent for the next run', async () => {
  const res = await deliverAlerts({
    alerts: [{ key: 'engine:k1', severity: 'HIGH', title: 't', message: 'm', raisedAtMs: NOW }],
    webhookUrl: 'https://hooks.example.invalid/abc',
    fetchImpl: async () => ({ ok: false, status: 500 })
  });
  assert.equal(res.ok, false);
  assert.equal(res.sent, 0);
  assert.equal(res.reason, 'HTTP_500');
});

test('the seen-set survives a missing or corrupt file and cannot grow without bound', () => {
  assert.deepEqual(parseSeenState(''), []);
  assert.deepEqual(parseSeenState('{not json'), []);
  assert.deepEqual(parseSeenState(JSON.stringify({ keys: ['a', 1, 'b'] })), ['a', 'b']);
  const bounded = nextSeenState(['a', 'b'], ['c', 'd'], { maxEntries: 3 });
  assert.deepEqual(bounded, ['b', 'c', 'd']);
});

test('the payload for one alert reads like a sentence, several are counted', () => {
  const one = buildWebhookPayload([{ severity: 'CRITICAL', title: 'الميزانية', message: 'توقفت' }], { nowMs: NOW });
  assert.match(one.text, /^\[CRITICAL\] الميزانية: توقفت$/);
  const many = buildWebhookPayload([
    { severity: 'CRITICAL', title: 'a', message: 'a' },
    { severity: 'WARNING', title: 'b', message: 'b' }
  ], { nowMs: NOW });
  assert.match(many.text, /2 call alerts \(1 high or critical\)/);
});

test('delivery is off by default and the numbers are clamped', () => {
  const config = resolveAlertDeliveryConfig({});
  assert.equal(config.webhookUrl, '');
  assert.equal(config.maxAgeHours, 24);
  const wild = resolveAlertDeliveryConfig({ ALERT_MAX_AGE_HOURS: '99999', ALERT_WEBHOOK_TIMEOUT_MS: '1' });
  assert.equal(wild.maxAgeHours, 24 * 7);
  assert.equal(wild.timeoutMs, 1000);
});
