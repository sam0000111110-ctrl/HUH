package com.example.calls

import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * The recovery ladder: what to try, in what order, and when to stop trying.
 *
 * Today a dropped connection is left to the LiveKit SDK's own reconnect, and if that fails the
 * call just ends. The ladder makes the stages explicit and bounded: wait, then the ICE-restart and
 * relay windows (timing only: LiveKit owns ICE and TURN and exposes neither to the app), then
 * rebuild and rejoin, then give up with a reason. Every timeout comes from the server config, and a
 * circuit breaker stops a call that keeps failing from looping.
 *
 * Off unless `CALL_RELIABILITY_RECOVERY_LADDER` is on. With the flag off the engine only observes
 * and logs these decisions, so nothing in the call path moves. With it on, `CallReconnectController`
 * acts on them: it fetches a fresh token and rejoins the same room, and ends the call with
 * `RECOVERY_EXHAUSTED` when the stages run out.
 */
enum class RecoveryStep {
    WAIT,
    ICE_RESTART,
    RELAY,
    REBUILD,
    REJOIN,
    GIVE_UP
}

/**
 * Pure decision function over the configured timers. Given how long the call has been trying and
 * how many attempts have failed, which stage is it in?
 */
class CallRecoveryPlan(
    private val config: CallRecoveryConfigDto,
    private val rejoinWindowMs: Int = 30_000
) {

    fun stepFor(elapsedMs: Long, failures: Int): RecoveryStep {
        if (failures >= config.circuitBreakerFailures.coerceIn(1, 5)) return RecoveryStep.GIVE_UP
        val elapsed = elapsedMs.coerceAtLeast(0L)
        if (elapsed < config.firstWaitMs.toLong()) return RecoveryStep.WAIT
        if (elapsed < config.firstWaitMs + config.iceRestartTimeoutMs) return RecoveryStep.ICE_RESTART
        if (elapsed < config.firstWaitMs + config.iceRestartTimeoutMs + config.relayTimeoutMs) return RecoveryStep.RELAY
        if (elapsed < config.firstWaitMs + config.iceRestartTimeoutMs + config.relayTimeoutMs + config.rebuildTimeoutMs) {
            return RecoveryStep.REBUILD
        }
        if (elapsed < rejoinWindowMs.toLong()) return RecoveryStep.REJOIN
        return RecoveryStep.GIVE_UP
    }
}

/**
 * Runs the ladder against the wall clock while a room is trying to come back. The engine calls
 * [start] on Reconnecting and [stop] on Reconnected or on teardown.
 */
object CallRecoveryRuntime {
    private const val TAG = "CallRecovery"
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var job: Job? = null

    @Volatile
    private var currentStep: RecoveryStep = RecoveryStep.WAIT

    @Volatile
    private var callId: String? = null

    private var startedAtMs = 0L
    private var failures = 0

    fun isEnabled(): Boolean = CallReliabilityRuntime.isOn { it.recoveryLadder }

    fun currentStep(): RecoveryStep = currentStep

    fun start(callId: String) {
        if (callId.isBlank() || !isEnabled()) return
        stop()
        this.callId = callId
        startedAtMs = System.currentTimeMillis()
        failures = 0
        currentStep = RecoveryStep.WAIT
        val config = CallReliabilityRuntime.config()
        val plan = CallRecoveryPlan(config.recovery, config.stateMachine.rejoinWindowMs)
        job = scope.launch {
            try {
                while (isActive) {
                    delay(1_000)
                    val elapsed = System.currentTimeMillis() - startedAtMs
                    val next = plan.stepFor(elapsed, failures)
                    if (next != currentStep) {
                        currentStep = next
                        Log.i(TAG, "recovery step $next for $callId at ${elapsed}ms (failures=$failures)")
                    }
                    if (next == RecoveryStep.GIVE_UP) break
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (t: Throwable) {
                Log.w(TAG, "ladder stopped: ${t.message}")
            }
        }
    }

    /** One more attempt failed; enough of them open the breaker and the ladder gives up. */
    fun noteFailure() {
        failures += 1
    }

    fun noteReconnected() {
        stop()
    }

    fun stop() {
        job?.cancel()
        job = null
        callId = null
        failures = 0
        currentStep = RecoveryStep.WAIT
    }
}
