package com.example.data.remote

import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * Removing this device's push registration runs inside the sign-out sequence, so it has to fail
 * quietly when there is nothing to talk to: a user who taps sign out must end up signed out even
 * with no network and no session.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class ClearPushRegistrationTest {

    @Test
    fun `removing the push registration returns a failure instead of throwing when there is no session`() = runBlocking {
        val service = FirestoreChatService(ApplicationProvider.getApplicationContext())
        val result = service.clearCurrentUserFcmToken()
        assertTrue("a missing session has to come back as a failure, not an exception", result.isFailure)
    }
}
