package com.example.calls

import android.util.Log
import com.example.BuildConfig
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.tasks.await

/**
 * A fresh LiveKit token for a call this device is already on.
 *
 * The SDK reconnects on its own with the token it was handed, and a participant token expires after
 * an hour, so a reconnect it cannot finish needs another one. `POST /api/calls/:id/reconnect-token`
 * has existed on the server since the reliability work began and the client method for it existed
 * too; nothing called either. This is the caller, used only by the recovery ladder
 * (`recoveryLadder` on).
 *
 * Returns null on any failure, and never throws: a call must not fail because a token could not be
 * fetched. The ladder counts null as a failed attempt.
 */
object CallReconnectSource {
  private const val TAG = "CallReconnectSource"

  suspend fun fetch(callId: String): Pair<String, String>? {
    if (callId.isBlank()) return null
    val baseUrl = BuildConfig.CALL_BACKEND_URL.trim()
    val allowed = baseUrl.startsWith("https://") || (BuildConfig.DEBUG && baseUrl.startsWith("http://"))
    if (!allowed) return null
    return try {
      val idToken = FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
      if (idToken.isNullOrBlank()) return null
      val response = CallBackendApi.create(baseUrl).getReconnectToken("Bearer $idToken", callId)
      val body = response.body()
      if (!response.isSuccessful || body == null) {
        Log.w(TAG, "reconnect token refused for $callId: http-${response.code()}")
        return null
      }
      body.livekitUrl to body.token
    } catch (t: Throwable) {
      Log.w(TAG, "reconnect token failed for $callId: ${t.message}")
      null
    }
  }
}
