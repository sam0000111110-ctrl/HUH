import fs from 'node:fs';
import path from 'node:path';
import { runMigrations } from './migrator.js';

function parseJsonCol(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'string') {
    try {
      return JSON.parse(val);
    } catch {
      return null;
    }
  }
  return val;
}

export class MemoryCallStore {
  constructor({ dataFile = '' } = {}) {
    this.dataFile = dataFile ? String(dataFile) : '';
    this.mode = this.dataFile ? 'json-file' : 'memory';
  }

  async init() {
    return { ok: true, mode: this.mode };
  }

  async loadState() {
    if (!this.dataFile) return null;
    try {
      if (fs.existsSync(this.dataFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.dataFile, 'utf8'));
        return parsed && typeof parsed === 'object' ? parsed : null;
      }
    } catch {
      return null;
    }
    return null;
  }

  persistSnapshot(engine) {
    if (!this.dataFile || !engine) return;
    try {
      const resolved = path.resolve(this.dataFile);
      const dir = path.dirname(resolved);
      fs.mkdirSync(dir, { recursive: true });
      const tmpFile = `${resolved}.${process.pid}.tmp`;
      fs.writeFileSync(tmpFile, JSON.stringify(engine.exportState(), null, 2), 'utf8');
      fs.renameSync(tmpFile, resolved);
    } catch {
      // non-fatal disk flush
    }
  }

  async saveConfig(_config, engine = null) {
    this.persistSnapshot(engine);
  }

  async upsertCall(_call, engine = null) {
    this.persistSnapshot(engine);
  }

  async appendCallLog(_entry, engine = null) {
    this.persistSnapshot(engine);
  }

  async upsertAlert(_alert, engine = null) {
    this.persistSnapshot(engine);
  }
}

export class PostgresCallStore {
  constructor({ pool, runSchemaMigrations = true, nowProvider = () => Date.now(), env = null } = {}) {
    if (!pool) {
      throw new Error('PostgresCallStore requires a pg Pool');
    }
    // The clock that stamps call_sessions.updated_at and that the month window is measured on.
    // The engine counts the month on its own clock, so the rows and the window have to agree
    // with it rather than with the database's NOW().
    this.now = nowProvider;
    this.mode = 'postgres';
    this.pool = pool;
    this.runSchemaMigrations = runSchemaMigrations;
    // How much of the call history boot loads, and how much of the month it reduces to counters.
    // See loadState: these are the knobs that keep a large month out of process memory.
    this.env = env || process.env;
    this._initPromise = null;
  }

  async init() {
    if (!this._initPromise) {
      this._initPromise = (async () => {
        if (this.runSchemaMigrations) {
          await runMigrations(this.pool);
        }
        return { ok: true, mode: this.mode };
      })();
    }
    return this._initPromise;
  }

