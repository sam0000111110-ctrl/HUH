// Delivers the call alerts that already exist, and nothing more.
//
// Both alert sources (the call engine and the telemetry summary) compute, store and expose; nothing
// tells anybody. This module turns them into one payload and posts it to a webhook the owner
// configures. It never decides what an alert means and never invents one: the rules live in
// callEngine.js and callTelemetry.js, and docs/call-reliability/ALERTS.md says what each means.
//
// Delivery is off until ALERT_WEBHOOK_URL is set. With it unset the job says so and sends nothing,
// which is the honest state rather than a job that looks healthy because it never ran.
//
// An alert is sent once. The seen-set is a JSON file (ALERT_STATE_FILE) because the job runs as a
// separate process: one alert that keeps firing must not page the owner every fifteen minutes, and
// a process restart must not replay the last week.

export const TELEMETRY_DEDUPE_BUCKET_MS = 60 * 60 * 1000;
export const MAX_SEEN_ENTRIES = 500;

function num(raw, def, min, max) {
  const n = Number.parseInt(String(raw ?? '').trim(), 10);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

/** Where alerts go and how long the job waits. Empty webhook means delivery is off. */
export function resolveAlertDeliveryConfig(env = process.env) {
  return {
    webhookUrl: String(env.ALERT_WEBHOOK_URL || '').trim(),
    stateFile: String(env.ALERT_STATE_FILE || 'alert-state.json').trim(),
    timeoutMs: num(env.ALERT_WEBHOOK_TIMEOUT_MS, 10_000, 1_000, 60_000),
    maxAgeHours: num(env.ALERT_MAX_AGE_HOURS, 24, 1, 24 * 7),
    telemetryHours: num(env.ALERT_TELEMETRY_HOURS, 24, 1, 24 * 7)
  };
}

/**
 * One shape for both sources, with a key that means "this incident".
 *
 * The engine already deduplicates by `dedupKey`, so that is the identity of the incident. Telemetry
 * alerts are recomputed on every read and carry no identity, so they are bucketed by the hour: a
 * poor-rate alert that persists pages once an hour, not once per poll.
 */
export function normalizeAlerts({ monitoring = null, telemetry = null, nowMs = Date.now() } = {}) {
  const out = [];
  const engineAlerts = Array.isArray(monitoring?.alerts) ? monitoring.alerts : [];
  for (const a of engineAlerts) {
    if (!a || !a.code) continue;
    if (a.acknowledged === true) continue;
    out.push({
      key: `engine:${a.dedupKey || a.id || a.code}`,
      source: 'call_engine',
      code: String(a.code),
      severity: String(a.severity || 'warning').toUpperCase(),
      title: String(a.title || a.code),
      message: String(a.message || ''),
      raisedAtMs: Number(a.createdAt) || null
    });
  }
  const telemetryAlerts = Array.isArray(telemetry?.alerts) ? telemetry.alerts : [];
  const bucket = Math.floor(nowMs / TELEMETRY_DEDUPE_BUCKET_MS);
  for (const a of telemetryAlerts) {
    if (!a || !a.code) continue;
    out.push({
      key: `telemetry:${a.code}:${bucket}`,
      source: 'call_telemetry',
      code: String(a.code),
      severity: String(a.severity || 'warning').toUpperCase(),
      title: String(a.code),
      message: String(a.message || ''),
      raisedAtMs: Number(telemetry?.generatedAtMs) || nowMs
    });
  }
  return out;
}

/** Alerts that were never sent, and are still recent enough to be worth sending. */
export function selectUnsent(alerts, seen, { maxAgeMs = 24 * 3_600_000, nowMs = Date.now() } = {}) {
  const known = seen instanceof Set ? seen : new Set(Array.isArray(seen) ? seen : []);
  return (Array.isArray(alerts) ? alerts : []).filter((a) => {
    if (!a || !a.key || known.has(a.key)) return false;
    if (!a.raisedAtMs) return true;
    return nowMs - a.raisedAtMs <= maxAgeMs;
  });
}

/** The body posted to the webhook. One message, the newest alerts, and what they are. */
export function buildWebhookPayload(alerts, { nowMs = Date.now() } = {}) {
  const list = Array.isArray(alerts) ? alerts : [];
  const critical = list.filter((a) => a.severity === 'CRITICAL' || a.severity === 'HIGH');
  return {
    text: list.length === 1
      ? `[${list[0].severity}] ${list[0].title}: ${list[0].message}`
      : `${list.length} call alerts (${critical.length} high or critical)`,
    sentAtMs: nowMs,
    alerts: list.map((a) => ({
      key: a.key,
      source: a.source,
      code: a.code,
      severity: a.severity,
      title: a.title,
      message: a.message,
      raisedAtMs: a.raisedAtMs
    }))
  };
}

/**
 * Posts the payload once. Never throws: a delivery failure is reported, and the alerts stay unsent
 * so the next run tries again.
 */
export async function deliverAlerts({
  alerts,
  webhookUrl,
  fetchImpl = globalThis.fetch,
  timeoutMs = 10_000,
  nowMs = Date.now()
} = {}) {
  const list = Array.isArray(alerts) ? alerts : [];
  const url = String(webhookUrl || '').trim();
  if (!url) return { ok: false, configured: false, sent: 0, reason: 'NOT_CONFIGURED' };
  if (list.length === 0) return { ok: true, configured: true, sent: 0, reason: 'NOTHING_NEW' };
  if (typeof fetchImpl !== 'function') return { ok: false, configured: true, sent: 0, reason: 'NO_FETCH' };
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildWebhookPayload(list, { nowMs })),
      signal: controller ? controller.signal : undefined
    });
    if (!res || !res.ok) {
      return { ok: false, configured: true, sent: 0, reason: `HTTP_${res ? res.status : 'NO_RESPONSE'}` };
    }
    return { ok: true, configured: true, sent: list.length, reason: 'SENT' };
  } catch (err) {
    return { ok: false, configured: true, sent: 0, reason: String(err?.name === 'AbortError' ? 'TIMEOUT' : err?.message || 'FETCH_FAILED') };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The seen-set as it is stored on disk. Missing or corrupt state means "nothing seen yet". */
export function parseSeenState(text) {
  if (!text) return [];
  try {
    const parsed = JSON.parse(text);
    const keys = Array.isArray(parsed?.keys) ? parsed.keys : [];
    return keys.filter((k) => typeof k === 'string' && k.length > 0);
  } catch {
    return [];
  }
}

/** Keeps the newest keys, so the file cannot grow without bound. */
export function nextSeenState(seen, newKeys, { maxEntries = MAX_SEEN_ENTRIES } = {}) {
  const merged = [...(Array.isArray(seen) ? seen : []), ...(Array.isArray(newKeys) ? newKeys : [])];
  const unique = [];
  const set = new Set();
  for (let i = merged.length - 1; i >= 0 && unique.length < maxEntries; i -= 1) {
    const key = merged[i];
    if (!key || set.has(key)) continue;
    set.add(key);
    unique.push(key);
  }
  return unique.reverse();
}
