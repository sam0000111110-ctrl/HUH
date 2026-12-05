package com.example.calls

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The `interruptions` flag wiring: focus codes map to the policy's actions, and with the flag off
 * nothing happens at all (that is what the app shipped with: the focus listener was empty).
 */
class CallInterruptionRoutingTest {

    private val off = CallReliabilityConfigDto()
    private val on = CallReliabilityConfigDto(flags = CallReliabilityFlagsDto(interruptions = true))

    @Test
    fun everyFocusChangeIsIgnoredWhileTheFlagIsOff() {
        for (change in CallAudioFocusChange.values()) {
            assertEquals(InterruptionAction.NONE, CallInterruptionRouting.actionFor(change, off))
        }
    }

    @Test
    fun transientLossMutesTheMicrophoneOnly() {
        assertEquals(
            InterruptionAction.MUTE_MIC,
            CallInterruptionRouting.actionFor(CallAudioFocusChange.LOSS_TRANSIENT, on)
        )
        assertEquals(
            InterruptionAction.MUTE_MIC,
            CallInterruptionRouting.actionFor(CallAudioFocusChange.LOSS_TRANSIENT_CAN_DUCK, on)
        )
    }

    @Test
    fun fullLossPausesBothAndGainResumes() {
        assertEquals(InterruptionAction.PAUSE_BOTH, CallInterruptionRouting.actionFor(CallAudioFocusChange.LOSS, on))
        assertEquals(InterruptionAction.RESUME, CallInterruptionRouting.actionFor(CallAudioFocusChange.GAIN, on))
    }

    @Test
    fun unknownFocusCodeChangesNothing() {
        assertEquals(InterruptionAction.NONE, CallInterruptionRouting.actionFor(CallAudioFocusChange.UNKNOWN, on))
    }

    @Test
    fun actionsSayWhichPartsOfTheCallTheyTake() {
        assertTrue(CallInterruptionRouting.takesMicrophone(InterruptionAction.MUTE_MIC))
        assertTrue(CallInterruptionRouting.takesMicrophone(InterruptionAction.PAUSE_BOTH))
        assertFalse(CallInterruptionRouting.takesMicrophone(InterruptionAction.DISABLE_VIDEO))
        assertTrue(CallInterruptionRouting.takesCamera(InterruptionAction.PAUSE_BOTH))
        assertTrue(CallInterruptionRouting.takesCamera(InterruptionAction.DISABLE_VIDEO))
        assertFalse(CallInterruptionRouting.takesCamera(InterruptionAction.MUTE_MIC))
        assertFalse(CallInterruptionRouting.takesMicrophone(InterruptionAction.RESUME))
        assertFalse(CallInterruptionRouting.takesCamera(InterruptionAction.RESUME))
    }
}
