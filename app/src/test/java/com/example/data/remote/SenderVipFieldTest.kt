package com.example.data.remote

import com.example.data.model.StreamMessage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * H91, the client half of the VIP chip: the field that makes the chip appear at all.
 *
 * The message rule accepts `senderVip` only when it is `true` and the sender's own ID token carries
 * `vipActive: true`, so a wrong write does not just show a wrong badge, it fails the whole post.
 * The value is therefore derived from the cached token claims and never guessed.
 */
class SenderVipFieldTest {

    @Test
    fun aVipClaimWritesTrue() {
        assertEquals(true, senderVipField(mapOf("vipActive" to true)))
    }

    @Test
    fun aFalseClaimWritesNothing() {
        assertNull(senderVipField(mapOf("vipActive" to false)))
    }

    @Test
    fun aMissingClaimWritesNothing() {
        assertNull(senderVipField(emptyMap()))
    }

    @Test
    fun anUnreadableTokenWritesNothing() {
        assertNull(senderVipField(null))
    }

    @Test
    fun aClaimOfTheWrongTypeWritesNothing() {
        assertNull(senderVipField(mapOf("vipActive" to "true")))
        assertNull(senderVipField(mapOf("vipActive" to 1)))
    }

    @Test
    fun aMessageWithoutTheFieldIsNotVip() {
        val message = StreamMessage(id = "m1", senderName = "sam", originalText = "hello")
        assertNull("absent means not VIP, not unknown-and-maybe", message.senderVip)
    }
}
