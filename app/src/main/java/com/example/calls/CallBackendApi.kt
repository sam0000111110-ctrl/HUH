package com.example.calls

import com.squareup.moshi.JsonClass
import com.example.util.noticeRevokedSessions
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.logging.HttpLoggingInterceptor
import retrofit2.Response
import retrofit2.Retrofit
import retrofit2.converter.moshi.MoshiConverterFactory
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST
import retrofit2.http.PUT
import retrofit2.http.Path
import java.util.concurrent.TimeUnit

@JsonClass(generateAdapter = true)
data class InitiateCallRequestDto(
    val callerName: String,
    val calleeId: String,
    val calleeName: String,
    val callType: String
)

@JsonClass(generateAdapter = true)
data class CallPrewarmRequestDto(
    val callId: String
)

@JsonClass(generateAdapter = true)
data class CallPrewarmResponseDto(
    val enabled: Boolean = false,
    val token: String? = null,
    val livekitUrl: String? = null,
    val expiresAtMs: Long? = null
)

@JsonClass(generateAdapter = true)
data class CallTelemetrySampleDto(
    val atMs: Long,
    val audioInLevel: Float,
    val audioOutLevel: Float,
    val mos: Double? = null,
    val jitterMs: Double? = null,
    val lossPct: Double? = null,
    val rttMs: Double? = null
)

@JsonClass(generateAdapter = true)
data class CallTelemetryRequestDto(
    val samples: List<CallTelemetrySampleDto> = emptyList(),
    val events: List<String> = emptyList()
)

@JsonClass(generateAdapter = true)
data class CallRecordDto(
    val callId: String,
    val roomName: String,
    val callerId: String,
    val callerName: String,
    val calleeId: String,
    val calleeName: String,
    val callType: String,
    val downgradedToAudio: Boolean = false,
    val status: String,
    val initiatedAt: Long,
    val acceptedAt: Long? = null,
    val endedAt: Long? = null,
    val connectedDurationSeconds: Int = 0,
    val estimatedCost: Double = 0.0,
    val currencyCode: String = "EGP",
    val failureReason: String? = null,
    val finalized: Boolean = false
)

@JsonClass(generateAdapter = true)
data class InitiateCallResponseDto(
    val call: CallRecordDto,
    val livekitUrl: String,
    val token: String,
    val expiresAtMs: Long,
    val maxDurationSeconds: Int
)

@JsonClass(generateAdapter = true)
data class ReconnectTokenResponseDto(
    val livekitUrl: String,
    val token: String,
    val expiresAtMs: Long
)

@JsonClass(generateAdapter = true)
data class ConnectionStateRequestDto(
    val state: String
)

@JsonClass(generateAdapter = true)
data class EndCallRequestDto(
    val finalStatus: String? = null,
    val reason: String? = null
)

@JsonClass(generateAdapter = true)
data class EndCallResponseDto(
    val call: CallRecordDto,
    val alreadyFinalized: Boolean = false
)

@JsonClass(generateAdapter = true)
data class CallConfigDto(
    val monthlyBudgetAmount: Double = 1000.0,
    val currencyCode: String = "EGP",
    val alertThreshold1Percent: Int = 50,
    val alertThreshold2Percent: Int = 80,
    val hardStopAt100Percent: Boolean = true,
    val maxCallDurationMinutes: Int = 30,
    val perUserDailyCallLimitMinutes: Int = 60,
    val perUserDailyVideoLimitMinutes: Int = 30,
    val monthlyVideoLimitMinutes: Int = 2000,
    val disableVideoKeepAudioOnly: Boolean = false,
    val audioCostPerParticipantMinute: Double = 0.02,
    val videoCostPerParticipantMinute: Double = 0.08,
    val rateLimitCallsPerMinute: Int = 5,
    val alertFailureRatePercent: Int = 30,
    val alertMaxConcurrentCalls: Int = 25,
    val alertSingleUserDailyMinutes: Int = 120,
    val exemptUserIds: List<String> = emptyList(),
    val blockedUserIds: List<String> = emptyList()
)

interface CallBackendApi {
    @POST("api/calls/initiate")
    suspend fun initiateCall(
        @Header("Authorization") bearerToken: String,
        @Body body: InitiateCallRequestDto
    ): Response<InitiateCallResponseDto>

    @POST("api/calls/{callId}/ring-ack")
    suspend fun ackRing(
        @Header("Authorization") bearerToken: String,
        @Path("callId") callId: String
    ): Response<Unit>

    @POST("api/calls/prewarm")
    suspend fun prewarmCall(
        @Header("Authorization") bearerToken: String,
        @Body body: CallPrewarmRequestDto
    ): Response<CallPrewarmResponseDto>

