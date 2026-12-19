/**
 * Graceful shutdown: readiness first, then the drain, then the pool.
 *
 * What was wrong. On SIGTERM the process cleared its timers and called `server.close()`, with a 10 s
 * hard exit behind it. `/ready` kept answering 200 for the whole of that window, so every reader of
 * readiness - the image HEALTHCHECK, `scripts/deploy.sh`, and any proxy or load balancer put in
 * front - went on believing the process could serve. And the 10 s exit cut whatever was still
 * running, which on this service can be a request that has already reached the ledger and has not
 * answered yet: a gift or a purchase that exists in the database while the client never learns the
 * outcome.
 *
 * What happens now, in this order, on SIGTERM or SIGINT:
 *
 *   1. `/ready` answers 503 from the moment the signal is handled (`isReady()` is false). `/live`
 *      keeps answering 200, because the process is alive and finishing work: a liveness probe that
 *      fails during a drain is a probe that gets the container killed in the middle of it.
 *   2. The caller's begin hooks run: background work stops (the sweeper, the purge loops, the
 *      snapshot) so nothing new starts against a process that is leaving.
 *   3. The requests already accepted are allowed to finish, for at most `SHUTDOWN_GRACE_MS`
 *      (default 15 s). The listener stays open for this window, and that is deliberate: anything
 *      polling /ready has to open a connection to ask, so a listener closed at t=0 answers that poll
 *      with a connection error and never with the 503 the proxy is waiting for. What this process
 *      refuses during the window is new work, and server.js refuses it explicitly - 503 with
 *      Retry-After - so a caller learns it should retry instead of watching a connection drop.
 *   4. When the last accepted request answers, the listener closes (idle keep-alive sockets with it)
 *      and the caller's close hook runs (the Postgres pool). The process exits 0.
 *   5. If the grace period runs out, the requests still running are logged by method, path and age,
 *      their connections are destroyed, the pool is closed and the process exits non-zero. Whoever
 *      reads that line knows which request was cut and that this was not a clean stop.
 *
 * What it deliberately does not do: it does not end live calls or live streams, and it does not wait
 * for them. Those are LiveKit rooms, not requests in this process - the room outlives the process,
 * the host keeps publishing, and every viewer stays connected. Ending them on shutdown would turn
 * every deploy into a dropped broadcast for everyone watching, and waiting for them would never
 * finish, because a stream has no end date. The call and stream records are written to the call
 * store as they change, so a restart hydrates them and the billing catch-up in the sweeper bills the
 * minutes that passed while the process was gone.
 */

// 15 s: long enough for the slowest request this service accepts to finish (the statement timeout is
// 5 s and the outbound-call guard defaults to 20 s, so a request that has reached an outbound call
// can outlast a shorter window), and short enough to sit inside Docker's stop timeout once the
// compose file asks for 30 s. See deploy/docker-compose.prod.yml.
const DEFAULT_GRACE_MS = 15_000;
const MIN_GRACE_MS = 1_000;
const MAX_GRACE_MS = 120_000;
// Closing the pool is bounded on its own: `pool.end()` waits for checked-out clients, and a
// background pass holding one must not turn a clean shutdown into a hung one.
const RESOURCE_CLOSE_MS = 3_000;
// How long the listener gets to finish closing after the drain. A socket that sent nothing holds
// `server.close`'s callback; past this the remaining connections are destroyed.
const LISTENER_CLOSE_MS = 1_000;

export function resolveShutdownGraceMs(env = {}) {
  const raw = String(env?.SHUTDOWN_GRACE_MS ?? '').trim();
  // An empty value is unset, not zero: Number('') is 0, which would clamp to the one-second floor and
  // silently give every deploy a one-second drain.
  if (raw === '') return DEFAULT_GRACE_MS;
  const value = Number(raw);
  if (!Number.isFinite(value)) return DEFAULT_GRACE_MS;
  return Math.min(MAX_GRACE_MS, Math.max(MIN_GRACE_MS, Math.trunc(value)));
}

/**
 * @param {object} options
 * @param {import('node:http').Server} options.server  the listening server
 * @param {object} [options.env]                       read for SHUTDOWN_GRACE_MS
 * @param {object} [options.logger]                    {info, warn, error}(message, fields)
 * @param {object} [options.metrics]                   {inc(name, labels)}
 * @param {number} [options.graceMs]                   overrides SHUTDOWN_GRACE_MS (tests)
 * @param {Function} [options.closeResources]          async; closes the database pool
 * @param {Function} [options.exit]                    default process.exit
 * @param {Function} [options.now]                     clock, for the elapsed times in the log
 */
