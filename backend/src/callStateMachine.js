/**
 * Server-authoritative call state.
 *
 * Today the call's status is whatever the last writer said it was: a webhook, a client
 * request, or a sweeper. This module makes the legal moves explicit, so an out-of-order
 * webhook or a duplicate request can no longer walk a call backwards, and a call that nobody
 * is talking on any more is ended by the server instead of sitting ACTIVE forever.
 *
 * Everything is behind CALL_RELIABILITY_STATE_MACHINE. With the flag off the sweeper returns
 * no actions and the transition table is only used by tests.
 */

import { CALL_STATUS, TERMINAL_STATUSES } from './callEngine.js';

/** Events the state machine understands. Anything else is ignored, not guessed at. */
export const CALL_EVENT = Object.freeze({
  ACCEPT: 'ACCEPT',
  REJECT: 'REJECT',
  CANCEL: 'CANCEL',
  CONNECTED: 'CONNECTED',
  RECONNECTING: 'RECONNECTING',
  PEER_LEFT: 'PEER_LEFT',
  PEER_REJOINED: 'PEER_REJOINED',
  END: 'END',
  BUDGET_BLOCKED: 'BUDGET_BLOCKED'
});

const TABLE = Object.freeze({
  [CALL_STATUS.DIALING]: {
    [CALL_EVENT.ACCEPT]: CALL_STATUS.ACTIVE,
    [CALL_EVENT.REJECT]: CALL_STATUS.REJECTED,
    [CALL_EVENT.CANCEL]: CALL_STATUS.CANCELLED,
    [CALL_EVENT.END]: CALL_STATUS.CANCELLED,
    [CALL_EVENT.BUDGET_BLOCKED]: CALL_STATUS.BLOCKED_BUDGET
  },
  [CALL_STATUS.ACTIVE]: {
    [CALL_EVENT.RECONNECTING]: CALL_STATUS.RECONNECTING,
    [CALL_EVENT.PEER_LEFT]: CALL_STATUS.RECONNECTING,
    [CALL_EVENT.CONNECTED]: CALL_STATUS.ACTIVE,
    [CALL_EVENT.END]: CALL_STATUS.ENDED
  },
  [CALL_STATUS.RECONNECTING]: {
    [CALL_EVENT.PEER_REJOINED]: CALL_STATUS.ACTIVE,
    [CALL_EVENT.CONNECTED]: CALL_STATUS.ACTIVE,
    [CALL_EVENT.END]: CALL_STATUS.ENDED
  }
});

/**
 * The next status for one event, or null when the move is not legal from where the call is.
 * A terminal call never moves again, which is what makes a late webhook harmless.
 */
export function nextStatus(status, event) {
  const current = String(status || '').toUpperCase();
  if (!current || TERMINAL_STATUSES.has(current)) return null;
  const row = TABLE[current];
  if (!row) return null;
  return row[event] || null;
}

export function isLegal(status, event) {
  return nextStatus(status, event) !== null;
}

/**
 * Heartbeats and the two timers the plan needs: a call with no heartbeat for
 * `zombieTimeoutMs` is a zombie, and a call that stayed RECONNECTING past `rejoinWindowMs`
 * is over. Both are decisions, not side effects, so they are testable without a server.
 */
export class CallStateSweeper {
  constructor({ config, now = () => Date.now() } = {}) {
    this.config = config;
    this.now = now;
    this.lastHeartbeatMs = new Map();
    // Per participant, not per call: one side going quiet is a different event from the whole
    // call going quiet, and only this can tell them apart.
    this.participantHeartbeatsMs = new Map();
    this.reconnectingSinceMs = new Map();
  }

  get enabled() {
    return Boolean(this.config?.flags?.stateMachine);
  }

