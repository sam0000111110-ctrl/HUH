package com.example

import android.app.Application
import coil.ImageLoader
import coil.ImageLoaderFactory
import coil.disk.DiskCache
import com.example.util.AppImageCache

/**
 * The app had no Application class, so Coil built its own loader with a disk cache that nothing
 * owned. This one hands Coil a cache the app can point at and clear on sign-out.
 */
class HuhApplication : Application(), ImageLoaderFactory {

    override fun newImageLoader(): ImageLoader =
        ImageLoader.Builder(this)
            .diskCache {
                DiskCache.Builder()
                    .directory(AppImageCache.directory(this))
                    .maxSizeBytes(APP_IMAGE_CACHE_BYTES)
                    .build()
            }
            .build()

    private companion object {
        const val APP_IMAGE_CACHE_BYTES = 64L * 1024 * 1024
    }
}
