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
 * One link of the seam, and only one: the engine's state is the ViewModel's state.
 *
 * The seam has two links. `engine -> ViewModel` is pinned here: `streamConnectionState` must be the
 * engine's own `StateFlow`, so there is no second value that can say "connected" while the room is
 * gone. `ViewModel -> screen` is NOT pinned by this test or by the card test: `LiveStreamScreen`
 * reads the flow and hands it to `LiveRoomViewer`, and an edit that handed the viewer something
 * derived from `isStreaming` again would keep both tests green. Closing that needs a screen-level
 * test that renders `LiveStreamScreen` with a stubbed engine state, which this does not do.
 */
@RunWith(AndroidJUnit4::class)
// 34 rather than 36: it matches the rest of the suite, and `CallScreenTest` already builds an
// `AyerViewModel` and renders Compose under this config, so the path this test takes is one the
// repo has run before rather than a new one.
@Config(sdk = [34])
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
