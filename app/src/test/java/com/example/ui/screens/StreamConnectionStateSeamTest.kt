package com.example.ui.screens

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.calls.LiveConnectionState
import com.example.ui.AyerViewModel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * The screen reads the engine's connection state itself, not a copy of it.
 *
 * `StreamConnectionCard` renders whatever it is handed, so a card test alone cannot catch a screen
 * that hands it something derived from its own `isStreaming` flag - that was the bug. This is the
 * seam: `streamConnectionState` has to be the engine's own `StateFlow`, so there is no second value
 * that can say "connected" while the room is gone, or "connecting" for ever.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [36])
class StreamConnectionStateSeamTest {

    @Test
    fun `the screen's state is the engine's own flow, not a copy`() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val viewModel = AyerViewModel(app)

        assertSame(
            "streamConnectionState must be the engine's StateFlow; a second copy is how the card " +
                "and the room can disagree",
            viewModel.callLiveKitEngine.connectionState,
            viewModel.streamConnectionState,
        )
        assertEquals(
            "a screen that has not connected must read the engine's idle state",
            LiveConnectionState.Idle,
            viewModel.streamConnectionState.value,
        )
    }
}
