package com.example.calls

import android.util.Log
import com.example.BuildConfig
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.tasks.await

/**
 * A fresh LiveKit token for a live room this device is already in.
 *
 * A participant token lasts one hour and a broadcast has no maximum duration, so a room whose
 * connection dropped after that cannot be rejoined with the token the app holds. The server mints
 * another one at `POST /api/streams/{id}/token` for the host or a viewer it already counts.
 *
 * Used only when `streamClientRecovery` is on. Returns null on any failure and never throws: a
 * stream must not fail because a token could not be fetched.
 */
object StreamReconnectSource {
  private const val TAG = "StreamReconnectSource"

  suspend fun fetch(streamId: String): Pair<String, String>? {
    if (streamId.isBlank()) return null
    val baseUrl = BuildConfig.CALL_BACKEND_URL.trim()
    val allowed = baseUrl.startsWith("https://") || (BuildConfig.DEBUG && baseUrl.startsWith("http://"))
    if (!allowed) return null
    return try {
      val idToken = FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
      if (idToken.isNullOrBlank()) return null
      val response = CallBackendApi.create(baseUrl).getStreamToken("Bearer $idToken", streamId)
      val body = response.body()
      if (!response.isSuccessful || body == null) {
        Log.w(TAG, "stream token refused for $streamId: http-${response.code()}")
        return null
      }
      body.livekitUrl to body.token
    } catch (t: Throwable) {
      Log.w(TAG, "stream token failed for $streamId: ${t.message}")
      null
    }
  }
}
