package com.example.calls

/**
 * Two decisions the call makes badly today: it never steps video down when the link gets tight,
 * and when a call sounds bad nobody can say whether the cause is this phone's network, the
 * other side's, or this device.
 *
 * Both are pure functions over samples the telemetry sampler already collects, so they are
 * cheap to test and cheap to leave switched off: `degradationLadder` and `causeAttribution`.
 */

/** What the sender should do with its own bitrate right now. */
enum class DegradationAction {
    HOLD,
    STEP_DOWN,
    STEP_UP
}

/**
 * Step down after `downswitchSamples` bad samples in a row, step back up only after the link has
 * been stable for `upswitchStableMs`, and never move again inside `cooldownMs`. That is the
 * hysteresis the plan asks for: no flapping between bitrates on a link that is merely noisy.
 */
class CallDegradationLadder(private val config: CallDegradeConfigDto) {

    private var badSamples = 0
    private var goodSinceMs: Long? = null
    private var lastChangeAtMs: Long = 0L
    private var degraded = false

    fun isDegraded(): Boolean = degraded

    fun onScore(score: Int, atMs: Long): DegradationAction {
        val bad = score <= config.degradationScoreThreshold.coerceIn(1, 5)
        val good = score >= config.recoveryScoreThreshold.coerceIn(1, 5)
        if (lastChangeAtMs != 0L && atMs - lastChangeAtMs < config.cooldownMs) {
            // Inside the cooldown the ladder holds, but it keeps counting so the next decision
            // is not blind.
            if (bad) badSamples += 1 else if (good) badSamples = 0
            return DegradationAction.HOLD
        }
        if (!degraded) {
            if (bad) {
                badSamples += 1
                if (badSamples >= config.downswitchSamples.coerceIn(1, 10)) {
                    degraded = true
                    badSamples = 0
                    goodSinceMs = null
                    lastChangeAtMs = atMs
                    return DegradationAction.STEP_DOWN
                }
            } else {
                badSamples = 0
            }
            return DegradationAction.HOLD
        }
        if (good) {
            if (goodSinceMs == null) goodSinceMs = atMs
            if (atMs - (goodSinceMs ?: atMs) >= config.upswitchStableMs) {
                degraded = false
                goodSinceMs = null
                lastChangeAtMs = atMs
                return DegradationAction.STEP_UP
            }
        } else {
            goodSinceMs = null
        }
        return DegradationAction.HOLD
    }

    fun reset() {
        badSamples = 0
        goodSinceMs = null
        lastChangeAtMs = 0L
        degraded = false
    }
}

/** Where the trouble most likely is, before deciding what to do about it. */
enum class CauseAttribution {
    MY_NETWORK,
    PEER_NETWORK,
    MY_DEVICE,
    UNKNOWN
}

/**
 * Attribute a bad call. If this side's own outbound media is healthy but nothing is coming back,
 * the peer's side is the likely cause; if both directions are bad, this side's network is; if
 * the network looks fine but the microphone never produced audio, the device is.
 */
object CauseAttributor {
    const val LEVEL_FLOOR = 0.02f

    fun attribute(
        localLevel: Float,
        remoteLevel: Float,
        localNetworkHealthy: Boolean,
        remoteNetworkHealthy: Boolean?
    ): CauseAttribution {
        val sending = localLevel > LEVEL_FLOOR
        val receiving = remoteLevel > LEVEL_FLOOR
        if (!sending && localNetworkHealthy) return CauseAttribution.MY_DEVICE
        if (localNetworkHealthy && remoteNetworkHealthy == false) return CauseAttribution.PEER_NETWORK
        if (!localNetworkHealthy) return CauseAttribution.MY_NETWORK
        if (sending && !receiving) return CauseAttribution.PEER_NETWORK
        return CauseAttribution.UNKNOWN
    }
}
