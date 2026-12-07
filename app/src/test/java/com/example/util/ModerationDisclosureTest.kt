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
 * The broadcast start screen records the camera disclosure here and the sampler reads it as a
 * required argument. These pin the two halves: nothing is accepted until the user says so, and the
 * answer survives the process that recorded it.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class ModerationDisclosureTest {

    private val context: Context = ApplicationProvider.getApplicationContext()

    private val uid = "uid-sam"

    @Test
    fun `frames are not accepted before the user has been told`() {
        assertFalse(ModerationDisclosure.hasAccepted(context, uid))
        assertFalse("an unknown uid has answered nothing", ModerationDisclosure.hasAccepted(context, ""))
    }

    @Test
    fun `an accepted disclosure stays accepted across a restart`() {
        ModerationDisclosure.recordAccepted(context, uid)
        val stored = context.getSharedPreferences("ayer_moderation_disclosure", Context.MODE_PRIVATE)
        assertTrue(
            "the answer has to be on disk, or the next broadcast asks again from a blank slate",
            stored.getBoolean("frames_disclosure_accepted_$uid", false)
        )
        assertTrue(ModerationDisclosure.hasAccepted(context, uid))
    }

    @Test
    fun `another account on the same phone has not accepted anything`() {
        ModerationDisclosure.recordAccepted(context, uid)
        assertFalse(
            "the next person on this phone must see the notice for themselves",
            ModerationDisclosure.hasAccepted(context, "uid-someone-else")
        )
    }
}
