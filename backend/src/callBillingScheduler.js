// Per-call billing timers.
//
// Why not one sweeper for everyone: with 1,000 live calls the calls accepted in the same
// second all come due in the same second, so a single sweep charges 1,000 ledger writes in
// one burst every 15 s. That burst is what saturates the pool, and it also means the charge
// for minute 7 lands anywhere inside a 15 s window depending on where the sweep fell.
//
// Instead each call gets its own timer for its next unbilled minute, offset by a stable
// jitter derived from `callId:minuteIndex` so 1,000 calls spread across the minute instead
// of stacking on the same instant. The idempotency key stays `call_<id>_m<minute>`, so a
// timer that fires twice, or a sweeper that catches up after a restart, still charges once.
//
// The sweeper keeps running as a backstop for anything a timer missed (restart, clock jump,
// process freeze): it only charges minutes already overdue by `overdueGraceMs`.

const DEFAULT_SPREAD_MS = 20_000;
const DEFAULT_MAX_IN_FLIGHT = 16;

// Stable, dependency-free hash. Only used to pick a delay, never for money.
function jitterFor(key, spreadMs) {
  let h = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % Math.max(1, spreadMs);
}

export function createCallBillingScheduler({
  callEngine,
  billCallMinutes,
  now = () => Date.now(),
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  spreadMs = DEFAULT_SPREAD_MS,
  maxInFlight = DEFAULT_MAX_IN_FLIGHT,
  logger = console
} = {}) {
  if (!callEngine) throw new Error('createCallBillingScheduler requires callEngine');
  if (typeof billCallMinutes !== 'function') {
    throw new Error('createCallBillingScheduler requires billCallMinutes');
  }

  const timers = new Map(); // callId -> { handle, minuteIndex, fireAtMs }
  const queue = [];
  let inFlight = 0;
  let stopped = false;

  const stats = { scheduled: 0, charged: 0, failed: 0, skipped: 0, maxInFlightSeen: 0 };

  function dueKey(callId, minuteIndex) {
    return `${callId}:${minuteIndex}`;
  }

  // The instant this call's next minute is due, plus its stable jitter.
  function nextFireAtMs(call, atMs) {
    const billed = Number(call.billedMinutes || 0);
    const minuteIndex = billed + 1;
    const boundary = Number(call.acceptedAt) + minuteIndex * 60_000;
    return {
      minuteIndex,
      fireAtMs: Math.max(atMs, boundary) + jitterFor(dueKey(call.callId, minuteIndex), spreadMs)
    };
  }

  function clearTimer(callId) {
    const entry = timers.get(callId);
    if (!entry) return;
    clearTimeoutFn(entry.handle);
    timers.delete(callId);
  }

  function runQueue() {
    while (!stopped && inFlight < maxInFlight && queue.length > 0) {
      const job = queue.shift();
      inFlight += 1;
      stats.maxInFlightSeen = Math.max(stats.maxInFlightSeen, inFlight);
      Promise.resolve()
        .then(() => billCallMinutes({ callId: job.callId }))
        .then((result) => {
          const charged = Number(result?.charged || 0);
          if (charged > 0) stats.charged += charged;
          else stats.skipped += 1;
        })
        .catch((err) => {
          stats.failed += 1;
          // Not fatal: the next timer or the backstop sweep retries with the same key.
          if (logger && typeof logger.warn === 'function') {
            logger.warn(`[call-billing] charge failed for ${job.callId}: ${err?.message || 'UNKNOWN'}`);
          }
        })
        .finally(() => {
          inFlight -= 1;
          // Re-arm this call for its next minute if it is still live.
          arm(job.callId);
          runQueue();
        });
    }
  }

  function arm(callId) {
    if (stopped) return;
    const call = callEngine.calls.get(callId);
    if (!call || call.status !== 'ACTIVE' || call.finalized || call.acceptedAt == null) {
      clearTimer(callId);
      return;
    }
    if (!(Number(callEngine.coinsPerMinute) > 0)) {
      clearTimer(callId);
      return;
    }
    const atMs = now();
    const { minuteIndex, fireAtMs } = nextFireAtMs(call, atMs);
    const existing = timers.get(callId);
    if (existing && existing.minuteIndex === minuteIndex) return; // already armed for this minute
    clearTimer(callId);
    const handle = setTimeoutFn(() => {
      timers.delete(callId);
      queue.push({ callId });
      runQueue();
    }, Math.max(0, fireAtMs - atMs));
    if (handle && typeof handle.unref === 'function') handle.unref();
    timers.set(callId, { handle, minuteIndex, fireAtMs });
    stats.scheduled += 1;
  }

  // Reconcile the timer set with the engine: arm every live call, drop every dead one.
  // Cheap enough to call on accept, on reconnect, on end, and from the sweeper.
  function sync() {
    if (stopped) return { armed: timers.size };
    const live = new Set();
    for (const call of callEngine.calls.values()) {
      if (call.status === 'ACTIVE' && !call.finalized && call.acceptedAt != null) {
        live.add(call.callId);
        arm(call.callId);
      }
    }
    for (const callId of [...timers.keys()]) {
      if (!live.has(callId)) clearTimer(callId);
    }
    return { armed: timers.size };
  }

  function stop() {
    stopped = true;
    for (const callId of [...timers.keys()]) clearTimer(callId);
    queue.length = 0;
  }

  return {
    sync,
    arm,
    unschedule: clearTimer,
    stop,
    pending: () => timers.size,
    pendingFires: () =>
      [...timers.entries()].map(([callId, e]) => ({ callId, minuteIndex: e.minuteIndex, fireAtMs: e.fireAtMs })),
    stats: () => ({ ...stats, inFlight, queued: queue.length, pending: timers.size })
  };
}
