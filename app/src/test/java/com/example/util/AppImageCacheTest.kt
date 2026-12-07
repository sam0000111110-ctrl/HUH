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
import com.example.HuhApplication
import org.robolectric.Robolectric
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

    /**
     * The question is what the app's own factory hands Coil, so the test asks the factory. Coil's
     * singleton in this harness is Coil's default loader - Robolectric does not make the manifest
     * Application the instance that singleton is built from - which is why reading
     * `Coil.imageLoader(context)` here compares the wrong two things.
     */
    @Test
    fun `the loader keeps its disk cache in the directory sign-out clears`() {
        val app = Robolectric.buildApplication(HuhApplication::class.java).create().get()
        val cache = app.newImageLoader().diskCache
        assertNotNull("the app has to hand Coil a disk cache", cache)
        val cleared = AppImageCache.directory(app).canonicalPath
        val loaderDir = File(cache!!.directory.toString()).canonicalPath
        if (cleared != loaderDir) {
            fail("sign-out clears $cleared but the loader writes to $loaderDir")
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
