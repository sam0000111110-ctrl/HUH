package com.example.calls

/**
 * What a screen needs to know about a room connection, in one place.
 *
 * The engine exposed `isConnected: StateFlow<Boolean>`, which cannot say why a connection ended or
 * whether trying again is worth it, and nothing in the app read it, so a viewer whose token expired
 * sat on "Connecting to host..." for ever with no error and no way back. This is the one state a
 * screen renders; it is derived from the LiveKit room's own events and from the server saying the
 * stream is over, so there is no second source of truth to drift.
 */
sealed interface LiveConnectionState {
    /** Nothing attempted, or the room was left on purpose. */
    object Idle : LiveConnectionState

    /** Joining. Bounded: after [LiveConnectionRules.CONNECT_TIMEOUT_MS] it becomes [Disconnected]. */
    data class Connecting(val timesOutAtMs: Long) : LiveConnectionState

    /** In the room. [role] says whether this participant publishes (host) or only watches. */
    data class Connected(val role: LiveConnectionRole) : LiveConnectionState

    /** The SDK is retrying on its own. Not an end state. */
    data class Reconnecting(val attempt: Int) : LiveConnectionState

    /**
     * Out of the room. [canRetry] says whether [CallLiveKitEngine.retry] has a way back, and
     * [detail] carries what the SDK or the server said, for a log line and a debug screen.
     */
    data class Disconnected(
        val reason: LiveDisconnectReason,
        val canRetry: Boolean,
        val detail: String? = null
    ) : LiveConnectionState
}

/** Whether this participant publishes into the room (host) or only watches it (viewer). */
enum class LiveConnectionRole { PUBLISHER, SUBSCRIBER }

/** Why a room is not connected. A screen can say each of these in words a person understands. */
enum class LiveDisconnectReason {
    /** The join itself failed. */
    CONNECT_FAILED,
    /** The join never completed within [LiveConnectionRules.CONNECT_TIMEOUT_MS]. */
    CONNECT_TIMEOUT,
    /** The connection dropped and the SDK could not bring it back. */
    NETWORK_LOST,
    /** The credential is no longer accepted; a fresh token is what a retry needs. */
    TOKEN_EXPIRED,
    /** The host ended the broadcast. */
    HOST_ENDED,
    /** The server ended the broadcast, which is also what a moderation takedown does. */
    STREAM_ENDED,
    /** This participant published and no longer does. */
    PUBLISH_LOST,
    /** Nothing more specific is known. */
    UNKNOWN
}

/**
 * The rules behind [LiveConnectionState], kept pure so they can be unit tested without Android.
 */
object LiveConnectionRules {
    /**
     * How long "connecting" may last before it is an honest disconnection. A join that has not
     * completed in this long is not going to, and a screen that waits for ever cannot tell a slow
     * network from a dead one.
     */
    const val CONNECT_TIMEOUT_MS = 20_000L

    /** Words LiveKit uses for a credential that is no longer accepted. */
    private val tokenHints = listOf("token", "unauthorized", "401", "expired", "permission", "forbidden")

    /**
     * Why a disconnect happened. [serverEndedReason] wins when the server has said the stream is
     * over, and the server's own words are mapped rather than flattened: a server that says the
     * connection was lost is not the same event as a host who ended the broadcast, and a screen that
     * says the wrong one sends the person looking in the wrong place. A reason the server gives that
     * this does not recognise still reads as the broadcast ending, which is what the server said.
     */
    fun classifyDisconnect(message: String?, serverEndedReason: String? = null): LiveDisconnectReason {
        val server = (serverEndedReason ?: "").trim().lowercase()
        if (server.isNotEmpty()) {
            return serverReason(server) ?: LiveDisconnectReason.HOST_ENDED
        }
        val text = (message ?: "").lowercase()
        if (text.isBlank()) return LiveDisconnectReason.UNKNOWN
        return if (tokenHints.any { text.contains(it) }) {
            LiveDisconnectReason.TOKEN_EXPIRED
        } else {
            LiveDisconnectReason.NETWORK_LOST
        }
    }

