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
 * It is keyed by the signed-in uid, not per device: the camera and the person change together, so
 * on a shared phone the next account has to see the sentence and answer for itself instead of
 * inheriting an answer the previous person gave.
 */
object ModerationDisclosure {

    private const val PREFS_NAME = "ayer_moderation_disclosure"
    private const val KEY_PREFIX = "frames_disclosure_accepted_"

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    private fun key(uid: String) = KEY_PREFIX + uid

    /** False for an unknown uid: nobody has been told anything about this account yet. */
    fun hasAccepted(context: Context, uid: String): Boolean =
        uid.isNotBlank() && prefs(context).getBoolean(key(uid), false)

    fun recordAccepted(context: Context, uid: String) {
        if (uid.isBlank()) return
        prefs(context).edit().putBoolean(key(uid), true).commit()
    }
}
