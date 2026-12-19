package com.example.analytics

import android.content.Context
import android.content.SharedPreferences

/**
 * The one rule that decides whether analytics is on, kept apart from everything that acts on it.
 *
 * Two answers decide it, and both have to say yes:
 *
 *  - the owner's, which arrives as the server's flag and is remembered on the device because a
 *    launch happens before any network call;
 *  - the person's, which is a switch in the app's privacy settings and defaults to sharing.
 *
 * `enabled = (the server's last answer) and not (the person opted out)`. The server's no is final
 * whatever the person chose: a product that has not been declared to collect does not collect, even
 * for someone who would have allowed it. The person's no is final the moment they tap it, with no
 * restart, because [ProductAnalytics.setOptOut] recomputes and switches the SDK off in the same call.
 *
 * The person's switch defaults to sharing, on the owner's decision of 19 December 2026: the product
 * wants the numbers, and a switch that starts off collects nothing from anyone who never opens
 * settings. The reversal he named is "make it opt-in instead", which is this rule's default and
 * nothing else.
 */
object AnalyticsGate {

  /** The server's answer for this launch: its own answer when it gave one, the remembered one otherwise. */
  fun resolveServer(stored: Boolean, remote: Boolean?): Boolean = remote ?: stored

  /** Both answers, and the product's rule: the server may forbid, the person may refuse. */
  fun isEnabled(serverAllows: Boolean, optedOut: Boolean): Boolean = serverAllows && !optedOut
}

/** What the device remembers between launches: the server's last answer and the person's choice. */
interface AnalyticsPreferences {
  fun readServerFlag(): Boolean
  fun writeServerFlag(enabled: Boolean)
  fun readOptOut(): Boolean
  fun writeOptOut(optedOut: Boolean)
}

/**
 * The remembered answers, in the app's own preferences.
 *
 * Missing values read as "the server has not said yes" and "the person has not opted out", which
 * are the two defaults the manifest also carries (`firebase_analytics_collection_enabled` is false
 * in `app/src/main/AndroidManifest.xml`). A build that never reaches the flag, and a launch that
 * never reaches this class, both collect nothing.
 */
class SharedPreferencesAnalyticsPreferences(context: Context) : AnalyticsPreferences {

  private val prefs: SharedPreferences =
    context.applicationContext.getSharedPreferences("huh_product_analytics", Context.MODE_PRIVATE)

  override fun readServerFlag(): Boolean = prefs.getBoolean(KEY_SERVER_FLAG, false)

  override fun writeServerFlag(enabled: Boolean) {
    prefs.edit().putBoolean(KEY_SERVER_FLAG, enabled).apply()
  }

  override fun readOptOut(): Boolean = prefs.getBoolean(KEY_OPT_OUT, false)

  override fun writeOptOut(optedOut: Boolean) {
    prefs.edit().putBoolean(KEY_OPT_OUT, optedOut).apply()
  }

  private companion object {
    const val KEY_SERVER_FLAG = "server_flag"
    const val KEY_OPT_OUT = "user_opted_out"
  }
}
