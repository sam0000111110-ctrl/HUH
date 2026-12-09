package com.example.data

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The rule behind handling `401 TOKEN_REVOKED`: renew the session once, and never turn a refused
 * renewal into a sign-out/sign-in loop.
 */
class SessionRevocationGuardTest {

    private val window = 120_000L

    @Test
    fun theFirstRefusalRenewsTheSession() {
        val guard = SessionRevocationGuard(window)
        assertEquals(SessionRevocationGuard.Action.SIGN_IN_AGAIN, guard.onRevoked(1_000L))
    }

    @Test
    fun aRefusalStraightAfterASuccessfulSignInStopsInsteadOfRenewingAgain() {
        val guard = SessionRevocationGuard(window)
        assertEquals(SessionRevocationGuard.Action.SIGN_IN_AGAIN, guard.onRevoked(1_000L))
        // The app signed in again and the very next call was refused the same way.
        guard.onSignInSucceeded()
        assertEquals(SessionRevocationGuard.Action.STOP_AND_TELL, guard.onRevoked(5_000L))
    }

    @Test
    fun aRefusalLongAfterTheWindowRenewsAgain() {
        val guard = SessionRevocationGuard(window)
        assertEquals(SessionRevocationGuard.Action.SIGN_IN_AGAIN, guard.onRevoked(1_000L))
        guard.onSignInSucceeded()
        // Hours later, the same code is a new session ending, not the loop.
        assertEquals(SessionRevocationGuard.Action.SIGN_IN_AGAIN, guard.onRevoked(1_000L + window + 1))
    }

    @Test
    fun twoRefusalsWithNoSignInBetweenThemAreOneEvent() {
        val guard = SessionRevocationGuard(window)
        assertEquals(SessionRevocationGuard.Action.SIGN_IN_AGAIN, guard.onRevoked(1_000L))
        // Parallel calls failing together must not stop the automatic renewal.
        assertEquals(SessionRevocationGuard.Action.SIGN_IN_AGAIN, guard.onRevoked(1_500L))
    }
}
