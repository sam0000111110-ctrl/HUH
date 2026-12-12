/**
 * One deadline for every outbound call this backend makes, and one retry policy for the reads that
 * are safe to repeat.
 *
 * Why one place: there are 43 places in `src/` that call `fetch`, and every one of them takes the
 * function as a defaulted parameter (`fetchImpl = globalThis.fetch`), so the default is resolved at
 * call time, not at import time. That shape is what makes a single guard enough - wrapping
 * `globalThis.fetch` once at boot gives every one of those calls a deadline, including the ones in
 * modules nobody edits again. Editing 43 call sites by hand would also mean 43 chances to miss the
 * one that matters.
 *
 * What the guard does: it adds a deadline to the request, and keeps it armed until the body has been
 * read. A deadline on the headers alone is not the fix the audit asked for - a server that answers
 * 200 and then trickles the body holds the handler exactly as long as one that never answers, and
 * every `await res.json()` in this codebase would still be unbounded.
 *
 * What it does not do: it never retries anything. Retry is a separate decision made per call site
 * (`withOutboundRetry`), because a retried purchase verification can double-credit and a retried
 * room deletion can undo someone else's change. Only the idempotent credential reads opt in.
 *
 * Budgets, all overridable from the environment:
 *   OUTBOUND_HTTP_TIMEOUT_MS        20000  every call, unless it asks for its own budget
 *   OUTBOUND_HTTP_UPLOAD_TIMEOUT_MS 60000  calls that post image bytes to a moderation provider
 *   OUTBOUND_HTTP_MEDIA_TIMEOUT_MS  120000 calls that move a paid video or image through GCS
 * A call asks for its own budget with the `outboundTimeoutMs` option, which is stripped before the
 * request is handed to the real fetch (it is not a standard `RequestInit` field).
 */

export const OUTBOUND_TIMEOUT_ENV = 'OUTBOUND_HTTP_TIMEOUT_MS';
export const OUTBOUND_UPLOAD_TIMEOUT_ENV = 'OUTBOUND_HTTP_UPLOAD_TIMEOUT_MS';
export const OUTBOUND_MEDIA_TIMEOUT_ENV = 'OUTBOUND_HTTP_MEDIA_TIMEOUT_MS';

export const DEFAULT_OUTBOUND_TIMEOUT_MS = 20_000;
export const UPLOAD_OUTBOUND_TIMEOUT_MS = 60_000;
export const MEDIA_OUTBOUND_TIMEOUT_MS = 120_000;

/** The per-request override. Not a `RequestInit` field; this module removes it before the call. */
export const OUTBOUND_TIMEOUT_OPTION = 'outboundTimeoutMs';

/** The `code` on the error a timed-out request rejects with, so a caller can tell it apart. */
export const OUTBOUND_TIMEOUT_CODE = 'OUTBOUND_TIMEOUT';

const GUARD_MARK = Symbol.for('huh.outboundFetchGuard');

function positiveMs(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function resolveOutboundTimeouts(env = process.env) {
  return {
    defaultMs: positiveMs(env?.[OUTBOUND_TIMEOUT_ENV], DEFAULT_OUTBOUND_TIMEOUT_MS),
    uploadMs: positiveMs(env?.[OUTBOUND_UPLOAD_TIMEOUT_ENV], UPLOAD_OUTBOUND_TIMEOUT_MS),
    mediaMs: positiveMs(env?.[OUTBOUND_MEDIA_TIMEOUT_ENV], MEDIA_OUTBOUND_TIMEOUT_MS)
  };
}

export function outboundTimeoutError(timeoutMs, url = '') {
  const target = String(url || '').trim();
  const err = new Error(
    `outbound request timed out after ${timeoutMs}ms${target ? `: ${target}` : ''}`
  );
  err.name = 'TimeoutError';
  err.code = OUTBOUND_TIMEOUT_CODE;
  err.timeoutMs = timeoutMs;
  return err;
}

/**
 * A deadline that also carries the caller's own signal.
 *
 * The caller's signal is composed rather than replaced: a caller that cancels must still cancel, and
 * its reason is what the request rejects with, so a deliberate cancel is never reported as a timeout.
 * The timer is unref'd, because a request that finishes normally must not be kept alive by its own
 * deadline.
 */
function createDeadline(timeoutMs, callerSignal) {
  const controller = new AbortController();
  let expired = false;
  // The timer is unref'd so a request that has already finished cannot hold the process open for the
  // rest of its budget. A request still in flight holds the loop open itself through its own socket,
  // so the deadline still fires; only a fetch that ignores the signal and its socket would outlive
  // it, and no real fetch does that.
  const timer = setTimeout(() => {
    expired = true;
    controller.abort(outboundTimeoutError(timeoutMs));
  }, timeoutMs);
  if (typeof timer.unref === 'function') timer.unref();

  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort(callerSignal.reason);
    } else if (typeof callerSignal.addEventListener === 'function') {
      callerSignal.addEventListener('abort', () => controller.abort(callerSignal.reason), { once: true });
    }
  }

  return {
    signal: controller.signal,
    clear() {
      clearTimeout(timer);
    },
    get expired() {
      return expired;
    }
  };
}

