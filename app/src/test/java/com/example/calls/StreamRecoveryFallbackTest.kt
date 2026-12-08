package com.example.calls

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A rejoin needs two server flags: `streamTokenRefresh` makes the token route exist, and
 * `streamClientRecovery` makes the app use it. With the client flag on and the server flag off the
 * route answers 404, and the app must then do nothing at all rather than turn a silent freeze into
 * an error notice on every drop.
 */
class StreamRecoveryFallbackTest {

    @Test
    fun `a missing route is the server flag being off, not a stream failure`() {
        assertTrue(StreamRecoveryFallback.routeAbsent(404))
        assertTrue(StreamRecoveryFallback.routeAbsent(405))
        assertTrue(StreamRecoveryFallback.routeAbsent(501))
    }

    @Test
    fun `a refusal that is not a missing route is a real failure`() {
        assertFalse(StreamRecoveryFallback.routeAbsent(403))
        assertFalse(StreamRecoveryFallback.routeAbsent(401))
        assertFalse(StreamRecoveryFallback.routeAbsent(500))
        assertFalse(StreamRecoveryFallback.routeAbsent(200))
    }

    @Test
    fun `only an absent route is silent`() {
        assertTrue(StreamRecoveryFallback.staySilent(StreamTokenResult.RouteAbsent))
        assertFalse(StreamRecoveryFallback.staySilent(StreamTokenResult.Unavailable("http-403")))
        assertFalse(
            StreamRecoveryFallback.staySilent(StreamTokenResult.Token("wss://example", "token"))
        )
    }
}
