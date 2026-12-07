package com.example.util

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * The push token a sign-out could not remove offline is the one leak the bound would otherwise
 * leave open. These pin that the debt is remembered across a restart and cleared only when it is
 * actually paid.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class PushRegistrationCleanupTest {

    private val context: Context = ApplicationProvider.getApplicationContext()

    @Test
    fun `nothing is pending before a sign-out leaves a token behind`() {
        assertFalse(PushRegistrationCleanup.isPending(context))
    }

    @Test
    fun `a token that could not be removed is remembered across a restart`() {
        PushRegistrationCleanup.markPending(context)
        val stored = context.getSharedPreferences("ayer_push_cleanup", Context.MODE_PRIVATE)
        assertTrue(
            "the debt has to be on disk, or the next launch forgets the departing account's token",
            stored.getBoolean("token_clear_pending", false)
        )
        assertTrue(PushRegistrationCleanup.isPending(context))
    }

    @Test
    fun `the debt is cleared once the token is gone`() {
        PushRegistrationCleanup.markPending(context)
        PushRegistrationCleanup.clearPending(context)
        assertFalse(PushRegistrationCleanup.isPending(context))
    }
}
