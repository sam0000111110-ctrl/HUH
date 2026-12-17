/**
 * Request-scoped context, so one id reaches every log line a request touches.
 *
 * The server already generates a request id, sets `X-Request-Id` and puts the id on the one
 * `http_request` line written when the response finishes. That is where it stopped: a warning from
 * inside a handler, an error from the ledger, or a statement that hit the 5 s timeout carried no id,
 * so a slow request could not be followed from the HTTP line to the query that caused it.
 *
 * AsyncLocalStorage is what makes this a small change instead of a parameter threaded through every
 * function between the router and the database: a request runs inside `runWithRequestId`, and
 * `createLogger` reads the id from the store when it writes a line. Nothing has to be passed down,
 * and code that is not inside a request (a cron pass, a script) logs exactly as it did before.
 *
 * Off unless the caller enables it: the store costs a little on every log line, and this ships behind
 * a flag so the flag-off path is byte-for-byte the old one.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const storage = new AsyncLocalStorage();

/** Run `fn` with `requestId` visible to every log line it causes, including in async continuations. */
export function runWithRequestId(requestId, fn) {
  if (!requestId) return fn();
  return storage.run({ requestId }, fn);
}

/**
 * Put `requestId` on the current execution context instead of running a callback inside it.
 *
 * The HTTP handler is one long function; wrapping it would mean renaming it and adding a wrapper,
 * which moves every line in a file the docs cite by line number 224 times. `enterWith` does the same
 * job from the first line of the handler: the request callback is its own async resource, so the
 * store is visible to everything the handler awaits and to nothing outside it.
 */
export function enterRequestContext(requestId) {
  if (requestId) storage.enterWith({ requestId });
}

/**
 * One flag for the request-scoped additions: the id on every log line, and the counter for a money
 * route that answered 5xx. Off is the default, and off is the old path rather than a new one that
 * happens to behave the same: no context is entered, so no log line gains a field and no metric that
 * did not exist before is written.
 */
export function observabilityExtrasEnabled(env = process.env) {
  const flag = String(env?.OBSERVABILITY_EXTRAS_ENABLED ?? '').trim().toLowerCase();
  return flag === 'true' || flag === '1';
}

/** The id of the request this code is running inside, or null outside a request. */
export function currentRequestId() {
  return storage.getStore()?.requestId || null;
}

/**
 * A request id from an inbound header, or null when the header is missing or unusable.
 *
 * Accepted from the client on purpose: a retry or a proxy that already stamped the request is the
 * one thing that lets two log lines be recognised as the same attempt. Bounded and restricted so a
 * header cannot inject a newline into a log line or a 10 KB value into every line it touches.
 */
export function acceptRequestId(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return null;
  if (value.length < 8 || value.length > 64) return null;
  return /^[A-Za-z0-9._-]+$/.test(value) ? value : null;
}
