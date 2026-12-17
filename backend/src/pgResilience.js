/**
 * Postgres pool configuration and retry policy, shared by the API pool and the ledger.
 *
 * Unset pool limits are how a small managed instance dies: an unbounded pool opens
 * connections until the server refuses them, and a query with no statement timeout pins a
 * connection forever. Every value here is overridable from the environment.
 */

const RETRYABLE_PG_CODES = new Set([
  '40P01', // deadlock_detected
  '40001', // serialization_failure
  '57P01', // admin_shutdown (the server is restarting; the next attempt lands on a live one)
]);

/**
 * A lock timeout, retried only when a caller asks for it.
 *
 * `55P03` is `lock_not_available`: the statement waited `lock_timeout` (2 s) for a row another
 * transaction held and gave up. The transaction has rolled back cleanly at that point, so the whole
 * body can run again, and with the caller's idempotency key a second attempt either charges once or is
 * answered as a duplicate of one that already committed.
 *
 * It is not in the default set because a retry does not remove the contention that caused it: under
 * sustained load each failed attempt has already held locks for two seconds, so retrying adds work to a
 * database that was already too busy and the user waits four seconds instead of two. As a shock
 * absorber for a rare lock timeout it turns a visible failure into a slower success; as a way to raise
 * the ceiling it does nothing. `57014` (statement timeout) is deliberately never in this set: the
 * statement was too slow, and a retry doubles the load to be told the same thing again.
 */
const LOCK_TIMEOUT_PG_CODE = '55P03';

export function isRetryablePgError(err, { retryLockTimeouts = false } = {}) {
  const code = String(err?.code || '');
  if (RETRYABLE_PG_CODES.has(code)) return true;
  return retryLockTimeouts && code === LOCK_TIMEOUT_PG_CODE;
}

/**
 * One integer from the environment, or the documented default when the value is missing, empty or
 * not a number. `Math.max(1, Number('oops'))` is NaN, and a NaN pool size is not a pool size: it
 * reached pg as `max: NaN`, which is the kind of setting that fails at the worst moment rather than
 * at boot. The sizing guidance for these values is docs/POSTGRES_POOL.md.
 */
function envIntOr(env, name, fallback, minimum = 0) {
  const raw = env?.[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(minimum, Math.round(parsed));
}

export function buildPoolConfig(env = process.env) {
  const max = envIntOr(env, 'PG_POOL_MAX', 20, 1);
  const statementTimeoutMs = envIntOr(env, 'PG_STATEMENT_TIMEOUT_MS', 5000, 0);
  const lockTimeoutMs = envIntOr(env, 'PG_LOCK_TIMEOUT_MS', 2000, 0);
  const idleInTxTimeoutMs = envIntOr(env, 'PG_IDLE_IN_TX_TIMEOUT_MS', 10000, 0);
  const serverOptions = [
    statementTimeoutMs > 0 ? `-c statement_timeout=${statementTimeoutMs}` : null,
    lockTimeoutMs > 0 ? `-c lock_timeout=${lockTimeoutMs}` : null,
    idleInTxTimeoutMs > 0 ? `-c idle_in_transaction_session_timeout=${idleInTxTimeoutMs}` : null
  ]
    .filter(Boolean)
    .join(' ');

  return {
    max,
    idleTimeoutMillis: envIntOr(env, 'PG_IDLE_TIMEOUT_MS', 10000, 0),
    connectionTimeoutMillis: envIntOr(env, 'PG_CONNECT_TIMEOUT_MS', 5000, 0),
    application_name: String(env.PG_APP_NAME || 'huh-backend'),
    ...(serverOptions ? { options: serverOptions } : {})
  };
}

/**
 * The migration job's pool.
 *
 * Same rules as the server's, with two differences that matter for a job that runs beside a live
 * server: it is capped at `PG_MIGRATE_POOL_MAX` (default 4) so it cannot take a server's worth of
 * connections while it runs, and it always has a connect timeout. A migration that waits for ever for
 * a connection holds the deploy open with no error to show for it: `pg` treats a falsy
 * `connectionTimeoutMillis` as no timeout at all, so inheriting `PG_CONNECT_TIMEOUT_MS=0` here would
 * turn a busy database into a hung deploy.
 */
export function buildMigratePoolConfig(env = process.env) {
  const base = buildPoolConfig(env);
  return {
    ...base,
    max: envIntOr(env, 'PG_MIGRATE_POOL_MAX', 4, 1),
    connectionTimeoutMillis: base.connectionTimeoutMillis > 0 ? base.connectionTimeoutMillis : 5000,
    application_name: `${base.application_name}-migrate`
  };
}

export async function withPgRetry(fn, { retries = 2, delayMs = 25, onRetry = null, retryLockTimeouts = false } = {}) {
  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= retries || !isRetryablePgError(err, { retryLockTimeouts })) throw err;
      attempt += 1;
      if (onRetry) {
        try {
          onRetry(err, attempt);
        } catch {
          // A logging callback must never mask the real failure.
        }
      }
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs * attempt));
      }
    }
  }
}
