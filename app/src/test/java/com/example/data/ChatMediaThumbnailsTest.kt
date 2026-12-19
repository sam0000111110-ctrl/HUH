package com.example.data

import com.example.data.model.PrivateChatMessage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The two rules that decide whether a bubble may show the server's thumbnail at all.
 *
 * `paidImageIsNeverEligible` is the one this file exists for: the server signs a paid image's
 * thumbnail before the charge, and showing it is a product decision nobody has made, so the app must
 * not ask. Everything else is caching: ask once, reuse until the signature expires, never let a
 * failure stick.
 */
class ChatMediaThumbnailsTest {

    private val thumbPath = "private_chats/uidA_uidB/uidA/msg1.thumb.webp"

    /** A free chat image the server recorded a thumbnail for, unless a case says otherwise. */
    private fun message(id: String, priceCoins: Int = 0) = PrivateChatMessage(
        id = id,
        senderId = "uidA",
        mediaUri = "https://example.invalid/private_chats/uidA_uidB/uidA/$id.jpg",
        mediaThumbPath = thumbPath,
        mediaPriceCoins = priceCoins
    )

    @Test
    fun aFreeImageWithAThumbnailIsEligible() {
        assertTrue(ChatMediaThumbnails.eligible(thumbPath, mediaPriceCoins = 0, mediaKind = null))
    }

    @Test
    fun aMessageWithNoThumbnailNeverAsks() {
        assertFalse(ChatMediaThumbnails.eligible(null, mediaPriceCoins = 0, mediaKind = null))
        assertFalse(ChatMediaThumbnails.eligible("   ", mediaPriceCoins = 0, mediaKind = null))
    }

    @Test
    fun aPaidImageIsNeverEligible() {
        // The server would sign this thumbnail before the charge. The app must not ask for it.
        assertFalse(ChatMediaThumbnails.eligible(thumbPath, mediaPriceCoins = 40, mediaKind = null))
    }

    @Test
    fun aVideoIsNeverEligible() {
        assertFalse(ChatMediaThumbnails.eligible(thumbPath, mediaPriceCoins = 0, mediaKind = "video"))
    }

    @Test
    fun aCachedUrlIsReusedUntilItsSignatureExpires() {
        val cache = linkedMapOf<String, ChatMediaThumbnails.Entry>()
        ChatMediaThumbnails.remember(cache, "msg1", ChatMediaThumbnails.Entry("https://signed/thumb", 10_000))
        assertEquals("https://signed/thumb", ChatMediaThumbnails.cached(cache, "msg1", 9_999))
        assertNull(ChatMediaThumbnails.cached(cache, "msg1", 10_000))
        assertNull(ChatMediaThumbnails.cached(cache, "msg2", 1))
    }

    @Test
    fun theCacheIsBoundedAndDropsTheOldestFirst() {
        val cache = linkedMapOf<String, ChatMediaThumbnails.Entry>()
        for (i in 0 until ChatMediaThumbnails.MAX_ENTRIES + 5) {
            ChatMediaThumbnails.remember(cache, "msg$i", ChatMediaThumbnails.Entry("u$i", 1_000_000))
        }
        assertEquals(ChatMediaThumbnails.MAX_ENTRIES, cache.size)
        assertNull(cache["msg0"])
        assertTrue(cache.containsKey("msg${ChatMediaThumbnails.MAX_ENTRIES + 4}"))
    }

    @Test
    fun anIneligibleMessageIsNotAskedAbout() = runBlocking {
        var asked = 0
        val url = ChatMediaThumbnails.urlFor(message("msg1", priceCoins = 40)) {
            asked += 1
            "https://signed/thumb"
        }
        assertNull(url)
        assertEquals(0, asked)
    }

    @Test
    fun oneAskPerMessageWhileTheUrlLives() = runBlocking {
        ChatMediaThumbnails.clearCache()
        var asked = 0
        var now = 1_000L
        ChatMediaThumbnails.now = { now }
        val first = ChatMediaThumbnails.urlFor(message("msg-live")) {
            asked += 1
            "https://signed/thumb"
        }
        val second = ChatMediaThumbnails.urlFor(message("msg-live")) {
            asked += 1
            "https://signed/thumb"
        }
        assertEquals("https://signed/thumb", first)
        assertEquals("https://signed/thumb", second)
        assertEquals(1, asked)
        // Past the signature's life the next bubble asks again rather than showing a dead URL.
        now += ChatMediaThumbnails.URL_TTL_MS + 1
        ChatMediaThumbnails.urlFor(message("msg-live")) {
            asked += 1
            "https://signed/thumb-2"
        }
        assertEquals(2, asked)
        // Put the clock back: every other case wants the real one.
        ChatMediaThumbnails.now = { System.currentTimeMillis() }
        ChatMediaThumbnails.clearCache()
    }

    @Test
    fun aFailedAskIsNotCached() = runBlocking {
        ChatMediaThumbnails.clearCache()
        var asked = 0
        val first = ChatMediaThumbnails.urlFor(message("msg-fail")) {
            asked += 1
            error("offline")
        }
        val second = ChatMediaThumbnails.urlFor(message("msg-fail")) {
            asked += 1
            "https://signed/thumb"
        }
        assertNull(first)
        assertEquals("https://signed/thumb", second)
        assertEquals(2, asked)
    }

    @Test(expected = CancellationException::class)
    fun aCancelledAskIsNotSwallowed() = runBlocking {
        ChatMediaThumbnails.clearCache()
        ChatMediaThumbnails.urlFor(message("msg-cancel")) {
            throw CancellationException("screen gone")
        }
        Unit
    }
}