export function createGracefulShutdown({
  server,
  env = {},
  logger = console,
  metrics = null,
  graceMs = null,
  closeResources = null,
  exit = (code) => process.exit(code),
  now = () => Date.now()
} = {}) {
  const resolvedGraceMs = Number.isFinite(graceMs) && graceMs >= 0 ? Math.trunc(graceMs) : resolveShutdownGraceMs(env);

  const inFlight = new Map();
  const hooks = [];
  let nextId = 1;
  let served = 0;
  let draining = false;
  let exited = false;
  let beginPromise = null;
  let settledCheck = null;

  const countIn = (req, res) => {
    const id = nextId++;
    served += 1;
    inFlight.set(id, {
      id,
      method: String(req?.method || 'GET'),
      path: String(req?.url || '/').split('?')[0],
      startedAtMs: now()
    });
    const done = () => {
      // 'close' fires once per response whether it finished or the client went away. 'finish' does
      // not fire for an aborted request, which would leave the counter above zero and turn every
      // clean shutdown into a grace-period expiry.
      if (!inFlight.delete(id)) return;
      if (settledCheck) settledCheck();
    };
    res.on('close', done);
  };

  if (server && typeof server.on === 'function') server.on('request', countIn);

  const inFlightSnapshot = () => [...inFlight.values()].map((row) => ({
    method: row.method,
    path: row.path,
    ageMs: Math.max(0, now() - row.startedAtMs)
  }));

  const isReady = () => !draining;
  const isDraining = () => draining;
  const inFlightCount = () => inFlight.size;

  // Paths that still answer during a drain, each for its own reason: /live is the truth about a
  // process that is alive, /ready is how a proxy learns to stop sending here, and /health and
  // /metrics are what an operator reads while a deploy is in progress.
  const STILL_ANSWERED = new Set(['/live', '/ready', '/health', '/metrics']);

  /**
   * Answer a request that arrived during the drain, and say whether this call answered it.
   *
   * Returning true means the caller returns; false means the request goes on to its route. New work
   * is refused rather than served, because a request started now has no time left to finish and
   * would be cut when the grace period ends - a 503 with Retry-After is the answer that tells the
   * caller to come back, where a dropped connection tells it nothing.
   */
  const refuse = (req, res) => {
    if (!draining) return false;
    const pathname = String(req?.url || '/').split('?')[0];
    if (!STILL_ANSWERED.has(pathname)) {
      res.setHeader('Connection', 'close');
      res.setHeader('Retry-After', '5');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.statusCode = 503;
      res.end(JSON.stringify({
        error: 'SHUTTING_DOWN',
        message: 'الخدمة بتتحدث، جرّب تاني بعد لحظة.',
        retryAfterSeconds: 5
      }));
      return true;
    }
    if (pathname === '/ready') {
      // The one endpoint whose whole job is to say whether to send traffic. It says no from the
      // moment the signal is handled, which is before any of the drain has happened.
      res.setHeader('Connection', 'close');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.statusCode = 503;
      res.end(JSON.stringify({ status: 'not_ready', reason: 'shutting_down' }));
      return true;
    }
    return false;
  };

  /** Register work to stop when the drain begins. Called synchronously, in registration order. */
  const onBegin = (hook) => {
    if (typeof hook === 'function') hooks.push(hook);
  };

  /** Stop accepting. No callback, so a server that is already closed cannot surface as an 'error'. */
  const stopAccepting = () => {
    if (!server || typeof server.close !== 'function' || !server.listening) return null;
    return new Promise((resolve) => server.close(() => resolve()));
  };

  /**
   * Close the listener once the drain is over, and do not wait forever for it: a client that opened a
   * socket and sent nothing holds `close`'s callback, and the process is already past its grace.
   */
  const closeListenerWithin = async (budgetMs) => {
    const closed = stopAccepting();
    if (!closed) return;
    server?.closeIdleConnections?.();
    let timer = null;
    const timedOut = new Promise((resolve) => { timer = setTimeout(() => resolve(false), budgetMs); });
    const done = await Promise.race([closed.then(() => true), timedOut]);
    if (timer) clearTimeout(timer);
    if (!done) server?.closeAllConnections?.();
  };

  /**
   * Resolves true when nothing is running any more, false when the grace period runs out first. One
   * timer, cleared on both paths, so a clean drain leaves no timer behind.
   */
  const waitForInFlightOrGrace = () => new Promise((resolve) => {
    let timer = null;
    const finish = (drained) => {
      if (timer) clearTimeout(timer);
      timer = null;
      settledCheck = null;
      resolve(drained);
    };
    settledCheck = () => {
      if (inFlight.size === 0) finish(true);
    };
    timer = setTimeout(() => finish(false), resolvedGraceMs);
    settledCheck();
  });

  const closeResourcesSafely = async () => {
    if (typeof closeResources !== 'function') return;
    const budget = Math.max(250, Math.min(RESOURCE_CLOSE_MS, resolvedGraceMs || RESOURCE_CLOSE_MS));
    let timer = null;
    const timedOut = new Promise((resolve) => {
      timer = setTimeout(() => resolve(true), budget);
    });
    const closed = Promise.resolve()
      .then(closeResources)
      .then(() => false)
      .catch((err) => {
        logger?.warn?.('shutdown_resources_failed', { error: String(err?.message || err) });
        return false;
      });
    const didTimeOut = await Promise.race([closed, timedOut]);
    if (timer) clearTimeout(timer);
    if (didTimeOut) logger?.warn?.('shutdown_resources_timed_out', { budgetMs: budget });
  };

  const finish = (code) => {
    if (exited) return;
    exited = true;
    exit(code);
  };

  /**
   * Begin shutting down. Idempotent: a second SIGTERM while the first drain is running returns the
   * same promise and does nothing, because the platform's own stop timeout is the escalation.
   *
   * `drain: false` is for a crash: the process state is not trusted, so connections are cut and the
   * exit code says so instead of pretending the stop was clean.
   */
  const begin = (reason = 'SIGTERM', { drain = true } = {}) => {
    if (beginPromise) return beginPromise;
    draining = true;
    const startedAtMs = now();
    const label = String(reason);
    metrics?.inc?.('shutdown_started_total', { reason: label });
    logger?.info?.('shutdown_started', {
      reason: label,
      drain,
      graceMs: resolvedGraceMs,
      inFlight: inFlight.size,
      ready: false
    });

    beginPromise = (async () => {
      for (const hook of hooks.splice(0)) {
        try {
          hook();
        } catch (err) {
          logger?.warn?.('shutdown_hook_failed', { error: String(err?.message || err) });
        }
      }

      if (!drain) {
        // A crash: stop accepting, then destroy what is open rather than wait for any of it. The
        // state that would finish those requests is not trusted, and the exit code says so.
        stopAccepting();
        server?.closeAllConnections?.();
        await closeResourcesSafely();
        logger?.error?.('shutdown_crash_exit', { reason: label, inFlight: inFlight.size });
        finish(1);
        return;
      }

      // The listener stays open for the drain. Closing it here is the obvious-looking version of
      // "stop accepting new connections" and it defeats the point of the flip: anything polling
      // /ready opens a connection to ask, so a closed listener answers that poll with a connection
      // error and never with the 503 the proxy is waiting for. Instead the server refuses new work
      // explicitly while this window is open (503 with Retry-After, see server.js), and the listener
      // closes once the work already accepted is done.
      const drained = await waitForInFlightOrGrace();
      const elapsedMs = Math.max(0, now() - startedAtMs);

      if (drained) {
        await closeListenerWithin(LISTENER_CLOSE_MS);
        logger?.info?.('shutdown_drained', { reason: label, elapsedMs, requestsServed: served });
        metrics?.inc?.('shutdown_drained_total', { reason: label });
        await closeResourcesSafely();
        finish(0);
        return;
      }

      const stillRunning = inFlightSnapshot();
      logger?.error?.('shutdown_grace_expired', {
        reason: label,
        graceMs: resolvedGraceMs,
        elapsedMs,
        inFlight: stillRunning.length,
        requests: stillRunning
      });
      metrics?.inc?.('shutdown_grace_expired_total', { reason: label });
      await closeListenerWithin(LISTENER_CLOSE_MS);
      server?.closeAllConnections?.();
      await closeResourcesSafely();
      finish(1);
    })();

    return beginPromise;
  };

  return {
    begin,
    refuse,
    isReady,
    isDraining,
    inFlightCount,
    inFlightSnapshot,
    onBegin,
    graceMs: resolvedGraceMs,
    /** Exposed so a test can await the drain without reaching into the promise it made. */
    whenDone: () => beginPromise
  };
}
