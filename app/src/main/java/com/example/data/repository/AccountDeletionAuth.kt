package com.example.data.repository

import com.google.firebase.auth.FirebaseAuthInvalidUserException
import com.google.firebase.auth.FirebaseAuthRecentLoginRequiredException

/**
 * What the Firebase Auth record step of an account deletion did (P6-14).
 *
 * The server delete runs first and is the step that ends the account: it disables sign-in, walks the
 * data and removes the Auth record through the Admin SDK, then reports in its answer whether that
 * record is gone and whether signing in is still possible. The client's own `FirebaseUser.delete()`
 * is a second attempt at the same thing, and it used to decide the outcome: any failure other than a
 * stale session was returned as "account deletion failed" after the account was already deleted, so
 * the user was told nothing had happened when everything had, and there was nothing left to retry.
 *
 * The distinction that matters is between a refusal the user can fix (a stale session, which needs a
 * fresh sign-in before the record can be deleted) and a leftover the account does not depend on.
 */
internal object AccountDeletionAuth {

    enum class Step {
        /** Nothing left to delete: the server says the record is gone, or it was already gone. */
        ALREADY_GONE,

        /** This device deleted the record. */
        DELETED,

        /** The account is deleted; the credential record is left, and sign-in is refused anyway. */
        LEFT_BEHIND,

        /** The session is too old for the delete. The user has to sign in again first. */
        REAUTH_REQUIRED
    }

    /** What the device's own delete raised. [NONE] is a delete that succeeded or was not attempted. */
    enum class Refusal { NONE, RECENT_LOGIN, NO_SUCH_USER, OTHER }

    /** The kind of refusal [error] is. The three Firebase cases are read here, not guessed. */
    fun refusalOf(error: Throwable?): Refusal = when {
        error == null -> Refusal.NONE
        error is FirebaseAuthRecentLoginRequiredException -> Refusal.RECENT_LOGIN
        error is FirebaseAuthInvalidUserException -> Refusal.NO_SUCH_USER
        else -> Refusal.OTHER
    }

    /**
     * @param serverReportsRecordGone the server's own answer: `authRecordGone`, or
     *   `signInStillPossible == false`, both read from the delete response.
     * @param refusal what this device's delete raised, from [refusalOf].
     */
    fun classify(serverReportsRecordGone: Boolean, refusal: Refusal): Step = when {
        serverReportsRecordGone -> Step.ALREADY_GONE
        refusal == Refusal.NONE -> Step.DELETED
        refusal == Refusal.RECENT_LOGIN -> Step.REAUTH_REQUIRED
        refusal == Refusal.NO_SUCH_USER -> Step.ALREADY_GONE
        else -> Step.LEFT_BEHIND
    }
}
