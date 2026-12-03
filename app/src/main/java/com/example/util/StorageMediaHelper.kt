package com.example.util

import android.util.Base64
import com.google.firebase.storage.FirebaseStorage
import com.google.firebase.storage.StorageMetadata
import kotlinx.coroutines.tasks.await

/**
 * Private-chat media belongs in Firebase Storage, not inside the Firestore document.
 *
 * A base64 image or voice note makes every chat listener download the whole payload
 * again, pushes the message document toward the 1 MiB limit, gives no CDN and no
 * thumbnail, and leaves nowhere to run moderation before delivery. Uploading keeps the
 * document to a URL plus a content type, and Coil can cache the URL.
 *
 * Until the Firebase Storage bucket is enabled for the project, [upload] fails and the
 * caller keeps the inline data URI it already had, so nothing regresses while the owner
 * wires Storage up.
 */
object StorageMediaHelper {

    /** Hard cap on one uploaded file. */
    const val MAX_MEDIA_BYTES = 5 * 1024 * 1024

    private const val DATA_URI_PREFIX = "data:"
    private const val BASE64_MARKER = ";base64,"

    fun isHttpUrl(value: String?): Boolean {
        val raw = value?.trim().orEmpty()
        return raw.startsWith("http://", ignoreCase = true) || raw.startsWith("https://", ignoreCase = true)
    }

    fun isDataUri(value: String?): Boolean {
        val raw = value?.trim().orEmpty()
        return raw.startsWith(DATA_URI_PREFIX, ignoreCase = true) && raw.contains(BASE64_MARKER, ignoreCase = true)
    }

    /** MIME type carried by a `data:` URI, or null when the value is not one. */
    fun dataUriMimeType(value: String?): String? {
        val raw = value?.trim().orEmpty()
        if (!isDataUri(raw)) return null
        val header = raw.substringAfter(DATA_URI_PREFIX, "").substringBefore(BASE64_MARKER)
        return header.substringBefore(';').trim().takeIf { it.isNotEmpty() }
    }

    fun extensionForMime(mimeType: String?): String = when (mimeType?.trim()?.lowercase()) {
        "image/jpeg", "image/jpg" -> "jpg"
        "image/png" -> "png"
        "image/webp" -> "webp"
        "audio/mp4", "audio/m4a", "audio/aac" -> "m4a"
        "audio/mpeg" -> "mp3"
        "audio/ogg" -> "ogg"
        "audio/wav", "audio/x-wav" -> "wav"
        else -> "bin"
    }

    /**
     * `private_chats/{chatId}/{uid}/{messageId}.{ext}`.
     *
     * The uid segment is what `storage.rules` checks, so a signed-in user can only write
     * under their own uid.
     */
    fun storagePath(chatId: String, uid: String, messageId: String, extension: String): String {
        val safeExt = extension.trim().ifEmpty { "bin" }
        return "private_chats/${chatId.trim()}/${uid.trim()}/${messageId.trim()}.$safeExt"
    }

    /** Uploads a `data:` URI payload and returns its download URL. */
    suspend fun uploadDataUri(
        chatId: String,
        uid: String,
        messageId: String,
        dataUri: String
    ): Result<String> {
        if (!isDataUri(dataUri)) {
            return Result.failure(IllegalArgumentException("not a data uri"))
        }
        val mimeType = dataUriMimeType(dataUri) ?: "application/octet-stream"
        val payload = dataUri.substringAfter(BASE64_MARKER, "")
        if (payload.isEmpty()) {
            return Result.failure(IllegalArgumentException("empty data uri payload"))
        }
        val bytes = try {
            Base64.decode(payload, Base64.DEFAULT)
        } catch (t: Throwable) {
            return Result.failure(t)
        }
        return upload(chatId, uid, messageId, bytes, mimeType)
    }

    /** Uploads raw bytes and returns their download URL. */
    suspend fun upload(
        chatId: String,
        uid: String,
        messageId: String,
        bytes: ByteArray,
        contentType: String
    ): Result<String> {
        if (bytes.isEmpty()) {
            return Result.failure(IllegalArgumentException("empty media"))
        }
        if (bytes.size > MAX_MEDIA_BYTES) {
            return Result.failure(IllegalStateException("media too large"))
        }
        if (chatId.isBlank() || uid.isBlank() || messageId.isBlank()) {
            return Result.failure(IllegalArgumentException("missing storage path segment"))
        }
        return try {
            val path = storagePath(chatId, uid, messageId, extensionForMime(contentType))
            val ref = FirebaseStorage.getInstance().reference.child(path)
            val metadata = StorageMetadata.Builder()
                .setContentType(contentType)
                .build()
            ref.putBytes(bytes, metadata).await()
            Result.success(ref.downloadUrl.await().toString())
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }
}
