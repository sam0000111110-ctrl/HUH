package com.example.ui

import android.content.Context
import android.content.res.Configuration
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.R
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H62: the commission confirmation invented a 30% platform share when the server response did not
 * carry one, so the admin was told a split nobody had confirmed. The message without the share is
 * its own key now; this keeps every locale from losing it, and keeps the two messages from being
 * collapsed back into one that always has to name a figure.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class CommissionNoticeStringsTest {

    private val locales = listOf("ar", "en", "de", "es", "fr", "hi", "in", "pt", "ru", "tr")

    private fun string(tag: String, id: Int): String {
        val base = ApplicationProvider.getApplicationContext<Context>()
        val config = Configuration(base.resources.configuration)
        config.setLocale(Locale.forLanguageTag(tag))
        return base.createConfigurationContext(config).getString(id)
    }

    @Test
    fun `every locale has the confirmation without a platform share`() {
        for (tag in locales) {
            val text = string(tag, R.string.vm_admin_commission_updated_no_platform_rate)
            assertTrue("missing text in $tag", text.isNotBlank())
            assertEquals("$tag must name the new rate once", 1, Regex("%1\\\$s").findAll(text).count())
            assertTrue("$tag must not name a platform share", !text.contains("%2\$s"))
        }
    }

    @Test
    fun `the two confirmation messages stay distinct in every locale`() {
        for (tag in locales) {
            assertNotEquals(
                "$tag collapsed the two confirmations into one",
                string(tag, R.string.vm_admin_commission_updated),
                string(tag, R.string.vm_admin_commission_updated_no_platform_rate)
            )
        }
    }
}
