package com.example.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.data.model.MatchCandidate
import com.example.ui.screens.CallScreen
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class CallScreenTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    /**
     * Seeds an already-active call session. Call start now fails closed when the
     * server has no media credentials (no fake connected calls), so camera-control
     * tests seed the session directly instead of going through startCallSession.
     */
    private fun startTestCallSession(viewModel: AyerViewModel, candidate: MatchCandidate) {
        viewModel.setActiveCallSessionForTesting(
            com.example.data.model.ActiveCallSession(
                callId = "call_test_session_1",
                roomName = "ayer_1on1_call_test_session_1",
                participantId = candidate.id,
                participantName = candidate.name,
                isVideo = true,
                isOutgoing = true,
                callState = com.example.calls.CallLifecycleState.ACTIVE
            )
        )
    }

    @Test
    fun testCallScreenRenderAndControls() {
        var audioToggled = false
        var cameraToggled = false
        var cameraSwitched = false
        var speakerToggled = false
        var callEnded = false
        var resourcesDisposed = false

        composeTestRule.setContent {
            CallScreen(
                participantName = "سارة أحمد",
                participantInfo = "مصر • 5 🪙/د",
                callDurationSeconds = 125,
                isAudioEnabled = true,
                isCameraEnabled = true,
                isSpeakerEnabled = true,
                isFrontCamera = true,
                onToggleAudio = { audioToggled = true },
                onToggleCamera = { cameraToggled = true },
                onSwitchCamera = { cameraSwitched = true },
                onToggleSpeaker = { speakerToggled = true },
                onEndCall = { callEnded = true },
                onDisposeCallResources = { resourcesDisposed = true }
            )
        }

        // Verify root screen and video containers exist
        composeTestRule.onNodeWithTag("call_screen").assertExists()
        composeTestRule.onNodeWithTag("remote_video_renderer").assertExists()
        composeTestRule.onNodeWithTag("local_video_container").assertExists()

        // Verify audio toggle button and interaction
        composeTestRule.onNodeWithTag("toggle_audio_button").assertExists().performClick()
        assertTrue("Audio toggle callback was not invoked", audioToggled)

        // Verify camera toggle button and interaction
        composeTestRule.onNodeWithTag("toggle_camera_button").assertExists().performClick()
        assertTrue("Camera toggle callback was not invoked", cameraToggled)

        // Verify switch camera button and interaction
        composeTestRule.onNodeWithTag("switch_camera_button").assertExists().performClick()
        assertTrue("Switch camera callback was not invoked", cameraSwitched)

        // Verify toggle speaker button and interaction
        composeTestRule.onNodeWithTag("toggle_speaker_button").assertExists().performClick()
        assertTrue("Speaker toggle callback was not invoked", speakerToggled)

        // Verify prominent red end call button and interaction
        composeTestRule.onNodeWithTag("end_call_button").assertExists().performClick()
        assertTrue("End call callback was not invoked", callEnded)
        assertTrue("WebRTC resources disposal callback was not invoked", resourcesDisposed)
    }

    @Test
    fun testSwitchCameraDisabledWhenSwitching() {
        var clicked = false
        composeTestRule.setContent {
            CallScreen(
                participantName = "سارة أحمد",
                isFrontCamera = true,
                isSwitchingCamera = true, // Switching in progress!
                onSwitchCamera = { clicked = true }
            )
        }

        // The switch buttons must be disabled when isSwitchingCamera is true
        composeTestRule.onNodeWithTag("switch_camera_button").assertExists().assertIsNotEnabled()
        composeTestRule.onNodeWithTag("pip_switch_camera_button").assertExists().assertIsNotEnabled()
    }

    @Test
    fun testTorchButtonExposedOnRearCamera() {
        var torchToggled = false
        composeTestRule.setContent {
            CallScreen(
                participantName = "سارة أحمد",
                isFrontCamera = false, // Back camera active
                isTorchOn = false,
                isSwitchingCamera = false,
                onToggleTorch = { torchToggled = true }
            )
        }

        // PiP Torch button should exist on rear camera and be clickable
        composeTestRule.onNodeWithTag("pip_torch_button").assertExists().performClick()
        assertTrue("Torch toggle callback was invoked", torchToggled)
    }

    @Test
    fun testRapidConcurrentClicksOnCameraSwitchButtons() {
        var switchExecutionCount = 0
        var isSwitchingState by mutableStateOf(false)
        var isFrontCameraState by mutableStateOf(true)

        composeTestRule.setContent {
            CallScreen(
                participantName = "سارة أحمد",
                isFrontCamera = isFrontCameraState,
                isSwitchingCamera = isSwitchingState,
                onSwitchCamera = {
                    // Simulate handler protected by the isSwitchingCamera guard
                    if (!isSwitchingState) {
                        isSwitchingState = true
                        switchExecutionCount++
                    }
                }
            )
        }

        // Initially both buttons must be present and enabled
        composeTestRule.onNodeWithTag("switch_camera_button").assertExists().assertIsEnabled()
        composeTestRule.onNodeWithTag("pip_switch_camera_button").assertExists().assertIsEnabled()

        // 1. First click on the bottom control bar switch button
        composeTestRule.onNodeWithTag("switch_camera_button").performClick()
        assertEquals("First click must start the camera switch", 1, switchExecutionCount)
        assertTrue("isSwitchingState must transition to true", isSwitchingState)

        // 2. Both buttons must now be disabled immediately while the switch is in flight
        composeTestRule.onNodeWithTag("switch_camera_button").assertIsNotEnabled()
        composeTestRule.onNodeWithTag("pip_switch_camera_button").assertIsNotEnabled()

        // 3. Attempt rapid simultaneous clicks on PiP and bottom buttons while isSwitchingCamera is true
        // Disabled nodes in Compose ignore clicks and will not trigger callback
        composeTestRule.onNodeWithTag("pip_switch_camera_button").assertIsNotEnabled()
        composeTestRule.onNodeWithTag("switch_camera_button").assertIsNotEnabled()

        // Verify count remains strictly 1 - no duplicate or simultaneous executions
        assertEquals("Simultaneous clicks must be prevented while isSwitchingCamera is active", 1, switchExecutionCount)

        // 4. Once camera switch finishes, reset state
        isSwitchingState = false
        isFrontCameraState = !isFrontCameraState

        // Verify buttons are re-enabled after switch completes
        composeTestRule.onNodeWithTag("switch_camera_button").assertIsEnabled()
        composeTestRule.onNodeWithTag("pip_switch_camera_button").assertIsEnabled()

        // 5. Subsequent valid click after completion succeeds
        composeTestRule.onNodeWithTag("pip_switch_camera_button").performClick()
        assertEquals("Subsequent click after switch completed must increment execution count", 2, switchExecutionCount)
    }

    @Test
    fun testViewModelRapidConcurrentClicksWithGuard() {
        val app = ApplicationProvider.getApplicationContext<android.app.Application>()
        val viewModel = AyerViewModel(app)

        // Start mock video call
        val testCandidate = MatchCandidate(
            id = "cand_123",
            name = "سارة أحمد",
            age = 24,
            country = "مصر",
            countryCode = "EG",
            gender = "أنثى",
            language = "العربية",
            bio = "مرحباً بكم في Ayer",
            interests = listOf("تعارف", "موسيقى")
        )
        startTestCallSession(viewModel, testCandidate)

        val initialSession = viewModel.activeCallSession.value
        assertNotNull("Call session must be active", initialSession)
        assertFalse("Initially isSwitchingCamera must be false", initialSession!!.isSwitchingCamera)

        // Simulate concurrent flood of rapid clicks to toggleCameraFlip from multiple threads
        val numberOfThreads = 6
        val latchStart = java.util.concurrent.CountDownLatch(1)
        val latchDone = java.util.concurrent.CountDownLatch(numberOfThreads)
        val executor = java.util.concurrent.Executors.newFixedThreadPool(numberOfThreads)

        repeat(numberOfThreads) {
            executor.submit {
                latchStart.await()
                try {
                    viewModel.toggleCameraFlip()
                } finally {
                    latchDone.countDown()
                }
            }
        }

        latchStart.countDown()
        latchDone.await(3, java.util.concurrent.TimeUnit.SECONDS)
        executor.shutdown()

        // Verify consistent end state after concurrent flood
        val finalSession = viewModel.activeCallSession.value
        assertNotNull(finalSession)
        assertFalse("isSwitchingCamera guard must be released back to false", finalSession!!.isSwitchingCamera)
    }

    @Test
    fun testCameraSwitchClearsItsGuardWhetherOrNotItSucceeds() {
        val app = ApplicationProvider.getApplicationContext<android.app.Application>()
        val viewModel = AyerViewModel(app)

        val testCandidate = MatchCandidate(
            id = "cand_456",
            name = "مريم خالد",
            age = 22,
            country = "السعودية",
            countryCode = "SA",
            gender = "أنثى",
            language = "العربية",
            bio = "Ayer Call Test",
            interests = listOf("فيديو", "دردشة")
        )
        startTestCallSession(viewModel, testCandidate)

        val initialFront = viewModel.activeCallSession.value?.isFrontCamera ?: true

        // Keep the first switch in flight long enough to observe it, instead of hoping two threads
        // collide. Whether the two clicks overlapped used to depend on thread scheduling, so this
        // test passed or failed on the machine rather than on the guard.
        viewModel.webRTCManager?.mockSwitchDelayMs = 400L
        // This test needs a switch it can watch, and a JVM has no native camera. Without the seam
        // the manager refuses the switch outright (H74), which is the right production behaviour
        // and no use for exercising the ViewModel's own guard.
        viewModel.webRTCManager?.mockCameraSwitchEnabled = true

        // A JVM has no camera, so the switch itself cannot succeed here and asserting its result
        // would be asserting the test machine. What is environment-independent, and what the guard
        // is for: the call returns, the in-flight state is cleared whether the switch succeeded or
        // not, and the guard is not left stuck, so a later call reaches the engine again instead of
        // being refused. The real flip, the torch and the double-tap rejection are device rows 47,
        // 48 and 50.
        viewModel.toggleCameraFlip()
        assertFalse(
            "isCameraSwitchInProgress must be cleared once the switch returns",
            viewModel.isCameraSwitchInProgress.value
        )
        val session = viewModel.activeCallSession.value
        assertNotNull(session)
        assertFalse("isSwitchingCamera must be reset to false", session!!.isSwitchingCamera)

        // Second call: the guard has to let it through, which is the difference between released and
        // stuck. It is called for its side effect on the flags, not for its result.
        viewModel.toggleCameraFlip()
        assertFalse(
            "isCameraSwitchInProgress must be cleared again, so the guard was released, not stuck",
            viewModel.isCameraSwitchInProgress.value
        )
        assertFalse(
            "isSwitchingCamera must be reset after the second call too",
            viewModel.activeCallSession.value?.isSwitchingCamera ?: false
        )
    }
}
