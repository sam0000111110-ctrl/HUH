package com.example.util

import com.example.data.SessionRevocationState
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A refusal is only news about the session that asked for it.
 *
 * A request issued before a sign-out can be answered after the automatic sign-in has already
 * succeeded. Acting on that answer would sign the fresh session out for something that happened to
 * the old one - the same loop, reached by a slower road. The refusal is therefore matched to the
 * auth generation the request went out under, and dropped silently when the two no longer agree.
 */
class SessionRevocationGenerationTest {

    private val revokedBody = "{\"error\":\"TOKEN_REVOKED\"}"

    @Test
    fun `a refusal in the session that sent the request is acted on`() {
        assertTrue(SessionRevocationInterceptor.shouldAct(7L, 7L, 401, revokedBody))
    }

    @Test
    fun `a refusal that arrives after the session moved is dropped`() {
        assertFalse(
            "the answer is about a session that is already over",
            SessionRevocationInterceptor.shouldAct(7L, 8L, 401, revokedBody)
        )
    }

    @Test
    fun `a refusal with no body is not a revocation`() {
        assertFalse(SessionRevocationInterceptor.shouldAct(7L, 7L, 401, null))
        assertFalse(SessionRevocationInterceptor.shouldAct(7L, 7L, 401, "{\"error\":\"OTHER\"}"))
    }

    @Test
    fun `an answer that is not a 401 is never a revocation`() {
        assertFalse(SessionRevocationInterceptor.shouldAct(7L, 7L, 500, revokedBody))
    }

    @Test
    fun `signing in and signing out both move the session on`() {
        val before = SessionRevocationState.generation
        SessionRevocationState.onSignInSucceeded()
        assertTrue("a sign-in starts a new session", SessionRevocationState.generation > before)

        val afterSignIn = SessionRevocationState.generation
        SessionRevocationState.onSignOutStarted()
        assertTrue("a sign-out ends the session that was running", SessionRevocationState.generation > afterSignIn)
    }
}
