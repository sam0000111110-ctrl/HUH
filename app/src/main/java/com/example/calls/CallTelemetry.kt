package com.example.calls

import android.util.Log
import com.example.BuildConfig
import com.google.firebase.auth.FirebaseAuth
import io.livekit.android.room.Room
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await

/**
 * Per-call quality sampling, and the upload that turns it into the admin summary.
 *
 * Everything here is off unless `CALL_RELIABILITY_TELEMETRY` is on: with the flag off the
 * sampler never starts, nothing is uploaded and the call path behaves exactly as before.
 *
 * What is sampled is what the client actually knows without extra native work: the local
 * microphone level and the loudest remote level the room reports. That is enough to catch the
 * case users describe as "I can't hear them" while the call still shows as connected.
 */
class CallTelemetryCollector(
    private val configProvider: () -> CallReliabilityConfigDto = { CallReliabilityRuntime.config() },
    private val now: () -> Long = System::currentTimeMillis
) {
    companion object {
        const val MAX_SAMPLES = 120
    }

    private val samples = ArrayList<CallTelemetrySampleDto>()
    private var lastSampleAtMs = 0L

    fun isEnabled(): Boolean = configProvider().flags.telemetry

    /** Record one sample, at most one per `localSampleMs`. Returns true when it was kept. */
    fun recordSample(localLevel: Float, remoteLevel: Float): Boolean {
        if (!isEnabled()) return false
        val at = now()
        val interval = configProvider().telemetry.localSampleMs
        if (lastSampleAtMs != 0L && at - lastSampleAtMs < interval) return false
        lastSampleAtMs = at
        if (samples.size >= MAX_SAMPLES) samples.removeAt(0)
        samples.add(
            CallTelemetrySampleDto(
                atMs = at,
                audioInLevel = remoteLevel.coerceIn(0f, 1f),
                audioOutLevel = localLevel.coerceIn(0f, 1f)
            )
        )
        return true
    }

    fun pendingCount(): Int = samples.size

    /** Take everything buffered, leaving the collector empty. */
    fun drain(): List<CallTelemetrySampleDto> {
        if (samples.isEmpty()) return emptyList()
        val out = samples.toList()
        samples.clear()
        return out
    }

    fun reset() {
        samples.clear()
        lastSampleAtMs = 0L
    }
}

/**
 * One-way audio as the client can see it: the microphone is sending something and nothing is
 * coming back for a whole window. Used to flag the call in the upload rather than to change
 * call behaviour.
 */
object OneWayAudioDetector {
    const val LEVEL_FLOOR = 0.02f

    fun detect(samples: List<CallTelemetrySampleDto>, windowMs: Int): String {
        if (samples.size < 2) return "unknown"
        val end = samples.last().atMs
        val window = samples.filter { end - it.atMs <= windowMs }
        if (window.size < 2) return "unknown"
        val out = window.maxOf { it.audioOutLevel }
        val inbound = window.maxOf { it.audioInLevel }
        return when {
            out <= LEVEL_FLOOR && inbound <= LEVEL_FLOOR -> "no-media"
            inbound <= LEVEL_FLOOR -> "no-inbound"
            out <= LEVEL_FLOOR -> "no-outbound"
            else -> "two-way"
        }
    }
}

/**
 * MOS from the numbers a WebRTC stack reports, with a simplified E-model. Missing inputs give
 * null rather than a made-up score, so the admin summary never averages a guess.
 */
object CallMosEstimator {
    fun estimate(jitterMs: Double?, lossPct: Double?, rttMs: Double?): Double? {
        if (jitterMs == null && lossPct == null && rttMs == null) return null
        val jitter = (jitterMs ?: 0.0).coerceIn(0.0, 500.0)
        val loss = (lossPct ?: 0.0).coerceIn(0.0, 100.0)
        val rtt = (rttMs ?: 0.0).coerceIn(0.0, 5000.0)
        val delay = rtt / 2 + jitter * 2
        val impairment = 1.0 + 0.05 * delay.coerceAtMost(400.0) + 0.6 * loss
        val r = (93.2 - impairment).coerceIn(0.0, 100.0)
        val mos = 1.0 + 0.035 * r + 0.000007 * r * (r - 60.0) * (100.0 - r)
        return mos.coerceIn(1.0, 4.5)
    }
}

/** Uploads buffered samples to the backend; fire and forget, like the ring ack. */
object CallTelemetry {
    private const val TAG = "CallTelemetry"
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val collector = CallTelemetryCollector()
    private var samplerJob: Job? = null
    private var flushJob: Job? = null

    fun isEnabled(): Boolean = collector.isEnabled()

    /**
     * The sampler feeds two things: the uploaded samples (the telemetry flag) and the
     * media-health tracker behind `honestConnected` and `fastDeathDetection`. Gating the sampler
     * on telemetry alone left those two flags silently doing nothing when telemetry was off.
     */
    fun shouldRunSampler(): Boolean = collector.isEnabled() || CallMediaHealthRuntime.isEnabled()

    fun start(room: Room, callId: String) {
        if (callId.isBlank() || !shouldRunSampler()) return
        stop()
        val config = CallReliabilityRuntime.config()
        val sampleMs = config.telemetry.localSampleMs.toLong().coerceAtLeast(500L)
        val flushMs = config.telemetry.serverSampleMs.toLong().coerceAtLeast(2_000L)
        samplerJob = scope.launch {
            try {
                while (isActive) {
                    delay(sampleMs)
                    val local = room.localParticipant.audioLevel
                    val remote = room.remoteParticipants.values.maxOfOrNull { it.audioLevel } ?: 0f
                    val atMs = System.currentTimeMillis()
                    collector.recordSample(local, remote)
                    // Same samples answer "is media really flowing" for the honest-connected and
                    // fast-death flags; both are off by default.
                    CallMediaHealthRuntime.onSample(local, remote, atMs)
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (t: Throwable) {
                Log.w(TAG, "sampler stopped: ${t.message}")
            }
        }
        flushJob = scope.launch {
            try {
                while (isActive) {
                    delay(flushMs)
                    flush(callId)
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (t: Throwable) {
                Log.w(TAG, "flush loop stopped: ${t.message}")
            }
        }
    }

    /** Stop sampling and send whatever is still buffered. */
    fun stop(callId: String? = null) {
        samplerJob?.cancel()
        flushJob?.cancel()
        samplerJob = null
        flushJob = null
        val remaining = collector.drain()
        collector.reset()
        CallMediaHealthRuntime.reset()
        if (!remaining.isEmpty() && !callId.isNullOrBlank()) {
            scope.launch { post(callId, remaining) }
        }
    }

    private suspend fun flush(callId: String) {
        val pending = collector.drain()
        if (pending.isEmpty()) return
        post(callId, pending)
    }

    private suspend fun post(callId: String, samples: List<CallTelemetrySampleDto>) {
        val baseUrl = BuildConfig.CALL_BACKEND_URL.trim()
        val allowed = baseUrl.startsWith("https://") || (BuildConfig.DEBUG && baseUrl.startsWith("http://"))
        if (!allowed) return
        try {
            val token = FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
            if (token.isNullOrBlank()) return
            CallBackendApi.create(baseUrl).postCallTelemetry(
                "Bearer $token",
                callId,
                CallTelemetryRequestDto(samples = samples)
            )
        } catch (t: Throwable) {
            Log.w(TAG, "telemetry upload failed: ${t.message}")
        }
    }
}
