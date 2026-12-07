package com.example.util

import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Blank content used to fall back to the marketing site, so a missing invite code produced a
 * valid, scannable QR code pointing at ayer.app. These pin that it is a failure instead.
 */
class QrMatrixGeneratorTest {

    @Test
    fun `blank content has no matrix`() {
        assertNull(QrMatrixGenerator.encode(""))
        assertNull(QrMatrixGenerator.encode("   "))
        assertNull(QrMatrixGenerator.encode("\n\t "))
    }

    @Test
    fun `real content still encodes`() {
        val matrix = assertNotNull(QrMatrixGenerator.encode("https://ayer.app/u/42"))
        assertTrue(matrix.size >= 21)
    }
}
