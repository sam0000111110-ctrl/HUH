package com.example.calls

/**
 * Signaling that survives a flaky link.
 *
 * Firestore signaling is fire-and-forget today: a status write can arrive twice, a later write
 * can land before an earlier one, and an invite can be emitted again on every snapshot. Each of
 * those turns into a wrong screen on the phone (a call that reopens after it ended, a ring that
 * never stops). The pieces here are pure and cheap, and every call site checks
 * `CALL_RELIABILITY_SIGNALING_RELIABILITY` first, so with the flag off nothing changes.
 */
object CallSignalingRuntime {
    private val sequences = CallSignalSequenceTracker()
    private val generations = NegotiationGenerations()
    private val inviteDedupe = CallInviteDedupe()
    private val resender = CallSignalResender()

    fun isEnabled(): Boolean = CallReliabilityRuntime.isOn { it.signalingReliability }

    /** The sequence number to stamp on an outgoing status write. */
    fun nextSequence(callId: String): Long =
        if (isEnabled()) sequences.nextSequence(callId) else 0L

    /** True when an incoming status write is newer than the last one this device accepted. */
    fun acceptIncoming(callId: String, sequence: Long?): Boolean {
        if (!isEnabled()) return true
        return sequences.acceptFrom(callId, sequence, actorId = null, myUid = null)
    }

    /**
     * The same decision for a write read from the shared `calls/{callId}` document, where both
     * sides write. [actorId] is who wrote it and [myUid] is this device: our own writes are
     * already on screen, and only the peer's numbers may advance the accepted counter.
     */
    fun acceptIncomingFrom(callId: String, sequence: Long?, actorId: String?, myUid: String?): Boolean {
        if (!isEnabled()) return true
        return sequences.acceptFrom(callId, sequence, actorId, myUid)
    }

    /** True when this invite should reach the UI, false for a repeat of the one already shown. */
    fun shouldSurfaceInvite(callId: String, status: String, nowMs: Long = System.currentTimeMillis()): Boolean =
        if (!isEnabled()) true else inviteDedupe.shouldEmit("$callId:$status", nowMs)

    fun beginNegotiation(callId: String): Int =
        if (isEnabled()) generations.begin(callId) else 1

    fun isCurrentGeneration(callId: String, generation: Int): Boolean =
        if (!isEnabled()) true else generations.isCurrent(callId, generation)

    fun recordSignalFailure(key: String, maxAttempts: Int, breakerFailures: Int): Boolean =
        if (!isEnabled()) false else resender.recordFailure(key, maxAttempts, breakerFailures)

    fun onSignalAck(key: String) {
        if (isEnabled()) resender.onAck(key)
    }

    fun reset(callId: String) {
        sequences.reset(callId)
        generations.reset(callId)
        inviteDedupe.reset()
        resender.reset()
    }
}

/**
 * One monotonic counter per call. A write carrying a sequence at or below the last accepted one
 * is a duplicate or an out-of-order straggler and must not be applied.
 */
class CallSignalSequenceTracker {
    /**
     * Outgoing numbers and accepted incoming numbers are two counters, not one. Both sides of a
     * call number their own writes from 1, and both write the same document, so one shared
     * counter let whichever side wrote more reject the other side's updates outright.
     */
    private val outgoing = HashMap<String, Long>()
    private val lastAccepted = HashMap<String, Long>()

    fun nextSequence(callId: String): Long {
        val next = (outgoing[callId] ?: 0L) + 1
        outgoing[callId] = next
        return next
    }

    fun accept(callId: String, sequence: Long): Boolean {
        val last = lastAccepted[callId] ?: 0L
        if (sequence <= last) return false
        lastAccepted[callId] = sequence
        return true
    }

    /**
     * Accept a write that may have come from the other side. Our own write is already applied
     * here, so it is not re-applied, and a document written before this feature has no sequence
     * to compare and is accepted.
     */
    fun acceptFrom(callId: String, sequence: Long?, actorId: String?, myUid: String?): Boolean {
        if (actorId != null && myUid != null && actorId == myUid) return false
        if (sequence == null || sequence <= 0L) return true
        return accept(callId, sequence)
    }

    fun lastAccepted(callId: String): Long = lastAccepted[callId] ?: 0L

    fun reset(callId: String) {
        outgoing.remove(callId)
        lastAccepted.remove(callId)
    }
}

/** Suppresses a repeat of the same invite inside the window, so a re-emitted snapshot is quiet. */
class CallInviteDedupe(private val windowMs: Long = 3_000L) {
    private val lastEmitted = HashMap<String, Long>()

    fun shouldEmit(key: String, nowMs: Long): Boolean {
        val previous = lastEmitted[key]
        if (previous != null && nowMs - previous < windowMs) return false
        lastEmitted[key] = nowMs
        return true
    }

    fun reset() {
        lastEmitted.clear()
    }
}

/**
 * Every renegotiation (an ICE restart, a relay switch, a room rebuild) gets a new generation.
 * Anything tagged with an older generation is from a negotiation that is already dead.
 */
class NegotiationGenerations {
    private val current = HashMap<String, Int>()

    fun begin(callId: String): Int {
        val next = (current[callId] ?: 0) + 1
        current[callId] = next
        return next
    }

    fun isCurrent(callId: String, generation: Int): Boolean =
        generation >= (current[callId] ?: 0)

    fun currentGeneration(callId: String): Int = current[callId] ?: 0

    fun reset(callId: String) {
        current.remove(callId)
    }
}

/**
 * Bounded resend with a circuit breaker: a signal is retried a fixed number of times, and once
 * enough different signals have failed the whole path stops trying until the next call.
 */
class CallSignalResender {
    private val attempts = HashMap<String, Int>()
    private var consecutiveFailures = 0
    private var open = false

    fun recordFailure(key: String, maxAttempts: Int, breakerFailures: Int): Boolean {
        if (open) return false
        val attempt = (attempts[key] ?: 0) + 1
        attempts[key] = attempt
        if (attempt >= maxAttempts.coerceIn(1, 5)) {
            consecutiveFailures += 1
            if (consecutiveFailures >= breakerFailures.coerceIn(1, 5)) open = true
            return false
        }
        return true
    }

    fun onAck(key: String) {
        attempts.remove(key)
        consecutiveFailures = 0
        open = false
    }

    fun isOpen(): Boolean = open

    fun attemptsFor(key: String): Int = attempts[key] ?: 0

    fun reset() {
        attempts.clear()
        consecutiveFailures = 0
        open = false
    }
}
