package com.example.ui.components

import android.content.Context
import android.content.res.Configuration
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.R
import java.util.Locale
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * The follow button on the host chip used `R.string.livestream_resume`, the label for resuming
 * playback, so eight of the ten languages offered the viewer "Continue" / "Weiter" / "Продолжить"
 * where they meant to follow the host. One key per meaning is the fix; this test keeps them from
 * being collapsed again.
 *
 * Arabic is exempt from the inequality check on purpose: `متابعة` is the ordinary word for follow,
 * so there the follow label and the playback label legitimately read the same. Every locale still
 * has to have a follow label of its own, which is what the second test covers.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class FollowLabelTest {

    private val locales = listOf("ar", "en", "de", "es", "fr", "hi", "in", "pt", "ru", "tr")

    private fun string(tag: String, id: Int): String {
        val base = ApplicationProvider.getApplicationContext<Context>()
        val config = Configuration(base.resources.configuration)
        config.setLocale(Locale.forLanguageTag(tag))
        return base.createConfigurationContext(config).getString(id)
    }

    @Test
    fun `every locale has a follow label of its own`() {
        for (tag in locales) {
            val follow = string(tag, R.string.livestream_follow)
            assertFalse("$tag has no follow label", follow.isBlank())
        }
    }

    @Test
    fun `the follow button does not borrow the playback label`() {
        for (tag in locales - "ar") {
            val follow = string(tag, R.string.livestream_follow)
            val resume = string(tag, R.string.livestream_resume)
            assertNotEquals(
                "$tag labels the follow button with the playback string",
                resume,
                follow
            )
        }
    }
}
