package com.example.util

import android.util.Log
import com.google.firebase.crashlytics.FirebaseCrashlytics
import kotlinx.coroutines.CancellationException

/**
 * One funnel for the errors the app catches and survives.
 *
 * A crash report only shows what killed the app. The errors that make a screen empty,
 * a message fail or a call drop are swallowed by a catch block and then forgotten, so
 * the release build now forwards them as Crashlytics non-fatals. Everything here is
 * best-effort: reporting must never be the reason a user sees a failure, so every call
 * is wrapped and a missing or disabled Crashlytics is silent.
 *
 * Never pass personal data in [context]. A uid is fine; an email address, a message
 * body, a phone number or a media URL is not.
 */
object CrashReporter {
  private const val TAG = "CrashReporter"
  private const val MAX_TEXT_LENGTH = 500

  /** Records a handled error so it shows up in the release dashboard. */
  fun recordNonFatal(error: Throwable, context: String? = null) {
    if (error is CancellationException) return
    runCatching {
      val crashlytics = FirebaseCrashlytics.getInstance()
      boundedText(context)?.let { crashlytics.log(it) }
      crashlytics.recordException(error)
    }.onFailure { reportingError ->
      Log.w(TAG, "Could not record a non-fatal error", reportingError)
    }
  }

  /** Leaves a breadcrumb that the next crash or non-fatal carries with it. */
  fun log(message: String) {
    runCatching { FirebaseCrashlytics.getInstance().log(boundedText(message).orEmpty()) }
  }

  /**
   * Crashlytics keeps a breadcrumb whole, and a Firestore path or a stack of ids can be
   * long enough to bury the useful part, so every line is cut to a fixed length first.
   */
  internal fun boundedText(value: String?): String? = value?.take(MAX_TEXT_LENGTH)

  /** Ties later reports to one user without exposing an email or a name. */
  fun setUserId(uid: String?) {
    runCatching { FirebaseCrashlytics.getInstance().setUserId(uid.orEmpty()) }
  }
}
