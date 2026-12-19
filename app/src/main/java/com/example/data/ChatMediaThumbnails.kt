package com.example.data

import com.example.data.model.PrivateChatMessage

/**
 * The thumbnail of a chat image: fetched from the server, kept for as long as its signature lives.
 *
 * The server writes a 512 px WebP thumbnail beside every chat image it processes
 * (`backend/src/imagePipeline.js`) and signs it at `POST /api/chat/media-url` when the request names
 * `variant: "thumb"`. This is the client's half of that: ask once per message, reuse the answer
 * until it expires, and never fail loudly - a bubble with no thumbnail renders the original it
 * already had.
 *
 * Paid media is excluded on purpose by [eligible]. Its thumbnail exists and the server will sign it
 * before a charge, but what a buyer sees before paying is a product decision nobody has made, and
 * the paid bubble's own gate (`recipientMayRenderMedia`) has to stay the only thing deciding what a
 * buyer may see. A free image is the only case this file takes part in.
 */
internal object ChatMediaThumbnails {

    /** The server signs for ten minutes; ask again before that rather than race the expiry. */
    internal const val URL_TTL_MS = 8 * 60 * 1000L

    /** One signed URL per message is enough for a screen, and the cap bounds a long thread. */
    internal const val MAX_ENTRIES = 64

    internal data class Entry(val url: String, val expiresAtMs: Long)

    /** The clock, so a test can walk past a signature's life without waiting for it. */
    internal var now: () -> Long = { System.currentTimeMillis() }

    /**
     * Whether a bubble may ask for a thumbnail at all.
     *
     * Free images only: a priced image and a video keep exactly the path they have today. A message
     * with no thumbnail recorded - the pipeline was off when it was uploaded, or processing failed,
     * or it predates the feature - answers false, so no request leaves the device for it.
     */
    internal fun eligible(thumbPath: String?, mediaPriceCoins: Int, mediaKind: String?): Boolean =
        !thumbPath.isNullOrBlank() && mediaPriceCoins <= 0 && mediaKind.isNullOrBlank()

    /** The URL still inside its signature's life, or null when it has to be asked for again. */
    internal fun cached(cache: Map<String, Entry>, key: String, nowMs: Long): String? =
        cache[key]?.takeIf { it.expiresAtMs > nowMs }?.url

    /** Remembers one URL, oldest first out, so a long thread cannot grow this without a bound. */
    internal fun remember(cache: LinkedHashMap<String, Entry>, key: String, entry: Entry) {
        cache.remove(key)
        cache[key] = entry
        while (cache.size > MAX_ENTRIES) {
            val oldest = cache.keys.firstOrNull() ?: break
            cache.remove(oldest)
        }
    }

    private val cache = LinkedHashMap<String, Entry>()

    /**
     * The signed thumbnail URL for one message, or null.
     *
     * @param ask performs the request and answers the URL, or null when the server had none: the
     *   flag is off, processing failed, or the object is gone. A failure is never cached, so a
     *   bubble that is redrawn can ask again.
     */
    internal suspend fun urlFor(message: PrivateChatMessage, ask: suspend () -> String?): String? {
        val usable = eligible(message.mediaThumbPath, message.mediaPriceCoins, message.mediaKind)
        val reusable = if (usable) cached(cache, message.id, now()) else null
        val asked = if (reusable != null || !usable) null else try {
            ask()
        } catch (cancelled: kotlinx.coroutines.CancellationException) {
            throw cancelled
        } catch (_: Throwable) {
            null
        }
        val url = reusable ?: asked?.takeIf { it.isNotBlank() }
        if (reusable == null && url != null) remember(cache, message.id, Entry(url, now() + URL_TTL_MS))
        return url
    }

    /** Test seam: forget every cached URL. */
    internal fun clearCache() = cache.clear()
}
