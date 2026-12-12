package com.example.data.repository

import java.io.IOException
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * P6-14: the deletion is the server's, and the auth record is the server's too.
 *
 * The server delete runs first and is what ends the account; its answer says whether the Firebase
 * Auth record is gone and whether sign-in still works. The device's own `FirebaseUser.delete()` is a
 * second attempt at the same record, and it used to decide the whole outcome: any failure other than
 * a stale session came back as "account deletion failed" after the account was already deleted. The
 * user was told nothing had happened, the local wipe never ran, and there was nothing left to retry.
 *
 * These pin the decision the repository now makes instead of that catch-all. The step that turns a
 * `FirebaseAuthRecentLoginRequiredException` or a `FirebaseAuthInvalidUserException` into a
 * [AccountDeletionAuth.Refusal] is three `is` checks beside the enum, and it is read rather than run:
 * those two exception types cannot be constructed from a unit test.
 */
class AccountDeletionAuthTest {

    @Test
    fun `a server that already removed the record needs no client delete`() {
        assertEquals(
            AccountDeletionAuth.Step.ALREADY_GONE,
            AccountDeletionAuth.classify(
                serverReportsRecordGone = true,
                refusal = AccountDeletionAuth.Refusal.NONE
            )
        )
    }

    @Test
    fun `the device deleting the record is the ordinary case`() {
        assertEquals(
            AccountDeletionAuth.Step.DELETED,
            AccountDeletionAuth.classify(
                serverReportsRecordGone = false,
                refusal = AccountDeletionAuth.Refusal.NONE
            )
        )
    }

    @Test
    fun `a stale session is the one refusal the user can act on`() {
        assertEquals(
            AccountDeletionAuth.Step.REAUTH_REQUIRED,
            AccountDeletionAuth.classify(
                serverReportsRecordGone = false,
                refusal = AccountDeletionAuth.Refusal.RECENT_LOGIN
            )
        )
    }

    @Test
    fun `a record that is already gone counts as gone`() {
        assertEquals(
            AccountDeletionAuth.Step.ALREADY_GONE,
            AccountDeletionAuth.classify(
                serverReportsRecordGone = false,
                refusal = AccountDeletionAuth.Refusal.NO_SUCH_USER
            )
        )
    }

    @Test
    fun `a delete that failed for any other reason does not turn a finished deletion into a failure`() {
        assertEquals(
            AccountDeletionAuth.Step.LEFT_BEHIND,
            AccountDeletionAuth.classify(
                serverReportsRecordGone = false,
                refusal = AccountDeletionAuth.Refusal.OTHER
            )
        )
    }

    @Test
    fun `an offline delete is the other-reason case, not a stale session`() {
        assertEquals(AccountDeletionAuth.Refusal.NONE, AccountDeletionAuth.refusalOf(null))
        assertEquals(AccountDeletionAuth.Refusal.OTHER, AccountDeletionAuth.refusalOf(IOException("offline")))
    }
}
