package com.example.ui.text

import android.app.Application
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.test.core.app.ApplicationProvider
import com.example.R
import com.example.util.AppCopyCache
import com.example.util.AppCopyFetch
import com.example.util.AppCopyOverrides
import com.example.util.AppCopyTable
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.robolectric.annotation.Config

/**
 * The override table is optional by design: a screen renders the bundled string when the
 * table is absent, empty or missing the key, and only a present, non-blank entry replaces it.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], qualifiers = "ar")
class AppCopyTextTest {

    @get:Rule
    val composeRule = createComposeRule()

    private class FakeCache(private val table: AppCopyTable?) : AppCopyCache {
        override fun read(): AppCopyTable? = table
        override fun write(table: AppCopyTable) {}
        override fun clear() {}
    }

    private fun overridesWith(entries: Map<String, String>): AppCopyOverrides =
        AppCopyOverrides(
            FakeCache(AppCopyTable(lang = "ar", version = "v1", etag = "\"ar-v1\"", entries = entries))
        ) { _, _ -> AppCopyFetch.Failed }

    @Test
    fun `server copy replaces the bundled string when the table has the key`() {
        val serverText = "نص تجريبي من الخادم"
        val overrides = overridesWith(mapOf(AppCopyKeys.AGENCY_COMMISSION_NOTE to serverText))

        composeRule.setContent {
            CompositionLocalProvider(LocalAppCopy provides overrides) {
                Text(appCopy(R.string.agency_commission_note, AppCopyKeys.AGENCY_COMMISSION_NOTE, 20))
            }
        }

        composeRule.onNodeWithText(serverText).assertIsDisplayed()
    }

    @Test
    fun `bundled string renders when no table was provided`() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val bundled = app.getString(R.string.agency_commission_note, 20)

        composeRule.setContent {
            Text(appCopy(R.string.agency_commission_note, AppCopyKeys.AGENCY_COMMISSION_NOTE, 20))
        }

        composeRule.onNodeWithText(bundled).assertIsDisplayed()
    }

    @Test
    fun `bundled string renders when the table has a different key`() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val bundled = app.getString(R.string.up_improve_suggestions)
        val overrides = overridesWith(mapOf(AppCopyKeys.AGENCY_COMMISSION_NOTE to "نص آخر"))

        composeRule.setContent {
            CompositionLocalProvider(LocalAppCopy provides overrides) {
                Text(appCopy(R.string.up_improve_suggestions, AppCopyKeys.PROFILE_COMPLETION_TIPS))
            }
        }

        composeRule.onNodeWithText(bundled).assertIsDisplayed()
    }

    @Test
    fun `blank override falls back to the bundled string`() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val bundled = app.getString(R.string.up_improve_suggestions)
        val overrides = overridesWith(mapOf(AppCopyKeys.PROFILE_COMPLETION_TIPS to "   "))

        composeRule.setContent {
            CompositionLocalProvider(LocalAppCopy provides overrides) {
                Text(appCopy(R.string.up_improve_suggestions, AppCopyKeys.PROFILE_COMPLETION_TIPS))
            }
        }

        composeRule.onNodeWithText(bundled).assertIsDisplayed()
    }

    @Test
    fun `every key the app reads matches the pattern the backend accepts`() {
        val backendPattern = Regex("^[a-z0-9_]+(\\.[a-z0-9_]+)*$")
        assertTrue(AppCopyKeys.all.isNotEmpty())
        AppCopyKeys.all.forEach { key ->
            assertTrue("key rejected by the backend: $key", backendPattern.matches(key))
            assertTrue("key too long: $key", key.length <= 64)
        }
    }
}
