// One pass of call-alert delivery: read the two admin endpoints, keep what nobody has seen, post it.
//
// Run it from cron or a scheduler:
//   HUH_BASE_URL=https://api.example HUH_ADMIN_TOKEN=... ALERT_WEBHOOK_URL=... ALERT_STATE_FILE=/data/alert-state.json \
//     node backend/scripts/alerts.mjs
//
// --dry-run prints the payload and sends nothing, which is how to check the rules fire before wiring
// a channel. Exit code 1 means the pass failed (unreachable server, refused webhook) and the alerts
// stay unsent for the next run.
import { readFileSync, writeFileSync } from 'node:fs';
import {
  resolveAlertDeliveryConfig,
  normalizeAlerts,
  selectUnsent,
  deliverAlerts,
  parseSeenState,
  nextSeenState,
  buildWebhookPayload
} from '../src/alertDelivery.js';

const dryRun = process.argv.includes('--dry-run');

function env(name) {
  return String(process.env[name] || '').trim();
}

async function getJson(url, token) {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.json();
}

async function main() {
  const config = resolveAlertDeliveryConfig(process.env);
  const base = env('HUH_BASE_URL').replace(/\/+$/, '');
  const token = env('HUH_ADMIN_TOKEN');
  if (!base || !token) {
    console.error('[alerts] HUH_BASE_URL and HUH_ADMIN_TOKEN are required');
    process.exitCode = 1;
    return;
  }

  const monitoring = await getJson(`${base}/api/admin/calls/monitoring`, token);
  const telemetry = await getJson(`${base}/api/admin/call-telemetry/summary?hours=${config.telemetryHours}`, token);

  const nowMs = Date.now();
  const alerts = normalizeAlerts({ monitoring, telemetry, nowMs });
  let seen = [];
  try {
    seen = parseSeenState(readFileSync(config.stateFile, 'utf8'));
  } catch {
    // No state file yet: nothing has been sent.
  }
  const fresh = selectUnsent(alerts, seen, { maxAgeMs: config.maxAgeHours * 3_600_000, nowMs });

  if (dryRun) {
    console.log(JSON.stringify({ dryRun: true, alerts: fresh.length, payload: buildWebhookPayload(fresh, { nowMs }) }, null, 2));
    return;
  }

  const result = await deliverAlerts({
    alerts: fresh,
    webhookUrl: config.webhookUrl,
    timeoutMs: config.timeoutMs,
    nowMs
  });

  if (result.ok && result.sent > 0) {
    try {
      writeFileSync(config.stateFile, JSON.stringify({ keys: nextSeenState(seen, fresh.map((a) => a.key)) }, null, 2));
    } catch (err) {
      // Sending again next run is the lesser problem; say so rather than pretend it worked.
      console.error(`[alerts] could not write ${config.stateFile}: ${err.message}`);
      process.exitCode = 1;
    }
  }

  console.log(JSON.stringify({ alerts: alerts.length, fresh: fresh.length, ...result }, null, 2));
  if (!result.ok && result.configured) process.exitCode = 1;
}

main().catch((err) => {
  console.error('[alerts] Failed:', err.message);
  process.exit(1);
});
