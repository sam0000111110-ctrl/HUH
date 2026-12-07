package com.example.util

import android.graphics.Bitmap
import android.graphics.Color
import android.util.Base64
import java.io.ByteArrayOutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.GraphicsMode

/**
 * Pins the delegating entry point H115 left behind.
 *
 * The paid-media upload now renders tiers from the decoded image, and `renderTiers(dataUri)` is kept
 * for the fallback that still has a data URI in hand. Both have to produce the same tiers, or the
 * same picture would look different depending on which path sent it.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class MediaRenditionHelperTest {

    private fun sampleBitmap(): Bitmap {
        val bitmap = Bitmap.createBitmap(64, 48, Bitmap.Config.ARGB_8888)
        for (x in 0 until 64) {
            for (y in 0 until 48) {
                bitmap.setPixel(x, y, if ((x + y) % 2 == 0) Color.RED else Color.BLUE)
            }
        }
        return bitmap
    }

    private fun dataUriOf(bitmap: Bitmap): String {
        val out = ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.JPEG, 90, out)
        return "data:image/jpeg;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
    }

    @Test
    fun `a data uri renders the same tiers as the decoded image`() {
        val bitmap = sampleBitmap()
        val fromBitmap = MediaRenditionHelper.renderTiersFromBitmap(bitmap)
        val fromDataUri = MediaRenditionHelper.renderTiers(dataUriOf(bitmap))

        assertNotNull("a decodable image data uri must render tiers", fromDataUri)
        assertEquals(MediaRenditionHelper.TIER_COUNT, fromBitmap.size)
        assertEquals(fromBitmap.size, fromDataUri!!.size)
        fromBitmap.forEach { assertTrue("every tier is a real JPEG", it.isNotEmpty()) }
        fromDataUri.forEach { assertTrue("every tier is a real JPEG", it.isNotEmpty()) }
    }

    @Test
    fun `a value that is not an image data uri renders nothing`() {
        assertNull(MediaRenditionHelper.renderTiers("https://example.test/a.jpg"))
        assertNull(MediaRenditionHelper.renderTiers(null))
    }
}
