package com.example.util

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import coil.Coil
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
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
        assertNotNull("the app has to hand Coil a cache it owns", cache)
        assertEquals(AppImageCache.directory(context), cache!!.directory)
    }

    @Test
    fun `clearing the image cache leaves no cached file behind`() {
        val cache = Coil.imageLoader(context).diskCache!!
        val editor = cache.openEditor("photo_1")!!
        editor.file.writeText("not really a jpeg")
        editor.commit()
        assertNotNull("the file has to be in the cache first", cache.openSnapshot("photo_1"))

        AppImageCache.clear(context)

        assertNull("the cached file survived sign-out", cache.openSnapshot("photo_1"))
    }
}
