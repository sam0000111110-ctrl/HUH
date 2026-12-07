package com.example.util

import androidx.test.ext.junit.runners.AndroidJUnit4
import okhttp3.Call
import okhttp3.Connection
import okhttp3.Interceptor
import okhttp3.Request
import okhttp3.Response
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * The money routes refuse an unattested request, so the interceptor has to either attach a token or
 * fail the call. It used to do neither: `getToken(false)` returns only the cached token, and a
 * blank one meant the request went out with no header at all.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class AppCheckInterceptorTest {

    private class RecordingChain(private val request: Request) : Interceptor.Chain {
        var proceeded = false
        override fun request(): Request = request
        override fun proceed(request: Request): Response {
            proceeded = true
            throw AssertionError("the chain must not proceed without a token")
        }
        override fun connection(): Connection? = null
        override fun call(): Call = throw UnsupportedOperationException()
        override fun connectTimeoutMillis(): Int = 0
        override fun withConnectTimeout(timeout: Int, unit: java.util.concurrent.TimeUnit) = this
        override fun readTimeoutMillis(): Int = 0
        override fun withReadTimeout(timeout: Int, unit: java.util.concurrent.TimeUnit) = this
        override fun writeTimeoutMillis(): Int = 0
        override fun withWriteTimeout(timeout: Int, unit: java.util.concurrent.TimeUnit) = this
    }

    @Test
    fun `a cached token is used as it is`() {
        val asked = mutableListOf<Boolean>()
        val interceptor = AppCheckInterceptor { force -> asked += force; if (force) "fresh" else "cached" }
        assertEquals("cached", interceptor.resolveToken())
        assertEquals("a cached token must not cost a refresh", listOf(false), asked)
    }

    @Test
    fun `a device with no cached token gets exactly one refresh`() {
        val asked = mutableListOf<Boolean>()
        val interceptor = AppCheckInterceptor { force -> asked += force; if (force) "fresh" else null }
        assertEquals("fresh", interceptor.resolveToken())
        assertEquals(listOf(false, true), asked)
    }

    @Test
    fun `no token anywhere means no token`() {
        assertNull(AppCheckInterceptor { null }.resolveToken())
        assertNull("a blank token is not a token", AppCheckInterceptor { "  " }.resolveToken())
    }

    @Test
    fun `an unattested request fails instead of going out`() {
        val chain = RecordingChain(Request.Builder().url("https://example.test/api/pricing").build())
        val interceptor = AppCheckInterceptor { null }
        val failure = runCatching { interceptor.intercept(chain) }.exceptionOrNull()
        assertTrue(
            "expected AppCheckTokenUnavailableException, got $failure",
            failure is AppCheckTokenUnavailableException
        )
        assertTrue("the request was sent without a token", !chain.proceeded)
    }
}
