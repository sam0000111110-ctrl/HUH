package com.example.util

import com.example.calls.CallBackendApi
import com.example.calls.StreamHeartbeatSender
import com.example.calls.StreamReconnectSource
import com.example.data.remote.FriendsApi
import okhttp3.Interceptor
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Which backend clients are allowed to resend a request on their own.
 *
 * OkHttp's default is `retryOnConnectionFailure = true`, which re-sends a request whose connection
 * dropped before an answer came back. That is right for a request that only reads or only reports
 * state, and wrong for one that creates or moves it: the server sees two requests and the user sees
 * the second answer. Before this file none of the four clients below said which it wanted, so all
 * four inherited the default and nobody could tell an inheritance from a decision.
 *
 * Each test drives the client the class actually builds - same builder, same interceptor order.
 * Attestation is the one thing replaced, because a unit test has no Play Integrity verdict.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class RetryPolicyPerClientTest {

    private val noAttestation = Interceptor { chain -> chain.proceed(chain.request()) }

    @Test
    fun `the friends client does not resend a friend action`() {
        assertFalse(FriendsApi.clientFor(noAttestation).retryOnConnectionFailure)
    }

    @Test
    fun `the call backend client does not resend a call route`() {
        assertFalse(CallBackendApi.clientFor(noAttestation).retryOnConnectionFailure)
    }

    @Test
    fun `the stream heartbeat client resends a beat`() {
        assertTrue(StreamHeartbeatSender.clientFor(noAttestation).retryOnConnectionFailure)
    }

    @Test
    fun `the stream rejoin client resends a token request`() {
        assertTrue(StreamReconnectSource.clientFor(noAttestation).retryOnConnectionFailure)
    }
}
