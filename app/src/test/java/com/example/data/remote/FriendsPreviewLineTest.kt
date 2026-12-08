package com.example.data.remote

import com.example.data.model.PrivateChatMessage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The friends list shows the last line of each conversation. The rules accept exactly two fields on
 * the owner's own row and refuse a lastMessage longer than [FRIENDS_PREVIEW_MAX], so the line this
 * builds has to be short, non-empty and the same shape whatever kind of message was sent.
 */
class FriendsPreviewLineTest {

    private fun msg(
        text: String? = null,
        isVoice: Boolean = false,
        price: Int = 0,
        uri: String? = null
    ) = PrivateChatMessage(senderId = "me", text = text, isVoiceMessage = isVoice, mediaPriceCoins = price, mediaUri = uri)

    @Test
    fun theTextIsTheLine() {
        assertEquals("hello", friendsPreviewLine(msg(text = "hello")))
        assertEquals("hello", friendsPreviewLine(msg(text = "  hello  ")))
    }

    @Test
    fun aMessageWithNoTextStillSaysSomething() {
        assertTrue(friendsPreviewLine(msg(isVoice = true)).isNotEmpty())
        assertTrue(friendsPreviewLine(msg(price = 50, uri = "delivered_paid/x.jpg")).isNotEmpty())
        assertTrue(friendsPreviewLine(msg(uri = "https://x/y.jpg")).isNotEmpty())
        assertEquals("", friendsPreviewLine(msg()))
    }

    @Test
    fun theLineNeverExceedsWhatTheRulesAccept() {
        val long = "x".repeat(500)
        assertEquals(FRIENDS_PREVIEW_MAX, friendsPreviewLine(msg(text = long)).length)
        assertTrue(friendsPreviewLine(msg(text = long)).length <= 200)
    }
}
