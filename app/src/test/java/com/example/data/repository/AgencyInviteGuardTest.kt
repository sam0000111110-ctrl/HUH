package com.example.data.repository

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.R
import com.example.data.AyerError
import com.example.ui.AyerViewModel
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * The gate every agency-invite call passes before it reaches the server.
 *
 * Six repository methods each spelled this out until detekt's ReturnCount forced them into one
 * `when`, and one `when` is exactly where a branch can be dropped without anything noticing. So each
 * refusal is driven here and each is asserted by its own message, not just by "it failed".
 *
 * The third branch, no session, is not reachable from a unit test: `platformApi` is a private val and
 * `getBearerHeader` reads a token provider that only answers once an account is signed in, so there is
 * no seam that sets a backend and withholds a session. That gap is named here rather than papered
 * over with a test that would pass for the wrong reason.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class AgencyInviteGuardTest {

    private lateinit var app: Application
    private lateinit var repository: AyerRepository

    @Before
    fun setUp() {
        app = ApplicationProvider.getApplicationContext()
        repository = AyerViewModel(app).repository
    }

    private fun refusal(result: Result<*>): Int {
        assertTrue("the call has to be refused, not answered", result.isFailure)
        val error = result.exceptionOrNull()
        assertTrue("the refusal has to be an AyerError, was $error", error is AyerError)
        return (error as AyerError).resId
    }

    @Test
    fun `with the feature off every invite call is refused as paused, and says paused`() {
        repository.setAgenciesEnabledForTesting(false)

        runBlocking {
            // All six, because a guard is only shared if every caller actually goes through it.
            assertEquals(R.string.err_subagents_paused, refusal(repository.inviteSubAgent("+201000000123")))
            assertEquals(R.string.err_subagents_paused, refusal(repository.acceptAgencyInvite("agin_1")))
            assertEquals(R.string.err_subagents_paused, refusal(repository.declineAgencyInvite("agin_1")))
            assertEquals(R.string.err_subagents_paused, refusal(repository.cancelAgencyInvite("agin_1")))
            assertEquals(R.string.err_subagents_paused, refusal(repository.loadAgencyInvites()))
            assertEquals(R.string.err_subagents_paused, refusal(repository.loadMyAgencyInvites()))
        }
    }

    @Test
    fun `with the feature on and no backend, the refusal names the backend, not the flag`() {
        repository.setAgenciesEnabledForTesting(true)

        runBlocking {
            // A different code from the one above: if the branches were merged, this test and the
            // previous one could not both pass.
            assertEquals(R.string.err_agency_server_unavailable, refusal(repository.loadAgencyInvites()))
            assertEquals(R.string.err_agency_server_unavailable, refusal(repository.loadMyAgencyInvites()))
            assertEquals(R.string.err_agency_server_unavailable, refusal(repository.inviteSubAgent("+201000000123")))
        }
    }
}
