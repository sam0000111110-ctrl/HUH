package com.example.calls

import android.util.Log
import com.example.BuildConfig
import com.google.firebase.auth.FirebaseAuth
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
 * Tells the server the call is still alive on this device.
 *
 * Without it the server can only guess from webhooks, which arrive late or not at all when a
 * phone loses its network, so a dead call can sit ACTIVE for as long as the record survives.
 * Off unless `CALL_RELIABILITY_STATE_MACHINE` is on; a failed beat never touches the call.
 */
object CallHeartbeat {
    private const val TAG = "CallHeartbeat"
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var job: Job? = null

    fun isEnabled(): Boolean = CallReliabilityRuntime.isOn { it.stateMachine }

    fun start(callId: String) {
        if (callId.isBlank() || !isEnabled()) return
        stop()
        val intervalMs = CallReliabilityRuntime.config().stateMachine.heartbeatMs.toLong().coerceIn(500L, 5_000L)
        job = scope.launch {
            try {
                while (isActive) {
                    send(callId)
                    delay(intervalMs)
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (t: Throwable) {
                Log.w(TAG, "heartbeat stopped: ${t.message}")
            }
        }
    }

    fun stop() {
        job?.cancel()
        job = null
    }

    private suspend fun send(callId: String) {
        val baseUrl = BuildConfig.CALL_BACKEND_URL.trim()
        val allowed = baseUrl.startsWith("https://") || (BuildConfig.DEBUG && baseUrl.startsWith("http://"))
        if (!allowed) return
        try {
            val token = FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
            if (token.isNullOrBlank()) return
            CallBackendApi.create(baseUrl).postCallHeartbeat("Bearer $token", callId)
        } catch (t: Throwable) {
            Log.w(TAG, "heartbeat failed: ${t.message}")
        }
    }
}
