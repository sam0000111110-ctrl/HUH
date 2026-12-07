/**
 * Re-sends the incoming-call push a few times until the callee's device says it rang.
 *
 * A data message can be dropped, delayed by Doze, or delivered while the device is switching
 * networks. One send with no ack means a missed call that nobody can explain later. This
 * scheduler re-sends with the same collapse key (so the device shows one ring, not five) and
 * stops as soon as the call is acknowledged, no longer ringing, or out of attempts.
 *
 * Every attempt is bounded: `maxAttempts` and `intervalMs` come from the server config, and a
 * value of 0 for either turns the whole thing off, which is the shipped default.
 */
import { CALL_STATUS } from './callEngine.js';

export class RingRetryScheduler {
  constructor({
    engine,
    push,
    maxAttempts = 0,
    intervalMs = 5000,
    timers = { setTimeout, clearTimeout },
    onError = null
  } = {}) {
    this.engine = engine;
    this.push = push;
    this.maxAttempts = Math.max(0, Math.min(10, Number(maxAttempts) || 0));
    this.intervalMs = Math.max(1000, Math.min(15000, Number(intervalMs) || 5000));
    this.timers = timers;
    this.onError = onError;
    this.pending = new Map();
    this.attempts = new Map();
  }

  /** Starts retrying [callId]. Returns false when the feature is off or already scheduled. */
  start(callId) {
    if (!callId) return false;
    if (this.maxAttempts <= 0) return false;
    if (this.pending.has(callId)) return false;
    this.attempts.set(callId, 0);
    this._schedule(callId);
    return true;
  }

  stop(callId) {
    const handle = this.pending.get(callId);
    if (handle) {
      try {
        this.timers.clearTimeout(handle);
      } catch {
        // a timer that already fired is not an error
      }
    }
    this.pending.delete(callId);
    this.attempts.delete(callId);
  }

  stopAll() {
    for (const callId of Array.from(this.pending.keys())) {
      this.stop(callId);
    }
  }

  _schedule(callId) {
    const handle = this.timers.setTimeout(() => {
      this._tick(callId);
    }, this.intervalMs);
    this.pending.set(callId, handle);
  }

  async _tick(callId) {
    this.pending.delete(callId);
    const call = this.engine?.calls?.get?.(callId);
    const attempt = (this.attempts.get(callId) || 0) + 1;

    // Anything that means "no longer worth ringing" stops the loop for good.
    if (!call || call.status !== CALL_STATUS.DIALING || call.ringAckedAt || call.endedAt) {
      this.stop(callId);
      return;
    }
    if (attempt > this.maxAttempts) {
      this.stop(callId);
      return;
    }

    this.attempts.set(callId, attempt);
    try {
      // The attempt number goes with the push so its dedupe key differs per retry.
      await this.push?.notifyIncomingCall?.({ call, attempt });
    } catch (err) {
      if (this.onError) this.onError(err, callId);
    }
    if (attempt < this.maxAttempts && this.attempts.has(callId)) {
      this._schedule(callId);
    } else {
      this.stop(callId);
    }
  }
}
