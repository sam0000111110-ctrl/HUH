package com.example.ui.screens

/**
 * What the bubble can show for media the buyer has paid for.
 *
 * A delivered URL can still fail to load - an expired signed link, a dead network, a deleted
 * object - and the buyer who paid must be told that and given a way to try again, not left with
 * an empty box that looks like the app lost their purchase.
 */
internal enum class PaidMediaDeliveryState { LOADING, SHOWN, FAILED, UNAVAILABLE }

/**
 * How many failed attempts on the same URL before the bubble stops offering a retry.
 *
 * Two: the first failure is worth a retry, because a signed link can expire or a network can drop.
 * A second failure on the same URL means the object itself is gone, and a button that refetches a
 * dead URL forever is worse than a plain line saying so.
 */
internal const val MEDIA_TERMINAL_AFTER_FAILURES = 2

internal fun paidMediaDeliveryState(
    hasModel: Boolean,
    loadFinished: Boolean,
    loadFailed: Boolean,
    failedAttempts: Int = 0
): PaidMediaDeliveryState {
    // No model is the same failure as a model that would not load: either way there is nothing
    // to show, and the buyer needs the retry rather than an empty box - until the retries have
    // themselves failed, which is when the bubble stops pretending another tap will help.
    if (!hasModel || loadFailed) {
        return if (failedAttempts >= MEDIA_TERMINAL_AFTER_FAILURES) {
            PaidMediaDeliveryState.UNAVAILABLE
        } else {
            PaidMediaDeliveryState.FAILED
        }
    }
    return if (loadFinished) PaidMediaDeliveryState.SHOWN else PaidMediaDeliveryState.LOADING
}
