package com.example.analytics

import android.content.Context
import android.os.Bundle
import android.util.Log
import com.google.firebase.analytics.FirebaseAnalytics

/**
 * Where a mapped record goes. One method to switch collection on or off, one to send.
 *
 * It is an interface so the gate and the dispatcher can be tested with a fake that counts calls:
 * the proof that "off sends nothing" needs something to count, and a Firebase project cannot be
 * asked that question on a build machine.
 */
interface AnalyticsSink {
  fun setCollectionEnabled(enabled: Boolean)
  fun log(record: AnalyticsRecord)
}

/**
 * The Firebase implementation. Everything here is best effort.
 *
 * Analytics must never be the reason a tap fails or a call drops, so every SDK call is wrapped: a
 * build with no Firebase configuration, a disabled SDK, or a missing Google Play services runtime
 * all leave the app behaving exactly as it did before, with one warning in the log.
 */
class FirebaseAnalyticsSink(private val context: Context) : AnalyticsSink {

  override fun setCollectionEnabled(enabled: Boolean) {
    runCatching { FirebaseAnalytics.getInstance(context).setAnalyticsCollectionEnabled(enabled) }
      .onFailure { Log.w(TAG, "Could not set analytics collection to $enabled", it) }
  }

  override fun log(record: AnalyticsRecord) {
    runCatching {
      val analytics = FirebaseAnalytics.getInstance(context)
      val bundle = Bundle()
      record.params.forEach { (name, value) ->
        when (value) {
          is String -> bundle.putString(name, value)
          is Boolean -> bundle.putBoolean(name, value)
          is Long -> bundle.putLong(name, value)
          // The mapper only produces the three types above; anything else is a bug in the mapper
          // and is left out rather than coerced into a shape the console would misread.
          else -> Unit
        }
      }
      analytics.logEvent(record.name, bundle)
    }.onFailure { Log.w(TAG, "Could not log the analytics event ${record.name}", it) }
  }

  private companion object {
    const val TAG = "FirebaseAnalyticsSink"
  }
}
