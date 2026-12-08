package com.example.util

import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A refunded paid unlock is revoked for the buyer. The revocation must reach the buyer's bubble
 * only, must win over a delivered uri the buyer already holds (that uri is what the image loader
 * would serve from its disk cache after a refresh or a restart), and must never touch the seller's
 * own copy, which renders from the same message document.
 */
class PaidMediaRevocationTest {

    @Test
    fun aRevokedBuyerIsHandedNoUriEvenForADeliveredFile() {
        // The delivered path is the one the buyer already had before the refund: this is the
        // exact uri the disk cache holds, so it must not survive the revocation.
        assertNull(buyerPaidMediaUri(isMe = false, unlockRevoked = true, mediaUri = "https://cdn.example/x/delivered_paid/clip.mp4"))
        assertNull(buyerPaidMediaUri(isMe = false, unlockRevoked = true, mediaUri = "delivered_paid/t1.jpg"))
        assertNull(buyerPaidMediaUri(isMe = false, unlockRevoked = true, mediaUri = null))
    }

    @Test
    fun aBuyerWhoWasNotRevokedKeepsTheUri() {
        assertEquals("delivered_paid/t2.jpg", buyerPaidMediaUri(isMe = false, unlockRevoked = false, mediaUri = "delivered_paid/t2.jpg"))
    }

    @Test
    fun theSellersOwnCopyIsNeverRevoked() {
        // The seller renders their own upload from the same document; a buyer's refund must not
        // blank it.
        assertEquals("https://cdn.example/x/upload.jpg", buyerPaidMediaUri(isMe = true, unlockRevoked = true, mediaUri = "https://cdn.example/x/upload.jpg"))
    }

    @Test
    fun thePlaceholderIsShownToTheBuyerAndNobodyElse() {
        assertTrue(showsRevokedPaidMedia(isMe = false, unlockRevoked = true))
        assertFalse(showsRevokedPaidMedia(isMe = true, unlockRevoked = true))
        assertFalse(showsRevokedPaidMedia(isMe = false, unlockRevoked = false))
        assertFalse(showsRevokedPaidMedia(isMe = true, unlockRevoked = false))
    }
}
