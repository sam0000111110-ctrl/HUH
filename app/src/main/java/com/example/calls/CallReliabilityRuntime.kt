package com.example.calls

/**
 * Process-wide snapshot of the call-reliability config for the places that have no repository:
 * the FCM service, notification actions and the decline receiver.
 *
 * [com.example.calls.CallReliabilityStore] publishes here on construction and after every
 * successful refresh, so these call sites always read the same config the call paths do.
 * Before the first publish every flag is off, which is the shipped default.
 */
object CallReliabilityRuntime {
  @Volatile
  private var current: CallReliabilityConfigDto = CallReliabilityConfigDto()

  fun update(config: CallReliabilityConfigDto) {
    current = config.sanitized()
  }

  /** Who is signed in, for the stable rollout bucket. Unknown means control group when rollout < 100. */
  @Volatile
  var userId: String? = null

  fun config(): CallReliabilityConfigDto = CallRollout.effective(current, userId)

  fun isOn(selector: (CallReliabilityFlagsDto) -> Boolean): Boolean = selector(config().flags)
}

/**
 * What the incoming-call notification should do, derived from the config in one place so the
 * decision is testable without a Context or a NotificationManager.
 */
data class IncomingCallNotificationPlan(
  val withCallActions: Boolean,
  val fullScreenIntent: Boolean,
  val timeoutMs: Long
) {
  companion object {
    fun from(config: CallReliabilityConfigDto): IncomingCallNotificationPlan {
      val on = config.flags.incomingCallUi
      return IncomingCallNotificationPlan(
        withCallActions = on,
        fullScreenIntent = on,
        timeoutMs = if (on) config.incoming.notificationTimeoutMs.toLong().coerceIn(5_000L, 120_000L) else 0L
      )
    }
  }
}