  /**
   * Records a beat. Three call shapes, all supported because the per-call timestamp came
   * first and existing callers still use it: `heartbeat(id, atMs)`, `heartbeat(id, uid)` and
   * `heartbeat(id, uid, atMs)`. A uid is never confused with a timestamp: only a number is a
   * timestamp.
   */
  heartbeat(callId, second = null, third = null) {
    if (!this.enabled || !callId) return;
    let uid = null;
    let atMs = null;
    if (second && typeof second === 'object') {
      uid = second.uid ?? null;
      atMs = second.atMs ?? null;
    } else if (typeof third === 'number') {
      uid = typeof second === 'string' ? second : null;
      atMs = third;
    } else if (typeof second === 'number') {
      atMs = second;
    } else if (typeof second === 'string') {
      uid = second;
    }
    const at = Number(atMs) || this.now();
    const id = String(callId);
    this.lastHeartbeatMs.set(id, at);
    const participant = String(uid || '').trim();
    if (!participant) return;
    const byUid = this.participantHeartbeatsMs.get(id) || new Map();
    // The client reports what its own last attempt failed on, so a silent side can be told
    // apart from a dead device in the log instead of being guessed at.
    const diagnostics = (second && typeof second === 'object') ? second : {};
    byUid.set(participant, {
      atMs: at,
      lastFailure: diagnostics.lastFailure ? String(diagnostics.lastFailure).slice(0, 64) : null,
      failures: Number.isFinite(Number(diagnostics.failures)) ? Number(diagnostics.failures) : 0
    });
    this.participantHeartbeatsMs.set(id, byUid);
  }

  /** Track when a call entered RECONNECTING so the rejoin window has a start. */
  observe(call, atMs) {
    if (!this.enabled || !call) return;
    const callId = String(call.callId || '');
    if (!callId) return;
    if (String(call.status || '').toUpperCase() === CALL_STATUS.RECONNECTING) {
      if (!this.reconnectingSinceMs.has(callId)) this.reconnectingSinceMs.set(callId, Number(atMs) || this.now());
    } else {
      this.reconnectingSinceMs.delete(callId);
    }
  }

  forget(callId) {
    this.lastHeartbeatMs.delete(String(callId));
    this.participantHeartbeatsMs.delete(String(callId));
    this.reconnectingSinceMs.delete(String(callId));
  }

  /**
   * What the server should do about each live call right now. An action is only produced for
   * a call that is past a timer; a healthy call produces nothing.
   */
  sweep({ calls = [], atMs } = {}) {
    if (!this.enabled) return [];
    const now = Number(atMs) || this.now();
    const stateConfig = this.config?.stateMachine || {};
    const zombieTimeoutMs = Number(stateConfig.zombieTimeoutMs) || 60_000;
    const rejoinWindowMs = Number(stateConfig.rejoinWindowMs) || 30_000;
    const actions = [];
    for (const call of calls) {
      const callId = String(call?.callId || '');
      if (!callId) continue;
      const status = String(call.status || '').toUpperCase();
      if (TERMINAL_STATUSES.has(status)) {
        this.forget(callId);
        continue;
      }
      this.observe(call, now);
      const reconnectingSince = this.reconnectingSinceMs.get(callId);
      if (status === CALL_STATUS.RECONNECTING && reconnectingSince != null && now - reconnectingSince >= rejoinWindowMs) {
        actions.push({ callId, action: 'END', reason: 'REJOIN_TIMEOUT', status: CALL_STATUS.ENDED });
        continue;
      }
      // A call that never got a heartbeat is judged from when it was accepted: the app only
      // starts sending heartbeats after it joins, so that is the honest start of "live".
      const heartbeatAt = this.lastHeartbeatMs.get(callId);
      const acceptedAt = Number(call.acceptedAt) || null;
      const reference = heartbeatAt ?? acceptedAt;
      if (status === CALL_STATUS.ACTIVE && reference != null && now - reference >= zombieTimeoutMs) {
        actions.push({ callId, action: 'END', reason: 'ZOMBIE_CLEANUP', status: CALL_STATUS.ENDED });
        continue;
      }
      // One side silent while the other is still beating: the call is not a zombie, but the
      // silent side is gone and the payer must stop being charged for it. The mark is the
      // moment silence became decisive, and the call is billed up to it, not up to this sweep.
      const silenceTimeoutMs = Number(stateConfig.participantSilenceMs) || 120_000;
      const byUid = this.participantHeartbeatsMs.get(callId);
      if (status === CALL_STATUS.ACTIVE && byUid && byUid.size > 0) {
        for (const [silentUid, beat] of byUid) {
          const lastBeatAtMs = Number(beat?.atMs);
          if (!Number.isFinite(lastBeatAtMs)) continue;
          if (now - lastBeatAtMs < silenceTimeoutMs) continue;
          actions.push({
            callId,
            action: 'END',
            reason: 'PARTICIPANT_SILENT',
            status: CALL_STATUS.ENDED,
            silentUid,
            lastBeatAtMs,
            silentSinceMs: lastBeatAtMs + silenceTimeoutMs,
            lastFailure: beat?.lastFailure || null,
            failures: Number(beat?.failures || 0)
          });
          break;
        }
      }
    }
    return actions;
  }
}
