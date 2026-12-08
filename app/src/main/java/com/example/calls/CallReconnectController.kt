package com.example.calls

import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * The recovery ladder, doing something.
 *
 * [CallRecoveryRuntime] walks the configured stages and logs them, but nothing acts on the
 * decision: if the LiveKit SDK's own reconnect gave up, the call simply ended. This controller
 * turns the same [CallRecoveryPlan] into attempts. At the REBUILD and REJOIN stages it asks for a
 * fresh token and a rejoin, counts what failed, stops at the circuit breaker, and reports
 * exhaustion exactly once, so the caller can end the call with a reason instead of leaving the
 * screen in "reconnecting" forever.
 *
 * Only constructed when `recoveryLadder` is on. With the flag off the engine builds nothing and the
 * call path is exactly what it was: the runtime observes and logs, and no rejoin is ever attempted.
 */
class CallReconnectController(
  private val plan: CallRecoveryPlan,
  private val maxAttempts: Int,
  private val rejoin: suspend (callId: String) -> Boolean,
  private val onExhausted: (reason: String) -> Unit,
  private val clock: () -> Long = System::currentTimeMillis,
  private val tickMs: Long = 1_000L,
  private val delayFn: suspend (Long) -> Unit = { delay(it) },
  /** Injected so a JVM unit test can watch the decisions without the Android log. */
  private val log: (String) -> Unit = { message -> Log.i(TAG, message) }
) {

  private var job: Job? = null
  private var startedAtMs = 0L
  private var attempts = 0
  private var failures = 0

  /** Attempts made so far. Exposed for the log line and for tests. */
  fun attemptCount(): Int = attempts

  /**
   * Starts watching the reconnection for [callId]. Safe to call again: a second call replaces the
   * first window instead of running two of them.
   */
  fun start(scope: CoroutineScope, callId: String) {
    if (callId.isBlank()) return
    cancel()
    startedAtMs = clock()
    attempts = 0
    failures = 0
    job = scope.launch {
      try {
        while (isActive) {
          delayFn(tickMs)
          when (val step = plan.stepFor(clock() - startedAtMs, failures)) {
            RecoveryStep.REBUILD, RecoveryStep.REJOIN -> {
              if (attempts >= maxAttempts.coerceAtLeast(1)) continue
              attempts += 1
              log("recovery attempt $attempts for $callId at step $step")
              val rejoined = try {
                rejoin(callId)
              } catch (t: Throwable) {
                // A rejoin that throws is a failed attempt, never a failed call.
                log("rejoin threw for $callId: ${t.message}")
                false
              }
              if (rejoined) {
                job = null
                return@launch
              }
              failures += 1
              CallRecoveryRuntime.noteFailure()
            }
            RecoveryStep.GIVE_UP -> {
              log("recovery exhausted for $callId after $attempts attempts")
              job = null
              onExhausted(REASON_EXHAUSTED)
              return@launch
            }
            else -> Unit
          }
        }
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (t: Throwable) {
        log("recovery controller stopped: ${t.message}")
      }
    }
  }

  /** The room came back, the call ended, or the user gave up: stop attempting. */
  fun cancel() {
    job?.cancel()
    job = null
    attempts = 0
    failures = 0
  }

  companion object {
    private const val TAG = "CallReconnect"

    /**
     * The reason reported when the ladder ran out of stages. Named rather than generic so the end
     * of a call can be explained afterwards without guessing.
     */
    const val REASON_EXHAUSTED = "RECOVERY_EXHAUSTED"
  }
}
