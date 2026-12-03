package com.example

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.example.ui.text.UiText
import com.example.ui.text.resolve
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The default resource set is Arabic, so a device in an unlisted language falls back to
 * Arabic rather than to English. These two classes pin that: one runs in the default
 * locale, one runs as English.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "ar")
class UiTextTest {

  private val context: Context = ApplicationProvider.getApplicationContext()

  @Test
  fun `a resource is resolved in the default locale`() {
    assertEquals("تواصل، بث مباشر، ومطابقة عشوائية", UiText.Resource(R.string.tagline).resolve(context))
  }

  @Test
  fun `runtime text passes through unchanged`() {
    assertEquals("مرحبا", UiText.Dynamic("مرحبا").resolve(context))
  }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "en")
class UiTextEnglishTest {

  private val context: Context = ApplicationProvider.getApplicationContext()

  @Test
  fun `the same resource resolves in English`() {
    assertEquals("Chat, live streaming, and random matching", UiText.Resource(R.string.tagline).resolve(context))
  }

  @Test
  fun `app name stays the same in every language`() {
    assertEquals("HUH", UiText.Resource(R.string.app_name).resolve(context))
  }
}
