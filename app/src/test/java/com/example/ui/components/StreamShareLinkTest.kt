package com.example.ui.components

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * H86/H57: the share sheet used to hand out "https://ayer.app/live/<id>", assembled on the client
 * from a hardcoded domain and an unencoded id. Only a link the server issued may be shared.
 */
class StreamShareLinkTest {

    @Test
    fun noServerLinkMeansNoLink() {
        assertNull(streamShareLink(null))
    }

    @Test
    fun blankServerLinkMeansNoLink() {
        assertNull(streamShareLink(""))
        assertNull(streamShareLink("   "))
    }

    @Test
    fun theServersLinkIsUsedAsSent() {
        assertEquals(
            "https://ayer.app/live/abc",
            streamShareLink("  https://ayer.app/live/abc  ")
        )
    }

    @Test
    fun anythingThatIsNotAnHttpsLinkIsRefused() {
        assertNull(streamShareLink("http://ayer.app/live/abc"))
        assertNull(streamShareLink("ayer.app/live/abc"))
        assertNull(streamShareLink("javascript:alert(1)"))
    }
}
