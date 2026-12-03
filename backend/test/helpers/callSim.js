/**
 * A two-party call simulator for the call-reliability suites.
 *
 * It drives the real call engine, the real state sweeper and the real telemetry store over a
 * fake clock, and it models the network as something that drops and delays messages. That makes
 * the faults the plan cares about (a lost leave, a duplicated webhook, a silent peer, a device
 * that stops beating) ordinary test cases instead of things only a phone can show.
 */

import { AuthoritativeCallEngine, CALL_STATUS } from '../../src/callEngine.js';
import { CallStateSweeper, nextStatus } from '../../src/callStateMachine.js';
import { CallTelemetryStore, classifyEndReason } from '../../src/callTelemetry.js';
import { defaultCallReliabilityConfig } from '../../src/callReliability.js';

/** Deterministic PRNG: the same seed always produces the same fault sequence. */
export function seededRandom(seed = 1) {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
}

export function createClock(startMs = 1_700_000_000_000) {
  let current = startMs;
  return {
    now: () => current,
    advance(ms) {
      current += Math.max(0, Number(ms) || 0);
      return current;
    }
  };
}

export class TwoPartyCallSim {
  constructor({ seed = 1, lossPct = 0, config = defaultCallReliabilityConfig() } = {}) {
    this.seed = seed;
    this.lossPct = Math.max(0, Math.min(100, Number(lossPct) || 0));
    this.random = seededRandom(seed);
    this.clock = createClock();
    this.config = config;
    this.engine = new AuthoritativeCallEngine({
      nowProvider: this.clock.now,
      roomCloser: async () => ({ ok: true })
    });
    this.sweeper = new CallStateSweeper({ config, now: this.clock.now });
    this.telemetry = new CallTelemetryStore({ config, now: this.clock.now });
    this.callId = null;
    this.transitions = [];
    this.dropped = 0;
    this.delivered = 0;
  }

  /** True when this message survives the network. Deterministic per seed. */
  survives() {
    const ok = this.random() * 100 >= this.lossPct;
    if (ok) this.delivered += 1;
    else this.dropped += 1;
    return ok;
  }

  record(call) {
    if (!call) return;
    this.transitions.push({ status: call.status, atMs: this.clock.now() });
  }

  get call() {
    return this.callId ? this.engine.calls.get(this.callId) : null;
  }

  /** Every status change must be one the state machine allows, or a terminal stop. */
  assertLegalHistory() {
    for (let i = 1; i < this.transitions.length; i += 1) {
      const from = this.transitions[i - 1].status;
      const to = this.transitions[i].status;
      if (from === to) continue;
      const legal = nextStatus(from, 'CONNECTED') === to
        || nextStatus(from, 'PEER_LEFT') === to
        || nextStatus(from, 'PEER_REJOINED') === to
        || nextStatus(from, 'ACCEPT') === to
        || nextStatus(from, 'REJECT') === to
        || nextStatus(from, 'CANCEL') === to
        || nextStatus(from, 'END') === to;
      if (!legal) {
        throw new Error(`illegal transition ${from} -> ${to} at ${this.transitions[i].atMs}`);
      }
    }
  }

  initiate({ callerId = 'u_caller', calleeId = 'u_callee', callType = 'AUDIO' } = {}) {
    const result = this.engine.initiateCall({
      callerId,
      callerName: 'Caller',
      calleeId,
      calleeName: 'Callee',
      callType
    });
    this.callId = result.call.callId;
    this.telemetry.startCall({
      callId: this.callId,
      callerId,
      calleeId,
      callType,
      atMs: this.clock.now()
    });
    this.telemetry.markEvent(this.callId, 'ring_sent');
    this.record(result.call);
    return result.call;
  }

  /** The ring reached the device. Dropped rings are what the retry scheduler exists for. */
  ringAck() {
    if (!this.survives()) return false;
    const acked = this.engine.ackRing({ callId: this.callId, actorId: 'u_callee' });
    if (acked) this.telemetry.markEvent(this.callId, 'ring_acked');
    return Boolean(acked);
  }

