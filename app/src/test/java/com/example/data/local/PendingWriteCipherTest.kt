package com.example.data.local

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * The queued write's payload is a plain TEXT column unless something encrypts it: report text and
 * chat ids sat readable in the app's database file. These pin the encryption and the two cases
 * that would otherwise break the queue on a real device - a row written before this existed, and a
 * key that is no longer there.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class PendingWriteCipherTest {

    private val cipher = PendingWriteCipher.withKey(ByteArray(32) { (it + 1).toByte() })

    @Test
    fun `a payload survives a round trip`() {
        val payload = """{"reportId":"r1","text":"رسالة فيها كلام","chatId":"c9"}"""
        assertEquals(payload, cipher.decrypt(cipher.encrypt(payload)))
    }

    @Test
    fun `the stored value does not contain the payload`() {
        val payload = "the exact words the user reported"
        val stored = cipher.encrypt(payload)
        assertFalse("the plaintext is in the stored value", stored.contains(payload))
        assertTrue("the stored value has to be marked with its format", stored.startsWith("v1:"))
    }

    @Test
    fun `the same payload encrypts differently every time`() {
        val payload = "same write, queued twice"
        assertNotEquals(
            "a fixed IV would leak that two queued writes carry the same payload",
            cipher.encrypt(payload),
            cipher.encrypt(payload)
        )
    }

    @Test
    fun `a row written before encryption is still readable`() {
        val legacy = """{"reportId":"old"}"""
        assertEquals("an upgrade must not lose a queued write", legacy, cipher.decrypt(legacy))
    }

    @Test
    fun `a value that cannot be decrypted comes back null instead of garbage`() {
        val stored = cipher.encrypt("payload")
        val damaged = stored.dropLast(4) + "AAAA"
        assertNull("a damaged payload can never be replayed, so it must not decode", cipher.decrypt(damaged))
        assertNull(cipher.decrypt("v1:not-base64!!"))
        assertNull(cipher.decrypt("v1:"))
    }

    @Test
    fun `a payload written by a newer format is not replayed verbatim`() {
        assertNull("an unknown version must not be sent to the server as if it were the payload", cipher.decrypt("v2:AAAA"))
    }
}
