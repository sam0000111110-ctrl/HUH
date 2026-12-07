package com.example.ui.screens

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
 * Two user-visible sentences were written into the Kotlin instead of the resources: the notice shown
 * when moderation removes a chat image, and the settings card's subtitle. The app ships ten
 * languages, so nine of them showed Arabic or English where their own language belonged.
 *
 * These assertions are about the resources now holding the copy: every locale has a value, and no
 * non-Arabic locale is still showing the Arabic sentence.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class HardcodedCopyTest {

    private val locales = listOf("ar", "en", "de", "es", "fr", "hi", "in", "pt", "ru", "tr")

    private fun string(tag: String, id: Int): String {
        val base = ApplicationProvider.getApplicationContext<Context>()
        val config = Configuration(base.resources.configuration)
        config.setLocale(Locale.forLanguageTag(tag))
        return base.createConfigurationContext(config).getString(id)
    }

    private fun assertEveryLocaleHasCopy(id: Int, name: String) {
        for (tag in locales) {
            assertFalse("$name is blank in $tag", string(tag, id).isBlank())
        }
    }

    private fun assertNoArabicLeaksIntoOtherLocales(id: Int, name: String) {
        val arabic = string("ar", id)
        for (tag in locales - "ar") {
            assertNotEquals("$name still shows the Arabic sentence in $tag", arabic, string(tag, id))
        }
    }

    @Test
    fun `the moderation notice exists in every locale`() {
        assertEveryLocaleHasCopy(R.string.chat_media_removed_by_moderation, "moderation notice")
        assertNoArabicLeaksIntoOtherLocales(R.string.chat_media_removed_by_moderation, "moderation notice")
    }

    @Test
    fun `the settings subtitle exists in every locale`() {
        assertEveryLocaleHasCopy(R.string.up_settings_subtitle, "settings subtitle")
        assertNoArabicLeaksIntoOtherLocales(R.string.up_settings_subtitle, "settings subtitle")
    }
}
