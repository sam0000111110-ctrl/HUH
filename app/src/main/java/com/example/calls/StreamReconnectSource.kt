package com.example.calls

import android.util.Log
import com.example.BuildConfig
import com.google.firebase.auth.FirebaseAuth
import com.squareup.moshi.JsonClass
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
object StreamReconnectSource {
  private const val TAG = "StreamReconnectSource"

  private val clients = HashMap<String, StreamBackendApi>()

  @Synchronized
  private fun api(baseUrl: String): StreamBackendApi {
    val normalized = if (baseUrl.endsWith("/")) baseUrl else "$baseUrl/"
    clients[normalized]?.let { return it }
    val client = okhttp3.OkHttpClient.Builder()
      .connectTimeout(10, TimeUnit.SECONDS)
      .readTimeout(15, TimeUnit.SECONDS)
      // The backend enforces App Check on the routes it protects, so this call carries it too.
      .addInterceptor(com.example.util.AppCheckInterceptor())
      .build()
    val built = Retrofit.Builder()
      .baseUrl(normalized)
      .client(client)
      .addConverterFactory(MoshiConverterFactory.create())
      .build()
      .create(StreamBackendApi::class.java)
    clients[normalized] = built
    return built
  }

  suspend fun fetch(streamId: String): Pair<String, String>? {
    if (streamId.isBlank()) return null
    val baseUrl = BuildConfig.CALL_BACKEND_URL.trim()
    val allowed = baseUrl.startsWith("https://") || (BuildConfig.DEBUG && baseUrl.startsWith("http://"))
    if (!allowed) return null
    return try {
      val idToken = FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
      if (idToken.isNullOrBlank()) return null
      val response = api(baseUrl).getStreamToken("Bearer $idToken", streamId)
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
