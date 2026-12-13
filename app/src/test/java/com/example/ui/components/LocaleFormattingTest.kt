package com.example.ui.components

import java.util.Locale
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test

/**
 * The viewer count and the stream duration are formatted with Locale.US on purpose; the reasoning
 * is on `formatViewerCount` and `formatStreamDuration`. What this test pins is the consequence: the
 * same count and the same duration read identically whatever language the device is set to.
 *
 * These assertions fail on the tree before the fix. With the default locale on ar-EG,
 * `String.format("%,d", 1234)` is "١٬٢٣٤", `String.format("%.1fk", 12.5)` is "١٢٫٥k" and
 * `String.format("%02d:%02d", 1, 5)` is "٠١:٠٥", while the k-form and the admin call table in the
 * same app were already printing Latin digits.
 */
class LocaleFormattingTest {

    private lateinit var original: Locale

    @Before
    fun setUp() {
        original = Locale.getDefault()
        Locale.setDefault(Locale.forLanguageTag("ar-EG"))
    }

    @After
    fun tearDown() {
        Locale.setDefault(original)
    }

    @Test
    fun `a viewer count keeps Latin digits and the k-form on an Arabic device`() {
        assertEquals("1,234", formatViewerCount(1_234))
        assertEquals("12.5k", formatViewerCount(12_500))
    }

    @Test
    fun `a stream duration keeps ASCII digits and the colon on an Arabic device`() {
        assertEquals("01:05", formatStreamDuration(65_000))
        assertEquals("01:02:05", formatStreamDuration(3_725_000))
    }

    @Test
    fun `all ten shipped languages render the count and the duration the same way`() {
        val locales = listOf("ar", "en", "de", "es", "fr", "hi", "in", "pt", "ru", "tr")
        for (tag in locales) {
            Locale.setDefault(Locale.forLanguageTag(tag))
            assertEquals("$tag formatted the viewer count differently", "1,234", formatViewerCount(1_234))
            assertEquals("$tag formatted the k-form differently", "12.5k", formatViewerCount(12_500))
            assertEquals("$tag formatted the duration differently", "01:05", formatStreamDuration(65_000))
        }
    }
}
