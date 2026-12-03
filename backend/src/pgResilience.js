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

export function isRetryablePgError(err) {
  const code = String(err?.code || '');
  return RETRYABLE_PG_CODES.has(code);
}

export function buildPoolConfig(env = process.env) {
  const max = Math.max(1, Number(env.PG_POOL_MAX || 20));
  const statementTimeoutMs = Math.max(0, Number(env.PG_STATEMENT_TIMEOUT_MS || 5000));
  const lockTimeoutMs = Math.max(0, Number(env.PG_LOCK_TIMEOUT_MS || 2000));
  const idleInTxTimeoutMs = Math.max(0, Number(env.PG_IDLE_IN_TX_TIMEOUT_MS || 10000));
  const serverOptions = [
    statementTimeoutMs > 0 ? `-c statement_timeout=${statementTimeoutMs}` : null,
    lockTimeoutMs > 0 ? `-c lock_timeout=${lockTimeoutMs}` : null,
    idleInTxTimeoutMs > 0 ? `-c idle_in_transaction_session_timeout=${idleInTxTimeoutMs}` : null
  ]
    .filter(Boolean)
    .join(' ');

  return {
    max,
    idleTimeoutMillis: Math.max(0, Number(env.PG_IDLE_TIMEOUT_MS || 10000)),
    connectionTimeoutMillis: Math.max(0, Number(env.PG_CONNECT_TIMEOUT_MS || 5000)),
    application_name: String(env.PG_APP_NAME || 'huh-backend'),
    ...(serverOptions ? { options: serverOptions } : {})
  };
}

export async function withPgRetry(fn, { retries = 2, delayMs = 25, onRetry = null } = {}) {
  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= retries || !isRetryablePgError(err)) throw err;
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
