package com.example.util

import android.content.Context
import coil.Coil
import coil.ImageLoader
import coil.disk.DiskCache
import java.io.File

/**
 * The disk cache the app's image loader owns.
 *
 * Coil used to build its own singleton loader with a disk cache that no code held a reference to,
 * so nothing could clear it. Avatars and chat photos from a signed-out account stayed on disk for
 * the next person who used the phone.
 */
object AppImageCache {

    /** Where the loader keeps its cache. One place, so the loader and the sign-out agree. */
    fun directory(context: Context): File = File(context.applicationContext.cacheDir, "image_cache")

    /**
     * The loader the app hands Coil, built from [directory] so the cache the loader writes to and
     * the directory sign-out clears cannot drift apart. `HuhApplication` only delegates here, and
     * the test can build the same loader without a manifest Application.
     */
    fun newImageLoader(context: Context): ImageLoader =
        ImageLoader.Builder(context.applicationContext)
            .diskCache {
                DiskCache.Builder()
                    .directory(directory(context))
                    .maxSizeBytes(CACHE_BYTES)
                    .build()
            }
            .build()

    private const val CACHE_BYTES = 64L * 1024 * 1024

    /**
     * Drops every decoded bitmap and every cached file. Sign-out calls this; it never throws,
     * because a cache that will not clear must not stop the sign-out.
     */
    fun clear(context: Context) {
        val loader = runCatching { Coil.imageLoader(context) }.getOrNull()
        if (loader != null) {
            runCatching { loader.memoryCache?.clear() }
            runCatching { loader.diskCache?.clear() }
        }
        // Whatever the cache did not track is still this account's picture. The journal files are
        // the cache's own index and are left alone, so the cache stays usable afterwards.
        runCatching {
            directory(context).listFiles()?.forEach { file ->
                if (!file.name.startsWith("journal")) file.delete()
            }
        }
    }
}
