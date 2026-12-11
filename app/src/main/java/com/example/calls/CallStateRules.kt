package com.example.calls

/**
 * The state factories the engine's failure paths publish through.
 *
 * They are an injected collaborator rather than direct calls to [LiveConnectionRules] so that a
 * test can see the call site went through the rule. A revert to building the state inline leaves
 * these uncalled and the test fails, which a test of the factories alone cannot do: the two produce
 * the same state today, so only the call itself tells them apart.
 *
 * [LiveCallStateRules] is the only implementation the app ships.
 */
interface CallStateRules {
    fun joinFailed(message: String?, hasRejoin: Boolean): LiveConnectionState.Disconnected
    fun disconnected(
        message: String?,
        serverEndedReason: String?,
        hasRejoin: Boolean
    ): LiveConnectionState.Disconnected
    fun connectTimedOut(hasRejoin: Boolean): LiveConnectionState.Disconnected
}

/** [CallStateRules] answered by [LiveConnectionRules]. */
object LiveCallStateRules : CallStateRules {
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
}