    @POST("api/calls/{callId}/heartbeat")
    suspend fun postCallHeartbeat(
        @Header("Authorization") bearerToken: String,
        @Path("callId") callId: String,
        // What the previous attempt failed on, so the server can tell a silent device from a
        // dead one. Null means the last attempt succeeded.
        @Header("X-HUH-Heartbeat-Failures") failures: Int?,
        @Header("X-HUH-Heartbeat-Last-Failure") lastFailure: String?
    ): Response<Unit>

    @POST("api/calls/{callId}/telemetry")
    suspend fun postCallTelemetry(
        @Header("Authorization") bearerToken: String,
        @Path("callId") callId: String,
        @Body body: CallTelemetryRequestDto
    ): Response<Unit>

    @POST("api/calls/{callId}/accept")
    suspend fun acceptCall(
        @Header("Authorization") bearerToken: String,
        @Path("callId") callId: String
    ): Response<InitiateCallResponseDto>

    @POST("api/calls/{callId}/reject")
    suspend fun rejectCall(
        @Header("Authorization") bearerToken: String,
        @Path("callId") callId: String,
        @Body body: EndCallRequestDto
    ): Response<EndCallResponseDto>

    @POST("api/calls/{callId}/connection-state")
    suspend fun reportConnectionState(
        @Header("Authorization") bearerToken: String,
        @Path("callId") callId: String,
        @Body body: ConnectionStateRequestDto
    ): Response<Unit>

    @POST("api/calls/{callId}/reconnect-token")
    suspend fun getReconnectToken(
        @Header("Authorization") bearerToken: String,
        @Path("callId") callId: String
    ): Response<ReconnectTokenResponseDto>

    @POST("api/calls/{callId}/end")
    suspend fun endCall(
        @Header("Authorization") bearerToken: String,
        @Path("callId") callId: String,
        @Body body: EndCallRequestDto
    ): Response<EndCallResponseDto>

    @PUT("api/admin/calls/config")
    suspend fun updateGovernanceConfig(
        @Header("Authorization") bearerToken: String,
        @Body config: CallConfigDto
    ): Response<CallConfigDto>

    @GET("api/admin/calls/config")
    suspend fun getGovernanceConfig(
        @Header("Authorization") bearerToken: String
    ): Response<CallConfigDto>

    companion object {
        /**
         * One client per backend URL. Every `create` used to build a new OkHttpClient with its own
         * connection pool and dispatcher, and the heartbeat asks for one every few seconds during
         * a call, so each beat paid for a fresh TLS handshake and left a thread pool behind.
         */
        private val clients = HashMap<String, CallBackendApi>()

        @Synchronized
        fun create(baseUrl: String): CallBackendApi {
            val normalized = if (baseUrl.endsWith("/")) baseUrl else "$baseUrl/"
            clients[normalized]?.let { return it }
            val built = build(normalized)
            clients[normalized] = built
            return built
        }

        private fun build(normalized: String): CallBackendApi {
            val client = clientFor()

            return Retrofit.Builder()
                .baseUrl(normalized)
                .client(client)
                .addConverterFactory(MoshiConverterFactory.create())
                .build()
                .create(CallBackendApi::class.java)
        }

        /**
         * The client this API talks through.
         *
         * The call routes carry the same session bearer as the platform client, so a revoked
         * session has to be noticed here too - a call is exactly where a stale session would
         * otherwise sit longest. [appCheck] is a parameter so a test can drive this exact chain
         * without a Firebase verdict.
         */
        internal fun clientFor(
            appCheck: Interceptor = com.example.util.AppCheckInterceptor()
        ): OkHttpClient {
            // Never log Authorization headers or LiveKit tokens in OkHttp logs
            val logger = HttpLoggingInterceptor().apply {
                // Request URLs carry stream ids, chat ids and admin paths; keep them
                // out of release logcat entirely and log only in debug builds.
                level = if (com.example.BuildConfig.DEBUG) {
                    HttpLoggingInterceptor.Level.BASIC
                } else {
                    HttpLoggingInterceptor.Level.NONE
                }
                redactHeader("Authorization")
            }
            return OkHttpClient.Builder()
                .connectTimeout(10, TimeUnit.SECONDS)
                .readTimeout(15, TimeUnit.SECONDS)
                .addInterceptor(appCheck)
                .addInterceptor(logger)
                .noticeRevokedSessions()
                // Never resend a call route on its own. `POST api/calls/initiate` is refused with
                // 409 CALL_ALREADY_IN_PROGRESS once the caller has an outgoing call, so a resend of
                // an initiate that landed reads as "you already have a call" while the real one is
                // ringing; accept, reject, end and connection-state move a call that exists. The
                // OkHttp default is true, which is what this line stops.
                .retryOnConnectionFailure(false)
                .build()
        }
    }
}
