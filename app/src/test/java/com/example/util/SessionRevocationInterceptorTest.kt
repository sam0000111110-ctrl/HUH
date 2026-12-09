package com.example.util

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The recognition half of handling `401 TOKEN_REVOKED`: it must fire on the server's own code and
 * on nothing else, because firing wrongly signs a person out of a working session.
 */
class SessionRevocationInterceptorTest {

    @Test
    fun aRefusedSessionIsRecognised() {
        assertTrue(
            SessionRevocationInterceptor.isRevoked(
                401,
                """{"error":"TOKEN_REVOKED","message":"this session was ended"}"""
            )
        )
    }

    @Test
    fun anotherUnauthorisedReasonIsNotARefusedSession() {
        assertFalse(
            SessionRevocationInterceptor.isRevoked(401, """{"error":"UNAUTHENTICATED"}""")
        )
    }

    @Test
    fun theCodeOnAnotherStatusIsNotARefusedSession() {
        assertFalse(
            SessionRevocationInterceptor.isRevoked(403, """{"error":"TOKEN_REVOKED"}""")
        )
    }

    @Test
    fun anUnauthorisedWithNoBodyIsNotARefusedSession() {
        assertFalse(SessionRevocationInterceptor.isRevoked(401, null))
    }
}