/**
 * Keep the deadline armed while the body is read.
 *
 * `fetch` resolves when the headers arrive, so clearing the timer there would leave every
 * `await res.json()` unbounded again. The body readers are wrapped to clear the deadline when they
 * settle, and to report a deadline that fired mid-body as the timeout it is rather than as an
 * unexplained `AbortError`.
 */
function guardBody(res, deadline, timeoutMs, url) {
  const translate = (err) => (deadline.expired ? outboundTimeoutError(timeoutMs, url) : err);
  for (const name of ['json', 'text', 'arrayBuffer', 'blob', 'formData']) {
    const original = res[name];
    if (typeof original !== 'function') continue;
    res[name] = async (...args) => {
      try {
        return await original.apply(res, args);
      } catch (err) {
        throw translate(err);
      } finally {
        deadline.clear();
      }
    };
  }
  return res;
}

/**
 * The same fetch, with a deadline.
 *
 * `timeoutMs` is the budget for a call that does not ask for one; a call that passes
 * `outboundTimeoutMs` gets that instead. A non-positive or non-numeric budget falls back to the
 * default, because "no deadline" is the defect this module exists to remove.
 */
export function createTimedFetch({ fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_OUTBOUND_TIMEOUT_MS } = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('createTimedFetch needs a fetch implementation');
  }
  const base = fetchImpl;
  const fallbackBudget = positiveMs(timeoutMs, DEFAULT_OUTBOUND_TIMEOUT_MS);

  return async function timedFetch(url, init) {
    const options = init && typeof init === 'object' ? init : {};
    const { [OUTBOUND_TIMEOUT_OPTION]: requested, signal: callerSignal, ...rest } = options;
    const budget = positiveMs(requested, fallbackBudget);
    const deadline = createDeadline(budget, callerSignal);

    let res;
    try {
      res = await base(url, { ...rest, signal: deadline.signal });
    } catch (err) {
      deadline.clear();
      throw deadline.expired ? outboundTimeoutError(budget, url) : err;
    }
    if (!res || typeof res !== 'object') {
      deadline.clear();
      return res;
    }
    return guardBody(res, deadline, budget, url);
  };
}

/**
 * Wrap the process's `fetch` once, so every module that defaults to `globalThis.fetch` gets a
 * deadline without being edited.
 *
 * Idempotent: a second call is a no-op that reports the budget already in force, so a server
 * constructed twice in one process (a test that boots two servers, a restart in a supervisor) cannot
 * stack two wrappers around the same call. Returns a `restore` for tests that need the raw fetch
 * back.
 */
export function installOutboundFetchGuard({ env = process.env, target = globalThis, fetchImpl = null } = {}) {
  const base = fetchImpl || (target && target.fetch);
  if (typeof base !== 'function') {
    return { installed: false, reason: 'NO_FETCH', timeoutMs: 0 };
  }
  if (base[GUARD_MARK]) {
    return { installed: false, reason: 'ALREADY_INSTALLED', timeoutMs: base.timeoutMs || 0 };
  }
  const { defaultMs } = resolveOutboundTimeouts(env);
  const timed = createTimedFetch({ fetchImpl: base, timeoutMs: defaultMs });
  timed[GUARD_MARK] = true;
  timed.timeoutMs = defaultMs;
  timed.unwrapped = base;
  if (target) target.fetch = timed;
  return {
    installed: true,
    timeoutMs: defaultMs,
    restore() {
      if (target && target.fetch === timed) target.fetch = base;
    }
  };
}

const RETRYABLE_ERROR_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
  'ENOTFOUND',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_CLOSED'
]);

/**
 * Whether a failed outbound call may be attempted again.
 *
 * A timeout, a dropped connection and a 5xx are the failures a retry is for. A 4xx is an answer and
 * repeating the question will not change it. A caller's own cancellation is never retried: the
 * caller asked for it to stop.
 */
export function isRetryableOutboundError(err) {
  if (!err) return false;
  if (err.name === 'AbortError') return false;
  if (err.code === OUTBOUND_TIMEOUT_CODE) return true;
  const status = Number(err.status || err.statusCode || 0);
  if (status === 408 || status === 429) return true;
  if (status >= 500 && status <= 599) return true;
  return RETRYABLE_ERROR_CODES.has(String(err.code || ''));
}

/**
 * Retry with exponential backoff. Only for calls that are safe to repeat - see the callers in
 * `authMiddleware`, `appCheck`, `pubsubOidc` and the two OAuth token mints, which are all reads of a
 * credential that a repeat cannot change the meaning of.
 */
export async function withOutboundRetry(
  fn,
  { retries = 2, baseDelayMs = 150, maxDelayMs = 2_000, shouldRetry = isRetryableOutboundError, onRetry = null } = {}
) {
  let attempt = 0;
  for (;;) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (attempt >= retries || !shouldRetry(err)) throw err;
      const delay = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
      attempt += 1;
      if (onRetry) {
        try {
          onRetry(err, attempt);
        } catch {
          // A logging callback must never mask the real failure.
        }
      }
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}
