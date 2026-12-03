package com.example.calls

/**
 * Two questions the call currently answers wrongly, from the same audio-level samples the
 * telemetry sampler already reads:
 *
 *  - "connected" is set as soon as the room joins, before a single packet of audio has been
 *    heard in either direction, so a call that is connected but silent looks healthy;
 *  - a call that has gone silent mid-way keeps showing as connected until ICE notices, which
 *    can take far longer than the user's patience.
 *
 * Both are decisions over the sample stream, so they live here as a pure tracker with no
 * Android or LiveKit dependency. `honestConnected` and `fastDeathDetection` are separate flags;
 * with both off nothing reads this tracker.
 */
class CallMediaHealthTracker(
    private val configProvider: () => CallReliabilityConfigDto = { CallReliabilityRuntime.config() }
) {
    companion object {
        const val LEVEL_FLOOR = 0.02f
        const val CONFIRM_SAMPLES = 2
    }

    private var outboundSamples = 0
    private var inboundSamples = 0
    private var confirmed = false
    private var lastInboundAtMs = 0L
    private var lastOutboundAtMs = 0L
    private var startedAtMs = 0L
    private var lastSampleAtMs = 0L

    fun reset() {
        outboundSamples = 0
        inboundSamples = 0
        confirmed = false
        lastInboundAtMs = 0L
        lastOutboundAtMs = 0L
        startedAtMs = 0L
        lastSampleAtMs = 0L
    }

    /** Feed one sample; returns true when media has just been confirmed in both directions. */
    fun onSample(localLevel: Float, remoteLevel: Float, atMs: Long): Boolean {
        if (startedAtMs == 0L) startedAtMs = atMs
        lastSampleAtMs = atMs
        val out = localLevel > LEVEL_FLOOR
        val inbound = remoteLevel > LEVEL_FLOOR
        if (out) {
            outboundSamples += 1
            lastOutboundAtMs = atMs
        }
        if (inbound) {
            inboundSamples += 1
            lastInboundAtMs = atMs
        }
        if (!confirmed && outboundSamples >= CONFIRM_SAMPLES && inboundSamples >= CONFIRM_SAMPLES) {
            confirmed = true
            return true
        }
        return false
    }

    fun isMediaConfirmed(): Boolean = confirmed

    /**
     * True when nothing has been heard from the peer for `packetStallMs`, measured from the last
     * inbound sample (or from the first sample when nothing was ever heard).
     */
    fun isStalled(atMs: Long): Boolean {
        if (startedAtMs == 0L) return false
        val config = configProvider().death
        val stallMs = config.packetStallMs.toLong().coerceIn(1_000L, 15_000L)
        val reference = if (lastInboundAtMs > 0L) lastInboundAtMs else startedAtMs
        return atMs - reference >= stallMs
    }

    /** True when this device is sending and the peer has never been heard. */
    fun isOneWay(): Boolean = outboundSamples >= CONFIRM_SAMPLES && inboundSamples == 0

    fun lastInboundMs(): Long = lastInboundAtMs

    fun lastOutboundMs(): Long = lastOutboundAtMs
}

/**
 * Process-wide tracker the sampler feeds. Reads nothing and changes nothing unless
 * `honestConnected` or `fastDeathDetection` is on.
 */
object CallMediaHealthRuntime {
    private val tracker = CallMediaHealthTracker()

    fun isEnabled(): Boolean =
        CallReliabilityRuntime.isOn { it.honestConnected } || CallReliabilityRuntime.isOn { it.fastDeathDetection }

    fun onSample(localLevel: Float, remoteLevel: Float, atMs: Long): Boolean =
        if (!isEnabled()) false else tracker.onSample(localLevel, remoteLevel, atMs)

    fun isMediaConfirmed(): Boolean = isEnabled() && tracker.isMediaConfirmed()

    fun isOneWay(): Boolean = isEnabled() && tracker.isOneWay()

    fun isStalled(atMs: Long = System.currentTimeMillis()): Boolean = isEnabled() && tracker.isStalled(atMs)

    fun reset() {
        tracker.reset()
    }
}