  accept() {
    if (!this.survives()) return null;
    const result = this.engine.acceptCall({ callId: this.callId, calleeId: 'u_callee' });
    this.telemetry.markEvent(this.callId, 'accepted');
    this.record(result.call);
    return result.call;
  }

  connected() {
    if (!this.survives()) return null;
    const call = this.engine.reportConnectionState({
      callId: this.callId,
      actorId: 'u_caller',
      state: 'CONNECTED'
    });
    this.telemetry.markEvent(this.callId, 'joined');
    this.sweeper.heartbeat(this.callId);
    this.record(call);
    return call;
  }

  heartbeat() {
    if (!this.survives()) return;
    this.sweeper.heartbeat(this.callId);
  }

  /** A webhook that a participant left. Duplicates and stragglers are the point. */
  peerLeft() {
    if (!this.survives()) return null;
    const marked = this.engine.markPendingPeerLeave({ callId: this.callId });
    if (marked) this.record(marked);
    return marked;
  }

  peerRejoined() {
    if (!this.survives()) return null;
    const cleared = this.engine.clearPendingPeerLeave({ callId: this.callId });
    if (cleared) this.record(cleared);
    return cleared;
  }

  async end({ actorId = 'u_caller', reason = null } = {}) {
    // Hanging up during the ring is a cancellation, not a connected call that ended.
    const finalStatus = this.call?.status === CALL_STATUS.DIALING ? CALL_STATUS.CANCELLED : CALL_STATUS.ENDED;
    const result = await this.engine.endCall({
      callId: this.callId,
      actorId,
      finalStatus,
      reason,
      systemOverride: actorId === 'system'
    });
    this.telemetry.finishCall(this.callId, {
      status: result.call?.status,
      reason: reason || classifyEndReason(result.call || {}),
      endedAtMs: result.call?.endedAt
    });
    this.record(result.call);
    return result.call;
  }

  /** Advance time and let the sweeper act on whatever has expired. */
  async tick(ms) {
    this.clock.advance(ms);
    const actions = this.sweeper.sweep({ calls: Array.from(this.engine.calls.values()) });
    const closed = [];
    for (const action of actions) {
      const result = await this.engine.endCall({
        callId: action.callId,
        actorId: 'system',
        finalStatus: action.status,
        reason: action.reason,
        systemOverride: true
      });
      this.telemetry.finishCall(action.callId, {
        status: result.call?.status,
        reason: action.reason,
        endedAtMs: result.call?.endedAt
      });
      this.record(result.call);
      closed.push(result.call);
    }
    return closed;
  }

  snapshot() {
    return this.telemetry.snapshot(this.callId);
  }
}

/** A hostile environment: every value out of range, the way a typo would look. */
export function hostileEnv() {
  return {
    CALL_RELIABILITY_TELEMETRY: 'on',
    CALL_RELIABILITY_STATE_MACHINE: 'on',
    CALL_PEER_LEAVE_GRACE_MS: '-5',
    CALL_ROOM_DISCONNECT_GRACE_MS: '999999',
    CALL_LOCAL_SAMPLE_MS: '1',
    CALL_SERVER_SAMPLE_MS: '1',
    CALL_RETENTION_DAYS: '0',
    CALL_MOS_HYSTERESIS_MS: '-1',
    CALL_ONE_WAY_AUDIO_WINDOW_MS: '1',
    CALL_REJOIN_WINDOW_MS: '-100',
    CALL_ZOMBIE_TIMEOUT_MS: '0',
    CALL_HEARTBEAT_MS: '1',
    CALL_PUSH_RETRY_COUNT: '999',
    CALL_PUSH_RETRY_INTERVAL_MS: '0',
    CALL_DOWNSWITCH_SAMPLES: '0',
    CALL_COOLDOWN_MS: '0'
  };
}
