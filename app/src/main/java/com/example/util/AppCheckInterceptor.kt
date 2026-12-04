package com.example.util

import android.util.Log
import com.google.android.gms.tasks.Tasks
import com.google.firebase.appcheck.FirebaseAppCheck
import okhttp3.Interceptor
import okhttp3.Response
import java.util.concurrent.TimeUnit

/**
 * Adds the Firebase App Check token (Play Integrity verdict in release builds) to every
 * backend request as `X-Firebase-AppCheck`. The backend verifies it on money routes once
 * APP_CHECK_MONEY_MODE is switched on. If a token cannot be fetched the request still goes
 * out without the header: this interceptor never blocks or crashes the app, and the server
 * decides what a missing token means.
 */
class AppCheckInterceptor : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        // getInstance() throws when FirebaseApp is not initialised (tests, some runtimes): that
        // lands in the catch below and the request goes out unchanged.
        val token = try {
            Tasks.await(FirebaseAppCheck.getInstance().getToken(false), TOKEN_TIMEOUT_SECONDS, TimeUnit.SECONDS).token
        } catch (t: Throwable) {
            Log.w(TAG, "App Check token unavailable: ${t.javaClass.simpleName}")
            null
        }
        if (token.isNullOrBlank()) return chain.proceed(request)
        return chain.proceed(request.newBuilder().header("X-Firebase-AppCheck", token).build())
    }

    private companion object {
        const val TAG = "AppCheckInterceptor"
        const val TOKEN_TIMEOUT_SECONDS = 4L
    }
}
