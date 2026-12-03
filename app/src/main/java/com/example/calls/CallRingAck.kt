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
 * Tells the server that the ring reached this device, so the server stops re-sending the
 * incoming-call push and can later tell "nobody answered" apart from "the ring never arrived".
 *
 * Fire and forget on purpose: an ack that fails must never affect the ring itself. Off unless
 * the incoming-call flag is on.
 */
object CallRingAck {
    private const val TAG = "CallRingAck"

    fun send(callId: String) {
        if (callId.isBlank()) return
        if (!CallReliabilityRuntime.isOn { it.incomingCallUi }) return
        val baseUrl = BuildConfig.CALL_BACKEND_URL.trim()
        val allowed = baseUrl.startsWith("https://") || (BuildConfig.DEBUG && baseUrl.startsWith("http://"))
        if (!allowed) return

        CoroutineScope(SupervisorJob() + Dispatchers.IO).launch {
            try {
                val token = FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
                if (token.isNullOrBlank()) return@launch
                CallBackendApi.create(baseUrl).ackRing("Bearer $token", callId)
            } catch (t: Throwable) {
                Log.w(TAG, "ring ack failed: ${t.message}")
            }
        }
    }
}
