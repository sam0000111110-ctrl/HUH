package com.example.ui.screens

/**
 * What the bubble can show for media the buyer has paid for.
 *
 * A delivered URL can still fail to load - an expired signed link, a dead network, a deleted
 * object - and the buyer who paid must be told that and given a way to try again, not left with
 * an empty box that looks like the app lost their purchase.
 */
internal enum class PaidMediaDeliveryState { LOADING, SHOWN, FAILED }

internal fun paidMediaDeliveryState(
    hasModel: Boolean,
    loadFinished: Boolean,
    loadFailed: Boolean
): PaidMediaDeliveryState {
    // No model is the same failure as a model that would not load: either way there is nothing
    // to show, and the buyer needs the retry rather than an empty box.
    if (!hasModel || loadFailed) return PaidMediaDeliveryState.FAILED
    return if (loadFinished) PaidMediaDeliveryState.SHOWN else PaidMediaDeliveryState.LOADING
}
