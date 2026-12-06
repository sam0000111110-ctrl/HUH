package com.example.calls

/**
 * What `osSurvival` turns on, decided here so it is testable without a device or a Context.
 *
 * A call that is in progress needs two things the app did not ask for before this: the CPU stays
 * awake while the screen is off, and the user is offered the battery-optimisation exemption that
 * Android otherwise uses to kill a background call. Both are behind `osSurvival`, which ships off,
 * so with the flag off [CallForegroundService] holds no wake lock and the app asks for nothing.
 */
object CallSurvivalPolicy {
  /** Tag on the partial wake lock, so a stale one is recognisable in a bug report. */
  const val WAKE_LOCK_TAG = "huh:active-call"

  /** Hold the CPU awake for the length of the call (the foreground service owns and releases it). */
  fun holdWakeLock(config: CallReliabilityConfigDto): Boolean = config.flags.osSurvival

  /** Offer the battery-optimisation exemption prompt, which needs an Activity to show. */
  fun offerBatteryExemption(config: CallReliabilityConfigDto): Boolean = config.flags.osSurvival
}
