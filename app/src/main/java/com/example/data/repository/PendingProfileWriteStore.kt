package com.example.data.repository

import android.content.Context

/**
 * Where a profile write that did not reach the document waits for the next sign-in.
 *
 * Not a Room column, deliberately. A column means a schema version, a migration, and a generated
 * `app/schemas` JSON that only a Gradle build can produce - and a head that cannot be made green
 * without a build is a head that cannot be merged by whoever is on the row. This is one small string
 * per account in the app's own preferences, written synchronously so the next sign-in in the same
 * process sees it, and it dies with the app data exactly as the row does.
 *
 * The cost is honest: the record is not in the same transaction as the row write, so a crash between
 * the two leaves the row ahead of the record. That window is a single synchronous prefs write, and the
 * alternative was a migration nobody could run.
 */
internal class PendingProfileWriteStore(private val context: Context) {

  private fun prefs() = context.getSharedPreferences("pending_profile_write", Context.MODE_PRIVATE)

  fun read(uid: String): String? =
    if (uid.isBlank()) null else prefs().getString(uid, null)

  fun write(uid: String, raw: String?) {
    if (uid.isBlank()) return
    prefs().edit().apply {
      if (raw == null) remove(uid) else putString(uid, raw)
    }.commit()
  }

  /**
   * Drops every waiting write, on sign-out.
   *
   * The record holds the departing account's name, bio and country, and sign-out clears the row and
   * every other copy of them from this device. Leaving it behind also meant a write composed before
   * the sign-out could be pushed at that account's next sign-in, long after the edit it described.
   */
  fun clearAll() {
    prefs().edit().clear().commit()
  }
}
