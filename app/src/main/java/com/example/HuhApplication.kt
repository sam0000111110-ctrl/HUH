package com.example

import android.app.Application
import coil.ImageLoader
import coil.ImageLoaderFactory
import com.example.analytics.AnalyticsEvent
import com.example.analytics.FirebaseAnalyticsSink
import com.example.analytics.ProductAnalytics
import com.example.analytics.SharedPreferencesAnalyticsPreferences
import com.example.util.AppImageCache

/**
 * The app had no Application class, so Coil built its own loader with a disk cache that nothing
 * owned. This one hands Coil a cache the app can point at and clear on sign-out.
 *
 * It is also where product analytics is switched on or left off, because the decision has to be
 * made once, before any screen exists: [ProductAnalytics.install] reads the answer the device
 * remembers from the last flags fetch, and with no remembered answer that is off. The manifest
 * disables the SDK's own collection as well, so a launch that never reaches this class collects
 * nothing either. What the flag means, and what has to change in the Play listing and the privacy
 * policy before it is turned on, is in `docs/PRODUCT_ANALYTICS.md`.
 */
class HuhApplication : Application(), ImageLoaderFactory {

    override fun onCreate() {
        super.onCreate()
        ProductAnalytics.install(
            preferences = SharedPreferencesAnalyticsPreferences(this),
            sink = FirebaseAnalyticsSink(this)
        )
        // A launch is the denominator for every funnel and for retention. It is tracked here rather
        // than from a screen because a person who opens the app and leaves before the first screen
        // is exactly the case the retention number is missing today.
        ProductAnalytics.track(AnalyticsEvent.AppOpen)
    }

    override fun newImageLoader(): ImageLoader = AppImageCache.newImageLoader(this)
}
