package com.example.calls

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * The grace window that stops a two-second network blip from ending a call.
 *
 * LiveKit reports a peer as "disconnected" during a full reconnection and then brings them
 * back, and the room's own disconnect event can also be transient. Without a grace window the
 * app ends the call on the first of those events. With one, the call keeps its session, shows
 * "reconnecting", and only ends if the peer or the room does not come back in time.
 *
 * Only used when `flags.graceHangup` is on. When the flag is off the call paths keep their
 * current behaviour exactly.
 */
class CallGraceController(
  private val scope: CoroutineScope,
  private val onExpire: (callId: String, reason: String) -> Unit,
  /** How long to wait. Injectable so tests can drive the window without sleeping. */
  private val delayFn: suspend (Long) -> Unit = { delay(it) }
) {
  private var job: Job? = null

  @Volatile
  private var armedCallId: String? = null

  /**
   * Starts (or restarts) the window for [callId]. [graceMs] is clamped here as a last line of
   * defence: a zero window means "end now", which is the behaviour the flag-off path has.
   */
  fun arm(callId: String, reason: String, graceMs: Int) {
    cancel()
    armedCallId = callId
    job = scope.launch {
      delayFn(graceMs.coerceIn(0, MAX_GRACE_MS).toLong())
      if (armedCallId == callId) {
        armedCallId = null
        job = null
        onExpire(callId, reason)
      }
    }
  }

  /** The peer or the room came back, or the user ended the call. */
  fun cancel() {
    job?.cancel()
    job = null
    armedCallId = null
  }

  fun isArmedFor(callId: String): Boolean = armedCallId == callId

  private companion object {
    const val MAX_GRACE_MS = 30_000
  }
}
