package com.example.calls

/**
 * The five failure sites that publish a disconnected state, as one injected collaborator.
 *
 * It covers a join that threw, a rejoin that threw, the room's own disconnect event, the app being
 * told the server ended the stream, and the connect timeout. It is not every state the engine
 * publishes as disconnected: a failed retry builds its own through
 * `LiveConnectionRules.retryResult` (`CallLiveKitEngine.kt:183` and `:481`), which wraps it in a
 * result object rather than returning a state directly, and is left out on purpose rather than
 * forced into this interface. They go through here rather than calling [LiveConnectionRules] directly so that a test
 * can see the call site went through the rule. A revert to building the state inline leaves these
 * uncalled and the test fails, which a test of the factories alone cannot do: the two produce the
 * same state today, so only the call itself tells them apart.
 *
 * [LiveCallStateRules] is the only implementation the app ships.
 */
internal interface CallStateRules {
    fun joinFailed(message: String?, hasRejoin: Boolean): LiveConnectionState.Disconnected
    fun disconnected(
        message: String?,
        serverEndedReason: String?,
        hasRejoin: Boolean
    ): LiveConnectionState.Disconnected
    fun connectTimedOut(hasRejoin: Boolean): LiveConnectionState.Disconnected
    fun serverEnded(reason: String?): LiveConnectionState.Disconnected
}

/** [CallStateRules] answered by [LiveConnectionRules]. */
internal object LiveCallStateRules : CallStateRules {
    override fun joinFailed(message: String?, hasRejoin: Boolean): LiveConnectionState.Disconnected =
        LiveConnectionRules.joinFailed(message, hasRejoin)

    override fun disconnected(
        message: String?,
        serverEndedReason: String?,
        hasRejoin: Boolean
    ): LiveConnectionState.Disconnected =
        LiveConnectionRules.disconnected(message, serverEndedReason, hasRejoin)

    override fun connectTimedOut(hasRejoin: Boolean): LiveConnectionState.Disconnected =
        LiveConnectionRules.connectTimedOut(hasRejoin)

    override fun serverEnded(reason: String?): LiveConnectionState.Disconnected =
        LiveConnectionRules.serverEnded(reason)
}
