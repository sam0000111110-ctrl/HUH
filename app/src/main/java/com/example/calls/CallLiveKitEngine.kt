package com.example.calls

import android.content.Context
import android.util.Log
import io.livekit.android.LiveKit
import io.livekit.android.RoomOptions
import io.livekit.android.events.RoomEvent
import io.livekit.android.renderer.TextureViewRenderer
import io.livekit.android.room.Room
import io.livekit.android.room.participant.ConnectionQuality
import io.livekit.android.room.track.CameraPosition
import io.livekit.android.room.track.LocalVideoTrack
import io.livekit.android.room.track.Track
import io.livekit.android.room.track.VideoEncoding
import io.livekit.android.room.track.VideoTrack
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * Real-time LiveKit SFU Media Engine for 1-on-1 audio & video calls.
 * Supports Adaptive Simulcast, Dynacast, automatic reconnect on weak networks,
 * audio-priority fallback, camera switching, and automatic teardown on peer exit.
 */
class CallLiveKitEngine internal constructor(
    private val appContext: Context,
    /**
     * The rule the five failure sites publish a disconnected state through. A failed retry is not
     * one of them: it builds its state through [LiveConnectionRules.retryResult]. Injected so a test can see that a call site went
     * through the rule rather than building the state inline; the default is the shipped rules.
     */
    private val stateRules: CallStateRules = LiveCallStateRules,
    /**
     * Builds the room this engine connects with. The default is the SDK's own factory; a test
     * passes one that throws, which is the only way to drive the failure paths without a LiveKit
     * runtime, since the engine otherwise builds its own [Room].
     */
    private val createRoom: (Context) -> Room = { ctx ->
        LiveKit.create(
            appContext = ctx.applicationContext,
            options = RoomOptions(
                adaptiveStream = true,
                dynacast = true
            )
        )
    }
) {

    companion object {
        private const val TAG = "CallLiveKitEngine"

        /** How often the degradation ladder looks at the connection. One second is the sampler's
         * own interval; two is enough for a decision that then holds for a cooldown. */
        private const val DEGRADATION_TICK_MS = 2_000L

        /** Frame rate kept when the data-saver cap applies and the SDK has no rate of its own. */
        private const val DEFAULT_CAMERA_FPS = 24
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var room: Room? = null
    private var telemetryCallId: String? = null
    private var videoSuppressed = false
    private var stallReported = false
    private var eventJob: Job? = null
    private var stallJob: Job? = null
    private var qualityJob: Job? = null
    private var ladder: CallDegradationLadder? = null
    private var reconnectController: CallReconnectController? = null

    private val _localVideoTrack = MutableStateFlow<VideoTrack?>(null)
    val localVideoTrack: StateFlow<VideoTrack?> = _localVideoTrack.asStateFlow()

    private val _remoteVideoTrack = MutableStateFlow<VideoTrack?>(null)
    val remoteVideoTrack: StateFlow<VideoTrack?> = _remoteVideoTrack.asStateFlow()

    private val _isConnected = MutableStateFlow(false)
    val isConnected: StateFlow<Boolean> = _isConnected.asStateFlow()

    /**
     * The one state a screen renders. `isConnected` stays for the callers that already read it,
     * but a boolean cannot say why a room ended or whether a retry can work, and a viewer whose
     * token expired had nothing at all to read.
     */
    private val _connectionState = MutableStateFlow<LiveConnectionState>(LiveConnectionState.Idle)
    val connectionState: StateFlow<LiveConnectionState> = _connectionState.asStateFlow()
    private var connectionRole = LiveConnectionRole.SUBSCRIBER
    private var lastRejoin: (suspend (String) -> CallRejoinOutcome)? = null
    private var lastRejoinKey = ""
    private var serverEndReason: String? = null
    private var connectTimeoutJob: Job? = null
    private var reconnectAttempts = 0

    fun initRenderer(renderer: TextureViewRenderer) {
        try {
            room?.initVideoRenderer(renderer)
        } catch (t: Throwable) {
            Log.w(TAG, "initRenderer skipped: ${t.message}")
        }
    }

    suspend fun connect(
        livekitUrl: String,
        token: String,
        enableVideo: Boolean,
        publishMedia: Boolean = true,
        endOnRemoteLeave: Boolean = true,
        onReconnecting: () -> Unit,
        onReconnected: () -> Unit,
        onRemoteParticipantLeft: () -> Unit,
        onRemoteParticipantJoined: () -> Unit = {},
        onConnectionQualityWeak: (Boolean) -> Unit,
        onCauseAttributed: (CauseAttribution) -> Unit = {},
        onDisconnected: (String?) -> Unit,
        callId: String? = null,
        onMediaStalled: () -> Unit = {},
        /**
         * What to do when the SDK's own reconnect gives up: fetch a fresh token and rejoin. Only
         * used when `recoveryLadder` is on; with the flag off this is never called and the call
         * path is exactly what it was. Null means "this caller has no way to rejoin".
         *
         * A refusal comes back as [CallRejoinOutcome.Refused] carrying the server's error code, so a
         * stream that no longer exists is not reported as a connection that failed.
         */
        rejoin: (suspend (String) -> CallRejoinOutcome)? = null
    ): Boolean {
        if (livekitUrl.isBlank() || token.isBlank()) {
            return false
        }

        disconnect()
        // What a screen reads from here on: connecting, then connected or an honest disconnect.
        connectionRole = if (publishMedia) LiveConnectionRole.PUBLISHER else LiveConnectionRole.SUBSCRIBER
        // A rejoin closure with no key can fetch nothing, so it is not a way back: keeping it would
        // let retry() report a network failure and offer a button that can never succeed.
        val key = LiveConnectionRules.rejoinKey(callId, rejoin != null, CallRecoveryRuntime.isEnabled())
        lastRejoin = if (key != null) rejoin else null
        lastRejoinKey = key ?: ""
        serverEndReason = null
        reconnectAttempts = 0
        _connectionState.value = LiveConnectionState.Connecting(
            System.currentTimeMillis() + LiveConnectionRules.CONNECT_TIMEOUT_MS
        )
        connectTimeoutJob?.cancel()
        connectTimeoutJob = scope.launch {
            delay(LiveConnectionRules.CONNECT_TIMEOUT_MS)
            if (_connectionState.value is LiveConnectionState.Connecting) {
                _connectionState.value = stateRules.connectTimedOut(lastRejoin != null)
            }
        }

        return try {
            val createdRoom = createRoom(appContext)
            room = createdRoom

            eventJob = scope.launch {
                createdRoom.events.events.collect { event ->
                    when (event) {
                        is RoomEvent.Reconnecting -> {
                            reconnectAttempts += 1
                            _connectionState.value = LiveConnectionState.Reconnecting(reconnectAttempts)
                            // The ladder only observes and logs while the flag is off.
                            telemetryCallId?.let { CallRecoveryRuntime.start(it) }
                            // With the flag on it also acts: the stages become rejoin attempts, so a
                            // call the SDK gave up on can still come back instead of ending.
                            if (rejoin != null && callId != null && CallRecoveryRuntime.isEnabled()) {
                                val config = CallReliabilityRuntime.config()
                                val controller = reconnectController ?: CallReconnectController(
                                    plan = CallRecoveryPlan(config.recovery, config.stateMachine.rejoinWindowMs),
                                    maxAttempts = config.recovery.maxAttempts,
                                    rejoin = rejoin,
                                    // The state and the caller are told the same thing at the same
                                    // moment: a terminal refusal leaves a terminal state, not a
                                    // Reconnecting one the ladder has already given up on.
                                    onTerminal = { code ->
                                        val result = LiveConnectionRules.retryResult(
                                            ok = false,
                                            failureCode = code,
                                            serverEndedReason = serverEndReason,
                                            role = connectionRole
                                        )
                                        _isConnected.value = result.isConnected
                                        _connectionState.value = result.state
                                    },
                                    onExhausted = { reason -> onDisconnected(reason) }
                                ).also { reconnectController = it }
                                controller.start(scope, callId)
                            }
                            onReconnecting()
                        }
                        is RoomEvent.Reconnected -> {
                            reconnectController?.cancel()
                            CallRecoveryRuntime.noteReconnected()
                            reconnectAttempts = 0
                            _connectionState.value = LiveConnectionState.Connected(connectionRole)
                            onReconnected()
                        }
                        is RoomEvent.Disconnected -> {
                            reconnectController?.cancel()
                            _isConnected.value = false
                            _remoteVideoTrack.value = null
                            // The local one too: a camera track outliving the room it belonged to
                            // is a picture of a connection that no longer exists, and the stream
                            // screen would draw it instead of the card that says so.
                            _localVideoTrack.value = null
                            // A stream the server ended is not retried: the room is gone on purpose.
                            _connectionState.value = stateRules.disconnected(
                                event.error?.message,
                                serverEndReason,
                                lastRejoin != null
                            )
                            onDisconnected(event.error?.message)
                        }
                        is RoomEvent.ParticipantDisconnected -> {
                            if (endOnRemoteLeave) {
                                onRemoteParticipantLeft()
                            }
                        }
                        is RoomEvent.ParticipantConnected -> {
                            // A peer who dropped and reconnected comes back through here, which is
                            // what cancels the grace window instead of ending the call.
                            if (event.participant != createdRoom.localParticipant) {
                                onRemoteParticipantJoined()
                            }
                        }
                        is RoomEvent.TrackSubscribed -> {
                            val track = event.track
                            if (track is VideoTrack && event.participant != createdRoom.localParticipant) {
                                _remoteVideoTrack.value = track
                            }
                        }
                        is RoomEvent.TrackUnsubscribed -> {
                            if (event.track == _remoteVideoTrack.value) {
                                _remoteVideoTrack.value = null
                            }
                        }
                        is RoomEvent.ConnectionQualityChanged -> {
                            val weak = event.quality == ConnectionQuality.POOR || event.quality == ConnectionQuality.LOST
                            // Audio priority: video gives way first, and comes back when the link does.
                            // When the degradation ladder is on it owns this decision instead, because
                            // it applies hysteresis; two owners would fight over the camera.
                            if (CallReliabilityRuntime.isOn { it.audioPriority } && !CallReliabilityRuntime.isOn { it.degradationLadder }) {
                                if (weak && !videoSuppressed && createdRoom.localParticipant.getTrackPublication(Track.Source.CAMERA) != null) {
                                    videoSuppressed = true
                                    createdRoom.localParticipant.setCameraEnabled(false)
                                } else if (!weak && videoSuppressed) {
                                    videoSuppressed = false
                                    createdRoom.localParticipant.setCameraEnabled(enableVideo)
                                }
                            }
                            onConnectionQualityWeak(weak)
                        }
                        else -> Unit
                    }
                }
            }

            createdRoom.connect(url = livekitUrl, token = token)
            _isConnected.value = true
            connectTimeoutJob?.cancel()
            connectTimeoutJob = null
            _connectionState.value = LiveConnectionState.Connected(connectionRole)

            if (publishMedia) {
                createdRoom.localParticipant.setMicrophoneEnabled(true)
                applyPublishCaps(createdRoom, appContext, token)
                createdRoom.localParticipant.setCameraEnabled(enableVideo)

                val localCamPub = createdRoom.localParticipant.getTrackPublication(Track.Source.CAMERA)
                _localVideoTrack.value = localCamPub?.track as? VideoTrack
            } else {
                _localVideoTrack.value = null
            }
            // Off unless the telemetry flag is on; the sampler only reads audio levels.
            if (callId != null) {
                telemetryCallId = callId
                CallTelemetry.start(createdRoom, callId)
                CallHeartbeat.start(callId)
                // Off unless networkChangeTrigger is on: starts recovery timing on a network change.
                CallNetworkWatcher.start(appContext, callId)
            }
            // Fast death detection: if the peer goes silent for packetStallMs, say so once.
            if (CallReliabilityRuntime.isOn { it.fastDeathDetection }) {
                stallReported = false
                stallJob = scope.launch {
                    try {
                        while (isActive) {
                            delay(1000)
                            if (!stallReported && CallMediaHealthRuntime.isStalled()) {
                                stallReported = true
                                onMediaStalled()
                            }
                        }
                    } catch (cancelled: kotlinx.coroutines.CancellationException) {
                        throw cancelled
                    } catch (_: Throwable) {
                        // a watchdog that fails is silent on purpose
                    }
                }
            }
            // One quality tick serves two flags, because both need the same look at the connection
            // every couple of seconds. With both off the loop never starts and nothing here runs.
            //
            // degradationLadder: the ladder decides when video gives way and when it comes back,
            // with hysteresis, so a merely noisy link does not flap the camera.
            // causeAttribution: work out whether the trouble is this phone's network, the other
            // side's, or this device's microphone, and hand that to the UI once per change.
            val ladderOn = CallReliabilityRuntime.isOn { it.degradationLadder }
            val causeOn = CallReliabilityRuntime.isOn { it.causeAttribution }
            if (ladderOn || causeOn) {
                val activeLadder = if (ladderOn) CallDegradationLadder(CallReliabilityRuntime.config().degrade) else null
                ladder = activeLadder
                var lastCause: CauseAttribution? = null
                qualityJob = scope.launch {
                    try {
                        while (isActive) {
                            delay(DEGRADATION_TICK_MS)
                            val quality = createdRoom.localParticipant.connectionQuality
                            if (activeLadder != null) {
                                val score = when (quality) {
                                    ConnectionQuality.EXCELLENT -> 5
                                    ConnectionQuality.GOOD -> 4
                                    ConnectionQuality.POOR -> 2
                                    ConnectionQuality.LOST -> 1
                                    else -> 3
                                }
                                when (activeLadder.onScore(score, System.currentTimeMillis())) {
                                    DegradationAction.STEP_DOWN -> {
                                        if (!videoSuppressed && createdRoom.localParticipant.getTrackPublication(Track.Source.CAMERA) != null) {
                                            videoSuppressed = true
                                            createdRoom.localParticipant.setCameraEnabled(false)
                                        }
                                    }
                                    DegradationAction.STEP_UP -> {
                                        if (videoSuppressed) {
                                            videoSuppressed = false
                                            createdRoom.localParticipant.setCameraEnabled(enableVideo)
                                        }
                                    }
                                    DegradationAction.HOLD -> Unit
                                }
                            }
                            if (causeOn) {
                                val localLevel = createdRoom.localParticipant.audioLevel
                                val remoteLevel = createdRoom.remoteParticipants.values.maxOfOrNull { it.audioLevel } ?: 0f
                                val healthy = quality == ConnectionQuality.EXCELLENT || quality == ConnectionQuality.GOOD
                                val cause = CauseAttributor.attribute(
                                    localLevel = localLevel,
                                    remoteLevel = remoteLevel,
                                    localNetworkHealthy = healthy,
                                    remoteNetworkHealthy = null
                                )
                                if (cause != lastCause) {
                                    lastCause = cause
                                    onCauseAttributed(cause)
                                }
                            }
                        }
                    } catch (cancelled: kotlinx.coroutines.CancellationException) {
                        throw cancelled
                    } catch (_: Throwable) {
                        // A tick that fails leaves the call exactly as it was.
                    }
                }
            }

            true
        } catch (t: Throwable) {
            Log.e(TAG, "LiveKit connect failed: ${t.message}", t)
            disconnect()
            _connectionState.value = stateRules.joinFailed(t.message, lastRejoin != null)
            onDisconnected(t.message)
            false
        }
    }

    /**
     * Rejoins the room this engine already holds, on a freshly minted token.
     *
     * The SDK reconnects on its own with the token it was given, and that token expires after an
     * hour, so the reconnect it cannot finish is the one this covers: same room, same renderer, new
     * token. Only reached through the recovery ladder (`recoveryLadder`), never with the flag off.
     *
     * Returns false when there is nothing to rejoin or the attempt failed; the caller counts that as
     * a failed attempt and the ladder decides what happens next.
     */
    suspend fun reconnectRoom(livekitUrl: String, token: String, enableVideo: Boolean): Boolean {
        val current = room ?: return false
        if (livekitUrl.isBlank() || token.isBlank()) return false
        return try {
            current.connect(url = livekitUrl, token = token)
            _isConnected.value = true
            reconnectAttempts = 0
            _connectionState.value = LiveConnectionState.Connected(connectionRole)
            current.localParticipant.setMicrophoneEnabled(true)
            current.localParticipant.setCameraEnabled(enableVideo)
            val publication = current.localParticipant.getTrackPublication(Track.Source.CAMERA)
            _localVideoTrack.value = publication?.track as? VideoTrack
            true
        } catch (t: Throwable) {
            Log.w(TAG, "rejoin failed: ${t.message}")
            _connectionState.value = stateRules.disconnected(t.message, null, lastRejoin != null)
            false
        }
    }

    /**
     * The server says this stream is over: a moderator ended it, or the host did. There is nothing
     * to retry, and the screen must leave the room instead of holding a frozen frame.
     *
     * This is the app's end of the takedown fix: a moderation confirmation now really closes the
     * LiveKit room, so the SDK also reports the disconnect on its own, and this call covers the
     * case where the app learns from an answer first.
     */
    fun noteServerStreamEnded(reason: String? = null) {
        serverEndReason = reason ?: "ended"
        // Both sources of truth move together. Leaving the boolean true while the state says
        // Disconnected is exactly the drift this type exists to remove, even though nothing in the
        // app reads the boolean today.
        _isConnected.value = false
        _connectionState.value = stateRules.serverEnded(serverEndReason)
    }

    /**
     * Publish a connection state from outside the connect path.
     *
     * The screen reads this engine's state and nothing else, so a test that renders the screen has
     * no room to fail and no way to make the engine report a disconnected room without one. This is
     * that way: internal, so it stays off the module's surface, and named so no production path can
     * reach for it by accident.
     */
    internal fun publishConnectionStateForTest(state: LiveConnectionState) {
        _connectionState.value = state
    }

    /**
     * Try the room again on a fresh token.
     *
     * The `rejoin` closure the caller passed to [connect] is what fetches one, so a screen needs
     * nothing but this call; false means there is no way back and the state stays disconnected. A
     * refusal that carries the server's code for a stream or call that is gone leaves a state that
     * is not retryable, so the screen stops offering a button that cannot work. The state moves to
     * [LiveConnectionState.Reconnecting] while the attempt runs, so a screen can show it without
     * tracking a second flag.
     */
    suspend fun retry(): Boolean {
        // No rejoin closure means this connection was never given a way back. Nothing was attempted,
        // so this is not a failed retry and the state is left exactly as it was.
        val rejoin = lastRejoin ?: run {
            Log.i(TAG, "retry skipped: this connection has no rejoin closure")
            return false
        }
        if (_connectionState.value is LiveConnectionState.Connected) return true
        reconnectAttempts += 1
        // Written before the attempt and not rolled back: a cancelled retry leaves the engine at
        // `Reconnecting(n)` rather than returning to `Connected`. Harmless while the only caller is
        // the viewModel scope being cancelled; it matters the day a second caller wraps `retry()`
        // in `withTimeout`.
        _connectionState.value = LiveConnectionState.Reconnecting(reconnectAttempts)
        // The server's own code on a refusal, when it sent one. A closure that throws or never
        // reaches the server leaves this null, which is a failure worth retrying.
        var refusedCode: String? = null
        val ok = try {
            when (val outcome = rejoin(lastRejoinKey)) {
                is CallRejoinOutcome.Joined -> true
                is CallRejoinOutcome.Refused -> {
                    refusedCode = outcome.code
                    false
                }
            }
        } catch (c: kotlinx.coroutines.CancellationException) {
            // The retry runs in the caller's scope, so a cancelled screen reaches this catch. That
            // is not a failed rejoin: answering false here turns the cancellation into a
            // disconnected state, which is the invented refusal `CallReconnectSource` no longer
            // makes one frame below.
            throw c
        } catch (t: Throwable) {
            Log.w(TAG, "retry failed: ${t.message}")
            false
        }
        // A refused token for a stream that is over is the stream ending, not the network failing.
        // That holds whether or not noteServerStreamEnded was ever called on this connection.
        // Both sources of truth are decided together and written in the same order
        // noteServerStreamEnded uses on the way out. A failed retry that ran after a successful
        // connect used to leave the boolean true while the state said disconnected.
        val result = LiveConnectionRules.retryResult(
            ok = ok,
            failureCode = refusedCode,
            serverEndedReason = serverEndReason,
            role = connectionRole
        )
        _isConnected.value = result.isConnected
        _connectionState.value = result.state
        if (ok) {
            reconnectAttempts = 0
        }
        return ok
    }

    suspend fun setMicrophoneMuted(muted: Boolean) {
        try {
            room?.localParticipant?.setMicrophoneEnabled(!muted)
        } catch (t: Throwable) {
            Log.w(TAG, "setMicrophoneMuted failed: ${t.message}")
        }
    }

    /**
     * Applies the publish caps to this room's camera publish defaults, before the camera is
     * published: the data-saver cap when `dataSaver` is on, and the cap the server put in this
     * token (`PublishCapPolicy`, `docs/LIVEKIT_COST.md`). A failure here is logged and skipped: a
     * call must never fail to start because a bitrate cap could not be set.
     *
     * The relayed half of the policy is deliberately not wired: LiveKit's public API does not expose
     * the selected ICE candidate pair, so the app cannot tell a relayed call from a direct one and
     * capping on a guess would cost quality for nothing. On mobile data the cap is the server's
     * `videoBitrateMobileKbps`.
     */
    private fun applyPublishCaps(room: Room, context: Context, token: String) {
        val dataSaverBps = if (CallReliabilityRuntime.isOn { it.dataSaver }) {
            CallNetworkPolicy(CallReliabilityRuntime.config()).videoEncodingBps(
                onMobileData = CallNetworkWatcher.isOnMobileData(context),
                relayed = false
            )
        } else {
            null
        }
        // The cap the server put in this token (`PublishCapPolicy`). Null when the server did not
        // issue one, which is the flag-off path: the publish settings are then exactly what the
        // data-saver block above makes them.
        val serverCap = PublishCapPolicy.fromToken(token)
        if (dataSaverBps == null && serverCap == null) return
        try {
            val participant = room.localParticipant
            val defaults = participant.videoTrackPublishDefaults
            val current = defaults.videoEncoding
            val currentBps = current?.maxBitrate ?: 0
            val fps = current?.maxFps ?: DEFAULT_CAMERA_FPS
            val bps = when {
                dataSaverBps == null -> currentBps
                currentBps <= 0 -> dataSaverBps
                else -> minOf(currentBps, dataSaverBps)
            }
            val encoding = when {
                serverCap == null -> VideoEncoding(maxBitrate = bps, maxFps = fps)
                else -> PublishCapPolicy.capEncoding(
                    current = VideoEncoding(maxBitrate = bps, maxFps = fps),
                    cap = serverCap,
                    fallbackFps = fps
                )
            }
            participant.videoTrackPublishDefaults = defaults.copy(videoEncoding = encoding)
            Log.i(
                TAG,
                "publish caps: camera at ${encoding.maxBitrate / 1000} kbps, ${encoding.maxFps}fps"
                    + (serverCap?.let { " (server cap ${it.maxWidth}x${it.maxHeight})" } ?: "")
            )
        } catch (t: Throwable) {
            // A cap that cannot be set must never stop a call from starting.
            Log.w(TAG, "publish caps skipped: ${t.message}")
        }
    }

    suspend fun setCameraEnabled(enabled: Boolean) {
        try {
            room?.localParticipant?.setCameraEnabled(enabled)
            val pub = room?.localParticipant?.getTrackPublication(Track.Source.CAMERA)
            _localVideoTrack.value = if (enabled) pub?.track as? VideoTrack else null
        } catch (t: Throwable) {
            Log.w(TAG, "setCameraEnabled failed: ${t.message}")
        }
    }

    fun switchCamera(toFront: Boolean): Boolean {
        return try {
            val localTrack = _localVideoTrack.value as? LocalVideoTrack ?: return false
            localTrack.switchCamera(
                position = if (toFront) CameraPosition.FRONT else CameraPosition.BACK
            )
            true
        } catch (t: Throwable) {
            Log.w(TAG, "switchCamera failed: ${t.message}")
            false
        }
    }

    fun disconnect() {
        connectTimeoutJob?.cancel()
        connectTimeoutJob = null
        serverEndReason = null
        _connectionState.value = LiveConnectionState.Idle
        eventJob?.cancel()
        eventJob = null
        reconnectController?.cancel()
        reconnectController = null
        qualityJob?.cancel()
        qualityJob = null
        ladder?.reset()
        ladder = null
        _localVideoTrack.value = null
        _remoteVideoTrack.value = null
        _isConnected.value = false
        try {
            CallTelemetry.stop(telemetryCallId)
            telemetryCallId = null
            CallHeartbeat.stop()
            CallRecoveryRuntime.stop()
            CallNetworkWatcher.stop()
            stallJob?.cancel()
            stallJob = null
            videoSuppressed = false
            stallReported = false
            room?.disconnect()
            room?.release()
        } catch (t: Throwable) {
            Log.w(TAG, "LiveKit disconnect warning: ${t.message}")
        } finally {
            room = null
        }
    }
}
