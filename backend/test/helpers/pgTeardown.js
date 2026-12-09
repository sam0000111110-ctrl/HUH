// Dropping a database that a pool has just been ended on is a race, and it surfaced as an
// uncaughtException rather than a failed test.
//
// pool.end() resolves when the clients are closed on this side. The server has not necessarily
// reaped their backends yet: a probe straight after end() on a real Postgres still shows the
// backend registered as idle, last query COMMIT. `DROP DATABASE ... WITH (FORCE)` then terminates
// that backend, the FATAL comes back on the client's socket, and because the pool is already
// closed nothing handles it - so node reports it as an uncaughtException on whichever test happens
// to be running. Locally that was 16 of 25 runs of ensureUserEmailPreserved.test.js.
//
// So: give the backends a bounded moment to disappear, drop only once they are gone, and if any
// connection error or leftover backend does happen, fail the test with it instead of letting it
// escape.

const NAME_RE = /^[a-z0-9_]+$/i;

export async function closePoolAndDropDatabase({ admin, pool, name, timeoutMs = 5000 }) {
  if (!NAME_RE.test(String(name || ''))) throw new Error(`refusing to drop unexpected database name: ${name}`);
  const problems = [];

  if (pool) {
    pool.on('error', (err) => problems.push(err));
    await pool.end().catch((err) => problems.push(err));
  }

  const deadline = Date.now() + timeoutMs;
  let remaining = -1;
  while (Date.now() < deadline) {
    const res = await admin.query('SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1', [name]);
    remaining = res.rows[0].n;
    if (remaining === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  if (remaining > 0) {
    problems.push(new Error(`${remaining} backend(s) still connected to ${name} after pool.end()`));
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  } else {
    await admin.query(`DROP DATABASE IF EXISTS ${name}`);
  }

  if (problems.length) {
    throw new Error(`database teardown for ${name} failed: ${problems.map((e) => e.message).join('; ')}`);
  }
}
