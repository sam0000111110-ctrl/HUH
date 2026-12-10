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

/**
 * What a rejoin closure came back with.
 *
 * A refusal carries the server's own error code, because the code is what says whether the thing
 * being rejoined still exists or the failure is worth another attempt. A boolean could not say that,
 * so every refused retry read as a broken connection.
 */
sealed interface CallRejoinOutcome {
    object Joined : CallRejoinOutcome

    /** [code] is the server's error code, or null when the attempt never reached the server. */
    data class Refused(val code: String?) : CallRejoinOutcome
}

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
    /**
     * The server refused this participant: this account may not enter the room, or the account is
     * closed. Distinct from [STREAM_ENDED], which is the broadcast itself ending - a screen that
     * says "the stream ended" when the person was not allowed in sends them looking in the wrong
     * place, and trying again cannot change it either way.
     */
    REFUSED,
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
     * The server's own end reason, in the app's terms.
     *
     * Order matters. The last branch is generic, keying on "host" and "ended", and reasons that are
     * not the host's doing contain "ended" as well: `STREAM_ENDED` itself, and `ACCOUNT_SUSPENDED`,
     * where the system ended the broadcast rather than the host. So every specific reason is
     * recognised above that branch.
     */
    private fun serverReason(server: String): LiveDisconnectReason? = when {
        // The client's own placeholder for "the stream is over and nobody said why". The host is not
        // to blame for an end that was never explained, so this is not HOST_ENDED.
        server == "ended" -> LiveDisconnectReason.UNKNOWN
        server.contains("takedown") || server.contains("moderation") || server.contains("removed") ->
            LiveDisconnectReason.STREAM_ENDED
        // A suspended account is the system ending the broadcast, which is the takedown event.
        server.contains("suspend") -> LiveDisconnectReason.STREAM_ENDED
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

    /**
     * The server's own codes for "the thing you asked to rejoin is gone", from
     * `backend/src/server.js` and the call engine. Exact codes, never words inside a message: the
     * message beside a code is prose for a person to read, and matching prose is how a refusal for
     * an unrelated reason reads as a dead stream.
     *
     * `STREAM_NOT_FOUND` is deliberately not here. Streams are never persisted - `realtimeEngine`
     * keeps them in a map with no load path - so after any restart every live stream answers 404,
     * and a 404 from the stream surface says nothing about whether the stream is over. It becomes
     * terminal only when that surface has a record that survives a restart; until then a 404 there
     * has to stay retryable rather than tell a viewer their stream ended.
     */
    private val streamGoneCodes = setOf(
        "STREAM_ENDED",
        "CALL_NOT_FOUND",
        "CALL_ALREADY_ENDED"
    )

    /**
     * The 403s that cannot succeed by trying again: this caller may not enter the room, or the
     * account is deleted, banned or suspended. A suspension can be lifted later, but not by pressing
     * the button now, so the button should not be there - and the reason is [LiveDisconnectReason.REFUSED]
     * rather than the stream ending, because nothing about the broadcast changed.
     */
    private val refusedCodes = setOf(
        "FORBIDDEN_ROOM_ACCESS",
        "ACCOUNT_DELETED",
        "ACCOUNT_BANNED",
        "ACCOUNT_SUSPENDED"
    )

    /**
     * Why a retry came back empty-handed. [failureCode] is the server's own error code, when it sent
     * one. A stream that ended is terminal: it must not read as a connection that failed, or the
     * screen tells a viewer their network broke and offers a button that can never work. Null means
     * the failure is worth retrying, which covers both a code this does not know and an attempt that
     * never reached the server.
     */
    fun classifyRetryFailure(failureCode: String?, serverEndedReason: String? = null): LiveDisconnectReason? {
        if (!serverEndedReason.isNullOrBlank()) return classifyDisconnect(null, serverEndedReason)
        val code = (failureCode ?: "").trim().uppercase()
        return when {
            code in streamGoneCodes -> LiveDisconnectReason.STREAM_ENDED
            code in refusedCodes -> LiveDisconnectReason.REFUSED
            else -> null
        }
    }

    /**
     * Whether a server code means no further attempt can succeed. The manual retry and the automatic
     * ladder both ask this, so a permanent refusal stops both rather than only the button.
     */
    fun isTerminalRetryCode(failureCode: String?): Boolean {
        val code = (failureCode ?: "").trim().uppercase()
        return code in streamGoneCodes || code in refusedCodes
    }

    /**
     * The key a rejoin closure needs, or null when this connection has no way back.
     *
     * A closure without a key fetches nothing, so a retry built on it would report a network failure
     * and offer a button that can never succeed. No key means no retry, and that is decided here
     * rather than discovered by a person tapping it.
     *
     * [ladderEnabled] is the `recoveryLadder` flag. With it off no closure is kept at all, so the
     * flag-off path is what it was: no rejoin, no token fetched, and `canRetry` false.
     */
    fun rejoinKey(callId: String?, hasRejoin: Boolean, ladderEnabled: Boolean): String? =
        if (!hasRejoin || !ladderEnabled) null else callId?.takeIf { it.isNotBlank() }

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

    /**
     * The state a join that threw leaves behind.
     *
     * Its own factory rather than [disconnected] because the reason is known here and is not the one
     * the message would classify as: the join itself failed, which is what a person needs to read,
     * and `canRetry` is still decided by whether this connection was given a way back. Both engine
     * sites that used to build this state inline go through here, so a change to the rule reaches
     * them instead of stopping at the factories.
     */
    fun joinFailed(message: String?, hasRejoin: Boolean): LiveConnectionState.Disconnected =
        LiveConnectionState.Disconnected(
            LiveDisconnectReason.CONNECT_FAILED,
            canRetry = hasRejoin,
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

    /** The state after one [CallLiveKitEngine.retry] attempt, given the server's code on a refusal. */
    fun retryOutcome(
        ok: Boolean,
        failureCode: String?,
        serverEndedReason: String?,
        role: LiveConnectionRole
    ): LiveConnectionState {
        if (ok) return LiveConnectionState.Connected(role)
        val terminal = classifyRetryFailure(failureCode, serverEndedReason)
        return if (terminal != null) {
            LiveConnectionState.Disconnected(terminal, canRetry = false, detail = failureCode)
        } else {
            LiveConnectionState.Disconnected(LiveDisconnectReason.NETWORK_LOST, canRetry = true, detail = "retry failed")
        }
    }

    /** Both sources of truth after one retry attempt: the state, and the boolean older readers see. */
    data class RetryResult(val state: LiveConnectionState, val isConnected: Boolean)

    /**
     * What a retry leaves behind, decided once for both sources of truth.
     *
     * They are computed together so they cannot disagree. A failed retry that ran after a successful
     * connect is exactly how the boolean stayed true while the state said disconnected, and nothing
     * in the app read the boolean to notice.
     */
    fun retryResult(
        ok: Boolean,
        failureCode: String?,
        serverEndedReason: String?,
        role: LiveConnectionRole
    ): RetryResult = RetryResult(
        state = retryOutcome(ok, failureCode, serverEndedReason, role),
        isConnected = ok
    )

    /**
     * Whether the stream surface draws the connection card over the video area.
     *
     * The screen used to answer this from `activeVideoTrack != null`, which is a second source of
     * truth about liveness: a host whose room dropped kept a local camera track, so the video branch
     * won, the card was never composed, and the badge still read LIVE. The track is an input here,
     * never the decision - once the engine says the room is gone, the card is drawn whatever track
     * is still attached to it.
     *
     * [hasVideoTrack] only settles the states that have not connected yet: before a connection
     * exists, a card would cover a picture that is already telling the truth, so a host looking at
     * their own preview keeps it. [LiveConnectionState.Reconnecting] is said out loud either way,
     * because that is the state where a person needs to know the room has not simply gone quiet.
     */
    fun streamShowsConnectionCard(
        state: LiveConnectionState,
        hasVideoTrack: Boolean,
        isStreaming: Boolean
    ): Boolean = when {
        !isStreaming -> false
        state is LiveConnectionState.Connected -> false
        state is LiveConnectionState.Disconnected -> true
        state is LiveConnectionState.Reconnecting -> true
        else -> !hasVideoTrack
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
