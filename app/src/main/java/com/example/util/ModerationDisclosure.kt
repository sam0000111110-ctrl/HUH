package com.example.util

import android.content.Context

/**
 * Whether the broadcaster has been told that live camera frames leave the device for moderation.
 *
 * The stream moderation sampler sends a JPEG of the broadcaster's own camera to the backend every
 * 45 seconds. A user who read "your stream is private to the room" would not expect that, so the
 * broadcast start screen says it plainly and records the answer here. The sampler takes this answer
 * as a required argument, so the notice and the gate cannot drift apart: no acceptance, no frames.
 *
 * It is per device rather than per account: the disclosure is about this camera and this app.
 */
object ModerationDisclosure {

    private const val PREFS_NAME = "ayer_moderation_disclosure"
    private const val KEY_ACCEPTED = "frames_disclosure_accepted"

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun hasAccepted(context: Context): Boolean = prefs(context).getBoolean(KEY_ACCEPTED, false)

    fun recordAccepted(context: Context) {
        prefs(context).edit().putBoolean(KEY_ACCEPTED, true).commit()
    }
}
