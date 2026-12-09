package com.example.data

import com.example.R
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * What a refused session does to the person, and the one path where it could loop.
 *
 * The refusal that starts a sign-out makes the sign-out's own logout call be refused the same way.
 * That second refusal arrives while the sequence is already running, so it must not start another
 * one and it must not change the sentence on the screen. The in-flight latch already makes a second
 * sequence impossible, which is what the first test pins: the latch refuses, and the sentence stays
 * the renewing one rather than flipping to the terminal one.
 */
class SessionRevocationTest {

    @Test
    fun aRefusalArrivingWhileTheSignOutIsRunningDoesNotStartASecondSignOut() {
        val latch = SignOutLatch()
        val revocation = SessionRevocation()

        // The refusal that starts the sign-out.
        assertEquals(SessionRevocationGuard.Action.SIGN_IN_AGAIN, revocation.onRevoked(1_000L))
        assertTrue("the first sign-out must be allowed to run", latch.tryBegin())

        // The logout call inside that sequence is refused with the same code, mid-sign-out.
        revocation.onRevoked(1_200L)

        assertFalse("a second sign-out must not begin while one is running", latch.tryBegin())
        assertEquals(
            "the person keeps the renewing sentence, not the terminal one",
            R.string.session_revoked_signing_in_again,
            revocation.noticeResId
        )
    }

    @Test
    fun twoRefusalsWithNoSignInBetweenThemShowTheRenewingSentenceOnce() {
        val revocation = SessionRevocation()
        assertEquals(SessionRevocationGuard.Action.SIGN_IN_AGAIN, revocation.onRevoked(1_000L))
        assertEquals(R.string.session_revoked_signing_in_again, revocation.noticeResId)

        // Parallel calls failing together are the same event seen twice.
        assertEquals(SessionRevocationGuard.Action.SIGN_IN_AGAIN, revocation.onRevoked(1_500L))
        assertEquals(
            "still the renewing sentence, not silence and not the terminal one",
            R.string.session_revoked_signing_in_again,
            revocation.noticeResId
        )
        assertFalse(revocation.autoSignInSuppressed)
    }

    @Test
    fun theSecondRefusalAfterASuccessfulSignInShowsTheTerminalSentenceAndStopsTheAutomaticSignIn() {
        val revocation = SessionRevocation()
        assertEquals(SessionRevocationGuard.Action.SIGN_IN_AGAIN, revocation.onRevoked(1_000L))

        // The app signed in again and the very next call was refused the same way.
        revocation.onSignInSucceeded()
        assertEquals(SessionRevocationGuard.Action.STOP_AND_TELL, revocation.onRevoked(5_000L))

        assertEquals(R.string.session_revoked_sign_in_again, revocation.noticeResId)
        assertTrue(revocation.autoSignInSuppressed)

        // The person taps sign-in themselves, which is the only thing that lifts the suppression.
        revocation.onUserAskedToSignIn()
        assertFalse(revocation.autoSignInSuppressed)
    }

    @Test
    fun aSignOutCancelledMidSequenceStillReleasesTheLatch() = runBlocking {
        val latch = SignOutLatch()
        val started = CompletableDeferred<Unit>()

        // The sequence the app runs: take the latch, then run the body inside releaseOnExit.
        val job = launch {
            assertTrue(latch.tryBegin())
            latch.releaseOnExit {
                started.complete(Unit)
                // Still running when the screen that started the sign-out goes away.
                awaitCancellation()
            }
        }
        // Wait until the body is inside releaseOnExit. Cancelling before it starts would prove
        // nothing: a coroutine cancelled before its first dispatch never runs the finally, so the
        // latch would stay taken for a reason the app never hits.
        withTimeout(5_000) { started.await() }
        assertFalse("the sequence holds the latch while it runs", latch.tryBegin())

        job.cancelAndJoin()

        assertTrue("a later sign-out must still be able to start", latch.tryBegin())
    }
}
