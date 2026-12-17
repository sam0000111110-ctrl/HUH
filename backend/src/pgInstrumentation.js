/**
 * What the connection pool is doing, in metrics and in the log.
 *
 * The pool's numbers were documented (`docs/POSTGRES_POOL.md`) and unmeasured. When the 50-concurrent
 * load run produced collateral 500s on wallet-summary, badges-me and gifts-feed while the leaderboard
 * saturated the database, there was no way to answer the one question that decides what to do about
 * it: were those requests waiting for a free connection (the pool is the bottleneck, and the fix is
 * the pool or the isolation), or were they running a query that hit the 5 s statement timeout (the
 * database is the bottleneck, and a bigger pool makes it worse)? The answer changes the fix, and
 * nothing recorded it.
 *
 * This wraps a pool so the answer is recorded: how long a statement waited before it started, how long
 * it then took, how many connections were idle or queued, and a counter when a request gave up waiting
 * for one. Every slow statement is logged with the request id it belongs to, which is the link from an
 * HTTP request to the query that timed out.
 *
 * Off unless `PG_INSTRUMENTATION_ENABLED` is true: with the flag off `instrumentPool` returns the pool
 * it was given, untouched, so the flag-off path is the old one rather than a new one that happens to
 * behave the same.
 */
import { currentRequestId } from './requestContext.js';

const SQL_OP = /^\s*(?:--[^\n]*\n\s*)*\(?\s*(select|insert|update|delete|with|begin|commit|rollback|set|create|alter|drop|truncate|grant|revoke|analyze|vacuum|explain|copy|lock|savepoint|release|rollback)/i;

/** The statement's verb, for a label whose cardinality is bounded. */
export function sqlOperation(text) {
  const sql = typeof text === 'string' ? text : String(text?.text || '');
  const match = SQL_OP.exec(sql);
  return match ? match[1].toLowerCase() : 'other';
}

/** A short, single-line form of the statement for a log line: enough to find it, not a data dump. */
export function sqlHead(text, limit = 180) {
  const sql = typeof text === 'string' ? text : String(text?.text || '');
  return sql.replace(/\s+/g, ' ').trim().slice(0, limit);
}

export function resolvePgInstrumentationConfig(env = process.env) {
  const flag = String(env?.PG_INSTRUMENTATION_ENABLED ?? '').trim().toLowerCase();
  const rawSlow = Number(env?.PG_SLOW_QUERY_MS);
  return {
    enabled: flag === 'true' || flag === '1',
    slowQueryMs: Number.isFinite(rawSlow) && rawSlow > 0 ? Math.round(rawSlow) : 1000
  };
}

function poolCounts(pool) {
  return {
    total: Number(pool?.totalCount || 0),
    idle: Number(pool?.idleCount || 0),
    waiting: Number(pool?.waitingCount || 0)
  };
}

function recordPoolGauges(metrics, pool) {
  const counts = poolCounts(pool);
  metrics.gauge('pg_pool_connections', counts.total, { state: 'total' });
  metrics.gauge('pg_pool_connections', counts.idle, { state: 'idle' });
  metrics.gauge('pg_pool_connections', counts.waiting, { state: 'waiting' });
}

/**
 * Wrap one statement call. `run` performs it and returns a promise; the wrapper measures, records and
 * logs, and never swallows or rewrites the error the caller would have seen.
 */
function measured({ metrics, logger, slowQueryMs, run, text, startedAt }) {
  const op = sqlOperation(text);
  const startedNs = process.hrtime.bigint();
  return Promise.resolve()
    .then(run)
    .then(
      (result) => {
        const ms = Number(process.hrtime.bigint() - startedNs) / 1e6;
        metrics.observe('pg_query_duration_ms', ms, { op });
        if (ms >= slowQueryMs) {
          metrics.inc('pg_slow_query_total', { op });
          logger.warn('pg_slow_query', {
            requestId: currentRequestId() || undefined,
            op,
            ms: Math.round(ms),
            waitedMs: startedAt ? Math.round(Number(process.hrtime.bigint() - startedAt) / 1e6) : undefined,
            sql: sqlHead(text)
          });
        }
        return result;
      },
      (error) => {
        const ms = Number(process.hrtime.bigint() - startedNs) / 1e6;
        const sqlstate = String(error?.code || 'unknown');
        metrics.observe('pg_query_duration_ms', ms, { op });
        // 57014 is the statement timeout, 570P02/55P03 a lock timeout, 53300 too many connections:
        // the codes that separate "the database was busy" from "the request was wrong".
        metrics.inc('pg_query_errors_total', { op, sqlstate });
        if (sqlstate === '53300' || /timeout exceeded when trying to connect|too many clients/i.test(String(error?.message || ''))) {
          metrics.inc('pg_pool_acquire_timeout_total');
        }
        logger.warn('pg_query_failed', {
          requestId: currentRequestId() || undefined,
          op,
          sqlstate,
          ms: Math.round(ms),
          waitedMs: startedAt ? Math.round(Number(process.hrtime.bigint() - startedAt) / 1e6) : undefined,
          sql: sqlHead(text),
          error: String(error?.message || error).slice(0, 200)
        });
        throw error;
      }
    );
}

/**
 * Wrap a pool in place. Returns the same object, so callers that hold a reference keep working.
 *
 * `pool.query` and `client.query` are both wrapped: the store runs plain reads through the pool and
 * everything transactional through a checked-out client, and a slow statement is a slow statement in
 * either. `connect()` is timed from the call to the moment a client comes back, which is the wait the
 * pool is responsible for.
 */
export function instrumentPool(pool, { metrics, logger, env = process.env } = {}) {
  const config = resolvePgInstrumentationConfig(env);
  if (!config.enabled || !pool || !metrics || !logger) return pool;

  const wrapQuery = (target) => {
    const original = target.query.bind(target);
    target.query = (...args) => {
      const text = typeof args[0] === 'string' ? args[0] : args[0];
      // The callback form returns undefined; measuring a callback call would need a wrapper the store
      // does not use, so it is passed through untouched rather than half-instrumented.
      if (typeof args[args.length - 1] === 'function') return original(...args);
      recordPoolGauges(metrics, pool);
      const result = measured({
        metrics,
        logger,
        slowQueryMs: config.slowQueryMs,
        run: () => original(...args),
        text,
        startedAt: process.hrtime.bigint()
      });
      result.finally(() => recordPoolGauges(metrics, pool)).catch(() => {});
      return result;
    };
  };

  const originalConnect = pool.connect.bind(pool);
  pool.connect = (...args) => {
    if (typeof args[args.length - 1] === 'function') return originalConnect(...args);
    const startedAt = process.hrtime.bigint();
    recordPoolGauges(metrics, pool);
    const pending = originalConnect(...args);
    if (pending && typeof pending.then === 'function') {
      return pending.then(
        (client) => {
          const waitMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
          metrics.observe('pg_pool_acquire_duration_ms', waitMs);
          if (!client.__huhInstrumented) {
            wrapQuery(client);
            client.__huhInstrumented = true;
          }
          recordPoolGauges(metrics, pool);
          return client;
        },
        (error) => {
          const waitMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
          metrics.observe('pg_pool_acquire_duration_ms', waitMs);
          metrics.inc('pg_pool_acquire_timeout_total');
          logger.warn('pg_pool_acquire_failed', {
            requestId: currentRequestId() || undefined,
            waitedMs: Math.round(waitMs),
            error: String(error?.message || error).slice(0, 200)
          });
          recordPoolGauges(metrics, pool);
          throw error;
        }
      );
    }
    return pending;
  };

  wrapQuery(pool);
  return pool;
}