  async loadState() {
    await this.init();
    // P5-07. Boot used to load every call of the current UTC month as a full JSON payload. The month
    // is not optional - the monthly budget stop and the per-user daily and monthly minute caps are
    // counted over these rows (callEngine._computeUsageStats), and reading only the newest 2,000 made
    // the caps silently stop biting after a restart - but holding a month of payloads in memory to
    // count minutes is what this splits in two:
    //
    //   * `calls` is what the engine acts on: live calls, anything touched in the last
    //     CALL_BOOT_WINDOW_HOURS, ended calls still retrying their billing, and the newest
    //     CALL_BOOT_HISTORY_LIMIT rows for history. Capped at CALL_BOOT_MAX_ROWS.
    //   * `usageRows` is the rest of the month reduced to the seven fields the caps read, so the
    //     governor still counts every call of the month while the payloads stay out of memory.
    const nowMs = this.now();
    const windowHours = Math.max(1, Number(this.env?.CALL_BOOT_WINDOW_HOURS || 48));
    const historyLimit = Math.max(0, Number(this.env?.CALL_BOOT_HISTORY_LIMIT || 2000));
    const maxRows = Math.max(1, Number(this.env?.CALL_BOOT_MAX_ROWS || 5000));
    const usageCap = Math.max(1, Number(this.env?.CALL_BOOT_USAGE_MAX_ROWS || 200000));
    const windowStartMs = nowMs - windowHours * 60 * 60 * 1000;

    const [cfgRes, sessRes, usageRes, alertRes, logRes] = await Promise.all([
      this.pool.query(`SELECT config_json FROM call_governance_config WHERE id = 1`),
      this.pool.query(
        `(SELECT payload_json, updated_at FROM call_sessions
            WHERE status NOT IN ('ENDED','REJECTED','MISSED','FAILED')
               OR updated_at >= to_timestamp($1::double precision/1000) AT TIME ZONE 'UTC'
               OR payload_json @> '{"endedBillingRetry":true}')
         UNION
         (SELECT payload_json, updated_at FROM call_sessions ORDER BY updated_at DESC LIMIT $2::int)
         ORDER BY updated_at DESC
         LIMIT $3::int`,
        [windowStartMs, historyLimit, maxRows]
      ),
      // The month, reduced to what the caps read. No payload, no names, no room: seven small columns
      // per call instead of a JSON document per call.
      this.pool.query(
        `SELECT call_id,
                payload_json->>'callerId' AS caller_id,
                payload_json->>'calleeId' AS callee_id,
                payload_json->>'callType' AS call_type,
                payload_json->>'status' AS status,
                payload_json->>'acceptedAt' AS accepted_at,
                payload_json->>'initiatedAt' AS initiated_at,
                payload_json->>'connectedDurationSeconds' AS duration_seconds,
                payload_json->>'estimatedCost' AS estimated_cost
           FROM call_sessions
          WHERE updated_at >= date_trunc('month', to_timestamp($1::double precision/1000) AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
            AND status IN ('ENDED','REJECTED','MISSED','FAILED')
          ORDER BY updated_at DESC
          LIMIT $2::int`,
        [nowMs, usageCap]
      ),
      this.pool.query(`SELECT payload_json FROM call_alerts ORDER BY created_at DESC LIMIT 200`),
      this.pool.query(`SELECT payload_json FROM call_completions ORDER BY logged_at DESC LIMIT 2000`)
    ]);

    const config = cfgRes.rowCount > 0 ? parseJsonCol(cfgRes.rows[0].config_json) : null;
    const calls = sessRes.rows.map((r) => parseJsonCol(r.payload_json)).filter(Boolean);
    const alerts = alertRes.rows.map((r) => parseJsonCol(r.payload_json)).filter(Boolean);
    const callLogs = logRes.rows.map((r) => parseJsonCol(r.payload_json)).filter(Boolean);

    // A call that is in `calls` must not also arrive as a usage row, or the caps would count it twice.
    const loadedIds = new Set(calls.map((c) => String(c.callId)));
    const usageRows = usageRes.rows
      .map((r) => ({
        callId: String(r.call_id),
        callerId: r.caller_id,
        calleeId: r.callee_id,
        callType: r.call_type,
        status: r.status,
        acceptedAt: r.accepted_at == null ? null : Number(r.accepted_at),
        initiatedAt: r.initiated_at == null ? null : Number(r.initiated_at),
        connectedDurationSeconds: Number(r.duration_seconds || 0),
        estimatedCost: Number(r.estimated_cost || 0)
      }))
      .filter((row) => !loadedIds.has(row.callId));

    return {
      config,
      calls,
      usageRows,
      // Visible on purpose: a month larger than the cap means the caps are counted over a slice, and
      // that has to be seen rather than discovered after a budget was overrun.
      usageTruncated: usageRes.rows.length >= usageCap,
      alerts,
      callLogs
    };
  }

  async saveConfig(config) {
    await this.init();
    await this.pool.query(
      `INSERT INTO call_governance_config (id, config_json, updated_at)
       VALUES (1, $1::jsonb, NOW())
       ON CONFLICT (id) DO UPDATE SET
         config_json = EXCLUDED.config_json,
         updated_at = NOW()`,
      [JSON.stringify(config)]
    );
  }

  async upsertCall(call) {
    if (!call?.callId) return;
    await this.init();
    await this.pool.query(
      `INSERT INTO call_sessions (call_id, room_name, caller_id, callee_id, call_type, status, payload_json, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, to_timestamp($8::double precision/1000))
       ON CONFLICT (call_id) DO UPDATE SET
         status = EXCLUDED.status,
         payload_json = EXCLUDED.payload_json,
         updated_at = to_timestamp($8::double precision/1000)`,
      [
        call.callId,
        call.roomName,
        call.callerId,
        call.calleeId,
        call.callType,
        call.status,
        JSON.stringify(call),
        this.now()
      ]
    );
  }

  async appendCallLog(entry) {
    if (!entry?.callId) return;
    await this.init();
    await this.pool.query(
      `INSERT INTO call_completions (call_id, status, call_type, caller_id, callee_id, payload_json, logged_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
       ON CONFLICT (call_id) DO NOTHING`,
      [
        entry.callId,
        entry.status,
        entry.callType,
        entry.callerId,
        entry.calleeId,
        JSON.stringify(entry),
        Number(entry.loggedAt || Date.now())
      ]
    );
  }

  async upsertAlert(alert) {
    if (!alert?.id) return;
    await this.init();
    await this.pool.query(
      `INSERT INTO call_alerts (alert_id, dedup_key, payload_json)
       VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (alert_id) DO UPDATE SET payload_json = EXCLUDED.payload_json`,
      [alert.id, alert.dedupKey || null, JSON.stringify(alert)]
    );
  }
}
