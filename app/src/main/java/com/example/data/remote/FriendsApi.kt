package com.example.data.remote

import com.example.BuildConfig
import com.example.util.noticeRevokedSessions
import com.squareup.moshi.JsonClass
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.logging.HttpLoggingInterceptor
import retrofit2.Response
import retrofit2.Retrofit
import retrofit2.converter.moshi.MoshiConverterFactory
import retrofit2.http.Body
import retrofit2.http.Header
import retrofit2.http.POST
import java.util.concurrent.TimeUnit

/**
 * The three friend actions the server owns now: accept, block, remove.
 *
 * They live in their own small interface rather than on [BackendPlatformApi] so this change does not
 * edit a file another agent is in. The actor comes from the bearer token and only the target travels
 * in the body; the server writes both copies of the friend document, which the Firestore rules no
 * longer let a client write at all.
 */
interface FriendsApi {

    @POST("api/friends/requests")
    suspend fun request(
        @Header("Authorization") bearerToken: String,
        @Body body: FriendTargetRequestDto
    ): Response<FriendRequestResponseDto>

    @POST("api/friends/accept")
    suspend fun accept(
        @Header("Authorization") bearerToken: String,
        @Body body: FriendTargetRequestDto
    ): Response<FriendActionResponseDto>

    @POST("api/friends/block")
    suspend fun block(
        @Header("Authorization") bearerToken: String,
        @Body body: FriendTargetRequestDto
    ): Response<FriendActionResponseDto>

    @POST("api/friends/remove")
    suspend fun remove(
        @Header("Authorization") bearerToken: String,
        @Body body: FriendTargetRequestDto
    ): Response<FriendActionResponseDto>

    companion object {
        fun create(baseUrl: String): FriendsApi {
            val normalized = if (baseUrl.endsWith("/")) baseUrl else "$baseUrl/"
            val client = clientFor()
            return Retrofit.Builder()
                .baseUrl(normalized)
                .client(client)
                .addConverterFactory(MoshiConverterFactory.create())
                .build()
                .create(FriendsApi::class.java)
        }

        /**
         * The client this API talks through.
         *
         * These routes carry the same session bearer as the main platform client, so a revoked
         * session has to be noticed here too - otherwise a refusal on the friends lane looks like an
         * ordinary failure while the app still believes it is signed in. [appCheck] is a parameter
         * so a test can drive this exact chain, interceptor order included, without a verdict.
         */
        internal fun clientFor(
            appCheck: Interceptor = com.example.util.AppCheckInterceptor()
        ): OkHttpClient {
            val logger = HttpLoggingInterceptor().apply {
                level = if (BuildConfig.DEBUG) {
                    HttpLoggingInterceptor.Level.BASIC
                } else {
                    HttpLoggingInterceptor.Level.NONE
                }
                redactHeader("Authorization")
            }
            return OkHttpClient.Builder()
                .connectTimeout(12, TimeUnit.SECONDS)
                .readTimeout(20, TimeUnit.SECONDS)
                .addInterceptor(appCheck)
                .addInterceptor(logger)
                .noticeRevokedSessions()
                // Never resend a friend action on its own. The route here that a repeat breaks is
                // `api/friends/accept`: once the request is no longer pending it answers 409
                // FRIEND_REQUEST_NOT_FOUND, so a resent accept tells the user their acceptance
                // failed when it worked. OkHttp's default is true, which is what this line stops;
                // requests, block and remove each tolerate the repeat.
                .retryOnConnectionFailure(false)
                .build()
        }
    }
}

/** `{targetUid}`. The server refuses anything that is not a plain uid before using it as a path. */
@androidx.annotation.Keep
@JsonClass(generateAdapter = true)
data class FriendTargetRequestDto(val targetUid: String)

/** Both friend responses carry `ok`; that is all the client needs to know the action landed. */
interface FriendActionResult { val ok: Boolean }

/** `{ok, targetUid}`. Unknown fields are ignored; only `ok` decides whether the action landed. */
@androidx.annotation.Keep
@JsonClass(generateAdapter = true)
data class FriendActionResponseDto(
    override val ok: Boolean = false,
    val targetUid: String = ""
) : FriendActionResult

/** `{ok, targetUid, sender:{name,country}}`. The sender identity comes from the profiles, not the client. */
@androidx.annotation.Keep
@JsonClass(generateAdapter = true)
data class FriendRequestResponseDto(
    override val ok: Boolean = false,
    val targetUid: String = "",
    val sender: FriendSenderDto? = null
) : FriendActionResult

@androidx.annotation.Keep
@JsonClass(generateAdapter = true)
data class FriendSenderDto(
    val name: String = "",
    val country: String = ""
)
