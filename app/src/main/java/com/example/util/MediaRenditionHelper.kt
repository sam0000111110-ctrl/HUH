package com.example.util

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import java.io.ByteArrayOutputStream

/**
 * Staged reveal renditions for paid images.
 *
 * The buyer pays in four steps (25/50/75/100%), and the backend delivers one sharper tier
 * per step, so a modified client can never hold more image than it paid for: tier k+1's
 * bytes simply never leave the gated storage prefix. The seller's client builds the tiers
 * here by downscaling: tier 1 is 1/16 of the original resolution, tier 2 is 1/8, tier 3
 * is 1/4 and tier 4 is the original. Everything is encoded as JPEG.
 */
object MediaRenditionHelper {

    const val TIER_COUNT = 4

    /** Resolution divisor per tier, index 0 = tier 1. The last tier is the original. */
    private val TIER_DIVISORS = intArrayOf(16, 8, 4, 1)

    private const val JPEG_QUALITY = 85

    fun tierStoragePath(chatId: String, uid: String, messageId: String, tier: Int): String {
        return StorageMediaHelper.paidStoragePath(chatId, uid, "${messageId}_t$tier", "jpg")
    }

    /** Decodes a base64 data URI into a Bitmap, or null when it is not a decodable image. */
    fun decodeDataUri(dataUri: String?): Bitmap? {
        val mime = StorageMediaHelper.dataUriMimeType(dataUri) ?: return null
        if (!mime.startsWith("image/")) return null
        val payload = dataUri!!.substringAfter(";base64,", "")
        if (payload.isEmpty()) return null
        val bytes = try {
            Base64.decode(payload, Base64.DEFAULT)
        } catch (t: Throwable) {
            return null
        }
        return try {
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
        } catch (t: Throwable) {
            null
        }
    }

    /**
     * Renders all [TIER_COUNT] tiers as JPEG byte arrays, or null when the source is not a
     * decodable image. Index 0 is the blurriest tier, the last index is the original.
     */
    fun renderTiers(dataUri: String?): List<ByteArray>? {
        val source = decodeDataUri(dataUri) ?: return null
        return renderTiersFromBitmap(source)
    }

    /**
     * The same tiers, from an image that is already decoded - the picked photo, before anything
     * was base64 encoded, which is the path the upload takes.
     */
    fun renderTiersFromBitmap(source: Bitmap): List<ByteArray> {
        return TIER_DIVISORS.map { divisor ->
            val scaled = if (divisor <= 1) {
                source
            } else {
                val w = (source.width / divisor).coerceAtLeast(1)
                val h = (source.height / divisor).coerceAtLeast(1)
                Bitmap.createScaledBitmap(source, w, h, true)
            }
            val out = ByteArrayOutputStream()
            scaled.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, out)
            out.toByteArray()
        }
    }
}
