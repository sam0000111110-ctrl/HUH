package com.example.data

import java.util.concurrent.atomic.AtomicBoolean

/**
 * One sign-out at a time.
 *
 * The sign-out sequence is long and asynchronous: it closes any call, clears the stored session,
 * the cached profile and the credentials, then drops the Firebase user. A second request to sign
 * out during that - a second tap, or the server refusing the logout call that the sequence itself
 * makes - must not start a second sequence on top of the first. [tryBegin] is the only way in, and
 * it says whether this caller is the one running the sequence.
 */
internal class SignOutLatch {

    private val inFlight = AtomicBoolean(false)

    /** True for the caller that may run the sign-out, false while another one is running. */
    fun tryBegin(): Boolean = inFlight.compareAndSet(false, true)

    /** The sequence is over, however it ended. */
    fun end() {
        inFlight.set(false)
    }

    /**
     * Runs the sequence holding the latch, and releases it however the block ends - including
     * cancellation. The sign-out runs in a scope that dies with the screen, so a person backing out
     * mid-sequence would otherwise leave the latch taken, and a latch that stays taken means this
     * process can never sign anyone out again, a revoked session included.
     */
    suspend fun releaseOnExit(block: suspend () -> Unit) {
        try {
            block()
        } finally {
            end()
        }
    }
}
