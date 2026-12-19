package com.example.calls

import android.util.Base64
import android.util.Log
import io.livekit.android.room.track.VideoEncoding
import org.json.JSONObject

/**
 * The publish cap the server issued for this room, read out of the LiveKit token the app was given.
 *
 * Why the app reads it from the token rather than from its own settings: LiveKit does not enforce a
 * publish resolution on the server side. The join token's video grant is room permissions only, and
 * the room configuration a token can carry has participant limits and timeouts but no video
 * encoding, so the SFU will forward whatever a client chooses to publish. The cap is therefore
 * cooperative: the server states it (`livekitCost.js`, `docs/LIVEKIT_COST.md`), the app honours it
 * here, and the server counts a publication above it from the provider's own `track_published`
 * webhook (`livekit_publish_cap_exceeded_total`), which is how anyone finds out a client ignored it.
 *
 * The cap rides the token's `metadata`, which LiveKit hands to the client unchanged. Nothing else in
 * the token is read here, and a token with no cap in it produces null - which is the flag-off path
 * and leaves the publish settings exactly as they are.
 */
data class PublishCap(
    val maxWidth: Int,
    val maxHeight: Int,
    val maxBitrateBps: Int,
    val maxFramerate: Int
)

object PublishCapPolicy {
    private const val TAG = "PublishCapPolicy"

    /** The cap in this join token, or null when the server did not put one there. */
    fun fromToken(token: String?): PublishCap? {
        val payload = token?.takeIf { it.isNotBlank() }?.split('.')?.getOrNull(1)
        return if (payload.isNullOrBlank()) {
            null
        } else {
            try {
                val claims = String(Base64.decode(payload, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING))
                val metadata = JSONObject(claims).optString("metadata", "")
                if (metadata.isBlank()) null else fromMetadata(JSONObject(metadata))
            } catch (t: Throwable) {
                // A token the app cannot parse is not a reason to fail a call: publish as before and
                // say so once in the log.
                Log.w(TAG, "publish cap unreadable: ${t.message}")
                null
            }
        }
    }

    fun fromMetadata(metadata: JSONObject): PublishCap? {
        val cap = metadata.optJSONObject("publishCap")
        val width = cap?.optInt("maxWidth", 0) ?: 0
        val height = cap?.optInt("maxHeight", 0) ?: 0
        return if (cap != null && width > 0 && height > 0) {
            PublishCap(
                maxWidth = width,
                maxHeight = height,
                maxBitrateBps = cap.optInt("maxBitrateBps", 0),
                maxFramerate = cap.optInt("maxFramerate", 0)
            )
        } else {
            null
        }
    }

    /**
     * The encoding to publish with: the lower of what the app already chose and the server's ceiling.
     *
     * Only the bitrate and the frame rate are set here. `VideoEncoding` in livekit-android 2.30.0
     * carries no width or height, and the camera is published through `setCameraEnabled`, which takes
     * no capture options - so the resolution in [cap] cannot be applied through this API. The bitrate
     * ceiling is what bounds the cost anyway (it is what the bandwidth estimate in
     * `docs/LIVEKIT_COST.md` is made of), and a capture-resolution change would mean publishing the
     * camera track by hand instead of through `setCameraEnabled`, which is a bigger change than this.
     */
    fun capEncoding(current: VideoEncoding?, cap: PublishCap, fallbackFps: Int): VideoEncoding {
        val currentBps = current?.maxBitrate ?: 0
        val bps = when {
            cap.maxBitrateBps <= 0 -> currentBps
            currentBps <= 0 -> cap.maxBitrateBps
            else -> minOf(currentBps, cap.maxBitrateBps)
        }
        val ceilingFps = if (cap.maxFramerate > 0) cap.maxFramerate else Int.MAX_VALUE
        val fps = minOf(current?.maxFps ?: fallbackFps, ceilingFps)
        return VideoEncoding(maxBitrate = bps, maxFps = fps)
    }
}
