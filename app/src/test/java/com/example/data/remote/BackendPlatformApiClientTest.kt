package com.example.data.remote

import okhttp3.Interceptor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The platform client must never resend a request on its own.
 *
 * OkHttp's default is `retryOnConnectionFailure = true`, and this client used to inherit it: a
 * `POST` whose connection dropped after the server committed was sent again by the client itself.
 * A route that carries an idempotency key answers a replay with the first request rather than
 * doubling it, but that is the route's defence, not the client's: this line is what stops a second
 * attempt being created at all, on every route this client carries, key or no key (H178).
 *
 * The assertion is on the built client, not on the source text: `clientFor` is the same seam the
 * other four backend clients expose, so a refactor that keeps the behaviour keeps this green and a
 * mutation that removes the line or flips it to true turns it red. A grep for the string would pass
 * on the comment above the line and fail on a rename, which is worse than no test.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class BackendPlatformApiClientTest {

    private val noAttestation = Interceptor { chain -> chain.proceed(chain.request()) }

    @Test
    fun `the platform client does not resend a request on its own`() {
        assertFalse(
            "retryOnConnectionFailure must stay false: the client must not create a second " +
                "attempt of a request on its own (H178)",
            BackendPlatformApi.clientFor(noAttestation).retryOnConnectionFailure
        )
    }

    /**
     * The extraction that gave the test its seam must not have changed the chain: the attestation
     * interceptor first, then the logger, then the revocation guard, with the timeouts the calls
     * were tuned for.
     */
    @Test
    fun `the extracted client keeps the chain it had`() {
        val client = BackendPlatformApi.clientFor(noAttestation)
        assertSame("the attestation interceptor is the first one in the chain", noAttestation, client.interceptors.first())
        assertEquals("attestation, logging and the revocation guard", 3, client.interceptors.size)
        assertEquals(12_000, client.connectTimeoutMillis)
        assertEquals(20_000, client.readTimeoutMillis)
    }
}
