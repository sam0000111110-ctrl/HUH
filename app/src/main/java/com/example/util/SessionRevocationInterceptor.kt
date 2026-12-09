package com.example.util

import com.example.data.SessionRevocationState
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Response

/**
 * Notices a session the server no longer accepts, on every authenticated call.
 *
 * With `AUTH_REVOKE_ON_LOGOUT` on, a token minted before a sign-out is refused with
 * `401 {"error":"TOKEN_REVOKED"}`. Handling that at each call site would mean every route that
 * reads the bearer remembering to look, and one that forgot would show the person a raw failure
 * while the app still believed it was signed in. So it is noticed here, once, and the response is
 * passed on untouched: the call still fails the way it failed before, and the session handling
 * happens beside it.
 */
class SessionRevocationInterceptor(
    private val nowMs: () -> Long = { android.os.SystemClock.elapsedRealtime() }
) : Interceptor {

    override fun intercept(chain: Interceptor.Chain): Response {
        // The auth generation this request was sent under. A refusal is about the session that made
        // the call: if the app has signed in or out since, the answer belongs to a session that no
        // longer exists, and acting on it would sign out the fresh one - the late-refusal loop.
        val sentUnder = SessionRevocationState.generation
        val response = chain.proceed(chain.request())
        if (shouldAct(sentUnder, SessionRevocationState.generation, response.code, peekBody(response))) {
            SessionRevocationState.onRevoked(nowMs())
        }
        return response
    }

    /** The body is only read, never consumed: the caller still gets its error body. */
    private fun peekBody(response: Response): String? = runCatching {
        response.peekBody(MAX_PEEK_BYTES).string()
    }.getOrNull()

    companion object {
        private const val MAX_PEEK_BYTES = 2048L

        /**
         * A 401 whose body carries the server's own code. The code is what is checked, not the
         * status: a 401 for any other reason is a different problem and must not sign anybody out.
         */
        fun isRevoked(code: Int, body: String?): Boolean =
            code == 401 && body != null && body.contains("TOKEN_REVOKED")

        /**
         * Whether a refusal is still about the session that is running now.
         *
         * [sentUnder] is the generation captured when the request went out, [current] the one at
         * the answer. They differ when the app signed in again (or signed out) in between, and then
         * the refusal is dropped silently: it is not news about the session the person is in.
         */
        fun shouldAct(sentUnder: Long, current: Long, code: Int, body: String?): Boolean =
            sentUnder == current && isRevoked(code, body)
    }
}

/**
 * The one line every client that talks to the backend with a bearer needs.
 *
 * There are five OkHttp clients in this app and each of them sends the same session token, so a
 * revocation is noticed wherever it lands rather than only on the main platform client.
 */
fun OkHttpClient.Builder.noticeRevokedSessions(): OkHttpClient.Builder =
    addInterceptor(SessionRevocationInterceptor())
