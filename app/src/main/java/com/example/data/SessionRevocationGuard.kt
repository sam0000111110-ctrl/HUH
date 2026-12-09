package com.example.data

/**
 * What to do when the server says this device's credential is no longer accepted.
 *
 * With `AUTH_REVOKE_ON_LOGOUT` on, a token minted before a sign-out is refused with
 * `401 TOKEN_REVOKED`. The honest answer is to drop the stored session and sign in again - once.
 * A fresh sign-in that is refused the same way is not a session that needs renewing, it is a loop:
 * sign out, sign in, refused, sign out. So the second refusal inside the window stops the automatic
 * part and the person is told plainly instead.
 *
 * Two refusals with no successful sign-in between them are one event seen twice - parallel calls
 * failing together - not a loop, so they do not stop anything.
 *
 * Pure, so the rule can be tested without a device.
 */
internal class SessionRevocationGuard(private val windowMs: Long = 120_000L) {

    enum class Action {
        /** Clear the session and sign in again. */
        SIGN_IN_AGAIN,

        /** Clear the session, and stop signing in automatically until the person asks. */
        STOP_AND_TELL
    }

    private var lastHandledAtMs: Long? = null
    private var signInsSinceHandling = 0

    /** A sign-in that the app believes worked. Only this can make a later refusal a loop. */
    fun onSignInSucceeded() {
        signInsSinceHandling += 1
    }

    fun onRevoked(nowMs: Long): Action {
        val last = lastHandledAtMs
        val insideWindow = last != null && nowMs - last < windowMs
        if (insideWindow && signInsSinceHandling > 0) {
            // The session was renewed and refused again straight away. Renewing it once more would
            // only produce the same answer, so the automatic part ends here.
            return Action.STOP_AND_TELL
        }
        lastHandledAtMs = nowMs
        signInsSinceHandling = 0
        return Action.SIGN_IN_AGAIN
    }
}
