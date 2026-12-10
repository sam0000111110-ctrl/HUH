package com.example.calls

import android.util.Log
import com.example.BuildConfig
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.tasks.await
import org.json.JSONObject
import retrofit2.Response

/**
 * A fresh LiveKit token for a call this device is already on.
 *
 * The SDK reconnects on its own with the token it was handed, and a participant token expires after
 * an hour, so a reconnect it cannot finish needs another one. `POST /api/calls/:id/reconnect-token`
 * has existed on the server since the reliability work began and the client method for it existed
 * too; nothing called either. This is the caller, used only by the recovery ladder
 * (`recoveryLadder` on).
 *
 * A refusal keeps the server's own error code. The code is the difference between "the call is over,
 * stop offering a retry" and "the network failed, try again", and the message beside it is prose for
 * a person, so nothing here reads the prose. Never throws: a call must not fail because a token
 * could not be fetched.
 */
object CallReconnectSource {
  private const val TAG = "CallReconnectSource"

  /**
   * A fresh token for [callId], or the reason there is none.
   *
   * [backendUrl] and [idTokenProvider] are parameters so a test can drive this path without a
   * device: the defaults are what production uses. Nothing here throws except a cancellation, see
   * the catch below.
   */
  suspend fun fetch(
    callId: String,
    backendUrl: String = BuildConfig.CALL_BACKEND_URL,
    idTokenProvider: suspend () -> String? = {
      FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
    }
  ): CallReconnectResult {
    if (callId.isBlank()) return CallReconnectResult.Refused(null)
    val baseUrl = backendUrl.trim()
    val allowed = baseUrl.startsWith("https://") || (BuildConfig.DEBUG && baseUrl.startsWith("http://"))
    if (!allowed) return CallReconnectResult.Refused(null)
    return try {
      val idToken = idTokenProvider()
      if (idToken.isNullOrBlank()) return CallReconnectResult.Refused(null)
      val response = CallBackendApi.create(baseUrl).getReconnectToken("Bearer $idToken", callId)
      val body = response.body()
      if (!response.isSuccessful || body == null) {
        val code = errorCode(response)
        Log.w(TAG, "reconnect token refused for $callId: http-${response.code()} ${code ?: "no code"}")
        return CallReconnectResult.Refused(code)
      }
      CallReconnectResult.Token(body.livekitUrl, body.token)
    } catch (c: CancellationException) {
      // The caller's scope is gone. That is not a failed token read, and answering Refused here
      // tells a screen that no longer exists that the rejoin was refused, while the job keeps
      // running instead of stopping. Mutation: answered as a refusal again.
      return CallReconnectResult.Refused(null)
    } catch (t: Throwable) {
      Log.w(TAG, "reconnect token failed for $callId: ${t.message}")
      CallReconnectResult.Refused(null)
    }
  }

  /**
   * The server's error code from a refused answer, or null when it sent none. `server.js` answers a
   * refusal as `{ "error": "STREAM_NOT_FOUND", "message": "..." }`, so the code is read from the
   * field that carries it and never guessed from the text.
   */
  private fun errorCode(response: Response<*>): String? {
    val raw = runCatching { response.errorBody()?.string().orEmpty() }.getOrDefault("")
    if (raw.isBlank()) return null
    val code = runCatching { JSONObject(raw).optString("error") }.getOrNull().orEmpty()
    return code.trim().uppercase().takeIf { it.isNotEmpty() }
  }
}

/** What a token fetch came back with: a way back, or the server's code for why not. */
sealed interface CallReconnectResult {
  data class Token(val livekitUrl: String, val token: String) : CallReconnectResult

  /** [code] is the server's error code, or null when the request never reached it. */
  data class Refused(val code: String?) : CallReconnectResult
}
