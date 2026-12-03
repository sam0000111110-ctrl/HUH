package com.example.ui.components

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.util.Log

/**
 * Plays the short sound that belongs to a gift, when the app ships one.
 *
 * The catalog names a slot (`soundKey`); the file lives at `res/raw/gift_<key>.ogg|mp3`.
 * Missing file means silence, not an error: the animation still plays. One clip at a time,
 * so a burst of gifts cannot stack audio on top of itself.
 */
class GiftSoundPlayer(private val context: Context) {

    private var player: MediaPlayer? = null

    fun play(soundName: String?) {
        val name = soundName?.takeIf { it.isNotBlank() } ?: return
        val resId = context.resources.getIdentifier(name, "raw", context.packageName)
        if (resId == 0) return
        release()
        try {
            player = MediaPlayer.create(context, resId)?.apply {
                setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_GAME)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build()
                )
                setOnCompletionListener { this@GiftSoundPlayer.release() }
                start()
            }
        } catch (t: Throwable) {
            // A broken or unsupported asset must never break the gift overlay.
            Log.w("GiftSoundPlayer", "gift sound failed: ${t.message}")
            release()
        }
    }

    fun release() {
        player?.runCatching {
            if (isPlaying) stop()
            release()
        }
        player = null
    }
}
