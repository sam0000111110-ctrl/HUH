package com.example.data.remote

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * H34, third site: the private-chat read path decided whether to hand the client a media uri with
 * `uri.contains("delivered_paid")`.
 *
 * That is the same permissive test A removed from the two bubbles in #495, and here it sat on the
 * line that decides what the client receives at all, so a locked message could be handed a uri
 * whose marker was only in a query string, a fragment or a longer segment.
 *
 * This is a reveal gate in the client's read path, not the access boundary: the Firestore rule and
 * the server writing delivered_paid only after a charge are that. It is the last check before a
 * locked message becomes playable, which is why it is pinned here.
 */
class RevealedMediaUriTest {

    @Test
    fun aLockedPaidMessageIsHandedNoUriUntilSomethingWasDelivered() {
        assertNull(revealedMediaUri(hasPaidMedia = true, isUnlocked = false, mediaUri = "https://cdn.example/a/clip.mp4"))
        assertNull(revealedMediaUri(hasPaidMedia = true, isUnlocked = false, mediaUri = null))
    }

    @Test
    fun aDeliveredUriStillReachesTheClientWhileTheMessageIsLocked() {
        val delivered = "https://cdn.example/a/delivered_paid/clip.mp4"
        assertEquals(delivered, revealedMediaUri(hasPaidMedia = true, isUnlocked = false, mediaUri = delivered))
    }

    @Test
    fun theMarkerHasToBeAPathSegmentAndNotJustAnywhereInTheUri() {
        // Every one of these satisfied the old substring test, so every one of them was handed to
        // the client while the message was still locked.
        val notDelivered = listOf(
            "https://cdn.example/a/clip.mp4?folder=delivered_paid",
            "https://cdn.example/a/clip.mp4#delivered_paid",
            "https://cdn.example/a/not_delivered_paid/clip.mp4",
            "https://cdn.example/a/delivered_paid_extra/clip.mp4",
            "delivered_paid"
        )
        notDelivered.forEach { uri ->
            assertNull("$uri is not a delivered file", revealedMediaUri(true, false, uri))
        }
    }

    @Test
    fun anUnlockedMessageOrOneThatWasNeverPaidKeepsItsUri() {
        val uri = "https://cdn.example/a/clip.mp4"
        assertEquals(uri, revealedMediaUri(hasPaidMedia = true, isUnlocked = true, mediaUri = uri))
        assertEquals(uri, revealedMediaUri(hasPaidMedia = false, isUnlocked = false, mediaUri = uri))
    }
}
