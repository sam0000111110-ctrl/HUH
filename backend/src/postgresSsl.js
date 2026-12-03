/**
 * Postgres TLS settings, shared by the API pool and the ledger pool.
 *
 * `rejectUnauthorized: false` accepts any certificate, which turns TLS into encryption
 * without authentication: anyone able to intercept the connection can present their own
 * certificate and read every wallet write. So the default is strict:
 *
 * - PG_SSL_CA (PEM, or base64 of it) pins the CA the provider gave you, for a provider
 *   that uses a private CA (RDS, Azure, a self-signed proxy).
 * - PG_SSL_REJECT_UNAUTHORIZED=false is an explicit, loud opt-out for the rare host that
 *   cannot be verified yet. It logs a warning at startup and is refused in production
 *   unless PG_SSL_ALLOW_INSECURE=true is also set, so it cannot be switched on by accident.
 * - Otherwise the system trust store is used.
 */
export function decodePem(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  if (raw.includes('-----BEGIN')) {
    return raw.replace(/\\n/g, '\n');
  }
  try {
    const decoded = Buffer.from(raw, 'base64').toString('utf8');
    return decoded.includes('-----BEGIN') ? decoded : null;
  } catch {
    return null;
  }
}

export function buildPostgresSsl(env = process.env) {
  if (String(env.PG_SSL || '').toLowerCase() !== 'true') return undefined;
  const ca = decodePem(env.PG_SSL_CA);
  const insecureOptOut = String(env.PG_SSL_REJECT_UNAUTHORIZED || '').toLowerCase() === 'false';
  const insecureAllowed =
    !insecureOptOut ||
    String(env.PG_SSL_ALLOW_INSECURE || '').toLowerCase() === 'true' ||
    env.NODE_ENV !== 'production';
  if (insecureOptOut && !insecureAllowed) {
    // Production with an explicit opt-out that was not confirmed: verify anyway.
    return ca ? { ca, rejectUnauthorized: true } : { rejectUnauthorized: true };
  }
  if (insecureOptOut) {
    return ca ? { ca, rejectUnauthorized: false } : { rejectUnauthorized: false };
  }
  return ca ? { ca, rejectUnauthorized: true } : { rejectUnauthorized: true };
}

/** Startup warning text, or null when the connection is verified. */
export function postgresSslWarning(env = process.env) {
  const ssl = buildPostgresSsl(env);
  if (!ssl) return null;
  if (ssl.rejectUnauthorized !== false) return null;
  return 'PG_SSL_REJECT_UNAUTHORIZED=false: the Postgres certificate is not verified. Set PG_SSL_CA to pin the provider CA.';
}
