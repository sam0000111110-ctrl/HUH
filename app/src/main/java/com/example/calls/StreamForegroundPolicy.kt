package com.example.calls

/**
 * What `streamForeground` turns on, decided here so it is testable without a device or a Context.
 *
 * A live broadcast keeps the camera and the microphone in use. While the host is on another app or
 * the screen is off, Android is free to stop that capture, and the host is then publishing nothing
 * while the room still looks live to everyone watching. A foreground service is the only supported
 * way to hold the camera and microphone for a broadcast the user cannot see.
 *
 * The service is behind `streamForeground`, which ships off, so with the flag off
 * [StreamForegroundService] is never started and the host path is exactly what it was before.
 */
object StreamForegroundPolicy {
  /** The channel the five `stream_*` strings describe, named in the resource PR. */
  const val CHANNEL_ID = "huh_live_broadcast"

  /** Stable id, so a second broadcast replaces the first notification instead of stacking. */
  const val NOTIFICATION_ID = 4402

  const val ACTION_START = "com.example.calls.ACTION_START_STREAM_SERVICE"
  const val ACTION_STOP = "com.example.calls.ACTION_STOP_STREAM_SERVICE"
  const val ACTION_STOP_FROM_NOTIFICATION = "com.example.calls.ACTION_STOP_STREAM_FROM_NOTIF"
  const val EXTRA_STREAM_ID = "extra_stream_id"

  /** Whether the host's broadcast should hold a foreground service at all. */
  fun shouldRun(config: CallReliabilityConfigDto): Boolean = config.flags.streamForeground
}
