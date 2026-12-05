package com.example.calls

/**
 * Wiring for the `interruptions` flag: what the call does when Android hands the audio path to
 * someone else (a phone call, a voice assistant, another app).
 *
 * The decision itself lives in [CallInterruptionPolicy] and stays pure. This file only translates
 * the platform's focus codes into that policy's input, so the mapping is testable on the JVM
 * without an Android runtime, and says which parts of the call an action takes away.
 */
enum class CallAudioFocusChange {
    GAIN,
    LOSS,
    LOSS_TRANSIENT,
    LOSS_TRANSIENT_CAN_DUCK,
    UNKNOWN
}

object CallInterruptionRouting {

    fun actionFor(change: CallAudioFocusChange, config: CallReliabilityConfigDto): InterruptionAction =
        when (change) {
            CallAudioFocusChange.GAIN -> CallInterruptionPolicy.onAudioFocusGained(config)
            CallAudioFocusChange.LOSS -> CallInterruptionPolicy.onAudioFocusLost(config, transient = false)
            CallAudioFocusChange.LOSS_TRANSIENT,
            CallAudioFocusChange.LOSS_TRANSIENT_CAN_DUCK -> CallInterruptionPolicy.onAudioFocusLost(config, transient = true)
            CallAudioFocusChange.UNKNOWN -> InterruptionAction.NONE
        }

    /** True when the action takes the microphone away without the user asking. */
    fun takesMicrophone(action: InterruptionAction): Boolean =
        action == InterruptionAction.MUTE_MIC || action == InterruptionAction.PAUSE_BOTH

    /** True when the action also stops the camera. */
    fun takesCamera(action: InterruptionAction): Boolean =
        action == InterruptionAction.PAUSE_BOTH || action == InterruptionAction.DISABLE_VIDEO
}
