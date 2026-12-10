package com.example.calls

import android.util.Log
import com.example.BuildConfig
import com.example.util.noticeRevokedSessions
import com.google.firebase.auth.FirebaseAuth
import com.squareup.moshi.JsonClass
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.tasks.await
import retrofit2.Response
import retrofit2.Retrofit
import retrofit2.converter.moshi.MoshiConverterFactory
import retrofit2.http.Header
import retrofit2.http.POST
import retrofit2.http.Path
import java.util.concurrent.TimeUnit

/**
 * A fresh token for a live room this device is already in.
 *
 * `POST /api/streams/{id}/token` answers 404 while `streamTokenRefresh` is off on the server, so a
 * caller must treat anything but 200 as "no token" rather than as a failure of the stream.
 */
@JsonClass(generateAdapter = true)
data class StreamTokenResponseDto(
  val livekitUrl: String,
  val token: String,
  val expiresAtMs: Long = 0,
  val role: String = ""
)

/**
 * The one stream route the app needs that is not part of the call API.
 *
 * Kept apart from [CallBackendApi] on purpose: that interface is implemented by hand in several
 * tests, and a method added there has to be added to every fake before anything compiles. This is
 * one endpoint used by one caller.
 */
private interface StreamBackendApi {
  @POST("api/streams/{streamId}/token")
  suspend fun getStreamToken(
    @Header("Authorization") bearerToken: String,
    @Path("streamId") streamId: String
  ): Response<StreamTokenResponseDto>
}

/**
 * A fresh LiveKit token for a live room this device is already in.
 *
 * A participant token lasts one hour and a broadcast has no maximum duration, so a room whose
 * connection dropped after that cannot be rejoined with the token the app holds. The server mints
 * another one for the host or a viewer it already counts.
 *
 * Used only when `streamClientRecovery` is on. Returns null on any failure and never throws: a
 * stream must not fail because a token could not be fetched.
 */
/**
 * What a token request produced.
 *
 * [RouteAbsent] is not a failure: it means the server has `streamTokenRefresh` off, so the route
 * answers 404 and a rejoin cannot work on that server at all. Callers must treat it as "the rejoin
 * is unavailable" and behave as if `streamClientRecovery` were off, rather than telling the user
 * the room could not be reached.
 */
sealed class StreamTokenResult {
  data class Token(val livekitUrl: String, val token: String) : StreamTokenResult()
  object RouteAbsent : StreamTokenResult()
  data class Unavailable(val reason: String) : StreamTokenResult()
}

/**
 * The decision a caller makes on [StreamTokenResult], kept here so it is testable without a device.
 *
 * A rejoin needs two server flags, not one: `streamTokenRefresh` is what makes the token route
 * exist. Turning `streamClientRecovery` on alone would otherwise turn a silent freeze into an
 * error notice on every drop, which is worse than the freeze it replaces. With this fallback the
 * order the two flags are switched on in stops mattering.
 */
object StreamRecoveryFallback {
  /** Codes that mean the route itself is not there, which is `streamTokenRefresh` being off. */
  fun routeAbsent(httpStatus: Int): Boolean = httpStatus == 404 || httpStatus == 405 || httpStatus == 501

  /** True when the app must do nothing at all, exactly as if the client flag were off. */
  fun staySilent(result: StreamTokenResult): Boolean = result is StreamTokenResult.RouteAbsent
}

object StreamReconnectSource {
  private const val TAG = "StreamReconnectSource"

  private val clients = HashMap<String, StreamBackendApi>()

  @Synchronized
  private fun api(baseUrl: String): StreamBackendApi {
    val normalized = if (baseUrl.endsWith("/")) baseUrl else "$baseUrl/"
    clients[normalized]?.let { return it }
    val client = clientFor()
    val built = Retrofit.Builder()
      .baseUrl(normalized)
      .client(client)
      .addConverterFactory(MoshiConverterFactory.create())
      .build()
      .create(StreamBackendApi::class.java)
    clients[normalized] = built
    return built
  }

  /**
   * The client the token rejoin goes through.
   *
   * It carries the same session bearer as everything else, so a revoked session has to be noticed
   * here too - a rejoin that quietly fails is the exact shape of the freeze this file exists to
   * fix. [appCheck] is a parameter so a test can drive this exact chain without a verdict.
   */
  internal fun clientFor(
    appCheck: okhttp3.Interceptor = com.example.util.AppCheckInterceptor()
  ): okhttp3.OkHttpClient =
    okhttp3.OkHttpClient.Builder()
      .connectTimeout(10, TimeUnit.SECONDS)
      .readTimeout(15, TimeUnit.SECONDS)
      // The backend enforces App Check on the routes it protects, so this call carries it too.
      .addInterceptor(appCheck)
      .noticeRevokedSessions()
      // A token request mints a token and writes an audit row, and a second mint corrupts neither;
      // it is also the path a dropped room needs. What it costs is one slot of the route's token
      // limiter (6 a minute by default). The OkHttp default is kept, and written out so it is a
      // decision rather than an inheritance.
      .retryOnConnectionFailure(true)
      .build()

  /**
   * A fresh token for [streamId], or the reason there is none.
   *
   * [backendUrl] and [idTokenProvider] are parameters so a test can drive this path without a
   * device: the defaults are what production uses. No failure is answered by throwing, with one
   * exception: a `CancellationException` is rethrown, because the caller's scope being cancelled
   * is not a failed token read.
   */
  suspend fun fetch(
    streamId: String,
    backendUrl: String = BuildConfig.CALL_BACKEND_URL,
    idTokenProvider: suspend () -> String? = {
      FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
    }
  ): StreamTokenResult {
    if (streamId.isBlank()) return StreamTokenResult.Unavailable("blank stream id")
    val baseUrl = backendUrl.trim()
    val allowed = baseUrl.startsWith("https://") || (BuildConfig.DEBUG && baseUrl.startsWith("http://"))
    if (!allowed) return StreamTokenResult.Unavailable("backend url not usable")
    return try {
      val idToken = idTokenProvider()
      if (idToken.isNullOrBlank()) return StreamTokenResult.Unavailable("no auth token")
      val response = api(baseUrl).getStreamToken("Bearer $idToken", streamId)
      if (StreamRecoveryFallback.routeAbsent(response.code())) {
        Log.i(TAG, "stream token route absent for $streamId: http-${response.code()}, streamTokenRefresh is off")
        return StreamTokenResult.RouteAbsent
      }
      val body = response.body()
      if (!response.isSuccessful || body == null) {
        Log.w(TAG, "stream token refused for $streamId: http-${response.code()}")
        return StreamTokenResult.Unavailable("http-${response.code()}")
      }
      StreamTokenResult.Token(body.livekitUrl, body.token)
    } catch (c: CancellationException) {
      // The caller's scope is gone, which is not a failed token read: answering Unavailable here
      // tells a screen that no longer exists that the rejoin failed, and the job keeps running.
      throw c
    } catch (t: Throwable) {
      Log.w(TAG, "stream token failed for $streamId: ${t.message}")
      StreamTokenResult.Unavailable(t.message ?: "threw")
    }
  }
}
