package com.example.util

import android.content.Context
import android.content.SharedPreferences

/**
 * The copy table as the device last saw it.
 *
 * SharedPreferences rather than DataStore because the table is read synchronously during
 * composition and written at most once per launch; the file is a handful of keys, so the
 * blocking read costs nothing.
 */
class SharedPreferencesAppCopyCache(context: Context) : AppCopyCache {
  private val prefs: SharedPreferences =
    context.applicationContext.getSharedPreferences("ayer_app_copy", Context.MODE_PRIVATE)

  override fun read(): AppCopyTable? {
    val lang = prefs.getString(KEY_LANG, null) ?: return null
    return AppCopyTable(
      lang = lang,
      version = prefs.getString(KEY_VERSION, "").orEmpty(),
      etag = prefs.getString(KEY_ETAG, null),
      entries = AppCopyCodec.decode(prefs.getString(KEY_ENTRIES, null))
    )
  }

  override fun write(table: AppCopyTable) {
    prefs.edit()
      .putString(KEY_LANG, table.lang)
      .putString(KEY_VERSION, table.version)
      .putString(KEY_ETAG, table.etag)
      .putString(KEY_ENTRIES, AppCopyCodec.encode(table.entries))
      .apply()
  }

  override fun clear() {
    prefs.edit().clear().apply()
  }

  private companion object {
    const val KEY_LANG = "lang"
    const val KEY_VERSION = "version"
    const val KEY_ETAG = "etag"
    const val KEY_ENTRIES = "entries"
  }
}
