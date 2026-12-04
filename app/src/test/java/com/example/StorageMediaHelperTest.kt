package com.example

import com.example.util.StorageMediaHelper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The routing rules that decide whether a chat payload is already a Storage URL, an
 * inline data URI (legacy messages, and the fallback while Storage is not enabled), or
 * neither. These are pure string checks so they run without Firebase.
 */
class StorageMediaHelperTest {

    @Test
    fun httpUrlsAreRecognised() {
        assertTrue(StorageMediaHelper.isHttpUrl("https://firebasestorage.googleapis.com/v0/b/x/o/a.jpg?alt=media&token=1"))
        assertTrue(StorageMediaHelper.isHttpUrl("HTTP://example.test/a.jpg"))
        assertFalse(StorageMediaHelper.isHttpUrl("data:image/jpeg;base64,AAAA"))
        assertFalse(StorageMediaHelper.isHttpUrl("/data/user/0/app/cache/voice.m4a"))
        assertFalse(StorageMediaHelper.isHttpUrl(null))
        assertFalse(StorageMediaHelper.isHttpUrl("   "))
    }

    @Test
    fun dataUrisAreRecognised() {
        assertTrue(StorageMediaHelper.isDataUri("data:image/jpeg;base64,AAAA"))
        assertTrue(StorageMediaHelper.isDataUri("DATA:audio/mp4;base64,AAAA"))
        assertFalse(StorageMediaHelper.isDataUri("https://example.test/a.jpg"))
        assertFalse(StorageMediaHelper.isDataUri("data:image/jpeg,notbase64"))
        assertFalse(StorageMediaHelper.isDataUri(null))
    }

    @Test
    fun mimeTypeComesFromTheDataUriHeader() {
        assertEquals("image/jpeg", StorageMediaHelper.dataUriMimeType("data:image/jpeg;base64,AAAA"))
        assertEquals("audio/mp4", StorageMediaHelper.dataUriMimeType("data:audio/mp4;base64,AAAA"))
        assertEquals("image/png", StorageMediaHelper.dataUriMimeType("data:image/png;charset=utf-8;base64,AAAA"))
        assertNull(StorageMediaHelper.dataUriMimeType("https://example.test/a.jpg"))
        assertNull(StorageMediaHelper.dataUriMimeType(null))
    }

    @Test
    fun extensionFollowsTheContentType() {
        assertEquals("jpg", StorageMediaHelper.extensionForMime("image/jpeg"))
        assertEquals("jpg", StorageMediaHelper.extensionForMime("IMAGE/JPEG"))
        assertEquals("png", StorageMediaHelper.extensionForMime("image/png"))
        assertEquals("m4a", StorageMediaHelper.extensionForMime("audio/mp4"))
        assertEquals("mp3", StorageMediaHelper.extensionForMime("audio/mpeg"))
        assertEquals("bin", StorageMediaHelper.extensionForMime("application/octet-stream"))
        assertEquals("bin", StorageMediaHelper.extensionForMime(null))
    }

    @Test
    fun storagePathPutsTheUidInItsOwnSegment() {
        assertEquals(
            "private_chats/uid1_uid2/uid1/msg_1.jpg",
            StorageMediaHelper.storagePath("uid1_uid2", "uid1", "msg_1", "jpg")
        )
        assertEquals(
            "private_chats/c/u/m.bin",
            StorageMediaHelper.storagePath(" c ", " u ", " m ", "")
        )
    }

    @Test
    fun `paid storage path uses the gated prefix`() {
        val path = StorageMediaHelper.paidStoragePath("chat_1", "uid_9", "msg_1", "jpg")
        assertEquals("paid_media/chat_1/uid_9/msg_1.jpg", path)
        assertEquals("paid_media", StorageMediaHelper.PAID_MEDIA_PREFIX)
    }
}
