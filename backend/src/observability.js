/**
 * Structured logs and Prometheus metrics.
 *
 * Before this, the whole backend wrote nine plain console lines: no request log,
 * no request id, no latency, no counters. An incident at 3am was invisible.
 *
 * Logs are one JSON object per line so any log shipper can parse them, and every
 * field whose name looks sensitive is redacted before it is written. Metrics are
 * exposed as Prometheus text on /metrics, guarded by METRICS_TOKEN when set.
 */

import { currentRequestId } from './requestContext.js';

const SENSITIVE_KEY = /(authorization|token|secret|password|passwd|api[-_]?key|apikey|cookie|email|phone|msisdn|iban|card)/i;
const REDACTED = '[redacted]';
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

export function resolveLogLevel(env = process.env) {
  const raw = String(env.LOG_LEVEL || '').trim().toLowerCase();
  if (raw in LEVELS) return raw;
  return env.NODE_ENV === 'production' ? 'info' : 'debug';
}

export function redactValue(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 4) return '[depth-limit]';
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => redactValue(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      out[key] = SENSITIVE_KEY.test(key) ? REDACTED : redactValue(val, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string' && value.length > 512) return `${value.slice(0, 64)}...[truncated ${value.length}]`;
  return value;
}

export function createLogger({ env = process.env, now = () => new Date(), sink = console } = {}) {
  const threshold = LEVELS[resolveLogLevel(env)] ?? LEVELS.info;

  function emit(level, message, fields = {}) {
    if ((LEVELS[level] ?? LEVELS.info) < threshold) return;
    const line = { ts: now().toISOString(), level, msg: String(message) };
    if (fields && typeof fields === 'object') Object.assign(line, redactValue(fields));
    const requestId = currentRequestId();
    if (requestId && line.requestId === undefined) line.requestId = requestId;
    const text = JSON.stringify(line);
    if (level === 'error') sink.error(text);
    else if (level === 'warn') sink.warn(text);
    else sink.log(text);
  }

  return {
    level: resolveLogLevel(env),
    debug: (msg, fields) => emit('debug', msg, fields),
    info: (msg, fields) => emit('info', msg, fields),
    warn: (msg, fields) => emit('warn', msg, fields),
    error: (msg, fields) => emit('error', msg, fields)
  };
}

const DEFAULT_BUCKETS_MS = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000];

function labelKey(labels) {
  const entries = Object.entries(labels || {}).filter(([, v]) => v !== undefined && v !== null);
  if (entries.length === 0) return '';
  return entries
    .map(([k, v]) => `${k}="${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
    .join(',');
}

function escapeName(name) {
  return String(name).replace(/[^a-zA-Z0-9_:]/g, '_');
}

export function createMetrics({ buckets = DEFAULT_BUCKETS_MS } = {}) {
  const counters = new Map();
  const histograms = new Map();
  const gauges = new Map();
  const helpers = new Map();

  function inc(name, labels = {}, by = 1) {
    const key = `${escapeName(name)}|${labelKey(labels)}`;
    const entry = counters.get(key) || { name: escapeName(name), labels: labelKey(labels), value: 0 };
    entry.value += by;
    counters.set(key, entry);
  }

  function observe(name, value, labels = {}) {
    const safeName = escapeName(name);
    const lk = labelKey(labels);
    const key = `${safeName}|${lk}`;
    let entry = histograms.get(key);
    if (!entry) {
      entry = { name: safeName, labels: lk, buckets: buckets.map((b) => ({ le: b, count: 0 })), sum: 0, count: 0 };
      histograms.set(key, entry);
    }
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return;
    entry.sum += numeric;
    entry.count += 1;
    for (const bucket of entry.buckets) {
      if (numeric <= bucket.le) bucket.count += 1;
    }
  }

  /** A level that goes up and down (pool connections, queue depth). Last write wins per label set. */
  function gauge(name, value, labels = {}) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return;
    const safeName = escapeName(name);
    gauges.set(`${safeName}|${labelKey(labels)}`, { name: safeName, labels: labelKey(labels), value: numeric });
  }

  function render() {
    const lines = [];
    const emitted = new Set();
    for (const entry of counters.values()) {
      if (!emitted.has(`c:${entry.name}`)) {
        lines.push(`# TYPE ${entry.name} counter`);
        emitted.add(`c:${entry.name}`);
      }
      lines.push(`${entry.name}${entry.labels ? `{${entry.labels}}` : ''} ${entry.value}`);
    }
    for (const entry of histograms.values()) {
      if (!emitted.has(`h:${entry.name}`)) {
        lines.push(`# TYPE ${entry.name} histogram`);
        emitted.add(`h:${entry.name}`);
      }
      for (const bucket of entry.buckets) {
        const labels = entry.labels ? `${entry.labels},le="${bucket.le}"` : `le="${bucket.le}"`;
        lines.push(`${entry.name}_bucket{${labels}} ${bucket.count}`);
      }
      const infLabels = entry.labels ? `${entry.labels},le="+Inf"` : 'le="+Inf"';
      lines.push(`${entry.name}_bucket{${infLabels}} ${entry.count}`);
      lines.push(`${entry.name}_sum${entry.labels ? `{${entry.labels}}` : ''} ${Number(entry.sum.toFixed(3))}`);
      lines.push(`${entry.name}_count${entry.labels ? `{${entry.labels}}` : ''} ${entry.count}`);
    }
    for (const entry of gauges.values()) {
      if (!emitted.has(`g:${entry.name}`)) {
        lines.push(`# TYPE ${entry.name} gauge`);
        emitted.add(`g:${entry.name}`);
      }
      lines.push(`${entry.name}${entry.labels ? `{${entry.labels}}` : ''} ${entry.value}`);
    }
    return `${lines.join('\n')}\n`;
  }

  return {
    inc,
    observe,
    gauge,
    render,
    /** Idempotent counter handle so call sites stay short. */
    counter(name, labels = {}) {
      const key = `${escapeName(name)}|${labelKey(labels)}`;
      if (!helpers.has(key)) helpers.set(key, (by = 1) => inc(name, labels, by));
      return helpers.get(key);
    }
  };
}

/** /metrics is open on non-production, otherwise it needs METRICS_TOKEN. */
export function isMetricsAuthorized(env = process.env, headers = {}) {
  const token = String(env.METRICS_TOKEN || '').trim();
  if (token) {
    const provided = String(headers['x-metrics-token'] || '').trim();
    return provided.length > 0 && provided === token;
  }
  return env.NODE_ENV !== 'production' || String(env.METRICS_PUBLIC || '') === 'true';
}

/** Collapse ids in a path so metrics keep a small label set. */
export function routeLabel(pathname) {
  const path = String(pathname || '/').split('?')[0];
  const parts = path.split('/').filter(Boolean).slice(0, 4);
  return `/${parts.map((part) => (/^[A-Za-z0-9_-]{16,}$|^\d+$/.test(part) ? ':id' : part)).join('/')}`;
}
