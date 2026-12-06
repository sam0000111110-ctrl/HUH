package com.example.calls

import android.util.Log
import com.example.BuildConfig
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await

/**
 * What the sender does when the link is poor, and what it is allowed to spend.
 *
 * Two flags from the plan share this: `audioPriority` (audio keeps going, video gives way first)
 * and `dataSaver` (lower video caps on mobile data and on relayed calls). Both read the same
 * server-owned numbers, and both are decisions, so they live here as pure functions.
 */
class CallNetworkPolicy(private val config: CallReliabilityConfigDto) {

    /** Video cap for this connection: mobile data and relayed calls cost more and get less. */
    fun videoBitrateKbps(onMobileData: Boolean, relayed: Boolean): Int {
        val mobile = config.degrade.videoBitrateMobileKbps.coerceIn(100, 4000)
        val turn = config.degrade.videoBitrateTurnKbps.coerceIn(100, 4000)
        if (!config.flags.dataSaver) return 4000
        return when {
            relayed -> turn
            onMobileData -> mobile
            else -> 4000
        }
    }

    /**
     * The video encoding the data-saver cap allows, in bits per second, or null when the flag is off.
     *
     * LiveKit 2.30.0 has no per-call camera options on `setCameraEnabled(Boolean)`: it publishes the
     * camera with the participant's `videoTrackPublishDefaults`, so the cap is applied there, before
     * the camera is turned on. Null means "publish exactly as before", which is the flag-off path.
     */
    fun videoEncodingBps(onMobileData: Boolean, relayed: Boolean): Int? =
        if (!config.flags.dataSaver) null else videoBitrateKbps(onMobileData, relayed) * 1000

    fun audioBitrateKbps(): Int = config.degrade.audioBitrateKbps.coerceIn(8, 128)

    /**
     * When audio priority is on and the link is weak, video is the first thing to give way. Audio
     * is never dropped for quality reasons: a silent call is worse than a still picture.
     */
    fun shouldDisableVideo(linkWeak: Boolean, videoEnabled: Boolean): Boolean =
        config.flags.audioPriority && linkWeak && videoEnabled

    fun shouldKeepAudioOnly(linkWeak: Boolean): Boolean = config.flags.audioPriority && linkWeak
}

/**
 * What to do when something interrupts the call: another call arrives, the app loses audio focus,
 * the headset is pulled, or the microphone disappears. The plan's `interruptions` flag says the
 * call must not end for any of these; it pauses what it must and resumes afterwards.
 */
enum class InterruptionAction {
    NONE,
    MUTE_MIC,
    DISABLE_VIDEO,
    PAUSE_BOTH,
    RESUME
}

object CallInterruptionPolicy {
    fun onAudioFocusLost(config: CallReliabilityConfigDto, transient: Boolean): InterruptionAction =
        when {
            !config.flags.interruptions -> InterruptionAction.NONE
            transient -> InterruptionAction.MUTE_MIC
            else -> InterruptionAction.PAUSE_BOTH
        }

    fun onAudioFocusGained(config: CallReliabilityConfigDto): InterruptionAction =
        if (config.flags.interruptions) InterruptionAction.RESUME else InterruptionAction.NONE

    fun onHeadsetUnplugged(config: CallReliabilityConfigDto): InterruptionAction =
        if (config.flags.interruptions) InterruptionAction.MUTE_MIC else InterruptionAction.NONE

    fun onMicrophoneLost(config: CallReliabilityConfigDto): InterruptionAction =
        if (config.flags.interruptions) InterruptionAction.PAUSE_BOTH else InterruptionAction.NONE

    /** A GSM call or alarm takes the audio path; video can stay, the microphone cannot. */
    fun onSystemCallStarted(config: CallReliabilityConfigDto): InterruptionAction =
        if (config.flags.interruptions) InterruptionAction.MUTE_MIC else InterruptionAction.NONE
}

/**
 * Fetches and holds a short-lived call token before it is needed, so accepting a call does not
 * wait for a round trip. Off unless `startupSpeed` is on; a failure here changes nothing.
 */
object CallPrewarm {
    private const val TAG = "CallPrewarm"

    @Volatile
    private var token: String? = null

    @Volatile
    private var livekitUrl: String? = null

    @Volatile
    private var expiresAtMs: Long = 0L

    @Volatile
    private var cachedCallId: String? = null

    fun isEnabled(): Boolean = CallReliabilityRuntime.isOn { it.startupSpeed }

    fun cachedToken(): String? {
        if (!isEnabled()) return null
        if (System.currentTimeMillis() > expiresAtMs - 30_000) return null
        return token
    }

    /** The cached token, but only when it was issued for this exact call. */
    fun cachedTokenFor(callId: String): String? {
        if (callId.isBlank() || cachedCallId != callId) return null
        return cachedToken()
    }

    fun cachedUrl(): String? = livekitUrl

    fun consume() {
        token = null
        livekitUrl = null
        expiresAtMs = 0L
        cachedCallId = null
    }

    /** Ask the server for a token for this call in the background, before the user accepts. */
    fun warm(callId: String) {
        if (callId.isBlank()) return
        if (!isEnabled()) return
        val baseUrl = BuildConfig.CALL_BACKEND_URL.trim()
        val allowed = baseUrl.startsWith("https://") || (BuildConfig.DEBUG && baseUrl.startsWith("http://"))
        if (!allowed) return
        CoroutineScope(SupervisorJob() + Dispatchers.IO).launch {
            try {
                val authToken = FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
                if (authToken.isNullOrBlank()) return@launch
                val response = CallBackendApi.create(baseUrl).prewarmCall("Bearer $authToken", CallPrewarmRequestDto(callId = callId))
                val body = response.body()
                if (response.isSuccessful && body?.token != null) {
                    token = body.token
                    livekitUrl = body.livekitUrl
                    expiresAtMs = body.expiresAtMs ?: 0L
                    cachedCallId = callId
                }
            } catch (t: Throwable) {
                Log.w(TAG, "prewarm failed: ${t.message}")
            }
        }
    }
}
