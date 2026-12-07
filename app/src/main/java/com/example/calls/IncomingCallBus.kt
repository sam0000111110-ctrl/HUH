package com.example.calls

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Process-wide reactive bridge between [com.example.fcm.AyerFirebaseMessagingService],
 * Firestore call signaling, and [com.example.ui.AyerViewModel] so incoming 1-on-1 calls
 * appear instantly inside the app or via notification.
 */
object IncomingCallBus {
    private val _pendingInvite = MutableStateFlow<IncomingCallInvite?>(null)
    val pendingInvite: StateFlow<IncomingCallInvite?> = _pendingInvite.asStateFlow()

    fun emitIncomingCall(invite: IncomingCallInvite) {
        _pendingInvite.value = invite
    }

    fun dismissIncomingCall(callId: String? = null) {
        val current = _pendingInvite.value
        if (callId == null || current == null || current.callId == callId) {
            _pendingInvite.value = null
        }
    }

    /**
     * An "answer" tapped on the notification while the process may have been dead.
     *
     * It carries the call id and nothing else on purpose. The activity that receives this is
     * exported, so anyone can start it with extras: a caller name or a call type taken from the
     * intent would be a name and a type a stranger chose. The server's accept response is the only
     * source for who is calling and what kind of call it is.
     */
    data class AnswerRequest(val callId: String)

    private val _answerRequest = MutableStateFlow<AnswerRequest?>(null)
    val answerRequest: StateFlow<AnswerRequest?> = _answerRequest.asStateFlow()

    fun requestAnswer(request: AnswerRequest) {
        _answerRequest.value = request
    }

    /**
     * A call the server ended on its own. The push already carried the reason (for example
     * OUT_OF_COINS when the caller's balance ran out) and the app dropped it, so the call
     * ended with a generic notice and no explanation.
     */
    data class CallEndedEvent(val callId: String, val reason: String)

    private val _callEnded = MutableStateFlow<CallEndedEvent?>(null)
    val callEnded: StateFlow<CallEndedEvent?> = _callEnded.asStateFlow()

    fun emitCallEnded(callId: String, reason: String) {
        if (callId.isBlank()) return
        _callEnded.value = CallEndedEvent(callId, reason)
    }

    /** Reads and clears the pending event, so one end is never handled twice. */
    fun consumeCallEnded(): CallEndedEvent? {
        val pending = _callEnded.value
        if (pending != null) _callEnded.value = null
        return pending
    }

    /** Reads and clears the pending request, so an answer is never handled twice. */
    fun consumeAnswer(): AnswerRequest? {
        val pending = _answerRequest.value
        if (pending != null) _answerRequest.value = null
        return pending
    }
}
