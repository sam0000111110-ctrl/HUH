package com.example.ui.screens

import org.junit.Assert.assertEquals
import org.junit.Test

class ScreenCaptureGuardTest {

    @Test
    fun aReleaseFromOneScreenDoesNotClearTheFlagAnotherScreenStillHolds() {
        val applied = mutableListOf<Boolean>()
        val guard = ScreenCaptureGuard { applied.add(it) }

        guard.acquire()   // private chat screen, paid media on screen
        guard.acquire()   // call overlay drawn on top of the same Box
        guard.release()   // call ends; the chat screen is still composed

        assertEquals(listOf(true), applied)

        guard.release()   // chat screen closes
        assertEquals(listOf(true, false), applied)
    }

    @Test
    fun aReleaseWithoutAHoldDoesNothing() {
        val applied = mutableListOf<Boolean>()
        val guard = ScreenCaptureGuard { applied.add(it) }

        guard.release()

        assertEquals(emptyList<Boolean>(), applied)
    }
}
