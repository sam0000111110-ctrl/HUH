package com.example.ui.screens

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue

/**
 * How many loads of the *current* URL have failed.
 *
 * The count decides when a paid bubble stops offering a retry, so it has to belong to the URL and
 * not to the message. `mediaUri` is not stable for a fixed message id: the server re-signs it and
 * hands out a sharper tier for the same message, and a count carried across that change would show
 * a terminal state for a URL that was never tried - a dead bubble for media that would have loaded.
 * A new model is a new attempt and the count starts again.
 */
internal class PaidMediaLoadTracker {
    private var boundUrl: String? = null

    var failures by mutableIntStateOf(0)
        private set

    /**
     * Binds the URL the bubble is about to load; a different one clears the count.
     *
     * Compared by value, not by identity: the Coil model for a `data:` URI is a freshly decoded
     * ByteArray on every call (MediaImageHelper.kt:104-114), so an identity comparison would clear
     * the count on every recomposition and a failing load would never reach the terminal line.
     */
    fun onUrl(current: String?) {
        if (current != boundUrl) {
            boundUrl = current
            failures = 0
        }
    }

    fun onFailure() {
        failures += 1
    }

    /** A retry with no model has nothing to refetch, so the tap is the attempt. */
    fun onRetryWithNoModel() {
        failures += 1
    }
}
