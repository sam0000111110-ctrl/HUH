package com.example.data.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

/**
 * H98: the gift overlay keys its sound and its confetti on identity, so every send needs its own id.
 * Remote gifts were emitted with the constant id "remote_gift", which made a second gift inside the
 * same three seconds silent and burst-less.
 */
class GiftSendIdTest {

    @Test
    fun theSameInputsGiveTheSameId() {
        assertEquals(GiftSendId.next(1_780_000_000_000L, 4242), GiftSendId.next(1_780_000_000_000L, 4242))
    }

    @Test
    fun twoSendsInTheSameMillisecondAreStillDifferent() {
        assertNotEquals(
            GiftSendId.next(1_780_000_000_000L, 1000),
            GiftSendId.next(1_780_000_000_000L, 1001)
        )
    }

    @Test
    fun twoSendsInDifferentMillisecondsAreDifferent() {
        assertNotEquals(
            GiftSendId.next(1_780_000_000_000L, 4242),
            GiftSendId.next(1_780_000_000_001L, 4242)
        )
    }

    @Test
    fun theIdIsNamespacedSoItCannotBeMistakenForACatalogId() {
        assertEquals("gift_1780000000000_4242", GiftSendId.next(1_780_000_000_000L, 4242))
    }
}
