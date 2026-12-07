package com.example.util

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import coil.Coil
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.fail
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * Sign-out has to take the previous account's pictures with it. The app used to leave that to
 * Coil's own singleton cache, which nothing owned and nothing cleared.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class AppImageCacheTest {

    private val context: Application
        get() = ApplicationProvider.getApplicationContext()

    @Test
    fun `the loader keeps its disk cache in the directory sign-out clears`() {
        val cache = Coil.imageLoader(context).diskCache
        assertNotNull("the app has to hand Coil a disk cache", cache)
        // Both paths in the message: the point is that they are the same directory, and when they
        // are not, the failure has to say which two.
        val cleared = File(AppImageCache.directory(context).path).canonicalPath
        val loader = File(cache!!.directory.toString()).canonicalPath
        // Printed so the CI log carries both values even though Gradle only prints the exception.
        println("APP_IMAGE_CACHE cleared=$cleared loader=$loader")
        if (cleared != loader) {
            fail("sign-out clears $cleared but the loader writes to $loader")
        }
    }

    @Test
    fun `clearing the image cache leaves no file of the account behind`() {
        val cached = File(AppImageCache.directory(context), "photo_1.jpg")
        cached.parentFile?.mkdirs()
        cached.writeText("not really a jpeg")
        assertTrue("the file has to be there first", cached.exists())

        AppImageCache.clear(context)

        assertFalse("a cached picture survived sign-out", cached.exists())
    }
}
