package com.example.util

import android.util.Log
import com.google.android.gms.tasks.Tasks
import com.google.firebase.appcheck.FirebaseAppCheck
import java.io.IOException
import java.util.concurrent.TimeUnit
import okhttp3.Interceptor
import okhttp3.Response

/**
 * Adds the Firebase App Check token (Play Integrity verdict in release builds) to every backend
 * request as `X-Firebase-AppCheck`.
 *
 * The backend's money routes are fail-closed: a request without a valid token is refused. This
 * used to send such a request anyway, unattested, and with `getToken(false)`, which returns the
 * cached token and nothing else - so a device whose token could not be refreshed quietly produced
 * 401s the user could not understand. Now the interceptor tries the cached token, then one forced
 * refresh, and if there is still nothing it fails the call with [AppCheckTokenUnavailableException]
 * so the app can say what happened and offer a retry instead of sending a request the server will
 * reject.
 */
class AppCheckInterceptor(
    private val tokenFetcher: (forceRefresh: Boolean) -> String? = ::firebaseAppCheckToken
) : Interceptor {

    override fun intercept(chain: Interceptor.Chain): Response {
        val token = resolveToken() ?: throw AppCheckTokenUnavailableException()
        return chain.proceed(chain.request().newBuilder().header(HEADER, token).build())
    }

    /**
     * The cached token if the SDK has one, otherwise exactly one forced refresh.
     *
     * One, not a loop: a device that cannot get a verdict will not get one by asking again inside
     * the same request, and the caller's retry is a better place to spend the wait.
     */
    internal fun resolveToken(): String? {
        cachedToken()?.let { return it }
        return runCatching { tokenFetcher(true) }.getOrNull()?.takeIf { it.isNotBlank() }
    }

    private fun cachedToken(): String? =
        runCatching { tokenFetcher(false) }.getOrNull()?.takeIf { it.isNotBlank() }

    companion object {
        internal const val HEADER = "X-Firebase-AppCheck"
        internal const val TOKEN_TIMEOUT_SECONDS = 4L
    }
}

/** Raised when a request cannot be attested. Retrying is the user's move, not a silent send. */
class AppCheckTokenUnavailableException :
    IOException("App Check attestation is not available on this device")

/** The real source: Play Integrity through the App Check SDK, bounded by a timeout. */
internal fun firebaseAppCheckToken(forceRefresh: Boolean): String? = try {
    Tasks.await(
        FirebaseAppCheck.getInstance().getToken(forceRefresh),
        AppCheckInterceptor.TOKEN_TIMEOUT_SECONDS,
        TimeUnit.SECONDS
    ).token
} catch (t: Throwable) {
    Log.w("AppCheckInterceptor", "App Check token unavailable: ${t.javaClass.simpleName}")
    null
}
