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

    // Sent with the next beat so a side that is about to fall silent explains itself. A dead
    // device never gets to send one, which is the distinction the server needs.
    private var failures: Int = 0
    private var lastFailure: String? = null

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
        failures = 0
        lastFailure = null
    }

    private suspend fun send(callId: String) {
        val baseUrl = BuildConfig.CALL_BACKEND_URL.trim()
        val allowed = baseUrl.startsWith("https://") || (BuildConfig.DEBUG && baseUrl.startsWith("http://"))
        if (!allowed) {
            recordFailure("base-url-not-https")
            return
        }
        try {
            val token = FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
            if (token.isNullOrBlank()) {
                recordFailure("no-token")
                return
            }
            val response = CallBackendApi.create(baseUrl)
                .postCallHeartbeat("Bearer $token", callId, failures.takeIf { it > 0 }, lastFailure)
            if (response.isSuccessful) {
                failures = 0
                lastFailure = null
            } else {
                recordFailure(if (response.code() == 401) "http-401" else "http-${response.code()}")
            }
        } catch (t: Throwable) {
            recordFailure("network")
            Log.w(TAG, "heartbeat failed: ${t.message}")
        }
    }

    private fun recordFailure(code: String) {
        failures += 1
        lastFailure = code
    }
}
