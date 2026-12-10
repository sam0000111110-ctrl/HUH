package com.example.calls

import android.util.Log
import com.example.BuildConfig
import com.example.util.noticeRevokedSessions
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.tasks.await
import retrofit2.Response
import retrofit2.Retrofit
import retrofit2.converter.moshi.MoshiConverterFactory
import retrofit2.http.Header
import retrofit2.http.POST
import retrofit2.http.Path
import java.util.concurrent.TimeUnit

/**
 * What one beat produced.
 *
 * [Ended] is the server saying this broadcast is already over and why: the host's own screen is the
 * one place a dead broadcast stays invisible, so this is how the host finds out.
 */
sealed class StreamBeatResult {
  object Ok : StreamBeatResult()
  data class Ended(val reason: String) : StreamBeatResult()
  data class Unavailable(val why: String) : StreamBeatResult()
}

/**
 * `streamHeartbeat` on: the app says every few seconds that it is still publishing, so the server can
 * tell a quiet room from a dead publish. Off, [shouldBeat] is false and nothing is ever sent.
 */
object StreamHeartbeatPolicy {
  /** Three seconds: ten beats inside the server's 30 s default silence window. */
  const val INTERVAL_MS = 3_000L

  fun shouldBeat(config: CallReliabilityConfigDto): Boolean = config.flags.streamHeartbeat

  /** 200 is a beat, 410 is "this broadcast already ended", anything else is not worth acting on. */
  fun classify(httpStatus: Int): String = when (httpStatus) {
    in 200..299 -> "ok"
    410 -> "ended"
    404 -> "route-absent"
    else -> "unavailable"
  }
}

/** The one stream route this file needs, kept out of [CallBackendApi] for the same reason as the token. */
private interface StreamHeartbeatApi {
  @POST("api/streams/{streamId}/heartbeat")
  suspend fun beat(
    @Header("Authorization") bearerToken: String,
    @Path("streamId") streamId: String
  ): Response<Unit>
}

/**
 * The host's beat. Never throws: a failed beat must not end a broadcast that is publishing fine, and
 * the server's own window is what decides that, not this call.
 */
object StreamHeartbeatSender {
  private const val TAG = "StreamHeartbeatSender"

  private val clients = HashMap<String, StreamHeartbeatApi>()

  @Synchronized
  private fun api(baseUrl: String): StreamHeartbeatApi {
    val normalized = if (baseUrl.endsWith("/")) baseUrl else "$baseUrl/"
    clients[normalized]?.let { return it }
    val client = clientFor()
    val built = Retrofit.Builder()
      .baseUrl(normalized)
      .client(client)
      .addConverterFactory(MoshiConverterFactory.create())
      .build()
      .create(StreamHeartbeatApi::class.java)
    clients[normalized] = built
    return built
  }

  /**
   * The client the beat goes through.
   *
   * The beat carries the host's session bearer, so a revoked session has to be noticed here too:
   * the beat runs for the length of a broadcast, which is where a stale session would sit longest
   * without anybody seeing an error. [appCheck] is a parameter so a test can drive this exact chain
   * without a Firebase verdict.
   */
  internal fun clientFor(
    appCheck: okhttp3.Interceptor = com.example.util.AppCheckInterceptor()
  ): okhttp3.OkHttpClient =
    okhttp3.OkHttpClient.Builder()
      .connectTimeout(5, TimeUnit.SECONDS)
      .readTimeout(5, TimeUnit.SECONDS)
      .addInterceptor(appCheck)
      .noticeRevokedSessions()
      // A beat is a timestamp write - `noteStreamHeartbeat` sets the same field for the same stream
      // - so sending it twice is the same as sending it once, and a resend after a dropped
      // connection is what keeps a live broadcast from looking dead. The OkHttp default is kept,
      // and written out so it is a decision rather than an inheritance.
      .retryOnConnectionFailure(true)
      .build()

  suspend fun beat(streamId: String): StreamBeatResult {
    if (streamId.isBlank()) return StreamBeatResult.Unavailable("blank stream id")
    val baseUrl = BuildConfig.CALL_BACKEND_URL.trim()
    val allowed = baseUrl.startsWith("https://") || (BuildConfig.DEBUG && baseUrl.startsWith("http://"))
    if (!allowed) return StreamBeatResult.Unavailable("backend url not usable")
    return try {
      val idToken = FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
      if (idToken.isNullOrBlank()) return StreamBeatResult.Unavailable("no auth token")
      val response = api(baseUrl).beat("Bearer $idToken", streamId)
      when (StreamHeartbeatPolicy.classify(response.code())) {
        "ok" -> StreamBeatResult.Ok
        "ended" -> StreamBeatResult.Ended("HOST_HEARTBEAT_LOST")
        else -> {
          Log.i(TAG, "beat not accepted for $streamId: http-${response.code()}")
          StreamBeatResult.Unavailable("http-${response.code()}")
        }
      }
    } catch (t: Throwable) {
      Log.w(TAG, "beat failed for $streamId: ${t.message}")
      StreamBeatResult.Unavailable(t.message ?: "threw")
    }
  }
}
