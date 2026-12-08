package com.example.data.remote

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * A stream line may only be posted under the displayName on the poster's own users document, so a
 * name that is blank is not a degraded post, it is a refused one. For a gift that means the coins
 * would buy a line nobody ever sees.
 */
class PublishableSenderNameTest {

    @Test
    fun theDocumentNameIsTheName() {
        assertEquals("Sam", publishableSenderName("Sam"))
        assertEquals("Sam", publishableSenderName("  Sam  "))
    }

    @Test
    fun noNameMeansNoPost() {
        assertNull(publishableSenderName(null))
        assertNull(publishableSenderName(""))
        assertNull(publishableSenderName("   "))
    }
}
