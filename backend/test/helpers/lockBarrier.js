// Wait until a replace is visibly blocked behind the transaction a test is holding, instead of
// sleeping a fixed number of milliseconds and hoping that was long enough.
//
// Why the sleep was load-bearing: the commit that follows has to happen after the replace's DELETE
// has reached the server. If it lands first, the held rows are committed, the DELETE finds ordinary
// committed rows to delete, and the test goes green with the LOCK line removed - a green that says
// nothing about the lock. 200 ms is enough on an idle machine and is not a guarantee on a loaded
// runner, so the ordering is read from the server now instead of assumed: the replace shows up in
// pg_stat_activity as a backend waiting on a lock in this database. In practice that wait is the
// table lock it takes (wait_event 'relation') or the row it is stuck behind (wait_event
// 'transactionid'), and either one means the statement has been issued and cannot make progress
// until the test commits. The predicate is deliberately wider than those two names: it accepts any
// Lock wait on a query that names the table, because narrowing it to 'relation' and 'transactionid'
// would turn a 'tuple' wait into a 15 s timeout, and a non-lock wait cannot produce a false green
// either, since the settle check below throws rather than passing.
//
// If the replace finishes before it ever blocks, the interleaving this test exists to create did not
// happen. That is a failure, not a silent pass.
export async function waitUntilReplaceIsBlocked(client, table, replace, heldPid, timeoutMs = 15_000) {
  let settled = false;
  const done = () => {
    settled = true;
  };
  replace.then(done, done);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { rows } = await client.query(
      `SELECT a.pid, a.wait_event
         FROM pg_stat_activity a
        WHERE a.datname = current_database()
          AND a.pid <> pg_backend_pid()
          AND a.pid <> $1
          AND a.wait_event_type = 'Lock'
          AND a.query ILIKE $2
        LIMIT 1`,
      [heldPid, `%${table}%`]
    );
    if (rows.length > 0) return rows[0];
    if (settled) {
      throw new Error(
        `the replace on ${table} finished before it ever blocked on the held rows, so the interleaving this test needs did not happen`
      );
    }
    if (Date.now() >= deadline) {
      throw new Error(`the replace on ${table} did not appear as a lock waiter within ${timeoutMs} ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