    /**
     * The server's own end reason, in the app's terms. Order matters: `STREAM_ENDED` and
     * `HOST_HEARTBEAT_LOST` both contain "ended", so the specific ones are checked first.
     */
    private fun serverReason(server: String): LiveDisconnectReason? = when {
        server.contains("takedown") || server.contains("moderation") || server.contains("removed") ->
            LiveDisconnectReason.STREAM_ENDED
        server.contains("stream_ended") || server.contains("stream ended") || server.contains("no longer live") ->
            LiveDisconnectReason.STREAM_ENDED
        server.contains("network") || server.contains("connection") ->
            LiveDisconnectReason.NETWORK_LOST
        server.contains("publish_lost") || server.contains("publish lost") ->
            LiveDisconnectReason.PUBLISH_LOST
        server.contains("token") || server.contains("unauthorized") || server.contains("expired") ->
            LiveDisconnectReason.TOKEN_EXPIRED
        server.contains("host") || server.contains("ended") ->
            LiveDisconnectReason.HOST_ENDED
        else -> null
    }

    /** Words a token route uses when the stream itself is gone, not the connection. */
    private val streamGoneHints = listOf("not_in_stream", "stream_not_found", "stream_ended", "not live", "no longer live", "not_active")

    /**
     * Why a retry came back empty-handed. A stream that ended is terminal: it must not read as a
     * connection that failed, or the screen tells a viewer their network broke when the stream is
     * gone. Null means the failure is worth retrying.
     */
    fun classifyRetryFailure(message: String?, serverEndedReason: String? = null): LiveDisconnectReason? {
        if (!serverEndedReason.isNullOrBlank()) return classifyDisconnect(null, serverEndedReason)
        val text = (message ?: "").lowercase()
        if (text.isBlank()) return null
        return if (streamGoneHints.any { text.contains(it) }) LiveDisconnectReason.STREAM_ENDED else null
    }

    /**
     * The key a rejoin closure needs, or null when this connection has no way back.
     *
     * A closure without a key fetches nothing, so a retry built on it would report a network failure
     * and offer a button that can never succeed. No key means no retry, and that is decided here
     * rather than discovered by a person tapping it.
     */
    fun rejoinKey(callId: String?, hasRejoin: Boolean): String? =
        if (!hasRejoin) null else callId?.takeIf { it.isNotBlank() }

    /** The state the SDK's own disconnect event leaves behind. */
    fun disconnected(
        message: String?,
        serverEndedReason: String?,
        hasRejoin: Boolean
    ): LiveConnectionState.Disconnected = LiveConnectionState.Disconnected(
        classifyDisconnect(message, serverEndedReason),
        // A stream the server ended is over on purpose; there is nothing a retry could rejoin.
        canRetry = hasRejoin && serverEndedReason == null,
        detail = message
    )

    /** The state when a join has not completed inside [CONNECT_TIMEOUT_MS]. */
    fun connectTimedOut(hasRejoin: Boolean): LiveConnectionState.Disconnected =
        LiveConnectionState.Disconnected(LiveDisconnectReason.CONNECT_TIMEOUT, canRetry = hasRejoin)

    /** The state the server ending the stream leaves behind. Never retryable. */
    fun serverEnded(reason: String?): LiveConnectionState.Disconnected = LiveConnectionState.Disconnected(
        classifyDisconnect(null, reason ?: "ended"),
        canRetry = false,
        detail = reason
    )

    /** The state after one [CallLiveKitEngine.retry] attempt. */
    fun retryOutcome(
        ok: Boolean,
        failureMessage: String?,
        serverEndedReason: String?,
        role: LiveConnectionRole
    ): LiveConnectionState {
        if (ok) return LiveConnectionState.Connected(role)
        val terminal = classifyRetryFailure(failureMessage, serverEndedReason)
        return if (terminal != null) {
            LiveConnectionState.Disconnected(terminal, canRetry = false, detail = "the stream is no longer live")
        } else {
            LiveConnectionState.Disconnected(LiveDisconnectReason.NETWORK_LOST, canRetry = true, detail = "retry failed")
        }
    }

    /** Whether a screen should offer a retry for a state. */
    fun canRetry(state: LiveConnectionState): Boolean = when (state) {
        is LiveConnectionState.Disconnected -> state.canRetry
        is LiveConnectionState.Connecting -> false
        is LiveConnectionState.Connected -> false
        is LiveConnectionState.Reconnecting -> false
        LiveConnectionState.Idle -> false
    }
}
