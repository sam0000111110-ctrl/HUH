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
     * An "answer" tapped on the notification while the process may have been dead: the call id
     * and caller details travel in the intent, so the app can accept by id without needing the
     * invite that a previous process had in memory.
     */
    data class AnswerRequest(val callId: String, val callerName: String, val isVideo: Boolean)

    private val _answerRequest = MutableStateFlow<AnswerRequest?>(null)
    val answerRequest: StateFlow<AnswerRequest?> = _answerRequest.asStateFlow()

    fun requestAnswer(request: AnswerRequest) {
        _answerRequest.value = request
    }

    /** Reads and clears the pending request, so an answer is never handled twice. */
    fun consumeAnswer(): AnswerRequest? {
        val pending = _answerRequest.value
        if (pending != null) _answerRequest.value = null
        return pending
    }
}
